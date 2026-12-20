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
    pretendToBeVisual: true,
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
      w.JSON.parse(
        JSON.stringify(
          await source(new URL(path).searchParams, new URL(path).pathname),
        ),
      ),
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
  assert.match(q(".views a").href, /runs\/a\/logs$/);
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

import {
  matching,
  nextFailure,
  readEvent,
  watchRun,
  waitingMessage,
} from "./timeline.js";
test("event filters respect exact sequences, failure order and stage scope", () => {
  const events = [
    { seq: 1, kind: "activity.scheduled", stage: 0, at: 0 },
    { seq: 10, kind: "activity.failed", stage: 1, at: 1, key: "Build" },
    { seq: 11, kind: "workflow.failed", stage: 2, at: 2 },
  ];
  assert.deepEqual(matching(events, "#01"), [events[0]]);
  assert.deepEqual(matching(events, "build"), [events[1]]);
  assert.deepEqual(matching(events, "failed", 2), [events[2]]);
  assert.equal(nextFailure(events).seq, 10);
  assert.equal(nextFailure(events, 10).seq, 11);
  assert.equal(nextFailure(events, 11).seq, 10);
  assert.equal(
    waitingMessage({
      status: "Completed",
      nodes: [{ name: "work", status: "Scheduled" }],
    }),
    "",
  );
});
class FakeStream {
  static all = [];
  constructor(url) {
    this.url = url;
    FakeStream.all.push(this);
  }
  addEventListener(name, fn) {
    this[name] = fn;
  }
  close() {
    this.closed = true;
  }
}
test("event detail rejects a mismatched record and ignores late data", () => {
  let received = 0,
    failed = 0;
  const stop = readEvent(
    "/events",
    { seq: 8, kind: "activity.failed" },
    () => received++,
    () => failed++,
    FakeStream,
  );
  const source = FakeStream.all.at(-1);
  assert.equal(source.url, "/events?after=7");
  source.onmessage({
    data: JSON.stringify({ sequence: 9, type: "activity.failed" }),
  });
  assert(source.closed);
  assert.equal(failed, 1);
  stop();
  source.onmessage({
    data: JSON.stringify({ sequence: 8, type: "activity.failed" }),
  });
  assert.equal(received, 0);
});
test("a reconnect snapshot wakes the run once and duplicate sequences are ignored", () => {
  let updates = 0;
  const stop = watchRun("/events", 4, () => updates++, FakeStream);
  const stream = FakeStream.all.at(-1);
  stream.snapshot({ data: "6" });
  stream.onmessage({ lastEventId: "5" });
  stream.onmessage({ lastEventId: "6" });
  assert.equal(updates, 1);
  stream.onmessage({ lastEventId: "7" });
  assert.equal(updates, 2);
  stop();
  stream.onmessage({ lastEventId: "8" });
  assert.equal(updates, 2);
  assert(stream.closed);
});
test("the timeline opens a payload, preserves its format and handles missing records", async (t) => {
  const { mount, w, q, click, until } = viewer(
    t,
    "#ref=a&view=Timeline",
    () => ({ data: [run("a")] }),
  );
  w.EventSource = FakeStream;
  const close = mount();
  await until(() => q("#eventQuery"));
  q("#eventQuery").value = "#2";
  q("#eventQuery").dispatchEvent(new w.Event("input"));
  assert.equal(q(".event").dataset.act, "event:2");
  click("event:2");
  FakeStream.all.at(-1).onmessage({
    data: JSON.stringify({
      sequence: 2,
      type: "activity.failed",
      payload: false,
    }),
  });
  assert.equal(q("#eventRecord code").textContent, "false");
  click("format:Event");
  assert.match(w.location.hash, /format=Event/);
  click("nextFailure");
  assert.match(w.location.hash, /event=1/);
  assert.equal(q("#eventQuery").value, "");
  FakeStream.all.at(-1).unavailable();
  assert(q("[data-act=retryEvent]"));
  click("back");
  await until(() => q("#eventQuery")?.value === "#2");
  assert.match(w.location.hash, /event=2/);
  close();
});
test("stage walkthrough can start and stop without losing the viewport", async (t) => {
  const { mount, q, click, until } = viewer(t, "#ref=a", () => ({
    data: [run("a")],
  }));
  const close = mount();
  await until(() => q(".card"));
  click("plus");
  const before = q("#pct").textContent;
  click("replay");
  assert.match(q("[data-act=replay]").textContent, /Stop/);
  click("replay");
  assert.equal(q("#pct").textContent, before);
  close();
});
test("long timelines open the exact page and cross page boundaries", async (t) => {
  const d = run("a");
  d.events = Array.from({ length: 205 }, (_, i) => ({
    seq: i + 1,
    stageId: "second",
    kind: "activity.progress",
    at: i,
  }));
  const { mount, q, click, until } = viewer(t, "#ref=a&event=201", () => ({
    data: [d],
  }));
  const close = mount();
  await until(() => q(".exact"));
  assert.equal(q(".exact").dataset.act, "event:201");
  assert.equal(q("#eventRows").children.length, 5);
  click("previousEvent");
  assert.equal(q(".exact").dataset.act, "event:200");
  assert.equal(q("#eventRows").children.length, 100);
  click("latestEvent");
  assert.equal(q(".exact").dataset.act, "event:205");
  close();
});

test("run-wide events do not inherit an adjacent stage, even on legacy links", async (t) => {
  const d = run("example");
  d.events.push({ seq: 3, kind: "workflow.running", at: 3 });
  const { q, w, mount, click, until } = viewer(
    t,
    "#ref=example&event=3&sel=second",
    () => ({ data: [d] }),
  );
  const close = mount();
  await until(() => q(".exact"));
  assert.equal(q(".object h2").textContent, "workflow.running");
  assert.equal(q(".stage.active"), null);
  assert.doesNotMatch(w.location.hash, /sel=/);
  click("scopeEvents");
  assert.equal(q("#eventRows").children.length, 1);
  click("pick:1");
  assert.equal(q("#eventRows").children.length, 2);
  close();
});

test("overview excludes pinned runs and opens the activity before workflow failure", async (t) => {
  const failed = run("a");
  failed.nodes[0].kind = "workflow";
  failed.events.push({
    seq: 3,
    stageId: "first",
    kind: "workflow.failed",
    at: 3,
  });
  const { mount, q, w, until, click } = viewer(t, "#view=Overview", () => ({
    revision: "1",
    data: [failed, { ...run("b"), pinned: true }],
  }));
  t.after(mount());
  await until(() => q(".review"));
  assert.equal(q(".strip strong").textContent, "1");
  click("fault:0");
  assert.match(w.location.hash, /event=2/);
  click("back");
  await until(() => q(".review"));
  assert.equal(w.location.hash, "#view=Overview");
});
test("comparison aligns repeated stages and links to the baseline's own IDs", async (t) => {
  const a = { ...run("a"), version: 1 },
    b = { ...run("b", "Completed"), version: 1 };
  a.nodes[1].name = b.nodes[1].name = "first";
  b.nodes[1].id = "alternate";
  const { mount, q, w, until, click } = viewer(
    t,
    "#ref=a&view=Compare",
    () => ({
      revision: "1",
      data: [a, b, { ...run("c", "Completed"), version: 2 }],
    }),
  );
  t.after(mount());
  await until(() => q("tr.changed"));
  assert.match(q(".pair").textContent, /BaselineExample · v1/);
  assert.match(q("tbody").textContent, /first #2/);
  q('tbody [data-index="1"][data-side=right]').click();
  assert.match(w.location.hash, /ref=b.*sel=alternate/);
  click("back");
  await until(() => q(".review select"));
  const select = q(".review select");
  select.value = "1";
  select.dispatchEvent(new w.Event("change"));
  assert.match(w.location.hash, /baseline=c/);
  assert.match(q(".pair").textContent, /BaselineExample · v2/);
});
test("an unavailable explicit baseline never falls back to a different success", async (t) => {
  const { mount, q, until } = viewer(
    t,
    "#ref=a&view=Compare&baseline=missing",
    () => ({
      revision: "1",
      data: [
        { ...run("a"), version: 1 },
        { ...run("b", "Completed"), version: 1 },
      ],
    }),
  );
  t.after(mount());
  await until(() => q(".review select"));
  assert.match(q(".review").textContent, /Baseline unavailable/);
  assert.equal(q("table"), null);
});

test("global totals and latest matching baseline cross discovery pages", async (t) => {
  const a = { ...run("a"), version: 1 },
    b = { ...run("b", "Completed"), version: 1 };
  const index = [a, b, { ...b, source: "c", version: 2 }].map((x, i) => ({
    ref: x.source,
    name: x.title,
    status: x.status,
    start: i + 1,
    elapsed: 1,
    version: x.version,
  }));
  const { q, click, until, mount } = viewer(t, "#view=Overview", (p) => ({
    revision: "1",
    next: "more",
    data: p.get("ref") === "b" ? [a, { ...b, pinned: true }] : [a],
    index: p.has("review") ? index : undefined,
  }));
  t.after(mount());
  await until(() => q(".strip"));
  assert.equal(q(".strip strong").textContent, "3");
  click("compareRun:0");
  await until(() => q("table"));
  assert.equal(q("select").options.length, 3);
  assert.match(q(".pair").textContent, /BaselineExample · v1Completedb/);
});

test("workspace reads files on demand, ignores stale reads and preserves stage navigation", async (t) => {
  let finish;
  const slow = new Promise((resolve) => {
    finish = resolve;
  });
  const calls = [];
  const { q, w, mount, until, click } = viewer(t, "#ref=a&sel=second", (p) => {
    if (!p.has("run")) return { revision: "1", data: [run("a")] };
    if (p.has("path")) {
      calls.push(p.get("path"));
      if (p.get("path") === "slow") return slow;
      return {
        state: "ok",
        file: {
          path: "guide.md",
          state: "live",
          encoding: "utf-8",
          text: "# A guide",
        },
      };
    }
    return {
      run: "a",
      root: "root",
      files: {
        state: "ok",
        tree: {
          files: ["slow", "guide.md"].map((path) => ({
            path,
            size: 3,
            kind: "file",
          })),
        },
      },
      snapshots: {
        state: "ok",
        value: [
          {
            run: "a",
            label: "First",
            at: 1,
            snapshot: {
              base_commit: "abc",
              head: "def",
              diff: "+<script>bad</script>\n-previous",
              files: [{ path: "<b>", status: "M", added: 1, removed: 1 }],
            },
          },
        ],
      },
      spec: {
        state: "ok",
        history: {
          conductors: [
            {
              conductor_run_id: "root",
              versions: [
                { path: "spec.md", revision: 1, text: "# Requirements" },
              ],
            },
          ],
        },
      },
    };
  });
  t.after(mount());
  await until(() => q(".card"));
  click("view:Workspace");
  await until(() => q(".choices button"));
  assert.deepEqual(calls, []);
  q(".choices button").click();
  q(".choices button:last-child").click();
  await until(() => q(".preview h1"));
  finish({ state: "ok", file: { state: "live", path: "slow", text: "late" } });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(q(".preview h1").textContent, "A guide");
  q("[data-section=Changes]").click();
  assert.match(q(".insert").textContent, /<script>/);
  assert.equal(q(".preview script"), null);
  q("[data-section=Specs]").click();
  assert.equal(q(".preview h1").textContent, "Requirements");
  const filter = q(".choices input");
  filter.value = "missing";
  filter.dispatchEvent(new w.Event("input"));
  assert.equal(q(".preview").textContent, "");
  filter.value = "";
  filter.dispatchEvent(new w.Event("input"));
  assert.equal(q(".preview h1").textContent, "Requirements");
  assert(q(".choices button.active"));
  click("back");
  await until(() => q(".card"));
  assert.match(w.location.hash, /sel=second/);
});

test("retained documents verify exact bytes before linking to a producer and preserve the selection", async (t) => {
  const { createHash, webcrypto } = await import("node:crypto");
  const text = "# Notes\r\nthreshold ≥ 80\r\n";
  const doc = {
    name: "notes.md",
    text,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
  const data = run("a", "Completed");
  for (const [i, node] of data.nodes.entries()) {
    node.activity = "activity-" + i;
    node.first = node.last = i + 1;
    Object.assign(data.events[i], {
      kind: "activity.completed",
      stageId: node.id,
      attempt: "attempt-" + i,
    });
  }
  const { mount, q, w, until, click } = viewer(
    t,
    "#ref=a&sel=second&tab=Documents",
    () => ({ data: [data] }),
  );
  w.EventSource = FakeStream;
  Object.defineProperty(w, "crypto", { value: webcrypto });
  w.TextEncoder = TextEncoder;
  const send = (i, receipt) =>
    FakeStream.all.at(-1).onmessage({
      data: JSON.stringify({
        type: "activity.completed",
        sequence: i + 1,
        activity_id: "activity-" + i,
        payload: {
          attempt_id: "attempt-" + i,
          result: { document_receipt_v1: receipt },
        },
      }),
    });
  const input = {
    ...doc,
    source: { activity_id: "activity-0", attempt_id: "attempt-0" },
  };
  t.after(mount());
  await until(() => q(".notice")?.textContent.includes("Loading retained"));
  send(1, { inputs: [input, { ...input, text: "tampered" }] });
  await until(() => q(".producer")?.textContent === "Checking producer…");
  send(0, { outputs: [doc] });
  assert.match(q(".retained").textContent, /SHA-256 verified/);
  assert.equal(q(".retained-reader h1").textContent, "Notes");
  q(".producer button").click();
  assert.match(w.location.hash, /sel=first.*doc=outputs-0.*attempt=attempt-0/);
  send(0, { outputs: [doc] });
  await until(() => q(".retained")?.textContent.includes("verified"));
  click("back");
  await until(() => q(".notice")?.textContent.includes("Loading retained"));
  send(1, { inputs: [input, { ...input, text: "tampered" }] });
  const select = q(".retained select");
  select.value = "inputs-1";
  select.dispatchEvent(new w.Event("change"));
  send(1, { inputs: [input, { ...input, text: "tampered" }] });
  await until(() => q(".retained")?.textContent.includes("mismatch"));
  assert.equal(q(".producer button"), null);
  assert(!w.location.hash.includes("tampered"));
});

test("run input links open the matching submitted document only after checking the native start event", async (t) => {
  const { createHash, webcrypto } = await import("node:crypto");
  const text = "# Submitted\n\nBoundary at 80.";
  const doc = {
    name: "spec.md",
    text,
    source: "run-input",
    sha256: createHash("sha256").update(text).digest("hex"),
  };
  const input = { documents_v1: [{ ...doc, name: "other.md" }, doc] };
  const data = run("r", "Completed");
  Object.assign(data.nodes[0], {
    id: "workflow.started",
    first: 1,
    last: 1,
    kind: "workflow",
    input: { prompt: JSON.stringify(input) },
  });
  Object.assign(data.nodes[1], { activity: "review", first: 2, last: 2 });
  Object.assign(data.events[0], {
    kind: "workflow.started",
    stageId: "workflow.started",
  });
  Object.assign(data.events[1], { kind: "activity.completed", attempt: "a" });
  const { mount, q, w, until, click } = viewer(
    t,
    "#ref=r&sel=second&tab=Documents",
    () => ({ data: [data] }),
  );
  w.EventSource = FakeStream;
  Object.defineProperty(w, "crypto", { value: webcrypto });
  w.TextEncoder = TextEncoder;
  const send = (record) =>
    FakeStream.all.at(-1).onmessage({ data: JSON.stringify(record) });
  const finish = () =>
    send({
      type: "activity.completed",
      sequence: 2,
      activity_id: "review",
      payload: {
        attempt_id: "a",
        result: { document_receipt_v1: { inputs: [doc] } },
      },
    });
  const start = (value) =>
    send({ type: "workflow.started", sequence: 1, payload: { input: value } });
  t.after(mount());
  await until(() => q(".notice"));
  finish();
  await until(() => q(".producer")?.textContent === "Checking run input…");
  start(JSON.stringify(input));
  assert.equal(q(".producer button"), null);
  click("tab:Documents");
  finish();
  await until(() => q(".producer")?.textContent === "Checking run input…");
  start(input);
  q(".producer button").click();
  start(input);
  assert.match(w.location.hash, /sel=workflow.started.*doc=inputs-1/);
  assert(!w.location.hash.includes("attempt="));
  assert.equal(q(".retained-reader h1").textContent, "Submitted");
  assert.match(q(".retained details").textContent, /^[^ ]* SHA-256/);
  assert(q(".retained details").textContent.includes(doc.sha256));
});

test("evidence links stay scoped to the selected activity and exact call", async (t) => {
  const d = run("r", "Completed");
  d.nodes[0].activity = "agent";
  const call = {
    id: 43,
    position: 0,
    activity: "agent",
    attempt: "try-2",
    capability: "agent.run",
    state: "finished",
    capture: "full",
    usage: { vendor: "Claude", metrics: [{ label: "Input tokens", value: 0 }] },
    files: [],
    recording: false,
    output: true,
  };
  const { mount, w, until, q, click } = viewer(
    t,
    "#ref=r&view=Evidence",
    (p) =>
      p.has("activity")
        ? [{ ...effect(43, "try-2"), activity_id: "agent" }]
        : p.has("run")
          ? {
              run: "r",
              calls: [call],
              terminals: [
                {
                  session_id: "watch",
                  activity_id: "agent",
                  attempt_id: "try-2",
                },
              ],
            }
          : { data: [d] },
  );
  t.after(mount());
  await until(() => q("[data-inspect]"));
  assert.equal(q(".metrics b").textContent, "0");
  assert.match(q(".records header").textContent, /Call #0/);
  assert(q('a[href$="/runs/r/terminals/watch?attempt=try-2"]'));
  assert(q('a[href$="/runs/r/logs/output/43"]'));
  assert(q('a[href$="/runs/r/logs?activity=agent#call-43"]'));
  assert(!q('a[href*="/recordings/"]'));
  const select = q(".evidence select");
  select.value = "agent";
  select.dispatchEvent(new w.Event("change"));
  assert.match(w.location.hash, /activity=agent/);
  q("[data-inspect]").click();
  await until(() => q(".card"));
  assert.match(w.location.hash, /sel=first.*attempt=try-2.*call=43/);
  click("back");
  await until(() => q("[data-inspect]"));
  assert.equal(q(".evidence select").value, "agent");
});

test("workflow discovery groups installed versions and keeps the filter across Back", async (t) => {
  const versions = [
    { name: "audit", version: 2, published: false },
    { name: "audit", version: 5, published: true, history: true },
    { name: "other", version: 1 },
  ];
  const { w, mount, click, q, until } = viewer(t, "#ref=r", (_, path) =>
    path === "/prototype/workflows" ? { versions } : { data: [run("r")] },
  );
  t.after(mount());
  await until(() => q(".card"));
  click("workflows");
  await until(() => q(".workflows h2"));
  assert(
    q(
      '[data-name="audit"][data-version="5"][data-left="2"]',
    ).textContent.includes("v2"),
  );
  assert(q('a[href$="/bundles/audit/5/runs"]'));
  assert(!q('a[href$="/bundles/audit/2/runs"]'));
  const input = q(".workflows input");
  input.value = "OTH";
  input.dispatchEvent(new w.Event("input"));
  assert.equal(q(".workflows h2").textContent, "other");
  assert.match(w.location.hash, /view=Workflows&q=OTH/);
  click("overview");
  click("back");
  await until(() => q(".workflows h2"));
  assert.equal(q(".workflows input").value, "OTH");
});

test("workflow reader, comparison and Back preserve the file, versions and search", async (t) => {
  const versions = [1, 2].map((version) => ({ name: "gate", version }));
  const files = [
    { id: "entry", label: "Entry script", language: "Lua" },
    { id: "contract", label: "Input contract", language: "JSON" },
  ];
  const { mount, q, click, until, w } = viewer(
    t,
    "#view=Workflows&q=gate",
    (p, path) => {
      if (path === "/prototype/workflows") return { versions };
      if (path !== "/prototype/workflow") return { data: [] };
      const selected = files.find((f) => f.id === p.get("file"));
      if (!p.has("left"))
        return {
          files,
          selected,
          source: selected.id === "contract" ? '{"ok":true}' : "return 42",
          available: true,
        };
      return {
        file: selected,
        files,
        mode: p.get("view"),
        left: Number(p.get("left")),
        right: Number(p.get("right")),
        rows: [{ right: { number: 1, sign: "+", text: "<img src=x>\n" } }],
      };
    },
  );
  t.after(mount());
  await until(() => q("[data-version]"));
  q("[data-version]").click();
  await until(() => q(".reader"));
  assert.match(q(".reader").textContent, /return 42/);
  q('[data-file="contract"]').click();
  await until(() => q(".reader"));
  assert.match(q(".reader").textContent, /true/);
  q("[data-compare]").click();
  await until(() => q(".diffbox"));
  assert(!q(".diffbox img"));
  assert.match(q(".diffbox").textContent, /<img src=x>/);
  q('[data-mode="unified"]').click();
  await until(() => q(".diffbox"));
  q("[data-swap]").click();
  await until(() => q(".diffbox"));
  assert.match(
    w.location.hash,
    /q=gate&name=gate&version=1&file=contract&left=2&mode=unified/,
  );
  click("back");
  await until(() => q('[data-field="left"]')?.value === "1");
  assert.equal(q('[data-mode="unified"]').getAttribute("aria-pressed"), "true");
});

test("pending requests open their exact timeline event without rendering prompt markup", async (t) => {
  const d = run("r", "Waiting user");
  d.events[1].interaction = "ask";
  d.events[1].kind = "interaction.requested";
  const { mount, click, w, q, until } = viewer(
    t,
    "#ref=r&view=Decisions",
    (_, path) =>
      path === "/prototype/decisions"
        ? {
            run: "r",
            pending: [
              { id: "ask", type: "approval", prompt: "Approve?\n<img src=x>" },
            ],
            open: [],
            related: [],
            settled: [],
            store: "unconfigured",
          }
        : { data: [d] },
  );
  t.after(mount());
  await until(() => q("[data-request]"));
  assert(!q(".decisions img"));
  assert.match(q(".decisions").textContent, /Approve\?\n<img/);
  q("[data-request]").click();
  await until(() => w.location.hash.includes("event=2"));
  assert.match(w.location.hash, /view=Timeline/);
  click("back");
  await until(() => q("[data-request]"));
  assert.match(w.location.hash, /view=Decisions/);
});

test("gate controls show only allowed choices, cancel safely and reuse a confirmation after lost delivery", async (t) => {
  const { w, q, until, mount } = viewer(
    t,
    "#ref=kid&view=Decisions",
    (_, path) =>
      path === "/prototype/decisions"
        ? {
            run: "kid",
            root: "root",
            store: "ok",
            pending: [],
            related: [],
            settled: [],
            open: [
              {
                gate: {
                  run_id: "kid",
                  name: "plan",
                  key: "key",
                  answers: ["approve", "reject"],
                  summary: "Plan",
                  opened_at_ms: 1,
                },
                interaction: { id: "ask" },
                decisions: ["approve"],
                steer: false,
              },
            ],
          }
        : { data: [run("kid", "Waiting user")] },
  );
  w.TextEncoder = TextEncoder;
  const read = w.fetch,
    posts = [];
  w.fetch = async (url, opts) => {
    if (opts?.method !== "POST") return read(url, opts);
    assert.equal(new URL(url).pathname, "/runs/kid/actions");
    assert.equal(new URL(url).search, "");
    const phase = opts.headers["X-Explorer-Decision"];
    posts.push({ phase, body: opts.body.toString() });
    if (phase === "review")
      return {
        ok: true,
        json: async () => ({
          facts: [["Reason", opts.body.get("reason")]],
          confirmation: { nonce: "same" },
        }),
      };
    if (posts.filter((x) => x.phase === "confirm").length === 1)
      throw Error("disconnected");
    return { ok: true, json: async () => ({ accepted: true }) };
  };
  t.after(mount());
  await until(() => q("[data-choice]"));
  assert(!q("[data-choice=reject]"));
  assert(!q("[data-choice=steer]"));
  q("[data-choice=approve]").click();
  q("[data-cancel]").click();
  assert.equal(posts.length, 0);
  q("[data-choice=approve]").click();
  q(".draft textarea").value = "<img src=x>";
  q("[data-review]").click();
  await until(() => q("[data-confirm]"));
  assert.equal(q(".draft dd").textContent, "<img src=x>");
  assert(!q(".draft img"));
  assert(!w.location.hash.includes("img"));
  q("[data-confirm]").click();
  q("[data-confirm]").click();
  await until(() => q("[data-confirm]")?.textContent === "Retry confirmation");
  q("[data-confirm]").click();
  await until(() => q(".gate-controls [role=status]"));
  assert.deepEqual(
    posts.map((p) => p.phase),
    ["review", "confirm", "confirm"],
  );
  assert.equal(posts[1].body, posts[2].body);
});

test("spec review keeps drafts on their revision, shows recorded answers and confirms only after review", async (t) => {
  const versions = [1, 2].map((revision) => ({
    path: "spec.md",
    revision,
    blob: "b" + revision,
    text: "# Title\n<line>\n",
    recorded_at_ms: revision,
  }));
  versions[1].batch_id = "review";
  const batches = [
    {
      batch_id: "review",
      spec_path: "spec.md",
      blob: "b1",
      by_claimed: "<img>",
      sent_at_ms: 123,
      comments: [
        {
          lines: { start: 2, end: 2 },
          kind: "remark",
          quote: "<line>",
          text: "<script>",
          answer: { verdict: "applied", revision: 2, text: "Fixed" },
        },
      ],
    },
  ];
  const { w, q, mount, until } = viewer(
    t,
    "#ref=kid&view=Workspace",
    (_, path) =>
      path === "/prototype/workspace"
        ? {
            run: "kid",
            root: "r",
            offers: ["comment", "ready"],
            spec: {
              state: "ok",
              history: {
                conductors: [{ conductor_run_id: "writer", versions, batches }],
              },
            },
          }
        : { data: [run("kid")] },
  );
  const read = w.fetch,
    posts = [];
  w.fetch = async (url, opts) => {
    if (opts?.method !== "POST") return read(url, opts);
    const fields = Object.fromEntries(opts.body);
    posts.push(fields);
    const comments = fields.comments
      ? JSON.parse(fields.comments).map((c) => ({
          ...c,
          lines: c,
          quote: "# Title",
        }))
      : [];
    return {
      ok: true,
      json: async () =>
        fields.nonce
          ? { accepted: true }
          : {
              facts: [["Blob", fields.blob]],
              label: "Confirm",
              comments,
              confirmation: { ...fields, nonce: "key" },
            },
    };
  };
  t.after(mount());
  await until(() => q("[data-ready]"));
  q("[data-ready]").click();
  await until(() => q("[data-confirm]"));
  assert.equal(posts[0].action, "spec.ready");
  assert.equal(q("[data-edit]"), null);
  assert.equal(posts[0].revision, "2");
  q("[data-cancel]").click();
  q("[data-add]").click();
  const note = q("fieldset textarea");
  note.value = "<img>draft";
  note.dispatchEvent(new w.Event("input", { bubbles: true }));
  assert(!q("[data-ready]"));
  q(".choices button:last-child").click();
  assert(!q("[data-add]"));
  assert(!q("fieldset"));
  assert.match(q(".spec-review").textContent, /applied · Revision 2Fixed/);
  assert(!q(".spec-review img,.spec-review script"));
  assert.match(w.location.hash, /section=Specs&conductor=writer&revision=1/);
  q("[data-jump]").click();
  assert.match(w.location.hash, /revision=2/);
  assert.equal(q("[data-jump]").dataset.jump, "1");
  q("[data-jump]").click();
  assert.match(w.location.hash, /revision=1/);
  q(".choices button").click();
  assert.equal(q("fieldset textarea").value, "<img>draft");
  q("[data-send]").click();
  await until(() => q("[data-confirm]"));
  assert.match(q(".draft article").textContent, /<img>draft/);
  assert(!q(".draft img"));
  assert(!w.location.hash.includes("draft"));
  assert.equal(posts.length, 2);
  q("[data-confirm]").click();
  await until(() => q(".spec-review [role=status]"));
  assert.deepEqual(posts[2], { ...posts[1], nonce: "key" });
  assert.equal(posts[2].blob, "b2");
  assert.equal(posts[2].conductor, "writer");
});

for (const writer of ["second", "unknown"]) {
  test(
    "workspace links resolve exact revision and conductor with files present · " +
      writer,
    async (t) => {
      const { w, q, until, mount } = viewer(
        t,
        "#ref=kid&view=Workspace&section=Specs&conductor=" +
          writer +
          "&revision=1",
        (_, path) =>
          path === "/prototype/workspace"
            ? {
                run: "kid",
                root: "r",
                offers: ["comment"],
                files: {
                  tree: {
                    files: [{ path: "private.md", kind: "file", size: 1 }],
                  },
                },
                spec: {
                  history: {
                    conductors: ["first", "second"].map((conductor_run_id) => ({
                      conductor_run_id,
                      versions: [1, 2].map((revision) => ({
                        path: "private.md",
                        revision,
                        recorded_at_ms: revision,
                        text: "# " + conductor_run_id + revision,
                        blob: "b" + revision,
                      })),
                    })),
                  },
                },
              }
            : { data: [run("kid")] },
      );
      t.after(mount());
      await until(() => q(".preview"));
      if (writer === "unknown") {
        assert.match(q(".preview").textContent, /unavailable/);
        assert(!q(".choices .active"));
      } else {
        assert.equal(q(".preview h1").textContent, "second1");
        q("[data-refresh]").click();
        await until(() => q(".preview h1"));
        assert.equal(q(".preview h1").textContent, "second1");
      }
      assert(!q("[data-add]"));
      assert(!w.location.hash.includes("private"));
      q("[data-section=Files]").click();
      assert.match(w.location.hash, /section=Files/);
      assert(!w.location.hash.includes("conductor"));
    },
  );
}

test("spec comparisons restore both revisions, escape text and preserve drafts across layout changes", async (t) => {
  const versions = ["<img>\n", "new", "new"].map((text, i) => ({
    text,
    revision: i + 1,
    path: "spec.md",
    blob: String(i),
    recorded_at_ms: i,
  }));
  const { q, w, until, mount } = viewer(
    t,
    "#ref=kid&view=Workspace&section=Specs&conductor=owner&revision=3&base=1&mode=split",
    (_, path) =>
      path === "/prototype/workspace"
        ? {
            run: "kid",
            root: "r",
            offers: ["comment"],
            spec: {
              history: {
                conductors: [
                  { conductor_run_id: "owner", versions },
                  {
                    conductor_run_id: "other",
                    versions: [{ ...versions[0], revision: 4 }],
                  },
                ],
              },
            },
          }
        : { data: [run("kid")] },
  );
  t.after(mount());
  await until(() => q(".diffbox"));
  assert.equal(q(".diffbox tbody tr").children.length, 4);
  assert.match(q(".diffbox .removed").textContent, /<img>/);
  assert(!q(".diffbox img"));
  assert.match(q(".diffbox .added").textContent, /No final newline/);
  q("[data-add]").click();
  q("fieldset textarea").value = "private note";
  q('[data-mode="unified"]').click();
  assert.match(w.location.hash, /base=1&mode=unified/);
  assert.equal(q(".diffbox tbody tr").children.length, 3);
  const select = q(".spec-compare select");
  assert.equal(select.options.length, 2);
  select.value = "2";
  select.dispatchEvent(new w.Event("change"));
  assert.match(q(".spec-compare").textContent, /No text changes/);
  assert.match(w.location.hash, /base=2/);
  q(".spec-compare [data-close]").click();
  assert.equal(q("fieldset textarea").value, "private note");
  assert(!q(".diffbox"));
  assert(!w.location.hash.includes("base="));
  assert(!w.location.hash.includes("private"));
  q(".spec-compare [data-compare]").click();
  assert.match(w.location.hash, /base=2/);
  q(".spec-compare [data-swap]").click();
  assert.match(w.location.hash, /revision=2&base=3/);
  assert(!q("[data-add]"));
});

test("an unavailable base is never substituted with a revision by another writer", async (t) => {
  const { q, until, mount } = viewer(
    t,
    "#ref=kid&view=Workspace&section=Specs&conductor=one&revision=2&base=1",
    (_, path) =>
      path === "/prototype/workspace"
        ? {
            run: "kid",
            root: "r",
            spec: {
              history: {
                conductors: ["two", "one"].map((conductor_run_id, i) => ({
                  conductor_run_id,
                  versions: [
                    { revision: i + 1, path: "spec.md", text: "hello" },
                  ],
                })),
              },
            },
          }
        : { data: [run("kid")] },
  );
  t.after(mount());
  await until(() => q(".spec-compare"));
  assert.match(q(".spec-compare").textContent, /Base revision unavailable/);
  assert(!q(".diffbox"));
  q(".spec-compare [data-close]").click();
  assert(!q(".reader").hidden);
});

test("evaluation history filters, opens exact checks, and restores the query on Back", async (t) => {
  const { w, q, mount, until, click } = viewer(
    t,
    "#view=Evaluations",
    (_, path) =>
      path === "/prototype/evaluations"
        ? {
            runs: ["pass", "fail"].map((status) => ({
              id: "id-" + status,
              status,
              started_at: "2026-01-01",
              name: "<img>",
              revision: "rev",
              grader: 1,
              stages: [
                {
                  name: "workflow",
                  status,
                  checks: [
                    {
                      name: "workflow_status",
                      status,
                      expected: "completed",
                      actual: "failed",
                      detail: "<script>",
                    },
                  ],
                },
              ],
            })),
          }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q(".evaluations .openrun"));
  const input = q(".evaluations input");
  input.value = "fail";
  input.dispatchEvent(new w.Event("input"));
  q(".evaluations .openrun").click();
  await until(() => q(".evaluations .check"));
  assert.match(w.location.hash, /evaluation=id-fail/);
  assert.match(q(".check").textContent, /Expected completed · Observed failed/);
  assert(!q(".evaluations img,.evaluations script"));
  click("back");
  await until(() => q(".evaluations .openrun"));
  assert.equal(q(".evaluations input").value, "fail");
});

test("evaluation comparisons align by stage and check, show missing results, and swap exact IDs", async (t) => {
  const runs = ["old", "new"].map((id, i) => ({
    id,
    name: "<name>",
    revision: id,
    started_at: "2026-01-01",
    status: i ? "fail" : "pass",
    stages: [
      {
        name: "stage",
        status: "pass",
        checks: [
          { name: "check", status: i ? "fail" : "pass", detail: "<img>" },
          ...(i ? [] : [{ name: "extra", status: "pass" }]),
        ],
      },
    ],
  }));
  const { w, q, mount, until } = viewer(
    t,
    "#view=Evaluations&evaluation=new&baseline=old",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q(".evaluations table"));
  assert.equal(q(".evaluations table").querySelectorAll(".changed").length, 2);
  assert.match(q("table").textContent, /Missing/);
  assert(!q("table img"));
  q("[data-swap]").click();
  await until(() => q(".evaluations table"));
  assert.match(w.location.hash, /evaluation=old&baseline=new/);
  assert.match(q("tr.changed").textContent, /fail.*pass/s);
});

test("live evaluation approval resets on selection change, cancel is inert, and launch posts once", async (t) => {
  const live = ["one", "two"].map((id) => ({
    id,
    label: id,
    profile: "test",
    revision: id,
    case_sha256: { ordered: "abc", parallel: "def" },
    estimated_cost_cents: 12,
    approved_cost_cents: 27,
  }));
  const { w, q, mount, until } = viewer(t, "#view=Evaluations", (_, path) =>
    path === "/prototype/evaluations"
      ? { runs: [], live }
      : { data: [run("kid")], evals: true },
  );
  const read = w.fetch,
    posts = [];
  w.fetch = async (url, opts) => {
    if (opts?.method !== "POST") return read(url, opts);
    assert.equal(new URL(url).pathname, "/evals");
    posts.push(Object.fromEntries(opts.body));
    return { ok: true, json: async () => ({ id: "job" }) };
  };
  t.after(mount());
  await until(() => q("[data-launch]"));
  q("[data-launch]").click();
  q("[data-cancel]").click();
  assert.equal(posts.length, 0);
  q("[data-launch]").click();
  assert(q("[data-confirm]").disabled);
  q(".launch input").click();
  assert(!q("[data-confirm]").disabled);
  const choice = q(".launch select");
  choice.value = "1";
  choice.dispatchEvent(new w.Event("change"));
  assert(q("[data-confirm]").disabled);
  q(".launch input").click();
  const send = q("[data-confirm]");
  send.click();
  send.click();
  await until(() => w.location.hash.includes("job=job"));
  assert.deepEqual(posts, [
    {
      op: "live_start",
      source: "two",
      revision: "two",
      profile: "test",
      approved_cost_cents: "27",
      confirmed: "yes",
    },
  ]);
  assert(!w.location.hash.includes("confirmed"));
});

test("active evaluation jobs poll status, load a finished verdict once and link to its report", async (t) => {
  const id = "a".repeat(32);
  let polls = 0,
    finished = false;
  const { w, q, mount, until } = viewer(
    t,
    "#view=Evaluations&job=" + id,
    (params, path) => {
      if (path === "/evals") {
        assert.equal(params.get("job"), id);
        assert.equal(params.get("format"), "json");
        polls++;
        finished = true;
        return { state: "finished" };
      }
      if (path === "/prototype/evaluations")
        return {
          jobs: [
            {
              id,
              source: "live <img>",
              profile: "test",
              state: finished ? "finished" : "running",
              stage: finished ? "complete" : "grading",
              updated_at: "2026-01-01",
              estimated_cost_cents: 15,
              approved_cost_cents: 25,
              ...(finished ? { verdict: "pass" } : {}),
            },
          ],
          runs: finished
            ? [
                {
                  id,
                  status: "pass",
                  name: "graded",
                  started_at: "2026-01-01",
                  grader: 1,
                  revision: "rev",
                  stages: [],
                },
              ]
            : [],
        };
      return { data: [run("kid")], evals: true };
    },
  );
  Object.defineProperty(w.document, "hidden", { value: false });
  const real = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...args) => real(fn, ms === 3000 ? 25 : ms, ...args);
  t.after(mount());
  await until(() => q("[data-report]"));
  assert(!q(".results img"));
  assert.match(q(".results").textContent, /25 US cents/);
  assert.match(q(".evaluations [role=status]").textContent, /Verdict · pass/);
  assert.doesNotMatch(
    q(".evaluations [role=status]").textContent,
    /finished · complete/,
  );
  assert.equal(polls, 1);
  q("[data-report]").click();
  await until(() => q(".results h2")?.textContent.includes("graded"));
  assert.match(w.location.hash, /evaluation=aaaa/);
  assert(!w.location.hash.includes("job="));
  q("[data-evidence]").click();
  await until(() => q("[data-report]"));
  assert.match(w.location.hash, /job=aaaa/);
  assert.equal(polls, 1);
});

test("interrupted job links never open an unavailable report", async (t) => {
  const { q, mount, until } = viewer(
    t,
    "#view=Evaluations&job=missing-report",
    (_, path) =>
      path === "/prototype/evaluations"
        ? {
            jobs: [
              {
                id: "missing-report",
                source: "fixture",
                state: "interrupted",
                stage: "interrupted",
                verdict: "incomplete",
                updated_at: "2026-01-01",
              },
            ],
            runs: [],
          }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q(".evaluations [role=status]"));
  assert.match(q(".evaluations [role=status]").textContent, /incomplete/);
  assert(!q("[data-report]"));
  assert(
    q(".evaluations .results a").href.endsWith("evals?job=missing-report"),
  );
});

test("regrading submits only the job ID once and refreshes the walkthrough link", async (t) => {
  const id = "b".repeat(32),
    posts = [];
  const { w, q, mount, until } = viewer(
    t,
    "#view=Evaluations&job=" + id,
    (_, path) =>
      path === "/prototype/evaluations"
        ? {
            runs: [],
            jobs: [
              {
                id,
                source: "test",
                state: "finished",
                verdict: posts.length ? "pass" : "incomplete",
                canRegrade: !posts.length,
                walkthrough: !!posts.length,
              },
            ],
          }
        : { data: [run("kid")], evals: true },
  );
  const read = w.fetch;
  w.fetch = async (url, opts) => {
    if (opts?.method !== "POST") return read(url, opts);
    posts.push(Object.fromEntries(opts.body));
    return { ok: true, json: async () => ({ id }) };
  };
  t.after(mount());
  await until(() => q(".results .controls button"));
  assert(!q('a[href*="format=walkthrough"]'));
  const button = q(".results .controls button");
  button.click();
  button.click();
  await until(() => q('a[href*="format=walkthrough"]'));
  assert(
    q('a[href*="format=walkthrough"]').href.endsWith(
      "evals?job=" + id + "&format=walkthrough",
    ),
  );
  assert.deepEqual(posts, [{ op: "live_regrade", id }]);
  assert(!q(".results .controls button"));
});

test("saved revisions scope history and launch review to the exact revision", async (t) => {
  const definitions = ["old", "new"].map((revision) => ({
    revision,
    id: "shared",
    source: "archive",
    kind: "workflow",
    expected_status: "completed",
    checks_result: true,
  }));
  const runs = definitions.map(({ revision }) => ({
    revision,
    name: "shared",
    id: revision + "-run",
    started_at: "2026-02-01",
    status: "pass",
    stages: [],
  }));
  const { w, q, mount, until } = viewer(
    t,
    "#view=Evaluations&q=old",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs, definitions }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q(".revisions button"));
  assert(!q(".revisions").textContent.includes("new"));
  q(".revisions button").click();
  await until(() => q(".revisions table"));
  assert.match(w.location.hash, /definition=old/);
  assert.match(q(".results").textContent, /old-run/);
  assert(!q(".results").textContent.includes("new-run"));
  assert(q(".revisions a").href.endsWith("evals?edit=old"));
  q("[data-launch]").click();
  assert.equal(q(".launch select").options.length, 1);
  assert.match(q(".facts").textContent, /old/);
  q("[data-cancel]").click();
  q(".results .openrun").click();
  await until(() => q(".results h2"));
  assert.match(
    q(".results [data-revision]").textContent,
    /View saved revision/,
  );
  q(".results [data-revision]").click();
  await until(() => q(".revisions table"));
  q("[data-all]").click();
  await until(() => q(".revisions button"));
  assert.equal(q(".evaluations input").value, "old");
});

test("a missing saved revision never offers a different launch", async (t) => {
  const { q, mount, until } = viewer(
    t,
    "#view=Evaluations&definition=missing",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs: [], definitions: [{ id: "other", revision: "other" }] }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() =>
    q(".results")?.textContent.includes("revision unavailable"),
  );
  assert(!q("[data-launch]"));
});

test("inline editing keeps null, rejects bad JSON and saves once without launching", async (t) => {
  const revision = "c".repeat(64),
    next = "d".repeat(64),
    posts = [];
  const d = {
    id: "trial",
    revision,
    kind: "workflow",
    source: "archive",
    expected_status: "failed",
    checks_result: true,
  };
  const { w, q, mount, until } = viewer(
    t,
    "#view=Evaluations&definition=" + revision,
    (params, path) => {
      if (path !== "/prototype/evaluations")
        return { data: [run("kid")], evals: true };
      if (params.has("edit"))
        return { revision: params.get("edit"), expected_result: null };
      return {
        sources: ["archive", "document-handoff"],
        definitions: [d, { ...d, revision: next }],
        runs: [],
      };
    },
  );
  const read = w.fetch;
  w.fetch = async (url, opts) => {
    if (opts?.method !== "POST") return read(url, opts);
    posts.push([
      opts.headers["X-Explorer-Evaluation"],
      Object.fromEntries(opts.body),
    ]);
    return { ok: true, json: async () => ({ revision: next }) };
  };
  t.after(mount());
  await until(() => q("[data-edit-definition]"));
  q("[data-launch]").click();
  q("[data-edit-definition]").click();
  await until(() => q(".editor textarea"));
  assert(!q("[data-confirm]"));
  const result = q(".editor textarea"),
    save = q(".editor [type=submit]");
  assert.equal(result.value, "null");
  result.value = "{";
  save.click();
  assert.match(q(".editor [role=alert]").textContent, /valid JSON/);
  assert.equal(posts.length, 0);
  result.value = '{"ok":false}';
  save.click();
  save.click();
  await until(() => w.location.hash.includes(next));
  assert.deepEqual(posts, [
    [
      "save",
      {
        op: "save",
        id: "trial",
        kind: "workflow",
        source: "archive",
        expected_status: "failed",
        expected_result: '{"ok":false}',
      },
    ],
  ]);
});

test("switching definition kinds clears source and cancel is inert", async (t) => {
  const { w, q, mount, until } = viewer(t, "#view=Evaluations", (_, path) =>
    path === "/prototype/evaluations"
      ? { sources: ["archive", "document-handoff"], runs: [] }
      : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q("[data-edit-definition]"));
  q("[data-edit-definition]").click();
  const kind = q(".editor [name=kind]"),
    source = q(".editor [name=source]");
  source.value = "archive";
  kind.value = "workflow";
  kind.dispatchEvent(new w.Event("change"));
  assert.equal(source.value, "");
  assert(q(".editor [name=minimum]").disabled);
  kind.value = "document-handoff";
  kind.dispatchEvent(new w.Event("change"));
  assert(source.disabled);
  assert(q(".editor textarea").disabled);
  q(".editor [type=button]").click();
  assert(!q(".editor form"));
  assert(!q("[data-refresh]").disabled);
});

test("missing expected result blocks editing instead of dropping the check", async (t) => {
  const { q, mount, until } = viewer(
    t,
    "#view=Evaluations&definition=test",
    (params, path) =>
      path === "/prototype/evaluations"
        ? params.has("edit")
          ? { revision: "test" }
          : {
              definitions: [
                {
                  id: "demo",
                  kind: "workflow",
                  revision: "test",
                  checks_result: true,
                },
              ],
              runs: [],
            }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q("[data-edit-definition]"));
  q("[data-edit-definition]").click();
  await until(() => q(".editor [role=alert]"));
  assert(!q(".editor form"));
  assert(!q("[data-refresh]").disabled);
});

test("saved setting comparison keeps exact IDs, displays null versus absent and swaps sides", async (t) => {
  const definitions = ["one", "two"].map((revision) => ({
    id: "demo",
    revision,
    kind: "workflow",
    source: "test",
    expected_status: "completed",
    checks_result: revision === "one",
  }));
  const { w, q, mount, until } = viewer(
    t,
    "#view=Evaluations&definition=two",
    (params, path) =>
      path !== "/prototype/evaluations"
        ? { data: [run("kid")], evals: true }
        : params.has("edit")
          ? { revision: params.get("edit"), expected_result: null }
          : { definitions, runs: [] },
  );
  t.after(mount());
  await until(() => q("[data-compare-revisions]"));
  q("[data-compare-revisions]").click();
  await until(() => q(".revision-diff"));
  assert.match(w.location.hash, /against=one/);
  assert.match(q(".revision-diff .changed").textContent, /nullNo check/);
  assert(!q("[data-launch]"));
  q("[data-swap]").click();
  await until(() =>
    q(".revision-diff .changed")?.textContent.includes("No checknull"),
  );
  assert.match(w.location.hash, /against=two/);
  q("[data-current]").click();
  await until(() => q("[data-edit-definition]"));
  assert.match(w.location.hash, /definition=one/);
  assert(!w.location.hash.includes("against="));
});

function revisionViewer(t, query, definitions, load) {
  const view = viewer(t, "#view=Evaluations&" + query, (params, path) => {
    if (path !== "/prototype/evaluations")
      return { data: [run("kid")], evals: true };
    if (params.has("edit")) return load(params.get("edit"));
    return { definitions, runs: [] };
  });
  t.after(view.mount());
  return view;
}
const workflowRevision = (revision) => ({
  revision,
  id: "trial",
  kind: "workflow",
  source: "sample",
  expected_status: "completed",
  checks_result: true,
});
const pairQuery = "definition=b&against=a";

for (const query of [
  "against=a",
  "definition=&against=a",
  "definition=a&against=",
  "definition=a&against=a",
  "definition=missing&against=a",
  "definition=a&against=missing",
  "definition=b&against=a&job=j",
]) {
  test(
    "invalid comparison offers no launch or substitute · " + query,
    async (t) => {
      const { q, until } = revisionViewer(
        t,
        query,
        ["a", "b"].map(workflowRevision),
      );
      await until(
        () =>
          q(".revisions [role=alert]") ||
          /unavailable|Invalid revision/.test(q(".results")?.textContent),
      );
      assert(!q(".revision-diff"));
      assert(!q("[data-launch]"));
      assert(!q("[data-edit-definition]"));
      q("[data-all]").click();
      await until(() => q("[data-edit-definition]"));
    },
  );
}
test("saved results ignore object ordering but preserve arrays and escape markup", async (t) => {
  const a = { outer: { one: 1, two: ["<img>", false] } },
    b = { outer: { two: ["<img>", false], one: 1 } };
  const { q, until } = revisionViewer(
    t,
    pairQuery,
    ["a", "b"].map(workflowRevision),
    (revision) => ({ revision, expected_result: revision === "a" ? a : b }),
  );
  await until(() => q(".revision-diff"));
  assert.match(q(".revisions [role=status]").textContent, /0 changed/);
  assert(!q(".revision-diff img"));
  assert.match(q(".revision-diff").textContent, /<img>/);
  b.outer.two.reverse();
  q("[data-refresh]").click();
  await until(() => q(".revision-diff .changed"));
  assert.match(q(".revision-diff .changed").textContent, /Expected result/);
});
test("missing and mismatched result receipts keep other settings visible and allow recovery", async (t) => {
  let healthy = false;
  const { q, until } = revisionViewer(
    t,
    pairQuery,
    ["a", "b"].map(workflowRevision),
    (revision) =>
      healthy
        ? { revision, expected_result: revision === "a" ? false : 0 }
        : revision === "a"
          ? { revision: "wrong", expected_result: "unrelated" }
          : { revision },
  );
  await until(() => q(".revision-diff"));
  assert.match(q(".revisions [role=status]").textContent, /Partial/);
  assert.match(q(".revision-diff").textContent, /Evidence source/);
  assert.doesNotMatch(q(".revision-diff").textContent, /unrelated/);
  assert(!q(".revision-diff .changed"));
  healthy = true;
  q("[data-refresh]").click();
  await until(() => q(".revision-diff .changed"));
  assert.match(q(".revision-diff .changed").textContent, /false0/);
});
test("cross-kind comparison marks inapplicable settings and distinguishes colliding prefixes", async (t) => {
  const a = "1".repeat(12) + "a",
    b = "1".repeat(12) + "b";
  const { q, until, w } = revisionViewer(
    t,
    "definition=" + b + "&against=" + a,
    [
      {
        revision: a,
        kind: "colours",
        id: "trial",
        source: "colours",
        minimum_overlap_ms: 1,
      },
      { ...workflowRevision(b), checks_result: false },
      workflowRevision("c"),
    ],
  );
  await until(() => q(".revision-diff"));
  assert.match(q(".revision-diff").textContent, /1 ms—/);
  assert.match(q(".revision-diff").textContent, /—No check/);
  assert(q(".pair select").textContent.includes(a));
  q("[data-base]").click();
  await until(() => q("[data-edit-definition]"));
  assert(w.location.hash.includes("definition=" + a));
  assert(!w.location.hash.includes("against="));
});

test("comparison links keep runs scoped to their exact revision and preserve direction", async (t) => {
  const definitions = ["a", "b", "other"].map((revision) => ({
    id: "demo",
    kind: "colours",
    source: "fixture",
    minimum_overlap_ms: 5,
    revision,
  }));
  const runs = ["a", "other", "b", "a"].map((revision, i) => ({
    id: "run" + i,
    name: "demo",
    revision,
    status: i === 2 ? "fail" : "pass",
    started_at: "2026-01-10",
    stages: [],
  }));
  const { q, w, until, mount } = viewer(
    t,
    "#view=Evaluations&" + pairQuery,
    (_, path) =>
      path === "/prototype/evaluations"
        ? { definitions, runs }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q("[data-outcomes]"));
  const left = q(".results select");
  assert.deepEqual(
    Array.from(left.options, (o) => o.value),
    ["run0", "run3"],
  );
  left.value = "run3";
  q("[data-outcomes]").click();
  await until(() => q("[data-settings]"));
  assert(w.location.hash.includes("evaluation=run2&baseline=run3"));
  q("[data-settings]").click();
  await until(() => q("[data-outcomes]"));
  assert(w.location.hash.includes(pairQuery));
});

test("an ungraded revision cannot compare unrelated results", async (t) => {
  const { q, until } = revisionViewer(
    t,
    pairQuery,
    ["a", "b"].map((revision) => ({
      id: "demo",
      revision,
      kind: "document-handoff",
      source: "document-handoff",
    })),
  );
  await until(() => q(".results select"));
  assert(q(".results select").disabled);
  assert(!q("[data-outcomes]"));
  assert(!q("[data-launch]"));
});

function outcomeView(t, query) {
  const definitions = ["a", "b", "c"].map((revision) => ({
    id: "workflow",
    revision,
    kind: "document-handoff",
    source: "document-handoff",
  }));
  const runs = ["a", "b", "c"].flatMap((revision) =>
    ["new", "old"].map((age) => ({
      id: revision + age + "12345678",
      name: "workflow",
      revision,
      status: "pass",
      started_at: "2026-01-01",
      stages: [],
    })),
  );
  const v = viewer(t, "#view=Evaluations&" + query, (_, path) =>
    path === "/prototype/evaluations"
      ? { definitions, runs }
      : { data: [run("kid")], evals: true },
  );
  t.after(v.mount());
  return v;
}

test("non-default grades survive refresh, report round trip, swap and revision change", async (t) => {
  const { q, w, until } = outcomeView(t, pairQuery);
  const left = () => q(".results select"),
    right = () => q(".results label:last-child select");
  await until(() => q("[data-outcomes]"));
  assert(left().textContent.includes("aold12345678"));
  for (const select of [left(), right()]) {
    select.selectedIndex = 1;
    select.dispatchEvent(new w.Event("change"));
  }
  await until(() =>
    w.location.hash.includes(
      "baselineRun=aold12345678&currentRun=bold12345678",
    ),
  );
  q("[data-refresh]").click();
  await until(() => q("[data-outcomes]"));
  assert.equal(left().value, "aold12345678");
  assert.equal(right().value, "bold12345678");
  q("[data-outcomes]").click();
  await until(() => q("[data-settings]"));
  assert.match(
    w.location.hash,
    /evaluation=bold12345678&baseline=aold12345678/,
  );
  q("[data-settings]").click();
  await until(() => q("[data-outcomes]"));
  assert.equal(left().value, "aold12345678");
  assert.equal(right().value, "bold12345678");
  q("[data-swap]").click();
  await until(() => q("[data-outcomes]") && left().value === "bold12345678");
  assert.equal(right().value, "aold12345678");
  const baseline = q(".revisions select");
  baseline.value = "c";
  baseline.dispatchEvent(new w.Event("change"));
  await until(() => q("[data-outcomes]") && left().value === "cnew12345678");
  assert.equal(right().value, "aold12345678");
});

for (const invalid of ["missing", "cold12345678", ""]) {
  test(
    "a missing or mismatched grade needs an explicit replacement · " + invalid,
    async (t) => {
      const { q, w, until } = outcomeView(
        t,
        pairQuery + "&baselineRun=" + invalid + "&currentRun=bold12345678",
      );
      await until(() => q("[data-outcomes]"));
      const left = q(".results select");
      assert.equal(left.value, "");
      assert(q("[data-outcomes]").disabled);
      assert.match(q(".results [role=status]").textContent, /unavailable/);
      left.value = "aold12345678";
      left.dispatchEvent(new w.Event("change"));
      assert(!q("[data-outcomes]").disabled);
      q("[data-outcomes]").click();
      await until(() => q("[data-settings]"));
      assert.match(
        w.location.hash,
        /evaluation=bold12345678&baseline=aold12345678/,
      );
    },
  );
}

test("changed checks isolate thresholds even for passing pairs and keep the filter on swap", async (t) => {
  const runs = ["a", "b"].map((id, i) => ({
    id,
    name: "trial",
    revision: id,
    status: "pass",
    started_at: "2026-01-01",
    stages: [
      {
        name: "common",
        status: "pass",
        checks: [{ name: "ok", status: "pass" }],
      },
      {
        name: "timing",
        status: "pass",
        checks: [
          {
            name: "duration",
            minimum_ms: i ? 1000 : 500,
            overlap_ns: 8600000000,
            status: "pass",
          },
          { name: "same", status: "pass" },
        ],
      },
    ],
  }));
  const { q, w, mount, until } = viewer(
    t,
    "#view=Evaluations&evaluation=b&baseline=a",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q("[data-changes]"));
  assert.match(q("tr.changed").textContent, /Threshold/);
  assert.equal(
    q(".check-filter [role=status]").textContent,
    "1 check with changed details only",
  );
  q("[data-changes]").click();
  assert.equal(q("table").querySelectorAll("tr[hidden]").length, 3);
  assert.match(w.location.hash, /changes=1/);
  q("[data-swap]").click();
  await until(() => q("[data-changes]")?.checked);
  assert.match(
    q("tr.changed").textContent,
    /1000 ms required.*500 ms required/s,
  );
  q("[data-changes]").click();
  assert(!q("tr[hidden]"));
  assert(!w.location.hash.includes("changes="));
});

function changedChecksView(t, stages, status = ["pass", "fail"]) {
  const runs = stages.map((items, i) => ({
    id: i ? "after" : "before",
    name: "test",
    revision: "rev" + i,
    started_at: "2026-01-01",
    status: status[i],
    stages: items,
  }));
  const v = viewer(
    t,
    "#view=Evaluations&evaluation=after&baseline=before&changes=1",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs }
        : { data: [run("kid")], evals: true },
  );
  t.after(v.mount());
  return v;
}
test("changed checks distinguish added, removed and failed checks even when both reports fail", async (t) => {
  const shared = { name: "same", status: "pass" };
  const stages = [false, true].map((after) => [
    {
      name: "workflow",
      status: "fail",
      checks: [
        shared,
        {
          name: "workflow_status",
          status: after ? "fail" : "pass",
          expected: after ? "failed" : "completed",
          actual: "completed",
        },
        ...(after ? [] : [{ name: "workflow_result", status: "fail" }]),
      ],
    },
    { name: "common", status: "pass", checks: [shared] },
    ...(after ? [{ name: "extra", status: "pass", checks: [shared] }] : []),
  ]);
  const { q, until } = changedChecksView(t, stages, ["fail", "fail"]);
  await until(() => q("[data-changes]")?.checked);
  const visible = () =>
    Array.from(
      q("table").querySelectorAll("tr:not([hidden])"),
      (tr) => tr.textContent,
    ).join(" ");
  assert.equal(
    q(".check-filter [role=status]").textContent,
    "1 added · 1 removed · 1 status change",
  );
  assert.doesNotMatch(visible(), /common/);
  assert.match(visible(), /workflow_resultRemovedfailMissing/);
  assert.match(visible(), /sameAddedMissingpass/);
  assert.match(visible(), /Expected failed.*Observed completed/s);
  q("[data-swap]").click();
  await until(() => q("[data-changes]")?.checked);
  assert.match(visible(), /workflow_resultAddedMissingfail/);
  assert.match(visible(), /sameRemovedpassMissing/);
  q("[data-changes]").click();
  assert.match(visible(), /common/);
});
test("changed details preserve zero values, escape payloads and count a check once", async (t) => {
  const { q, until } = changedChecksView(
    t,
    [false, true].map((after) => [
      {
        name: "test",
        status: "pass",
        checks: [
          {
            name: "timing",
            status: "pass",
            overlap_ns: after ? 0 : 1000,
            detail: after ? "<img src=x>" : "previous",
            minimum_ms: after ? 2 : 1,
          },
        ],
      },
    ]),
    ["pass", "pass"],
  );
  await until(() => q("tr.changed"));
  assert.equal(
    q(".check-filter [role=status]").textContent,
    "1 check with changed details only",
  );
  assert.match(q("tr.changed").textContent, /Threshold · Overlap · Details/);
  assert.match(q("tr.changed").textContent, /0 ms observed/);
  assert(!q("table img"));
});
test("matching checks show a clear empty state while stage-only differences remain visible", async (t) => {
  const stage = {
    name: "stage",
    status: "pass",
    checks: [{ name: "same", status: "pass" }],
  };
  const { q, until } = changedChecksView(t, [
    [stage],
    [{ ...stage, status: "fail" }],
  ]);
  await until(() => q("[data-changes]"));
  assert.equal(
    q(".check-filter [role=status]").textContent,
    "Only stage statuses differ",
  );
  assert(!q(".stage").hidden);
  assert(q("tr[data-unchanged]").hidden);
});
test("identical reports can reveal all checks again without reloading", async (t) => {
  const stage = {
    name: "stage",
    status: "pass",
    checks: [{ name: "same", status: "pass" }],
  };
  const { q, until } = changedChecksView(
    t,
    [[stage], [stage]],
    ["pass", "pass"],
  );
  await until(() => q("[data-changes]"));
  assert.equal(
    q(".check-filter [role=status]").textContent,
    "No check differences",
  );
  assert(q(".stage").hidden);
  q("[data-changes]").click();
  assert(!q("tr[hidden]"));
});

test("focus links use exact stage and check names across swap and return", async (t) => {
  const stages = [false, true].map((after) =>
    ["first", "second & #"].map((name) => ({
      name,
      status: "pass",
      checks: [
        { name: "x/?&=+", status: after ? "fail" : "pass", detail: name },
      ],
    })),
  );
  const { w, q, mount, until } = changedChecksView(t, stages);
  await until(() => q("[data-focus-check]"));
  q('[data-focus-check="1"]').click();
  await until(() => q("[data-return-checks]"));
  const params = new URLSearchParams(w.location.hash.slice(1));
  assert.equal(params.get("checkStage"), "second & #");
  assert.equal(params.get("check"), "x/?&=+");
  assert(!q("table").textContent.includes("first"));
  q("[data-swap]").click();
  await until(() => q("[data-return-checks]"));
  assert.match(q("tr.changed").textContent, /fail.*pass/s);
  q("[data-return-checks]").click();
  await until(() => q("[data-changes]")?.checked);
  assert.equal(q("table").querySelectorAll("[data-focus-check]").length, 2);
});

test("a stale stage link never substitutes a check with the same name", async (t) => {
  const runs = ["a", "b"].map((id) => ({
    id,
    name: "demo",
    revision: "rev",
    started_at: "2026-01-01",
    status: "pass",
    stages: [
      {
        name: "other",
        status: "pass",
        checks: [{ name: "same_check", status: "pass" }],
      },
    ],
  }));
  const { q, mount, until } = viewer(
    t,
    "#view=Evaluations&evaluation=b&baseline=a&checkStage=missing&check=same_check",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q("[data-return-checks]"));
  assert.match(q(".check-filter").textContent, /unavailable/);
  assert(!q("tr.stage"));
  q("[data-return-checks]").click();
  await until(() => q("[data-focus-check]"));
  assert.equal(
    q("[data-focus-check]").getAttribute("aria-label"),
    "same_check",
  );
});

for (const link of [
  "check=x",
  "checkStage=one&check=x&evaluation=a",
  "checkStage=one&baseline=a&evaluation=b",
  "checkStage=&check=x&baseline=a&evaluation=b",
  "job=job&checkStage=one&check=x&baseline=a&evaluation=b",
]) {
  test(
    "incomplete check links never fall through to launch or unrelated content · " +
      link,
    async (t) => {
      const { q, until } = revisionViewer(t, link, []);
      await until(() => q(".results [role=alert]"));
      assert(!q("[data-launch]"));
      assert(!q("[data-edit-definition]"));
      q("[data-all]").click();
      await until(() => q("[data-edit-definition]"));
    },
  );
}

test("focused check survives settings, exact results and a refreshed missing side", async (t) => {
  const definitions = ["a", "b"].map((revision) => ({
    id: "demo",
    revision,
    kind: "colours",
    source: "saved",
    minimum_overlap_ms: 1,
  }));
  const runs = definitions.map(({ revision }) => ({
    id: revision,
    name: "demo",
    revision,
    started_at: "2026-01-01",
    status: "pass",
    stages: [
      {
        name: "flow",
        status: "pass",
        checks: [
          { name: "same", status: "pass" },
          { name: "wrong", status: "pass" },
        ],
      },
    ],
  }));
  const { q, w, until, mount } = viewer(
    t,
    "#view=Evaluations&evaluation=b&baseline=a&checkStage=flow&check=same&changes=1",
    (_, path) =>
      path === "/prototype/evaluations"
        ? { runs, definitions }
        : { data: [run("kid")], evals: true },
  );
  t.after(mount());
  await until(() => q("[data-settings]"));
  assert(!q("tr[hidden]"));
  q("[data-settings]").click();
  await until(() => q("[data-outcomes]"));
  assert.match(w.location.hash, /checkStage=flow&check=same/);
  q("[data-outcomes]").click();
  await until(() => q("[data-return-checks]"));
  assert(!q("table").textContent.includes("wrong"));
  runs[1].stages[0].checks.shift();
  q("[data-refresh]").click();
  await until(() => q(".changed"));
  assert.match(q(".changed").textContent, /Removed.*Missing/);
  q("[data-return-checks]").click();
  await until(() => q("[data-changes]")?.checked);
  assert(!w.location.hash.includes("checkStage"));
});

test("Overview keyboard navigation, panel state and workspace search work without a selected run", async (t) => {
  const { mount, q, w, until, click } = viewer(t, "#view=Overview", () => ({
    revision: "1",
    data: [run("a"), run("b")],
  }));
  t.after(mount());
  await until(() => q(".review"));
  const active = () => q("main").getRootNode().activeElement;
  q(".skip-main").click();
  assert.equal(active(), q("main"));
  const toggle = q("#bar [data-act=left]");
  click("left");
  assert.equal(active(), toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  click("left");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  q("#runs .run").focus();
  const key = (key, ctrlKey = false) =>
    active().dispatchEvent(
      new w.KeyboardEvent("keydown", {
        key,
        ctrlKey,
        composed: true,
        bubbles: true,
      }),
    );
  key("ArrowDown");
  assert.equal(active(), q("#runs").lastElementChild);
  key("Home");
  assert.equal(active(), q("#runs").firstElementChild);
  q("#modal").showModal = function () {
    this.open = true;
  };
  key("k", true);
  await until(() => q("#query"));
  assert.ok(q("#hits").children.length);
});

test("hidden tabs release run watches and resume once without losing the selection", async (t) => {
  let reads = 0;
  const { mount, w, q, until } = viewer(t, "#ref=a&sel=second", () => {
    reads++;
    return { data: [run("a", "Running")] };
  });
  w.EventSource = FakeStream;
  const dispose = mount();
  await until(() => q(".connection")?.textContent.includes("Live"));
  const selected = w.location.hash;
  const watch = FakeStream.all.at(-1);
  assert.match(watch.url, /events\?after=2$/);
  const visibility = (hidden) => {
    Object.defineProperty(w.document, "hidden", { value: hidden, configurable: true });
    w.document.dispatchEvent(new w.Event("visibilitychange"));
  };
  visibility(true);
  assert.ok(watch.closed);
  assert.match(q(".connection").textContent, /Paused/);
  const before = reads;
  await new Promise((resolve) => setTimeout(resolve, 2200));
  assert.equal(reads, before);
  visibility(false);
  visibility(false);
  await until(() => q(".connection")?.textContent.includes("Live"));
  assert.equal(reads, before + 1);
  assert.equal(w.location.hash, selected);
  const resumed = FakeStream.all.at(-1);
  assert.notEqual(resumed, watch);
  assert.equal(resumed.url, watch.url);
  dispose();
  assert.ok(resumed.closed);
  visibility(true);
  visibility(false);
  assert.equal(FakeStream.all.at(-1), resumed);
});
