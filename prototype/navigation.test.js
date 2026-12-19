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
    json: () =>
      w.JSON.parse(JSON.stringify(source(new URL(path).searchParams))),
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
