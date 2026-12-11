import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { parseAt, parseFile, parseTree, parseWatchEvent, pathShape } from "../dist/workspace-live.js";
import { fakeDaemon } from "./fake-daemon.mjs";
import { runner } from "./fake-centurion.mjs";

// The live workspace (EX19, Explorer ADR 0003): the tree, a file and the watch come only from Centurion's three operations on
// centuriond (Centurion ADR-0103), here a fake daemon that serves them. Explorer never reads the worktree from disk.

const sha = (c, n = 64) => c.repeat(n);
const at = { revision: 2, conductor_run_id: "cond-a", spec_path: "docs/spec.md", recorded_at_ms: 2_000 };
const liveTree = (files, over = {}) => ({ root_run_id: "root", state: "live", files, truncated: false, ...over });
const entry = (path, over = {}) => ({ path, size: 5, kind: "file", tracked: true, ...over });
const contents = (text) => ({ bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex"), encoding: "utf-8", text });
const versionTree = {
  root_run_id: "root", state: "at_version", at,
  snapshot: { writer_run_id: "root", key: "phase-0.changes-1", recorded_at_ms: 1_500, base_commit: sha("a", 40), head: sha("b", 40), truncated: false },
  base_tree: "git",
  files: [
    { path: "README.md", size: 7, kind: "file", change: null },
    { path: "docs/spec.md", size: 30, kind: "file", change: null },
    { path: "notes.txt", size: null, kind: "file", change: "M" },
  ],
  truncated: false,
};

const record = (id, root) => ({
  id, definition_id: "wf", status: "waiting_user", parent_run_id: null, root_run_id: root,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});

// A daemon's answers, by path: what the file read gives live and at a version.
function workspace(over = {}) {
  const files = {
    "a.txt": { result: { path: "a.txt", state: "live", ...contents("hello <b>bold</b>\n") } },
    "image.png": { result: { path: "image.png", state: "live", bytes: 4, sha256: sha("c"), encoding: "binary" } },
    "big.bin": { error: { code: "invalid", details: { reason: "too_large", size: 2_000_000 } } },
    "out": { error: { code: "invalid", details: { reason: "outside_worktree" } } },
    "secret": { error: { code: "invalid", details: { reason: "target_refused" } } },
    "dir": { error: { code: "invalid", details: { reason: "not_a_file" } } },
    "../x": { error: { code: "invalid", details: { reason: "path_refused" } } },
  };
  const versioned = {
    "docs/spec.md": { result: { path: "docs/spec.md", state: "exact", source: "spec_version", at, ...contents("# Spec as it was\n") } },
    "README.md": { result: { path: "README.md", state: "exact", source: "git", at, ...contents("Readme\n") } },
    "notes.txt": { result: { path: "notes.txt", state: "diff_only", at, diff: "diff --git a/notes.txt b/notes.txt\n+uncommitted line\n" } },
    "gone.txt": { result: { path: "gone.txt", state: "not_recorded", at } },
    "early.txt": { result: { path: "early.txt", state: "no_snapshot", at } },
  };
  return {
    tree: (args) => (args.run_id === "nope" ? { error: { code: "not_found" } } : args.at ? { result: versionTree } : { result: liveTree([entry("a.txt"), entry("<img src=x onerror=alert(1)>.txt", { tracked: false })]) }),
    file: (args) => (args.at ? versioned : files)[args.path] ?? { error: { code: "not_found" } },
    watch: (args) => (args.run_id === "nope" ? { error: { code: "not_found" } } : { events: [{ type: "tree", ...liveTree([entry("a.txt")], { root_run_id: undefined }) }] }),
    ...over,
  };
}

// The spec record the version picker lists: one conductor with two versions.
const blobOf = (text) => createHash("sha1").update("blob " + Buffer.byteLength(text) + "\0").update(text).digest("hex");
const version = (revision, text) => ({
  revision, path: "docs/spec.md", blob: blobOf(text), bytes: Buffer.byteLength(text), lines: 1, text, recorded_at_ms: 1_000 * revision,
});
const specHistory = JSON.stringify({
  format: "centurion.spec.v1", run_id: "$ROOT",
  conductors: [{ conductor_run_id: "cond-a", versions: [version(1, "one\n"), version(2, "two\n")], batches: [] }],
}) + "\n";

async function serve(socket, env = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local", EXPLORER_CENTURION: "", EXPLORER_CENTURION_STORE: "", ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (web.exitCode !== null) throw Error("the service exited");
    try {
      await fetch(origin + "/style.css");
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return { origin, close: async () => { web.kill(); await once(web, "exit"); } };
}

async function withService(state, check, { spec = false } = {}) {
  const dir = await mkdtemp("/tmp/explorer-live-");
  const socket = join(dir, "d.sock");
  const daemon = await fakeDaemon(socket, { runs: [record("root", "root"), record("kid", "root")], ...state });
  const fake = spec ? await runner() : undefined;
  if (fake) await fake.mode({ by: { annotate: { stdout: specHistory }, workspace: { exit: 1, stderr: "error: no workspace snapshot recorded for $ROOT\n" } } });
  const web = await serve(socket, fake ? { EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store } : {});
  try {
    await check({ origin: web.origin, daemon, get: async (path) => { const res = await fetch(web.origin + path); return { status: res.status, body: await res.text() }; } });
  } finally {
    await web.close();
    daemon.close();
    await fake?.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const reads = (daemon, op) => daemon.seen.filter((frame) => frame.op === op).map((frame) => frame.args);

test("the live part is shown only when the daemon's welcome lists the workspace reads", { timeout: 30000 }, async () => {
  await withService({}, async ({ get, daemon }) => {
    const { body } = await get("/runs/root/workspace");
    assert.doesNotMatch(body, /Workspace files|workspace-watch\.js/);
    assert.match(body, /not a live view of its files/);
    assert.deepEqual(reads(daemon, "centurion.workspace.tree"), []);
    // Without the operations the file route is not offered, and nothing is asked of the daemon.
    const file = await get("/runs/root/workspace/file?path=a.txt");
    assert.equal(file.status, 404);
    assert.deepEqual(reads(daemon, "centurion.workspace.file"), []);
  });
  await withService({ workspace: workspace() }, async ({ get, daemon }) => {
    const { body } = await get("/runs/kid/workspace");
    assert.match(body, /<h2 id="files-title">Files<\/h2>/);
    assert.match(body, /aria-label="Workspace files"/);
    assert.match(body, /<a href="\/runs\/kid\/workspace\/file\?path=a\.txt">a\.txt<\/a>/);
    assert.match(body, /data-watch="\/runs\/kid\/workspace\/events"/);
    assert.match(body, /<script type="module" src="\/workspace-watch\.js">/);
    // A hostile path is inert text; its link carries it only as a query value.
    assert.doesNotMatch(body, /<img/);
    assert.ok(body.includes("&lt;img src=x onerror=alert(1)&gt;.txt"));
    // The run id reaches the daemon as given: it resolves a child to its root.
    assert.deepEqual(reads(daemon, "centurion.workspace.tree"), [{ run_id: "kid" }]);
    // The page has no form and no button in its live part.
    assert.doesNotMatch(body.slice(body.indexOf("files-title"), body.indexOf("snapshots-title")), /<form|<button/);
  });
});

test("a live file shows its text escaped, a binary file its size and digest only", { timeout: 30000 }, async () => {
  await withService({ workspace: workspace() }, async ({ get, daemon }) => {
    const text = await get("/runs/root/workspace/file?path=a.txt");
    assert.equal(text.status, 200);
    assert.match(text.body, /Live: the file as it is in the worktree now/);
    assert.match(text.body, /<pre class="workspace-file"[^>]*>hello &lt;b&gt;bold&lt;\/b&gt;/);
    const binary = await get("/runs/root/workspace/file?path=image.png");
    assert.match(binary.body, /This file is not text/);
    assert.match(binary.body, /4 bytes/);
    assert.ok(binary.body.includes(sha("c")));
    assert.doesNotMatch(binary.body, /<pre class="workspace-file"/);
    // The path is an argument of the operation, nothing more.
    assert.deepEqual(reads(daemon, "centurion.workspace.file"), [{ run_id: "root", path: "a.txt" }, { run_id: "root", path: "image.png" }]);
  });
});

test("a refused path is a note, and a path that fails Explorer's shape check never reaches the daemon", { timeout: 30000 }, async () => {
  await withService({ workspace: workspace() }, async ({ get, daemon }) => {
    for (const [path, pattern] of [
      ["out", /leads out of the run(?:'|&#x27;)s worktree/],
      ["secret", /a file the workspace does not show/],
      ["dir", /not a regular file/],
      ["big.bin", /larger than 1 MiB \(2000000 bytes\)/],
      ["../x", /This path is refused/],
    ]) {
      const { status, body } = await get("/runs/root/workspace/file?" + new URLSearchParams({ path }));
      assert.equal(status, 400, path);
      assert.match(body, pattern, path);
      assert.match(body, /role="note"/);
      assert.doesNotMatch(body, /Invalid run filter/);
    }
    const missing = await get("/runs/root/workspace/file?path=nothing.txt");
    assert.equal(missing.status, 404);
    assert.match(missing.body, /This file is not in the workspace/);
    const asked = reads(daemon, "centurion.workspace.file").length;
    for (const query of ["", "?path=", "?path=a%00b", "?path=" + "x".repeat(1025), "?path=a.txt&at=nonsense", "?path=a.txt&at=cond-a:0"]) {
      const { status, body } = await get("/runs/root/workspace/file" + query);
      assert.equal(status, 400, query);
      assert.match(body, /role="note"/);
    }
    assert.equal(reads(daemon, "centurion.workspace.file").length, asked, "no refused shape reached the daemon");
    // 1,024 bytes is the bound itself, and passes.
    await get("/runs/root/workspace/file?path=" + "x".repeat(1024));
    assert.equal(reads(daemon, "centurion.workspace.file").length, asked + 1);
  });
});

test("the version picker opens the tree at a spec version, and each file shows its state", { timeout: 30000 }, async () => {
  await withService({ workspace: workspace() }, async ({ get, daemon }) => {
    const live = await get("/runs/root/workspace");
    assert.match(live.body, /aria-label="Spec versions"/);
    assert.match(live.body, /href="\/runs\/root\/workspace\?at=cond-a%3A1#files-title">Revision 1/);
    assert.match(live.body, /href="\/runs\/root\/workspace\?at=cond-a%3A2#files-title">Revision 2/);
    const page = await get("/runs/root/workspace?at=cond-a%3A2");
    assert.match(page.body, /Files at revision 2/);
    assert.match(page.body, /aria-label="Workspace files at this version"/);
    assert.match(page.body, /href="\/runs\/root\/workspace\/file\?path=notes\.txt&amp;at=cond-a%3A2">notes\.txt<\/a>/);
    assert.match(page.body, /Modified/);
    assert.doesNotMatch(page.body, /workspace-watch\.js/);
    // `at` always carries the conductor, so conductor_required cannot occur.
    assert.deepEqual(reads(daemon, "centurion.workspace.tree").at(-1), { run_id: "root", at: { revision: 2, conductor_run_id: "cond-a" } });
    const file = (path) => get("/runs/root/workspace/file?" + new URLSearchParams({ path, at: "cond-a:2" }));
    let read = await file("docs/spec.md");
    assert.match(read.body, /data-state="exact"/);
    assert.match(read.body, /the text of the spec the store recorded/);
    assert.match(read.body, /# Spec as it was/);
    read = await file("README.md");
    assert.match(read.body, /as git holds it at the snapshot(?:'|&#x27;)s commit/);
    read = await file("notes.txt");
    assert.match(read.body, /data-state="diff_only"/);
    assert.match(read.body, /class="diff-add">\+uncommitted line/);
    read = await file("gone.txt");
    assert.match(read.body, /data-state="not_recorded"/);
    assert.match(read.body, /Not recorded:/);
    read = await file("early.txt");
    assert.match(read.body, /data-state="no_snapshot"/);
    assert.match(read.body, /No snapshot:/);
    assert.deepEqual(reads(daemon, "centurion.workspace.file").at(-1), { run_id: "root", path: "early.txt", at: { revision: 2, conductor_run_id: "cond-a" } });
  }, { spec: true });
  // A daemon that refuses `at` gets a note on the version, not an error page.
  const refusing = workspace({ tree: (args) => (args.at ? { error: { code: "invalid", details: { reason: "at" } } } : { result: liveTree([]) }) });
  await withService({ workspace: refusing }, async ({ get }) => {
    const page = await get("/runs/root/workspace?at=cond-a%3A9");
    assert.equal(page.status, 200);
    assert.match(page.body, /could not open the workspace at this spec version \(at\)/);
  });
});

/** Reads server-sent events from a response until `until` says stop; returns the events and the reader. */
async function events(response, until) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const seen = [];
  let buffer = "";
  while (!until(seen)) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const name = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (data !== undefined) seen.push({ name, data: JSON.parse(data) });
    }
  }
  return { seen, reader };
}

const waitFor = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(check());
};

test("the watch is bridged to server-sent events: the tree, then each change, and closing the stream ends the watch", { timeout: 30000 }, async () => {
  await withService({ workspace: workspace() }, async ({ origin, daemon }) => {
    const stop = new AbortController();
    const response = await fetch(origin + "/runs/root/workspace/events", { signal: stop.signal });
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const first = await events(response, (seen) => seen.length >= 1);
    assert.equal(first.seen[0].data.type, "tree");
    assert.deepEqual(first.seen[0].data.files.map((file) => file.path), ["a.txt"]);
    await waitFor(() => daemon.watching() === 1);
    assert.deepEqual(reads(daemon, "centurion.workspace.watch"), [{ run_id: "root" }]);
    daemon.emit({ type: "added", ...entry("new.txt", { tracked: false }), sha256: sha("d") });
    daemon.emit({ type: "removed", path: "a.txt" });
    const more = await (async () => {
      const got = [];
      const reader = first.reader;
      const decoder = new TextDecoder();
      let buffer = "";
      while (got.length < 2) {
        const { value } = await reader.read();
        buffer += decoder.decode(value, { stream: true });
        for (const block of buffer.split("\n\n").slice(0, -1)) got.push(JSON.parse(/^data: (.*)$/m.exec(block)[1]));
        buffer = buffer.slice(buffer.lastIndexOf("\n\n") + 2);
      }
      return got;
    })();
    assert.deepEqual(more.map((event) => [event.type, event.path]), [["added", "new.txt"], ["removed", "a.txt"]]);
    // Closing the HTTP stream closes the daemon connection, and so ends the watch.
    stop.abort();
    await waitFor(() => daemon.watching() === 0);
  });
});

test("a shutdown end is sent on and ends the stream, and a refusal or an event outside the contract stops it", { timeout: 30000 }, async () => {
  await withService({ workspace: workspace() }, async ({ origin, daemon }) => {
    const response = await fetch(origin + "/runs/root/workspace/events");
    const first = await events(response, (seen) => seen.length >= 1);
    await waitFor(() => daemon.watching() === 1);
    daemon.endWatches("shutdown");
    const rest = await events({ body: { getReader: () => first.reader } }, () => false);
    assert.deepEqual(rest.seen.map((event) => event.name), ["shutdown"]);

    const refused = await events(await fetch(origin + "/runs/nope/workspace/events"), () => false);
    assert.deepEqual(refused.seen, [{ name: "unavailable", data: "not_found" }]);

    const second = await fetch(origin + "/runs/root/workspace/events");
    const opened = await events(second, (seen) => seen.length >= 1);
    await waitFor(() => daemon.watching() === 1);
    daemon.emit({ type: "added", path: "x", size: -1, kind: "file", tracked: true });
    const bad = await events({ body: { getReader: () => opened.reader } }, () => false);
    assert.deepEqual(bad.seen, [{ name: "unavailable", data: "refused" }]);
  });
});

test("the live routes take GET only", { timeout: 30000 }, async () => {
  await withService({ workspace: workspace() }, async ({ origin }) => {
    for (const path of ["/runs/root/workspace/file?path=a.txt", "/runs/root/workspace/events", "/runs/root/workspace"])
      for (const method of ["POST", "PUT", "PATCH", "DELETE"])
        assert.equal((await fetch(origin + path, { method, headers: { Origin: origin } })).status, 405, method + " " + path);
  });
});

test("the answers of ADR-0103 are checked, not repaired", () => {
  assert.equal(parseTree(liveTree([entry("a")])).files[0].path, "a");
  assert.equal(parseTree(liveTree([], { state: "no_worktree" })).state, "no_worktree");
  assert.equal(parseTree(versionTree).files.length, 3);
  assert.equal(parseTree({ ...versionTree, snapshot: null, base_tree: "none" }).snapshot, null);
  for (const [value, pattern] of [
    [null, /not an object/],
    [{ ...liveTree([]), root_run_id: "--x" }, /root/],
    [{ ...liveTree([]), extra: 1 }, /wrong members/],
    [liveTree([], { state: "gone" }), /state/],
    [liveTree(Array.from({ length: 10_001 }, (_, i) => entry("f" + i))), /more than 10000/],
    [liveTree([entry("p".repeat(1025))]), /path/],
    [liveTree([entry("a", { kind: "socket" })]), /kind/],
    [liveTree([entry("a", { size: -1 })]), /size/],
    [liveTree([entry("a", { tracked: "yes" })]), /tracked/],
    [liveTree([entry("a", { path_truncated: false })]), /path_truncated/],
    [liveTree([{ ...entry("a"), extra: 1 }]), /wrong members/],
    [{ ...versionTree, base_tree: "disk" }, /base/],
    [{ ...versionTree, at: { ...at, revision: 0 } }, /revision/],
    [{ ...versionTree, snapshot: { ...versionTree.snapshot, head: "HEAD" } }, /head/],
    [{ ...versionTree, files: [{ path: "a", size: 1, kind: "file", change: "Z" }] }, /change/],
  ])
    assert.throws(() => parseTree(value), pattern);
  // Files.
  assert.equal(parseFile({ path: "a", state: "live", ...contents("x") }, false).text, "x");
  assert.equal(parseFile({ path: "a", state: "not_recorded", at }, true).state, "not_recorded");
  for (const [value, isAt, pattern] of [
    [{ path: "a", state: "exact", source: "git", at, ...contents("x") }, false, /not live/],
    [{ path: "a", state: "live", ...contents("x"), text: "longer" }, false, /not its bytes/],
    [{ path: "a", state: "live", ...contents("x"), bytes: 2 * 1024 * 1024 }, false, /size/],
    [{ path: "a", state: "live", bytes: 1, sha256: sha("c"), encoding: "binary", text: "x" }, false, /wrong members|encoding/],
    [{ path: "a", state: "exact", source: "disk", at, ...contents("x") }, true, /source/],
    [{ path: "a", state: "diff_only", at, diff: "d".repeat(32769) }, true, /diff/],
    [{ path: "a", state: "diff_only", at, diff: "d", text: "x" }, true, /wrong members/],
    [{ path: "a", state: "guessed", at }, true, /state/],
  ])
    assert.throws(() => parseFile(value, isAt), pattern);
  // Watch events.
  assert.equal(parseWatchEvent({ type: "removed", path: "a" }).type, "removed");
  assert.equal(parseWatchEvent({ type: "changed", ...entry("a", { kind: "missing" }) }).kind, "missing");
  for (const value of [{ type: "renamed", path: "a" }, { type: "added", ...entry("a"), sha256: "x" }, { type: "removed", path: "a", size: 1 }, { type: "tree", state: "live", files: [] }])
    assert.throws(() => parseWatchEvent(value));
  // Query shapes.
  assert.deepEqual(parseAt("run:with:colons:3"), { conductor: "run:with:colons", revision: 3 });
  for (const value of ["", "x", ":3", "c:0", "c:-1", "c:1.5", "--help:1"]) assert.equal(parseAt(value), undefined, value);
  assert.ok(pathShape("a/b.txt") && pathShape("x".repeat(1024)));
  for (const value of [null, "", "a\0b", "x".repeat(1025), "é".repeat(513)]) assert.equal(pathShape(value), false);
});

test("the live workspace reads no disk, runs no program and reads nothing of the engine for it", () => {
  const source = (name) => readFileSync(new URL("../src/" + name, import.meta.url), "utf8");
  const live = source("workspace-live.ts");
  assert.doesNotMatch(live, /node:fs|node:child_process|readFile\(|spawn|execFile|run\.effects|run\.list|run\.get/);
  const imports = [...live.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(imports.sort(), ["./centurion-cli.js", "./engine.js", "./hosted.js", "node:events", "node:http"]);
  const server = source("server.ts");
  const routes = server.slice(server.indexOf("const liveFile = "), server.indexOf("const workspace = "));
  assert.ok(routes.length > 100);
  assert.doesNotMatch(routes, /run\.effects|run\.get|readFileSync|realpath|spawn/);
  assert.doesNotMatch(source("workspace-watch.ts"), /innerHTML|insertAdjacentHTML|outerHTML/);
});
