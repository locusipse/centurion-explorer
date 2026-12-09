import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { entryOf, parseSnapshot } from "../dist/workspace-data.js";
import { select, workspacePage } from "../dist/workspace.js";

const sha = (c) => c.repeat(40);
const view = (entries, over = {}) => ({ run: "root", root: "root", runs: 1, incomplete: false, entries, ...over });
const call = (id, output, over = {}) => ({
  id,
  activity_id: "a" + id,
  attempt_id: "t" + id,
  position: 1,
  capability: "workspace.changes",
  capability_version: 1,
  implementation: "workspace.changes/git@1",
  rule: "run_again",
  state: "finished",
  capture: "full",
  started_at_ms: 1_000 * id,
  finished_at_ms: 1_000 * id + 5,
  input_digest: "d",
  input: { label: "after build " + id },
  output,
  ...over,
});
const changes = {
  base_commit: sha("a"),
  head: sha("b"),
  files: [
    { path: "NOTES.md", status: "M", added: 1, removed: 0 },
    { path: "NEW.txt", status: "?", added: 1, removed: 0 },
  ],
  diff: "diff --git a/NOTES.md b/NOTES.md\n--- a/NOTES.md\n+++ b/NOTES.md\n@@ -1 +1,2 @@\n teal\n+added line\n",
  truncated: false,
};
const page = (entries, chosen = select(entries, null, null), over) => workspacePage(view(entries, over), chosen);
const html = (output, over) => page([entryOf("root", call(1, output, over))]);

test("a recorded snapshot shows its commits, files and diff", () => {
  const out = html(changes);
  assert.match(out, /Base commit/);
  assert.ok(out.includes(sha("a")) && out.includes(sha("b")));
  assert.match(out, /Modified/);
  assert.match(out, /Untracked/);
  assert.match(out, /<td class="mono">NEW\.txt<\/td>/);
  assert.match(out, /class="diff-add">\+added line/);
  assert.match(out, /after build 1/);
  assert.doesNotMatch(out, /cut at a size limit/);
});

test("a truncated snapshot says so, and a cut path is marked", () => {
  const out = html({
    ...changes,
    truncated: true,
    files: [{ path: "long/" + "x".repeat(40), status: "A", added: 3, removed: 0, path_truncated: true }],
  });
  assert.match(out, /cut at a size limit/);
  assert.match(out, /\(path cut\)/);
});

test("an unchanged tree shows an empty file list, not an error", () => {
  const out = html({ ...changes, files: [], diff: "" });
  assert.match(out, /No files differ from the base commit/);
  assert.match(out, /The diff is empty/);
});

test("git_failed and no_worktree have their own empty states", () => {
  assert.match(html({ error: "git_failed" }), /Git could not read the run(?:'|&#x27;)s worktree/);
  assert.match(html({ error: "no_worktree" }), /had no worktree to read/);
  const odd = html({ error: "<script>x</script>" });
  assert.match(odd, /capability reported an error/);
  assert.doesNotMatch(odd, /<script>/);
});

test("a call with no recorded output is metadata only, never a blank snapshot", () => {
  const out = html(undefined, { capture: "metadata", input: undefined });
  assert.match(out, /not shown/);
  assert.match(out, /Metadata only by capture policy/);
  assert.match(out, /\(no label\)/);
  assert.match(html(undefined, { capture: "full" }), /not shown/);
});

test("an unfinished call and a malformed output show a note and nothing from the payload", () => {
  assert.match(html(changes, { state: "started" }), /has not finished \(state: started\)/);
  const bad = html({ ...changes, head: "not a commit", extra: "<b>x</b>" });
  assert.match(bad, /not a workspace snapshot of the shape Centurion defines/);
  assert.doesNotMatch(bad, /added line/);
});

test("the snapshot contract is enforced, not repaired", () => {
  assert.ok(parseSnapshot(changes));
  for (const broken of [
    null,
    [],
    { ...changes, files: "x" },
    { ...changes, files: Array.from({ length: 257 }, () => changes.files[0]) },
    { ...changes, files: [{ ...changes.files[0], status: "Z" }] },
    { ...changes, files: [{ ...changes.files[0], added: -1 }] },
    { ...changes, files: [{ ...changes.files[0], path: "p".repeat(2000) }] },
    { ...changes, diff: "d".repeat(65537) },
    { ...changes, truncated: "no" },
    { ...changes, base_commit: "ABC" },
  ])
    assert.equal(parseSnapshot(broken), undefined);
});

test("HTML and shell metacharacters in paths, labels and diffs stay inert text", () => {
  const evil = "<img src=x onerror=alert(1)>$(touch /tmp/pwn);`id`'\"&";
  const out = html(
    { ...changes, files: [{ path: evil, status: "M", added: 1, removed: 1 }], diff: "+" + evil + "\n-" + evil + "\n" },
    { input: { label: evil } },
  );
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /<script/);
  assert.ok(out.includes("&lt;img src=x onerror=alert(1)&gt;$(touch /tmp/pwn);`id`"));
  assert.doesNotMatch(out, /href="[^"]*javascript:/);
});

test("with no snapshot the page says how one is recorded, and an old daemon is named", () => {
  const empty = page([]);
  assert.match(empty, /No snapshot recorded yet/);
  assert.match(empty, /wf\.changes/);
  assert.match(empty, /Specs and the plan appear here as changed files/);
  assert.match(workspacePage(view([]), undefined, true), /does not serve the effect log/);
});

test("the latest snapshot shows first and the earlier ones are listed by label", () => {
  const first = entryOf("root", call(1, changes));
  const second = entryOf("child", call(2, { error: "git_failed" }));
  const third = entryOf("root", call(3, { ...changes, files: [changes.files[0]] }));
  const entries = [first, second, third];
  const out = workspacePage(view(entries, { runs: 2 }), select(entries, null, null));
  assert.match(out, /<h2 id="snapshot-title">after build 3<\/h2>/);
  assert.match(out, /Other snapshots/);
  assert.match(out, /href="\/runs\/root\/workspace\?run=root&amp;call=1">after build 1/);
  assert.match(out, /child run child · error git_failed/);
  assert.match(out, /· 2 files/);
  const chosen = select(entries, "child", "2");
  assert.equal(chosen, second);
  assert.match(workspacePage(view(entries), chosen), /(child run)/);
  assert.equal(select(entries, "child", "9"), third, "an unknown selection falls back to the latest");
  assert.equal(select(entries, "child", "2x"), third);
});

test("the run page links to the workspace", async () => {
  const { detail } = await import("../dist/pages.js");
  const out = detail({ run: { id: "r 1", root_run_id: "r 1", status: "completed" }, activities: [], interactions: [] });
  assert.match(out, /href="\/runs\/r%201\/workspace"/);
});

// A protocol-1 peer with run.get, run.list (two runs a page, to exercise paging) and run.effects.
async function peer(path, runs, effects, { effectsOp = true } = {}) {
  const server = createServer((socket) => {
    let pending = Buffer.alloc(0);
    const send = (value) => {
      const bytes = Buffer.from(JSON.stringify(value));
      const header = Buffer.alloc(4);
      header.writeUInt32BE(bytes.length);
      socket.write(Buffer.concat([header, bytes]));
    };
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE()) {
        const end = 4 + pending.readUInt32BE();
        const frame = JSON.parse(pending.subarray(4, end));
        pending = pending.subarray(end);
        if (frame.type === "hello") {
          send({ type: "welcome", protocol: 1, ops: ["run.get", "run.list", ...(effectsOp ? ["run.effects"] : [])] });
          continue;
        }
        const reply = (result) => send({ type: "response", id: frame.id, result });
        const run = runs.find((r) => r.id === frame.args.run_id);
        const missing = () => send({ type: "response", id: frame.id, error: { code: "not_found", message: "no" } });
        if (frame.op === "run.get") run ? reply({ run, activities: [], interactions: [] }) : missing();
        else if (frame.op === "run.effects") run ? reply({ calls: effects[run.id] ?? [] }) : missing();
        else if (frame.op === "run.list") {
          const start = frame.args.after ? runs.findIndex((r) => r.id === frame.args.after) + 1 : 0;
          const slice = runs.slice(start, start + 2);
          reply({ runs: slice, next: start + 2 < runs.length ? slice.at(-1).id : null });
        } else socket.destroy();
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return server;
}

const record = (id, root, parent = null) => ({
  id, definition_id: "wf", status: "completed", parent_run_id: parent, root_run_id: root,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});

test("the route reads the whole run tree, shows the latest snapshot and adds no write path", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-ws-");
  const socket = join(dir, "d.sock");
  // Newest first: an unrelated run, two children, the root, and an older unrelated run.
  const runs = [record("other", "other"), record("kid2", "root", "root"), record("kid1", "root", "kid2"), record("root", "root"), record("old", "old")];
  const effects = {
    root: [call(1, changes), { ...call(9, { x: 1 }), capability: "agent.run", capability_version: 1 }],
    kid1: [call(2, { error: "git_failed" })],
    kid2: [call(3, { ...changes, files: [changes.files[0]], diff: "+kid two\n" })],
    other: [call(4, changes, { input: { label: "not mine" } })],
  };
  const daemon = await peer(socket, runs, effects);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    let text;
    for (let i = 0; i < 100 && text === undefined; i++) {
      try {
        const response = await fetch(origin + "/runs/root/workspace");
        assert.equal(response.status, 200);
        text = await response.text();
      } catch (error) {
        if (error.name === "AssertionError") throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.ok(text, "the service answered");
    // Child kid2 recorded the latest call (started at 3000 ms).
    assert.match(text, /<h2 id="snapshot-title">after build 3<\/h2>/);
    assert.match(text, /\+kid two/);
    assert.match(text, /after build 1/);
    assert.match(text, /child run kid1 · error git_failed/);
    assert.doesNotMatch(text, /not mine/);
    // A child run's page names its tree and shows the same snapshots.
    const child = await (await fetch(origin + "/runs/kid1/workspace?run=root&call=1")).text();
    assert.match(child, /Part of the run tree of/);
    assert.match(child, /<h2 id="snapshot-title">after build 1<\/h2>/);
    assert.match(child, /Added|Modified/);
    const missing = await fetch(origin + "/runs/nope/workspace");
    assert.equal(missing.status, 404);
    // Explorer adds no write route for the workspace.
    const post = await fetch(origin + "/runs/root/workspace", { method: "POST", headers: { Origin: origin } });
    assert.equal(post.status, 405);
  } finally {
    web.kill();
    await once(web, "exit");
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a daemon without run.effects gets an explanatory page, not an error", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-ws-");
  const socket = join(dir, "d.sock");
  const daemon = await peer(socket, [record("root", "root")], {}, { effectsOp: false });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    let response;
    for (let i = 0; i < 100 && !response; i++) {
      try {
        response = await fetch("http://127.0.0.1:" + port + "/runs/root/workspace");
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.equal(response.status, 200);
    assert.match(await response.text(), /does not serve the effect log/);
  } finally {
    web.kill();
    await once(web, "exit");
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});
