import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createModel } from "./model.js";
import { resolve, route } from "./routes.js";

const run = (id, status = "Failed") => ({
  source: id,
  title: "Example",
  status,
  initial: "first",
  revision: "1",
  nodes: ["first", "second"].map((id, i) => ({
    id,
    name: id,
    label: id,
    kind: "activity",
    status,
    first: 1,
    last: 2,
    x: 0,
    y: i * 100,
  })),
  events: [1, 2].map((seq) => ({
    seq,
    stageId: "second",
    kind: "activity.failed",
    at: seq,
  })),
  edges: [],
});
test("links validate IDs and use the event owner across parallel stages", () => {
  const { sets, base, ingest } = createModel();
  ingest([run("a")]);
  for (const hash of [
    "#ref=x",
    "#ref=a&sel=x",
    "#ref=a&event=02",
    "#ref=a&event=99",
    "#ref=a&event=1&sel=first",
  ]) {
    assert.ok(resolve(hash, sets, base).error, hash);
  }
  assert.equal(resolve(route("a", { event: 2 }), sets, base).sel, 1);
});
function viewer(t, hash, source) {
  const dom = new JSDOM('<div id="host"></div>', {
    url: "https://localhost/prototype" + hash,
    runScripts: "dangerously",
  });
  const w = dom.window;
  t.after(() => w.close());
  w.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  w.HTMLElement.prototype.scrollIntoView = () => {};
  for (const [k, v] of [
    ["clientWidth", 1200],
    ["clientHeight", 720],
  ])
    Object.defineProperty(w.HTMLElement.prototype, k, { get: () => v });
  w.fetch = async (path) => ({
    ok: true,
    json: async () =>
      w.JSON.parse(JSON.stringify(await source(new URL(path).searchParams))),
  });
  const script = w.document.createElement("script");
  script.textContent = readFileSync(
    new URL("../dist/prototype.js.bundle", import.meta.url),
    "utf8",
  );
  w.document.body.append(script);
  const host = w.document.getElementById("host");
  const mount = () => w.ExplorerViewer.mountApp(host, { standalone: true });
  const q = (sel) => host.shadowRoot.querySelector(sel);
  const click = (a) => {
    const b = q('[data-act="' + a + '"]');
    assert(b, a);
    b.click();
  };
  const until = async (fn) => {
    for (let i = 0; i < 100; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("Timed out waiting for " + fn);
  };
  return { w, q, click, until, mount };
}
test("Back and remount restore the exact event, query, scroll, panels and camera", async (t) => {
  const { w, q, click, until, mount } = viewer(t, "#ref=b", () => ({
    revision: "1",
    data: [run("a"), run("b")],
  }));
  let close = mount();
  await until(() => q(".card"));
  q("#find").value = "Example";
  q("#find").dispatchEvent(new w.Event("input"));
  q("#runs").scrollTop = 45;
  click("plus");
  const zoom = q("#pct").textContent;
  click("view:Timeline");
  click("event:1");
  click("event:2");
  assert.match(w.location.hash, /event=2/);
  click("back");
  await until(() => q(".exact")?.dataset.act === "event:1");
  click("next");
  await until(() => q(".exact")?.dataset.act === "event:2");
  click("left");
  close();
  close = mount();
  await until(() => q(".exact"));
  assert.equal(q("#nav").hidden, true);
  assert.equal(q("#find").value, "Example");
  assert.equal(q("#runs").scrollTop, 45);
  click("view:Graph");
  assert.equal(q("#pct").textContent, zoom);
  close();
});
test("a missing run stays in the URL, paging pins the requested selection", async (t) => {
  const { w, q, click, until, mount } = viewer(t, "#ref=x", (p) => {
    const page = p.get("after");
    return {
      revision: page || "1",
      next: page ? null : "older",
      data: page ? [run("b"), { ...run("a"), pinned: true }] : [run("a")],
    };
  });
  const close = mount();
  await until(() => q("h1"));
  assert.equal(q("h1").textContent, "Run unavailable");
  assert.equal(w.location.hash, "#ref=x");
  click("data:0");
  click("older");
  await until(() => q('[data-act="newer"]'));
  assert.match(q(".compare").href, /runs\/a\/flow/);
  assert.equal(q("#runs .run").dataset.act, "data:0");
  click("data:0");
  assert.match(w.location.hash, /ref=b/);
  close();
});

test("fan-out renders only its own children, drills down and restores parent", async (t) => {
  const parent = run("parent");
  const fan = parent.nodes[0];
  Object.assign(fan, { kind: "children", name: "split", group: { count: 2 } });
  parent.nodes[1].y = 124;
  parent.edges = [{ from: fan.id, to: "second" }];
  const child = (itemKey, parentKey = "split") => ({
    ...run(itemKey, itemKey === "item-1" ? "Failed" : "Completed"),
    parent: "parent",
    parentKey,
    itemKey,
    pinned: true,
  });
  const { q, w, mount, until } = viewer(t, "#ref=parent", () => ({
    data: [
      parent,
      child("item-2"),
      child("item-1"),
      child("other", "different"),
    ],
  }));
  const close = mount();
  await until(() => q(".card.child"));
  assert.equal(q(".world").querySelectorAll(".child").length, 2);
  assert.match(q(".card.child.Failed").textContent, /item-1/);
  q(".card.child.Failed").click();
  assert.match(w.location.hash, /ref=item-1/);
  w.history.back();
  await until(() => q(".card.child"));
  assert.match(w.location.hash, /ref=parent/);
  close();
});

import { payloadFor, attemptsFor, selection } from "./activity.js";
const effect = (id, attempt_id) => ({
  id,
  attempt_id,
  capability: "agent.run",
  state: "finished",
  capture: "full",
  started_at_ms: 10,
  finished_at_ms: 20,
  input: { prompt: "**Hi**\nthere", model: "test" },
  output: { answer: "**Result**", extra: 5 },
});
function example() {
  const d = run("example");
  d.nodes[0].activity = "a";
  d.nodes[1].activity = "b";
  d.events[0].stageId = "first";
  d.events[0].attempt = "later";
  d.events[0].at = 50;
  return d;
}
test("attempt links use stable identities and retain attempts without calls", () => {
  const groups = attemptsFor(
    [effect(1, "early"), effect(2, "early")],
    [{ attempt: "later", seq: 5 }],
  );
  assert.equal(groups.length, 2);
  assert.equal(selection(groups, { event: 5 }).attempt.id, "later");
  assert.equal(
    selection(groups, { attempt: "later", call: 1 }).call,
    undefined,
  );
  assert.equal(selection(groups, { attempt: "early", call: "2" }).call.id, 2);
  assert.equal(
    payloadFor(
      { capture: "metadata", reason: "Not retained", output: "bad" },
      "output",
    ).message,
    "Not retained",
  );
  assert.equal(
    payloadFor({ capture: "full", output: null }, "output").views[0].value,
    "null",
  );
  assert.equal(
    payloadFor({ capture: "full", output: { structured: false } }, "output")
      .views[0].value,
    "false",
  );
});
test("switching calls changes the inspected payload and the permalink", async (t) => {
  const records = [
    effect(1, "early"),
    {
      ...effect(2, "early"),
      failure: { message: "oops" },
      output: { structured: { ok: false } },
    },
  ];
  const { mount, q, w, click, until } = viewer(
    t,
    "#ref=example&tab=Output&attempt=early&call=1",
    (p) => (p.has("activity") ? records : { data: [example()] }),
  );
  const close = mount();
  await until(() => q(".Markdown strong"));
  assert.equal(q(".Markdown strong").textContent, "Result");
  click("format:JSON");
  assert.match(w.location.hash, /format=JSON/);
  assert.equal(JSON.parse(q(".JSON code").textContent).extra, 5);
  let copied;
  Object.defineProperty(w.navigator, "clipboard", {
    value: {
      writeText: (text) => {
        copied = text;
      },
    },
  });
  click("copydoc");
  assert.equal(JSON.parse(copied).answer, "**Result**");
  click("tab:Attempts");
  click("call:0,1");
  assert.match(w.location.hash, /call=2/);
  click("tab:Failure");
  assert.match(q(".JSON").textContent, /oops/);
  click("tab:Output");
  assert.deepEqual(JSON.parse(q(".JSON code").textContent), { ok: false });
  click("tab:Attempts");
  assert.match(q("#body").textContent, /No calls recorded/);
  click("event:1");
  assert.match(w.location.hash, /event=1/);
  click("tab:Input");
  await until(() => q(".notice")?.textContent.includes("No calls recorded"));
  assert.equal(q(".document"), null);
  close();
});
test("late responses cannot replace a different stage's inspector", async (t) => {
  let release;
  const delayed = new Promise((resolve) => (release = resolve));
  const { mount, click, until, q } = viewer(t, "#ref=example&tab=Input", (p) =>
    !p.has("activity")
      ? { data: [example()] }
      : p.get("activity") === "a"
        ? delayed
        : [{ ...effect(5, "b"), input: "current stage" }],
  );
  const close = mount();
  await until(() => q(".notice"));
  click("pick:1");
  click("tab:Input");
  await until(() => q(".Text"));
  release([effect(9, "old")]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(q(".Text").textContent, "current stage");
  close();
});
