import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { groupByWriter, parseSnapshots, readSnapshots } from "../dist/workspace-data.js";
import { forgetCli } from "../dist/centurion-cli.js";
import { forgetSpec, parseHistory, readSpec, ttlMs } from "../dist/spec-data.js";
import { select, workspacePage } from "../dist/workspace.js";
import { runner } from "./fake-centurion.mjs";

// Workspace snapshots and the spec record come from Centurion's store through the program, never from the effect log
// (Centurion ADR-0095 section 3 and ADR-0092 section 9).
const sha = (c) => c.repeat(40);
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
// One row of centurion.workspace.v1, as `workspace history --json` prints it.
const snap = (n, over = {}, writer = "root") => ({
  writer_run_id: writer,
  key: "phase-0.changes-" + n,
  label: "after build " + n,
  ...changes,
  sha256: String(n).repeat(64).slice(0, 64),
  recorded_at_ms: 1_000 * n,
  ...over,
});
const workspace = (snapshots, root = "root") => ({ format: "centurion.workspace.v1", root_run_id: root, snapshots });
const parsed = (snapshots) => parseSnapshots(JSON.stringify(workspace(snapshots)), "root");
const view = (entries, over = {}) => ({ run: "root", root: "root", snapshots: { state: "ok", value: entries }, ...over });
const page = (entries, over, chosen = select(entries, null, null)) => workspacePage(view(entries, over), chosen);
const html = (over, rest) => page(parsed([snap(1, over)]), rest);
const bad = (value, pattern) => assert.throws(() => parseSnapshots(JSON.stringify(value), "root"), pattern);

test("a recorded snapshot shows its commits, files and diff", () => {
  const out = html();
  assert.match(out, /Base commit/);
  assert.ok(out.includes(sha("a")) && out.includes(sha("b")));
  assert.match(out, /Modified/);
  assert.match(out, /Untracked/);
  assert.match(out, /<td class="mono">NEW\.txt<\/td>/);
  assert.match(out, /class="diff-add">\+added line/);
  assert.match(out, /after build 1/);
  assert.match(out, /phase-0\.changes-1/);
  assert.doesNotMatch(out, /cut at a size limit/);
});

test("a truncated snapshot says so, and a cut path is marked", () => {
  const out = html({
    truncated: true,
    files: [{ path: "long/" + "x".repeat(40), status: "A", added: 3, removed: 0, path_truncated: true }],
  });
  assert.match(out, /cut at a size limit/);
  assert.match(out, /\(path cut\)/);
});

test("an unchanged tree shows an empty file list, not an error", () => {
  const out = html({ files: [], diff: "" });
  assert.match(out, /No files differ from the base commit/);
  assert.match(out, /The diff is empty/);
});

test("no state of a failed, withheld or unfinished call is shown: the store holds only snapshots", () => {
  const out = html();
  assert.doesNotMatch(out, /git_failed|no_worktree|withheld|has not finished|Metadata only/);
  const source = readFileSync(new URL("../src/workspace.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(source, /withheld|unfinished|malformed|git_failed/);
});

test("the snapshot contract is enforced, not repaired", () => {
  assert.equal(parsed([snap(1)])[0].snapshot.head, sha("b"));
  const file = changes.files[0];
  bad(null, /wrong members/);
  bad([], /wrong members/);
  bad({ ...workspace([]), extra: 1 }, /wrong members/);
  bad({ ...workspace([]), format: "centurion.workspace.v2" }, /format/);
  bad(workspace([], "other"), /another run/);
  bad({ ...workspace([]), snapshots: {} }, /snapshots/);
  bad(workspace(Array.from({ length: 257 }, (_, i) => snap(i + 1, { key: "k" + i }))), /more than 256/);
  bad(workspace([snap(1), snap(1)]), /listed twice/);
  bad(workspace([{ ...snap(1), extra: 1 }]), /wrong members/);
  bad(workspace([{ ...snap(1), sha256: undefined }]), /wrong members/);
  for (const [over, pattern] of [
    [{ writer_run_id: "--help" }, /writer run id/],
    [{ key: "a b" }, /key/],
    [{ key: "k".repeat(65) }, /key/],
    [{ label: "x".repeat(129) }, /label/],
    [{ label: "a\nb" }, /label/],
    [{ base_commit: "ABC" }, /base commit/],
    [{ head: "b".repeat(64) }, /head/],
    [{ files: "x" }, /files/],
    [{ files: Array.from({ length: 257 }, () => file) }, /more than 256 files/],
    [{ files: [{ ...file, status: "Z" }] }, /status/],
    [{ files: [{ ...file, added: -1 }] }, /counts/],
    [{ files: [{ ...file, path: "p".repeat(2000) }] }, /path/],
    [{ files: [{ ...file, path_truncated: false }] }, /path_truncated/],
    [{ files: [{ ...file, extra: 1 }] }, /file has the wrong members/],
    [{ diff: "d".repeat(32769) }, /diff/],
    [{ truncated: "no" }, /truncated/],
    [{ sha256: "abc" }, /digest/],
    [{ recorded_at_ms: -1 }, /time/],
  ])
    bad(workspace([snap(1, over)]), pattern);
  // The bounds themselves are allowed.
  parsed([snap(1, { label: "", diff: "d".repeat(32768), files: Array.from({ length: 256 }, () => file) })]);
  assert.throws(() => parseSnapshots("not json", "root"), /not JSON/);
});

test("HTML and shell metacharacters in paths, labels and diffs stay inert text", () => {
  const evil = "<img src=x onerror=alert(1)>$(touch /tmp/pwn);`id`'\"&";
  const out = html({ files: [{ path: evil, status: "M", added: 1, removed: 1 }], diff: "+" + evil + "\n-" + evil + "\n", label: evil });
  assert.doesNotMatch(out, /<img/);
  assert.deepEqual(out.match(/<script[^>]*>/gi), ['<script type="module" src="/workspace-shell.js">']);
  assert.ok(out.includes("&lt;img src=x onerror=alert(1)&gt;$(touch /tmp/pwn);`id`"));
  assert.doesNotMatch(out, /href="[^"]*javascript:/);
});

test("with no snapshot the page says how one is recorded, and a store not configured or unreadable is named", () => {
  const empty = page([]);
  assert.match(empty, /No snapshot recorded yet/);
  assert.match(empty, /wf\.changes/);
  assert.match(empty, /Specs and the plan appear here as changed files/);
  const none = workspacePage({ run: "root", root: "root", snapshots: { state: "unconfigured" } }, undefined);
  assert.match(none, /Snapshots come from Centurion(?:'|&#x27;)s store and are not configured/);
  assert.match(none, /EXPLORER_CENTURION_STORE/);
  assert.doesNotMatch(none, /No snapshot recorded yet/);
  const failed = workspacePage({ run: "root", root: "root", snapshots: { state: "error", message: "Centurion exited with code 2: <b>skew</b>." } }, undefined);
  assert.match(failed, /could not be read from Centurion(?:'|&#x27;)s store/);
  assert.match(failed, /&lt;b&gt;skew&lt;\/b&gt;/);
  assert.doesNotMatch(failed, /No snapshot recorded yet/);
  // An old daemon is no longer a state: the page never asks the engine for the effect log.
  assert.doesNotMatch(page([]), /effect log/);
});

test("the latest snapshot shows first, and the earlier ones are grouped by the run that took them", () => {
  const entries = parsed([snap(1), snap(2, {}, "child"), snap(3, { files: [changes.files[0]] }), snap(4, {}, "child")]);
  assert.deepEqual(entries.map((e) => e.key), ["phase-0.changes-1", "phase-0.changes-2", "phase-0.changes-3", "phase-0.changes-4"]);
  const out = workspacePage(view(entries), select(entries, null, null));
  assert.match(out, /<h2 id="snapshot-title">after build 4<\/h2>/);
  assert.match(out, /Other snapshots/);
  assert.match(out, /href="\/runs\/root\/workspace\?run=root&amp;key=phase-0\.changes-1">after build 1/);
  assert.match(out, /data-writer="child"/);
  assert.match(out, /data-writer="root"/);
  assert.match(out, /Child run <a href="\/runs\/child"/);
  assert.match(out, /· 1 file</);
  // Newest first within a writer, and the writer of the newest other snapshot first.
  assert.ok(out.indexOf('data-writer="root"') < out.indexOf('data-writer="child"'));
  assert.ok(out.indexOf("after build 3") < out.indexOf("after build 1"));
  const chosen = select(entries, "child", "phase-0.changes-2");
  assert.equal(chosen, entries[1]);
  assert.match(workspacePage(view(entries), chosen), /\(child run\)/);
  assert.equal(select(entries, "child", "nope"), entries[3], "an unknown selection falls back to the latest");
  assert.equal(select(entries, "evil", "phase-0.changes-2"), entries[3]);
  assert.deepEqual(groupByWriter(entries).map((g) => [g.run, g.entries.length]), [["root", 2], ["child", 2]]);
});

test("the run page links to the workspace", async () => {
  const { detail } = await import("../dist/pages.js");
  const out = detail({ run: { id: "r 1", root_run_id: "r 1", status: "completed" }, activities: [], interactions: [] });
  assert.match(out, /href="\/runs\/r%201\/workspace"/);
});

const snapshotsOf = (...rest) => JSON.stringify(workspace(rest)).replace('"root_run_id":"root"', '"root_run_id":"$ROOT"') + "\n";
const noneRecorded = (root = "root") => "error: no workspace snapshot recorded for " + root + "\n";

test("the reader runs workspace history with the store set and branches on the exit code", async () => {
  const fake = await runner();
  const config = { program: fake.program, store: fake.store, database: join(fake.dir, "runs.db") };
  try {
    forgetCli();
    await fake.mode({ stdout: snapshotsOf(snap(2), snap(1)) });
    const ok = await readSnapshots(config, "root");
    assert.equal(ok.state, "ok");
    assert.deepEqual(ok.value.map((e) => e.key), ["phase-0.changes-1", "phase-0.changes-2"], "oldest first");
    assert.deepEqual(await fake.calls(), [
      { args: ["workspace", "history", "root", "--json"], store: fake.store, database: join(fake.dir, "runs.db") },
    ]);

    // Exit 1 with the program's "none recorded" line is an empty list, from a warning line too.
    forgetCli();
    await fake.mode({ exit: 1, stderr: "warning: the store belongs to another database\n" + noneRecorded() });
    assert.deepEqual(await readSnapshots(config, "root"), { state: "ok", value: [] });

    // Any other exit 1 is a failure to read, shown with its reason; so is a line about another run.
    forgetCli();
    await fake.mode({ exit: 1, stderr: "error: the store cannot be opened: permission denied" });
    const unreadable = await readSnapshots(config, "root");
    assert.equal(unreadable.state, "error");
    assert.match(unreadable.message, /exited with code 1: error: the store cannot be opened/);
    forgetCli();
    await fake.mode({ exit: 1, stderr: noneRecorded("other") });
    assert.equal((await readSnapshots(config, "root")).state, "error");
    forgetCli();
    await fake.mode({ exit: 1, stderr: "error: no store configured: the database is in memory and CENTURION_STORE is not set\n" });
    assert.match((await readSnapshots(config, "root")).message, /no store configured/);

    // Exit 2 (a newer store, a bad option) is an error even with the "none" line, and valid-looking output is never parsed.
    forgetCli();
    await fake.mode({ exit: 2, stdout: snapshotsOf(snap(1)), stderr: noneRecorded() });
    const skew = await readSnapshots(config, "root");
    assert.equal(skew.state, "error");
    assert.equal(skew.value, undefined);
    assert.match(skew.message, /exited with code 2/);

    // Output outside the contract is an error, not repaired.
    forgetCli();
    await fake.mode({ stdout: "not json\n" });
    assert.match((await readSnapshots(config, "root")).message, /not centurion\.workspace\.v1: the output is not JSON/);
    forgetCli();
    await fake.mode({ stdout: snapshotsOf(snap(1, { head: "x" })) });
    assert.match((await readSnapshots(config, "root")).message, /head is not a commit id/);
    forgetCli();
    await fake.mode({ stdout: JSON.stringify(workspace([snap(1)], "other")) + "\n" });
    assert.match((await readSnapshots(config, "root")).message, /about another run/);

    // Not configured: nothing is run. An identifier that is not a run's is refused before any call.
    forgetCli();
    const before = (await fake.calls()).length;
    assert.deepEqual(await readSnapshots(undefined, "root"), { state: "unconfigured" });
    for (const id of ["--help", "-x", "", "a b", "../x", "x".repeat(129)]) assert.equal((await readSnapshots(config, id)).state, "error", JSON.stringify(id));
    assert.equal((await fake.calls()).length, before);

    // A program that cannot start is an error.
    forgetCli();
    const missing = await readSnapshots({ program: join(fake.dir, "nope"), store: fake.store }, "root");
    assert.match(missing.message, /could not be started \(ENOENT\)/);
  } finally {
    forgetCli();
    await fake.close();
  }
});

test("a snapshot read is cached for a short time and one call per root is in flight", async () => {
  const fake = await runner();
  const config = { program: fake.program, store: fake.store };
  try {
    forgetCli();
    await fake.mode({ stdout: snapshotsOf(snap(1)), delay: 100 });
    const now = 1_000_000;
    const reads = await Promise.all([1, 2, 3, 4, 5].map(() => readSnapshots(config, "root", () => now)));
    assert.ok(reads.every((r) => r.state === "ok"));
    assert.equal((await fake.calls()).length, 1);
    await readSnapshots(config, "root", () => now + ttlMs - 1);
    assert.equal((await fake.calls()).length, 1);
    await readSnapshots(config, "root", () => now + ttlMs + 1);
    assert.equal((await fake.calls()).length, 2);
  } finally {
    forgetCli();
    await fake.close();
  }
});

// A protocol-1 peer with run.get, run.list and run.effects that records every operation it is asked. The workspace route is
// to ask run.get and nothing else.
async function peer(path, runs, effects, { effectsOp = true, ops = [] } = {}) {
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
        ops.push(frame.op);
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

// Spec versions and comment batches (Centurion ADR-0092 section 9): Explorer reads Centurion's store through
// `centurion annotate history <root> --json`, the contract centurion.spec.v1, and nothing of the effect log.
const blobOf = (text, hash = "sha1") => {
  const bytes = Buffer.from(text);
  return createHash(hash).update("blob " + bytes.length + "\0").update(bytes).digest("hex");
};
const lineCount = (text) => text.split("\n").length - (text.endsWith("\n") || text === "" ? 1 : 0);
const first = "# Spec\n\nThe tool does one thing.\nIt is fast.\n";
const second = "# Spec\n\nThe tool does one thing well.\nIt is fast.\n";
const id1 = "ab".repeat(32);
const id2 = "cd".repeat(32);
const history = (conductors, root = "root") => ({ format: "centurion.spec.v1", run_id: root, conductors });
const version = (revision, text, over = {}) => ({
  revision,
  path: "docs/spec.md",
  blob: blobOf(text),
  bytes: Buffer.byteLength(text),
  lines: lineCount(text),
  text,
  recorded_at_ms: 1_000 * revision,
  ...over,
});
const comment = (over = {}) => ({
  id: "c1",
  kind: "replace",
  lines: { start: 3, end: 3 },
  quote: "The tool does one thing.",
  text: "Say how well.",
  replacement: "The tool does one thing well.",
  ...over,
});
const answer = (verdict, text, revision = 2) => ({ verdict, text, revision });
const batch = (comments, over = {}) => ({
  batch_id: id1,
  gate_run_id: "conductor-1",
  gate_key: "phase-0.gate-0",
  spec_path: "docs/spec.md",
  blob: blobOf(first),
  actor_kind: "person",
  by_claimed: "alice",
  sent_at_ms: 1_500,
  comments,
  ...over,
});
const conductor = (versions, batches = [], id = "cond-a") => ({ conductor_run_id: id, versions, batches });
// One conductor: version 1, a batch of two comments on it, and version 2 that answered them.
const round = (over = {}) =>
  history([
    conductor(
      [version(1, first), version(2, second, { batch_id: id1 })],
      [
        batch([
          comment({ answer: answer("applied", "Reworded.") }),
          comment({ id: "c2", kind: "remark", lines: { start: 4, end: 4 }, quote: "It is fast.", text: "Why?", replacement: undefined, answer: answer("answered", "Measured.") }),
        ]),
      ],
    ),
  ]);
const read = (value) => ({ state: "ok", history: parseHistory(JSON.stringify(value), value.run_id) });
const specPage = (value, over) => workspacePage(view([], { spec: read(value), ...over }), undefined);
const refused = (value, pattern, root = "root") => assert.throws(() => parseHistory(JSON.stringify(value), root), pattern);

test("a stored spec shows its numbered lines, each answered comment on its line and the commands", () => {
  // The comments pin to revision 1, so against revision 2 they are stale: they are listed with their batch, not inline.
  const out = specPage(round());
  assert.match(out, /Revision 2 of 2 recorded/);
  assert.match(out, /centurion annotate show root/);
  assert.match(out, /centurion annotate send root/);
  assert.match(out, /Conductor <a href="\/runs\/cond-a"/);
  const numbered = [...out.matchAll(/<tr id="spec-line-(\d+)"><td class="spec-number">\d+<\/td><td class="mono spec-line">([^<]*)<\/td>/g)];
  assert.deepEqual(numbered.map((m) => [m[1], m[2]]), [["1", "# Spec"], ["2", ""], ["3", "The tool does one thing well."], ["4", "It is fast."]]);
  assert.match(out, /<strong>Applied<\/strong> in revision 2\. Reworded\./);
  assert.match(out, /<strong>Answered<\/strong> in revision 2\. Measured\./);
  assert.match(out, /2 comments from <span class="mono">alice<\/span> \(person, as claimed/);
  assert.match(out, /Stale pin: this comment was made on revision 1/);
  assert.doesNotMatch(out, /<form|<input|<textarea/);
  assert.deepEqual(out.match(/<button[^>]*>/gi), ['<button class="tool" aria-controls="nav" aria-label="Toggle navigation">']);
});

test("comments on the version shown sit on their lines, with no stale flag", () => {
  const out = specPage(history([conductor([version(1, first)], [batch([comment()])])]));
  assert.match(out, /Revision 1 of 1 recorded/);
  assert.match(out, /Not answered yet\./);
  assert.match(out, /The revision loop has not answered it\./);
  assert.doesNotMatch(out, /Stale pin/);
  // The comment's row follows its last line.
  const at = out.indexOf('id="spec-line-3"');
  assert.ok(at > 0 && out.indexOf('data-comment="c1"') > at && out.indexOf('data-comment="c1"') < out.indexOf('id="spec-line-4"'));
});

test("the store's conductors are shown apart, each with its own latest version", () => {
  const out = specPage(
    history([
      conductor([version(1, first)], [], "cond-a"),
      conductor([version(1, first), version(2, second, { batch_id: id2 })], [batch([comment({ answer: answer("declined", "No.") })], { batch_id: id2 })], "cond-b"),
    ]),
  );
  assert.match(out, /data-conductor="cond-a"/);
  assert.match(out, /data-conductor="cond-b"/);
  assert.match(out, /Revision 1 of 1 recorded/);
  assert.match(out, /Revision 2 of 2 recorded/);
});

test("a quote that is not the pinned text, and a pin to a version the store lacks, are flagged", () => {
  const wrong = specPage(history([conductor([version(1, first)], [batch([comment({ quote: "Something else." })])])]));
  assert.match(wrong, /The quote is not the text of those lines/);
  const lost = specPage(history([conductor([version(1, second)], [batch([comment()], { blob: blobOf(first) })])]));
  assert.match(lost, /pinned to a version of the spec that the store does not hold/);
  // Lines past the pinned version are not a quote that holds or fails: they are unchecked.
  const past = specPage(history([conductor([version(1, first)], [batch([comment({ lines: { start: 9, end: 9 } })])])]));
  assert.doesNotMatch(past, /The quote is not the text/);
});

test("batches without a version are shown, and no version is not invented", () => {
  const out = specPage(history([conductor([], [batch([comment()])])]));
  assert.match(out, /holds comments for this conductor but no version/);
  assert.match(out, /Not answered yet\./);
});

test("the contract is enforced, not repaired", () => {
  const good = round();
  parseHistory(JSON.stringify(good), "root");
  const change = (edit) => {
    const copy = structuredClone(good);
    edit(copy);
    return copy;
  };
  refused(change((h) => (h.format = "centurion.spec.v2")), /format/);
  refused(change((h) => (h.extra = 1)), /wrong members/);
  refused(history([], "other"), /another run/);
  refused(change((h) => (h.conductors[0].versions[0].extra = 1)), /version has the wrong members/);
  refused(change((h) => (h.conductors[0].versions[0].bytes = 3)), /size does not describe/);
  refused(change((h) => (h.conductors[0].versions[0].lines = 9)), /size does not describe/);
  refused(change((h) => (h.conductors[0].versions[0].blob = "no")), /blob/);
  refused(change((h) => (h.conductors[0].versions[0].path = "../x")), /path/);
  refused(change((h) => (h.conductors[0].versions[0].revision = 0)), /revision/);
  refused(change((h) => (h.conductors[0].versions[1].revision = 1)), /not in order/);
  // A conductor records at most 9 versions (version 1 and `max_revisions` 8).
  refused(change((h) => (h.conductors[0].versions[1].revision = 10)), /revision/);
  refused(change((h) => h.conductors[0].versions.push(...[3, 4, 5, 6, 7, 8, 9, 10].map((n) => version(n, second)))), /revision|too many/);
  // A version that answers a batch carries exactly one answer for each of its comments, and a batch is answered once.
  refused(change((h) => delete h.conductors[0].batches[0].comments[1].answer), /exactly one answer/);
  refused(change((h) => h.conductors[0].versions.push(version(3, second, { batch_id: id1 }))), /two versions answer one batch/);
  refused(history([conductor([version(1, first), version(2, second, { batch_id: id2 })])]), /batch that is not listed/);
  refused(change((h) => (h.conductors[0].batches[0].actor_kind = "robot")), /actor kind/);
  refused(change((h) => (h.conductors[0].batches[0].batch_id = "xy")), /SHA-256/);
  // A batch binds to its gate row by two columns, gate_run_id and gate_key; any other member is refused.
  refused(change((h) => (h.conductors[0].batches[0].gate = "spec")), /wrong members/);
  refused(change((h) => delete h.conductors[0].batches[0].gate_key), /wrong members/);
  refused(change((h) => (h.conductors[0].batches[0].gate_run_id = "r".repeat(129))), /gate run/);
  refused(change((h) => (h.conductors[0].batches[0].gate_key = "k".repeat(65))), /gate key/);
  parseHistory(JSON.stringify(change((h) => { h.conductors[0].batches[0].gate_run_id = "r".repeat(128); h.conductors[0].batches[0].gate_key = "k".repeat(64); })), "root");
  refused(change((h) => (h.conductors[0].batches[0].comments[0].kind = "rewrite")), /kind/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].lines = { start: 4, end: 3 })), /lines/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].replacement = undefined)), /replacement/);
  refused(change((h) => (h.conductors[0].batches[0].comments[1].replacement = "x")), /replacement/);
  refused(change((h) => (h.conductors[0].batches[0].comments[1].id = "c1")), /comment id/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].answer.verdict = "maybe")), /verdict/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].answer.text = "")), /answer's text/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].answer.revision = 1)), /does not answer its batch/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].answer.revision = 7)), /does not answer its batch/);
  refused(change((h) => (h.conductors[0].batches[0].comments[0].text = "a\u0000b")), /text/);
  refused(change((h) => (h.conductors[1] = structuredClone(h.conductors[0]))), /listed twice/);
  assert.throws(() => parseHistory("not json", "root"), /not JSON/);
  assert.throws(() => parseHistory("[]", "root"), /wrong members/);
});

test("nine versions of a conductor are the most, and a root has a bound on versions in all", () => {
  const ids = (n) => Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(64, "0"));
  const answered = (batch_id, revision) => batch([comment({ answer: answer("applied", "ok", revision) })], { batch_id });
  const chain = (n, name) => {
    const list = ids(n - 1);
    const versions = [version(1, first), ...list.map((batch_id, i) => version(i + 2, second, { batch_id }))];
    return conductor(versions, list.map((batch_id, i) => answered(batch_id, i + 2)), name);
  };
  parseHistory(JSON.stringify(history([chain(9, "a")])), "root");
  refused(history([chain(10, "a")]), /revision|too many versions/);
});

test("the bounds of ADR-0092 are enforced", () => {
  const many = (n, over = {}) => Array.from({ length: n }, (_, i) => comment({ id: "c" + i, ...over }));
  parseHistory(JSON.stringify(history([conductor([version(1, first)], [batch(many(64))])])), "root");
  refused(history([conductor([version(1, first)], [batch(many(65))])]), /comment/);
  refused(history([conductor([version(1, first)], [batch([])])]), /comment/);
  const limit = "x".repeat(65536);
  parseHistory(JSON.stringify(history([conductor([version(1, limit)])])), "root");
  refused(history([conductor([version(1, limit + "x")])]), /text/);
  refused(history([conductor([version(1, first)], [batch([comment({ quote: "q".repeat(2049) })])])]), /quote/);
  refused(history([conductor([version(1, first)], [batch([comment({ text: "t".repeat(2049) })])])]), /text/);
  refused(history([conductor([version(1, first)], [batch([comment({ replacement: "r".repeat(4097) })])])]), /replacement/);
  // Sixty-five batches of a root, however they are spread over conductors.
  const ids = Array.from({ length: 65 }, (_, i) => i.toString(16).padStart(64, "0"));
  const batches = (list) => list.map((batch_id, i) => batch([comment()], { batch_id, sent_at_ms: i }));
  refused(history([conductor([version(1, first)], batches(ids))]), /too many batches/);
  refused(history([conductor([version(1, first)], batches(ids.slice(0, 33)), "a"), conductor([version(1, first)], batches(ids.slice(33)), "b")]), /more than 64 batches/);
  parseHistory(JSON.stringify(history([conductor([version(1, first)], batches(ids.slice(0, 64)))])), "root");
});

test("hostile markup in the spec, comments and answers stays inert text", () => {
  const evil = "<img src=x onerror=alert(1)>$(touch /tmp/pwn);`id`'\"&";
  const marked = "# " + evil + "\n" + "[answers approve reject revise]\n";
  const out = specPage(
    history([
      conductor(
        [version(1, marked), version(2, marked, { batch_id: id1 })],
        [
          batch([comment({ quote: "# " + evil, lines: { start: 1, end: 1 }, text: evil, replacement: evil, requirement_id: "R1", answer: answer("declined", evil) })], {
            by_claimed: evil,
            blob: blobOf(marked),
          }),
        ],
      ),
    ]),
  );
  assert.doesNotMatch(out, /<img/);
  assert.deepEqual(out.match(/<script[^>]*>/gi), ['<script type="module" src="/workspace-shell.js">']);
  assert.ok(out.includes("&lt;img src=x onerror=alert(1)&gt;$(touch /tmp/pwn);`id`"));
  assert.ok(out.includes('class="mono spec-line">[answers approve reject revise]</td>'), "a marker in the spec is a line of text");
  assert.doesNotMatch(out.replace(/<button class="tool" aria-controls="nav" aria-label="Toggle navigation">/, ""), /<form|<button/i);
});

test("an unconfigured store, a failed read and an empty record each have their say", () => {
  assert.doesNotMatch(page(parsed([snap(1)])), /spec-title/);
  assert.match(workspacePage(view([], { spec: { state: "unconfigured" } }), undefined), /EXPLORER_CENTURION_STORE/);
  const failed = workspacePage(view([], { spec: { state: "error", message: "Centurion exited with code 2: <b>skew</b>." } }), undefined);
  assert.match(failed, /could not be read from Centurion.{1,6}s store/);
  assert.match(failed, /&lt;b&gt;skew&lt;\/b&gt;/);
  // ADR-0092 section 9: exit 0 with empty lists is an empty section, not a missing one.
  const none = specPage(history([]));
  assert.match(none, /id="spec-title"/);
  assert.match(none, /holds no spec data for run <span class="mono">root<\/span>/);
  assert.doesNotMatch(none, /annotate-commands/);
  // The record is in Centurion's store, so the page needs nothing of the daemon's effect log.
  assert.match(workspacePage(view([], { spec: read(round()) }), undefined), /Revision 2 of 2 recorded/);
});

test("a spec line count matches the store's, including a last line with no line feed", () => {
  const out = specPage(history([conductor([version(1, "one\ntwo")])]));
  assert.match(out, /2 lines/);
  assert.match(out, /id="spec-line-2"/);
  assert.doesNotMatch(out, /id="spec-line-3"/);
  assert.match(specPage(history([conductor([version(1, "")])])), /0 lines/);
});

const outputOf = (value) => JSON.stringify(value).replace('"run_id":"root"', '"run_id":"$ROOT"') + "\n";

test("the reader runs annotate history with the store set, and branches on the exit code", async () => {
  const fake = await runner();
  const config = { program: fake.program, store: fake.store };
  try {
    forgetSpec();
    await fake.mode({ stdout: outputOf(round()) });
    const ok = await readSpec(config, "root");
    assert.equal(ok.state, "ok");
    assert.equal(ok.history.conductors[0].versions.length, 2);
    assert.deepEqual(await fake.calls(), [{ args: ["annotate", "history", "root", "--json"], store: fake.store }]);

    // Exit 0 with empty lists is a record with nothing in it.
    forgetSpec();
    await fake.mode({ stdout: outputOf(history([])) });
    assert.deepEqual((await readSpec(config, "root")).history.conductors, []);

    // Exit 1 is a failure to read the store, shown with its reason; it is not "not configured".
    forgetSpec();
    await fake.mode({ exit: 1, stderr: "error: the store cannot be opened: permission denied" });
    const unreadable = await readSpec(config, "root");
    assert.equal(unreadable.state, "error");
    assert.match(unreadable.message, /exited with code 1: error: the store cannot be opened/);

    // Any other exit is an error, and valid-looking output beside it is never parsed.
    forgetSpec();
    await fake.mode({ exit: 2, stdout: outputOf(round()), stderr: "version_skew: the store is newer\nmore" });
    const failed = await readSpec(config, "root");
    assert.equal(failed.state, "error");
    assert.match(failed.message, /exited with code 2: version_skew: the store is newer/);
    assert.equal(failed.history, undefined);

    // Output outside the contract is an error, not a repaired record.
    forgetSpec();
    await fake.mode({ stdout: "not json\n" });
    assert.match((await readSpec(config, "root")).message, /not centurion\.spec\.v1: the output is not JSON/);
    forgetSpec();
    await fake.mode({ stdout: outputOf(history([conductor([version(1, first, { bytes: 1 })])])) });
    assert.match((await readSpec(config, "root")).message, /size does not describe/);

    // A program that cannot start is an error.
    forgetSpec();
    const missing = await readSpec({ program: join(fake.dir, "nope"), store: fake.store }, "root");
    assert.equal(missing.state, "error");
    assert.match(missing.message, /could not be started \(ENOENT\)/);
  } finally {
    forgetSpec();
    await fake.close();
  }
});

test("a read is cached for a short time and one call per root is in flight", async () => {
  const fake = await runner();
  const config = { program: fake.program, store: fake.store };
  try {
    forgetSpec();
    await fake.mode({ stdout: outputOf(round()), delay: 100 });
    let now = 1_000_000;
    // Five concurrent reads of one root are one call; another root is another call.
    const reads = await Promise.all([1, 2, 3, 4, 5].map(() => readSpec(config, "root", () => now)));
    assert.ok(reads.every((r) => r.state === "ok"));
    assert.equal((await fake.calls()).length, 1);
    await fake.mode({ stdout: outputOf(history([], "other")).replace("$ROOT", "other") });
    await readSpec(config, "other", () => now);
    assert.equal((await fake.calls()).length, 2);
    // Inside the TTL the answer is reused; past it the program is asked again.
    await readSpec(config, "root", () => now + ttlMs - 1);
    assert.equal((await fake.calls()).length, 2);
    await fake.mode({ stdout: outputOf(round()) });
    await readSpec(config, "root", () => now + ttlMs + 1);
    assert.equal((await fake.calls()).length, 3);
    // A failure is reused too, so a failing program is not spawned for every request.
    forgetSpec();
    await fake.mode({ exit: 2 });
    await readSpec(config, "root", () => now);
    await readSpec(config, "root", () => now);
    assert.equal((await fake.calls()).length, 4);
  } finally {
    forgetSpec();
    await fake.close();
  }
});

test("nothing is run without a configuration or for an identifier that is not a run's", async () => {
  const fake = await runner();
  try {
    forgetSpec();
    await fake.mode({ stdout: outputOf(round()) });
    assert.deepEqual(await readSpec(undefined, "root"), { state: "unconfigured" });
    for (const bad of ["--help", "-x", "", "a b", "a;b", "../x", "x".repeat(129)]) {
      const result = await readSpec({ program: fake.program, store: fake.store }, bad);
      assert.equal(result.state, "error", JSON.stringify(bad));
    }
    assert.deepEqual(await fake.calls(), []);
  } finally {
    forgetSpec();
    await fake.close();
  }
});

// The service, with a stand-in program for the reader: which run id reaches it, and from where.
async function serve(daemonSocket, env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: daemonSocket, EXPLORER_SCOPE: "local", ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (web.exitCode !== null) throw Error("the service exited");
    try {
      await fetch(origin + "/runs/nope");
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return { origin, web, close: async () => { web.kill(); await once(web, "exit"); } };
}

// Both readers are answered by the stand-in program: each subcommand gets its own mode.
const answers = (annotate, workspaceMode) => ({ by: { annotate: annotate, workspace: workspaceMode } });
const history1 = { stdout: outputOf(round()) };

test("the route reads the root's snapshots and spec from the store, never the effect log, and passes no run id it did not read", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-ws-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  const ops = [];
  const runs = [record("kid", "root", "root"), record("root", "root"), record("other", "other")];
  // An effect log with a workspace call and an old spec record is present and must never be read: its text is not in the page.
  const old = (id, output) => ({ id, capability: "workspace.changes", capability_version: 1, state: "finished", capture: "full", started_at_ms: id, input: { label: "from the effect log" }, output });
  const daemon = await peer(socket, runs, { root: [old(1, changes), old(2, { revision: 1, text: "OLD1" })], kid: [old(3, changes)] }, { ops });
  await fake.mode(answers(history1, { stdout: snapshotsOf(snap(1), snap(2, { files: [changes.files[0]], diff: "+kid two\n" }, "kid")) }));
  const web = await serve(socket, { EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store, EXPLORER_CENTURION_DATABASE: join(dir, "runs.db") });
  try {
    forgetSpec();
    const body = await (await fetch(web.origin + "/runs/root/workspace")).text();
    // The kid's snapshot is the latest; the root's is among the others.
    assert.match(body, /<h2 id="snapshot-title">after build 2<\/h2>/);
    assert.match(body, /\+kid two/);
    assert.match(body, /after build 1/);
    assert.match(body, /Revision 2 of 2 recorded/);
    assert.doesNotMatch(body, /OLD1|from the effect log/);
    // One chosen by the query, matched against what the store listed.
    const chosen = await (await fetch(web.origin + "/runs/root/workspace?run=root&key=phase-0.changes-1")).text();
    assert.match(chosen, /<h2 id="snapshot-title">after build 1<\/h2>/);
    // From a child run's page, the root is what is read, not the child.
    const child = await (await fetch(web.origin + "/runs/kid/workspace?run=evil&key=x")).text();
    assert.match(child, /Part of the run tree of/);
    assert.match(child, /<h2 id="snapshot-title">after build 2<\/h2>/);
    assert.match(child, /Revision 2 of 2 recorded/);
    // A run the daemon does not know, and a write, reach no program.
    assert.equal((await fetch(web.origin + "/runs/nope/workspace")).status, 404);
    assert.equal((await fetch(web.origin + "/runs/..%2Fx/workspace")).status, 404);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"])
      for (const path of ["/runs/root/workspace", "/runs/root", "/runs/root/spec"]) {
        const status = (await fetch(web.origin + path, { method, headers: { Origin: web.origin } })).status;
        assert.ok(status === 405, method + " " + path + " " + status);
      }
    const calls = await fake.calls();
    assert.deepEqual([...new Set(calls.map((c) => c.args[2]))], ["root"]);
    assert.deepEqual([...new Set(calls.map((c) => c.args[0] + " " + c.args[1]))].sort(), ["annotate history", "workspace history"]);
    assert.ok(calls.every((c) => c.store === fake.store && c.database === join(dir, "runs.db")));
    // The daemon was asked for the run and nothing else: no run.effects, and no run.list to find a tree.
    assert.ok(ops.length > 0 && ops.every((op) => op === "run.get"), JSON.stringify(ops));
  } finally {
    await web.close();
    daemon.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a daemon without run.effects shows the page all the same, since nothing of it is read from the effect log", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-ws-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  const daemon = await peer(socket, [record("root", "root")], {}, { effectsOp: false });
  await fake.mode(answers(history1, { stdout: snapshotsOf(snap(1)) }));
  const web = await serve(socket, { EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store });
  try {
    forgetSpec();
    const body = await (await fetch(web.origin + "/runs/root/workspace")).text();
    assert.doesNotMatch(body, /effect log/);
    assert.match(body, /after build 1/);
    assert.match(body, /Revision 2 of 2 recorded/);
  } finally {
    await web.close();
    daemon.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a store with no snapshot, and one the program cannot read, are said on the page; each section stands alone", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-ws-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  // One root for each case: the service reuses a read for a moment.
  const daemon = await peer(socket, ["a", "b", "c", "d"].map((id) => record(id, id)), {});
  const web = await serve(socket, { EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store });
  const get = async (id) => await (await fetch(web.origin + "/runs/" + id + "/workspace")).text();
  try {
    await fake.mode(answers(history1, { exit: 1, stderr: noneRecorded("$ROOT") }));
    let body = await get("a");
    assert.match(body, /No snapshot recorded yet/);
    assert.match(body, /Revision 2 of 2 recorded/);
    await fake.mode(answers(history1, { exit: 2, stderr: "error: the store is newer than this Centurion\n" }));
    body = await get("b");
    assert.match(body, /could not be read from Centurion(?:'|&#x27;)s store\. Centurion exited with code 2: error: the store is newer/);
    assert.doesNotMatch(body, /No snapshot recorded yet/);
    assert.match(body, /Revision 2 of 2 recorded/);
    await fake.mode(answers({ exit: 1, stderr: "error: permission denied" }, { stdout: snapshotsOf(snap(1)) }));
    body = await get("c");
    assert.match(body, /after build 1/);
    assert.match(body, /could not be read from Centurion(?:'|&#x27;)s store\. Centurion exited with code 1: error: permission denied/);
    // Output that is no snapshot list is refused, and nothing of it is shown.
    await fake.mode(answers(history1, { stdout: snapshotsOf(snap(1, { head: "<script>x</script>" })) }));
    body = await get("d");
    assert.match(body, /is not centurion\.workspace\.v1/);
    assert.doesNotMatch(body, /<script>x/);
  } finally {
    await web.close();
    daemon.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("without both settings the route says snapshots and spec data are not configured and runs nothing", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-ws-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  const daemon = await peer(socket, [record("root", "root")], { root: [] });
  await fake.mode(answers(history1, { stdout: snapshotsOf(snap(1)) }));
  try {
    for (const env of [{ EXPLORER_CENTURION: fake.program }, { EXPLORER_CENTURION_STORE: fake.store }, {}]) {
      const web = await serve(socket, { EXPLORER_CENTURION: "", EXPLORER_CENTURION_STORE: "", ...env });
      try {
        const body = await (await fetch(web.origin + "/runs/root/workspace")).text();
        assert.match(body, /is not configured/);
        assert.match(body, /Snapshots come from Centurion(?:'|&#x27;)s store and are not configured/);
      } finally {
        await web.close();
      }
    }
    assert.deepEqual(await fake.calls(), []);
    // A store that is not an absolute path is a startup error, not a read of whatever the working directory holds.
    const wrong = spawn(process.execPath, ["dist/server.js"], {
      env: { ...process.env, PORT: "0", EXPLORER_SOCKET: socket, EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: "relative.db" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const [code] = await once(wrong, "exit");
    assert.notEqual(code, 0);
  } finally {
    daemon.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Explorer's workspace sources read no effect log and no regular expression runs over a recorded payload", () => {
  const source = (name) => readFileSync(new URL("../src/" + name, import.meta.url), "utf8");
  assert.doesNotMatch(source("workspace-data.ts"), /run\.effects|run\.list|captureReasons|workspace\.changes/);
  const server = source("server.ts");
  const route = server.slice(server.indexOf("const workspace = "), server.indexOf("const stageInteractions"));
  assert.ok(route.length > 100);
  assert.doesNotMatch(route, /run\.effects|run\.list|EngineError/);
  assert.doesNotMatch(source("workspace.tsx"), /run\.effects|\.output\b|capture/);
});
