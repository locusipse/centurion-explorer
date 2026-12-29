import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { forgetCli } from "../dist/centurion-cli.js";
import { parseGates, readGates, treeGates, unreadableNotice } from "../dist/gates-data.js";
import { decisions } from "../dist/prototype-decisions.js";
import { annotateCommands, gateCommands, gateReference, joinGates, shellQuote } from "../dist/gates.js";
import { detail } from "../dist/pages.js";
import { runner } from "./fake-centurion.mjs";

// The store's rows and the engine's questions are different things: the store gives a gate its name, summary and answers, and
// the engine gives only whether a question is pending and its id. Nothing here reads a prompt.
const gate = (key, over = {}) => ({
  run_id: "r1", key, name: "spec", summary: "Approve the spec?", answers: ["approve", "reject"], revise: false, ...over,
});
const question = (key, id = "int-1", over = {}) => ({ id, type: "question", prompt: gateReference(key), expires_at: null, ...over });
const runRecord = (id, root = id, parent = null, status = "waiting_user") => ({
  id, definition_id: "wf", status, parent_run_id: parent, root_run_id: root,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});
const ok = (...views) => ({ state: "ok", views });
const page = (run, interactions, gates = ok(), offers) => detail({ run, activities: [], interactions }, false, undefined, gates, offers);

test("a question joins a gate by its run and its exact reference, and by nothing else", () => {
  const g = gate("phase-0.gate-1");
  const q = question("phase-0.gate-1", "int-7");
  assert.deepEqual(joinGates([g], [{ run: "r1", item: q }]), [{ gate: g, interaction: q }]);
  assert.equal(gateReference("phase-0.gate-1"), "centurion gate phase-0.gate-1");
  // Near misses are not the gate's question: the gate then waits for the run.
  for (const held of [
    { run: "r2", item: q },
    { run: "r1", item: question("phase-0.gate-1", "int-7", { type: "approval" }) },
    { run: "r1", item: question("phase-0.gate-1", "int-7", { prompt: "centurion gate phase-0.gate-1 " }) },
    { run: "r1", item: question("phase-0.gate-1", "int-7", { prompt: "centurion gate phase-0.gate-10" }) },
    { run: "r1", item: question("phase-0.gate-1", "int-7", { prompt: "[gate spec] Approve the spec?" }) },
    { run: "r1", item: question("phase-0.gate-1", "int-7", { prompt: "Please run centurion gate phase-0.gate-1" }) },
  ])
    assert.deepEqual(joinGates([g], [held]), [{ gate: g }], JSON.stringify(held));
  // Two gates of one run each get their own question.
  const second = gate("phase-1.gate-0", { name: "plan" });
  const joined = joinGates([g, second], [
    { run: "r1", item: question("phase-1.gate-0", "int-2") },
    { run: "r1", item: question("phase-0.gate-1", "int-1") },
  ]);
  assert.deepEqual(joined.map((v) => [v.gate.name, v.interaction?.id]), [["spec", "int-1"], ["plan", "int-2"]]);
});

test("a gate with no pending question waits for the run, unless the run is over", () => {
  const g = gate("phase-0.gate-1");
  assert.deepEqual(joinGates([g], []), [{ gate: g }]);
  assert.deepEqual(joinGates([g], [], (run) => run !== "r1"), []);
});

const output = (gates, over = {}) =>
  JSON.stringify({ format: "centurion.gates.v1", root_run_id: "root", gates, other_interactions: [], ...over });
// The gates of a list that has no unreadable one.
const read = (text) => {
  const { gates, unreadable } = parseGates(text, "root");
  assert.deepEqual(unreadable, []);
  return gates;
};
const row = (over = {}) => ({
  run_id: "root", key: "phase-0.gate-0", name: "spec", summary: "Approve?", answers: ["approve", "reject", "revise"],
  opened_at_ms: 5, status: "open", ...over,
});

test("the gates contract is checked, not repaired", () => {
  const parsed = read(output([row(), row({ key: "phase-1.gate-0", name: "plan", answers: ["approve", "reject"], status: "settled",
    settlement: { decision: "approve", reason: "fine", by: "local", settled_at_ms: 9 } })]));
  assert.deepEqual(parsed.map((g) => [g.name, g.status, g.revise]), [["spec", "open", true], ["plan", "settled", false]]);
  assert.equal(parsed[1].settlement.decision, "approve");
  assert.deepEqual(parseGates(output([]), "root"), { gates: [], unreadable: [] });
  const refused = (text, pattern) => assert.throws(() => parseGates(text, "root"), pattern);
  refused("nope", /not JSON/);
  refused(output([], { format: "centurion.gates.v2" }), /format/);
  refused(output([], { root_run_id: "other" }), /another run/);
  refused(output([], { extra: 1 }), /wrong members/);
  refused(output([], { other_interactions: [{}] }), /interactions/);
  refused(output(Array.from({ length: 257 }, (_, i) => row({ key: "phase-0.gate-" + i }))), /256/);
  refused(output([row(), row()]), /twice/);
});

test("a gate outside the contract is left out and said; the other gates of the tree are read", () => {
  const bad = (over, pattern) => {
    const { gates, unreadable } = parseGates(output([row({ key: "phase-9.gate-9" }), row(over)]), "root");
    assert.deepEqual(gates.map((g) => g.key), ["phase-9.gate-9"], JSON.stringify(over).slice(0, 200));
    assert.equal(unreadable.length, 1);
    assert.match(unreadable[0].why, pattern, JSON.stringify(over).slice(0, 200));
  };
  bad({ extra: 1 }, /wrong members/);
  bad({ interaction_id: "int-1" }, /wrong members/);
  bad({ name: "Spec" }, /name/);
  bad({ run_id: "-x" }, /run id/);
  bad({ key: "a b" }, /key/);
  bad({ key: "plan" }, /key/);
  bad({ key: "phase-1234567.gate-0" }, /key/);
  bad({ summary: "" }, /summary/);
  bad({ summary: "a\u0001b" }, /summary/);
  bad({ summary: "a\r\nb" }, /summary/);
  bad({ summary: " \t\n" }, /summary/);
  bad({ answers: [] }, /answers/);
  bad({ answers: Array.from({ length: 9 }, (_, i) => "a" + i) }, /answers/);
  bad({ answers: ["Approve"] }, /answers/);
  bad({ answers: ["-x"] }, /answers/);
  bad({ answers: ["a".repeat(33)] }, /answers/);
  bad({ answers: ["approve", "approve"] }, /twice/);
  bad({ status: "closed" }, /status/);
  bad({ status: "settled" }, /settlement/);
  bad({ settlement: { decision: "approve", settled_at_ms: 1 } }, /settlement/);
  const settled = (more) => ({ status: "settled", settlement: { decision: "approve", settled_at_ms: 1, ...more } });
  bad({ status: "settled", settlement: { decision: "approve" } }, /settlement/);
  bad(settled({ decision: "no way" }), /decision/);
  bad(settled({ reason: "" }), /reason/);
  bad(settled({ reason: " \n\t" }), /reason/);
  bad(settled({ reason: "a".repeat(8193) }), /reason/);
  bad(settled({ by: "" }), /approver/);
  bad(settled({ by: "a".repeat(129) }), /approver/);
  bad(settled({ actor: { kind: "person", name: "Owner", delegated: false } }), /actor/);
});

test("the bounds are Centurion's: a publication gate's summary is 32 KiB, and only ASCII space is blank", () => {
  const long = "a".repeat(32 * 1024);
  assert.equal(read(output([row({ summary: long })]))[0].summary, long);
  assert.equal(parseGates(output([row({ summary: long + "a" })]), "root").unreadable.length, 1);
  // A no-break space and an ideographic space are text to Centurion, as an answer, a reason and a summary.
  for (const text of ["\u00a0", "\u3000"]) {
    const [gate] = read(output([row({ summary: text, status: "settled",
      settlement: { decision: "approve", reason: text, by: "local", settled_at_ms: 1 } })]));
    assert.deepEqual([gate.summary, gate.settlement.reason], [text, text]);
  }
  // The principal is a token in Centurion: it may be spaces.
  assert.equal(read(output([row({ status: "settled", settlement: { decision: "approve", by: " ", settled_at_ms: 1 } })])).length, 1);
});

test("the largest list of 256 gates the bounds allow is read whole", async () => {
  const fake = await runner();
  try {
    forgetCli();
    // Every byte of the summaries and reasons is one JSON writes as two.
    await gatesOf(fake, Array.from({ length: 256 }, (_, i) => row({ key: "phase-0.gate-" + i, status: "settled",
      summary: "a" + "\n".repeat(32 * 1024 - 1), settlement: { decision: "approve", reason: "a" + "\n".repeat(8191), by: "local", settled_at_ms: 1 } })));
    const got = await readGates({ program: fake.program, store: fake.store }, "root");
    assert.equal(got.message, undefined);
    assert.equal(got.value.gates.length, 256);
  } finally {
    forgetCli();
    await fake.close();
  }
});

test("the notice names the runs of the gates left out, and the root's command", () => {
  const notice = (rows) => unreadableNotice(parseGates(output(rows), "root"), "root").unreadable;
  const bad = (run_id, key) => row({ run_id, key: "phase-0.gate-" + key, summary: "" });
  assert.equal(notice([row()]), undefined);
  assert.match(notice([row(), bad("kid", 1)]), /^1 gate of run kid could .*run: centurion gate list root$/);
  assert.match(notice([bad("kid", 1), bad("kid", 2), bad("root", 3)]),
    /^3 gates of runs kid and root .*They may be waiting for an answer\. To see them, run: centurion gate list root$/);
  assert.match(notice([1, 2, 3, 4, 5].map((n) => bad("kid" + n, n))), /^5 gates of runs kid1, kid2, kid3 and 2 more /);
  // A row whose run id cannot be read is of the tree, and its text is never shown.
  assert.match(notice([row({ run_id: "-x; rm" })]), /^1 gate of this run's tree could /);
  assert.doesNotMatch(notice([row({ run_id: "-x; rm" })]), /rm/);
  assert.match(notice([null]), /of this run's tree/);
});

test("a page says that a gate could not be read, and shows the others", async (t) => {
  const fake = await runner();
  const socket = join(fake.dir, "d.sock");
  const root = runRecord("root");
  const server = await peer(socket, [root], { root: [question("phase-0.gate-0", "int-1")] }, []);
  t.after(async () => {
    forgetCli();
    server.close();
    await fake.close();
  });
  forgetCli();
  await gatesOf(fake, [row(), row({ key: "phase-1.gate-0", summary: "a\u0001b" })]);
  const source = { socket, scope: "local", centurion: { program: fake.program, store: fake.store } };
  const view = await treeGates(source, root, [question("phase-0.gate-0", "int-1")]);
  assert.equal(view.views.length, 1);
  assert.equal(view.unreadable,
    "1 gate of run root could not be read from Centurion's store and is not shown: a gate's summary is outside its bounds. "
    + "It may be waiting for an answer. To see it, run: centurion gate list root");
  const shown = page(root, [question("phase-0.gate-0", "int-1")], view);
  assert.match(shown, /<h2>Gate spec<\/h2>/);
  assert.match(shown, /class="gate-error">1 gate of run root could not be read/);
  // With nothing else pending, the sentence alone still shows.
  assert.match(page(root, [], { state: "ok", views: [], unreadable: view.unreadable }), /could not be read/);
  const data = await decisions(source, "root");
  assert.equal(data.store, "ok");
  assert.equal(data.open.length, 1);
  assert.equal(data.unreadable, view.unreadable);
});

test("shell quoting keeps one literal argument", () => {
  assert.equal(shellQuote("int-1.a_b/c:d"), "int-1.a_b/c:d");
  assert.equal(shellQuote("-rf"), "'-rf'");
  assert.equal(shellQuote(""), "''");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote("$(touch x);`id`\n"), "'$(touch x);`id`\n'");
  assert.deepEqual(gateCommands("int-1", "root-1").map((c) => c.command), [
    "centurion gate approve int-1",
    "centurion gate reject int-1 --reason '...'",
    "centurion steer root-1 '...'",
  ]);
  assert.deepEqual(annotateCommands("root 1").map((c) => c.command), [
    "centurion annotate show 'root 1'",
    "centurion annotate send 'root 1'",
  ]);
});

test("an open gate shows its name, run, summary and the commands that answer it", () => {
  const g = gate("phase-0.gate-1");
  const q = question("phase-0.gate-1", "int-7");
  const out = page(runRecord("r1"), [q], ok({ gate: g, interaction: q }));
  assert.match(out, /<h2>Gate spec<\/h2>/);
  assert.match(out, /Run <a href="\/runs\/r1">r1<\/a>/);
  assert.doesNotMatch(out, /child run/);
  assert.match(out, /<p class="gate-summary">Approve the spec\?<\/p>/);
  assert.match(out, /<code>centurion gate approve int-7<\/code>/);
  assert.match(out, /<code>centurion gate reject int-7 --reason &#x27;\.\.\.&#x27;<\/code>/);
  assert.match(out, /<code>centurion steer r1 &#x27;\.\.\.&#x27;<\/code>/);
  assert.match(out, /Explorer cannot answer a gate/);
  // The question's prompt is a reference, not the gate: it is not shown as an ordinary question beside the card.
  assert.doesNotMatch(out, /Awaiting a response/);
  assert.doesNotMatch(out, /<form|<button[^>]*>(?:Approve|Reject)/);
  assert.doesNotMatch(out, /annotate/);
});

test("with the action route on, a gate card offers a form only for each grant Explorer's actor holds", () => {
  const plan = gate("phase-1.gate-0", { run_id: "kid", name: "plan" });
  const spec = gate("phase-0.gate-0", { run_id: "kid", answers: ["approve", "reject", "revise"], revise: true });
  const q = question("phase-1.gate-0", "int-plan");
  const s = question("phase-0.gate-0", "int-spec");
  const run = runRecord("kid", "root", "root");
  const forms = (out) => [...out.matchAll(/<form [^>]*class="(gate-[a-z]+)"/g)].map((m) => m[1]);
  // The answer form opens the review page with GET; it carries the interaction and one button per decision the gate takes.
  const all = page(run, [q], ok({ gate: plan, interaction: q }), new Set(["gate.answer", "steer"]));
  assert.match(all, /<form class="gate-answer" action="\/runs\/kid\/actions" method="get">/);
  assert.match(all, /<input type="hidden" name="action" value="gate.answer"\/><input type="hidden" name="interaction" value="int-plan"\/>/);
  assert.match(all, /<button type="submit" value="approve" name="decision">Approve…<\/button><button type="submit" value="reject" name="decision">Reject…<\/button>/);
  assert.match(all, /<form class="gate-steer" action="\/runs\/kid\/actions" method="get"><input type="hidden" name="action" value="steer"\/>/);
  assert.match(all, /Steering note to the root run <code>root<\/code><textarea name="note" required=""/);
  assert.doesNotMatch(all, /method="post"|name="nonce"/);
  assert.doesNotMatch(all, /Explorer cannot answer a gate/);
  assert.match(all, /Each form shows what Explorer will send, and sends it only from the button that names it\. Or run one of these where Centurion runs:/);
  assert.doesNotMatch(all, /confirm/i);
  // The copyable commands stay.
  assert.match(all, /centurion gate approve int-plan/);
  assert.deepEqual(forms(all), ["gate-answer", "gate-steer"]);
  // The spec gate needs begin, every other gate gate.answer; steering needs steer.
  assert.deepEqual(forms(page(run, [s], ok({ gate: spec, interaction: s }), new Set(["gate.answer"]))), []);
  assert.deepEqual(forms(page(run, [s], ok({ gate: spec, interaction: s }), new Set(["begin"]))), ["gate-answer"]);
  assert.deepEqual(forms(page(run, [q], ok({ gate: plan, interaction: q }), new Set(["begin", "steer"]))), ["gate-steer"]);
  // revise is answered by a batch, not by this form.
  assert.doesNotMatch(page(run, [s], ok({ gate: spec, interaction: s }), new Set(["begin"])), /value="revise"/);
  // A gate that takes only approve offers only approve.
  const only = gate("phase-1.gate-0", { run_id: "kid", name: "plan", answers: ["approve"] });
  assert.doesNotMatch(page(run, [q], ok({ gate: only, interaction: q }), new Set(["gate.answer"])), /value="reject"/);
  // No grant, no form, and the card says Explorer cannot answer; a gate whose question is not pending has no form either.
  for (const offers of [undefined, new Set()]) {
    const out = page(run, [q], ok({ gate: plan, interaction: q }), offers);
    assert.deepEqual(forms(out), []);
    assert.match(out, /Explorer cannot answer a gate/);
  }
  assert.deepEqual(forms(page(runRecord("kid", "root", "root", "running"), [], ok({ gate: plan }), new Set(["gate.answer", "steer"]))), []);
});

test("the form's values stay inert text", () => {
  const evil = "i\"><script>alert(1)</script>";
  const g = gate("phase-1.gate-0", { run_id: "kid", name: "plan" });
  const q = question("phase-1.gate-0", evil);
  const out = page(runRecord("kid", "r\"<1>", "r\"<1>"), [q], ok({ gate: g, interaction: q }), new Set(["gate.answer", "steer"]));
  assert.doesNotMatch(out, /<script>/);
  assert.ok(out.includes('name="interaction" value="i&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"'));
  assert.ok(out.includes("Steering note to the root run <code>r&quot;&lt;1&gt;</code>"));
});

test("a gate in a child run names that run and steers the root", () => {
  const g = gate("phase-0.gate-0", { run_id: "kid", name: "review" });
  const q = question("phase-0.gate-0", "int-k");
  const own = page(runRecord("kid", "root", "root"), [q], ok({ gate: g, interaction: q }));
  assert.match(own, /<a href="\/runs\/kid">kid<\/a> \(child run\)/);
  assert.match(own, /centurion gate approve int-k/);
  assert.match(own, /centurion steer root &#x27;/);
  // From the root, the child's gate shows too.
  const out = page(runRecord("root", "root", null, "waiting_children"), [], ok({ gate: g, interaction: q }));
  assert.match(out, /<h2>Gate review<\/h2>/);
  assert.match(out, /<a href="\/runs\/kid">kid<\/a> \(child run\)/);
  assert.match(out, /centurion gate approve int-k/);
  assert.match(out, /centurion steer root &#x27;/);
});

test("an open gate with no pending question waits for the run and offers no command", () => {
  const out = page(runRecord("r1", "r1", null, "running"), [], ok({ gate: gate("phase-0.gate-1") }));
  assert.match(out, /<h2>Gate spec<\/h2>/);
  assert.match(out, /Waiting for the run/);
  assert.doesNotMatch(out, /centurion gate approve|centurion steer|centurion annotate/);
});

test("a gate that takes revise shows the annotate commands, whatever its name or its summary says", () => {
  const q = question("phase-0.gate-1", "int-1");
  const revise = page(runRecord("root-1"), [q], ok({
    gate: gate("phase-0.gate-1", { run_id: "root-1", name: "anything", answers: ["approve", "reject", "revise"], revise: true }),
    interaction: q,
  }));
  assert.match(revise, /<code>centurion annotate show root-1<\/code>/);
  assert.match(revise, /<code>centurion annotate send root-1<\/code>/);
  assert.match(revise, /centurion gate approve int-1/);
  const plain = page(runRecord("root-1"), [q], ok({
    gate: gate("phase-0.gate-1", { run_id: "root-1", summary: "Say [answers approve reject revise] to revise.\n[answers approve reject revise]" }),
    interaction: q,
  }));
  assert.doesNotMatch(plain, /centurion annotate/);
});

test("other interactions are unchanged, and a question that only looks like a gate is not one", () => {
  const out = page(runRecord("r1"), [
    question("x", "i1", { prompt: "Pick one?" }),
    question("x", "i2", { prompt: "[gate spec] an old-format prompt" }),
    { id: "i3", type: "approval", prompt: "centurion gate x", expires_at: "later" },
  ]);
  assert.match(out, /Awaiting a response/);
  assert.match(out, /Awaiting approval/);
  assert.match(out, /Expires later/);
  assert.doesNotMatch(out, /centurion gate approve/);
  assert.doesNotMatch(out, /class="gate"/);
});

test("a read that failed is said, and an unconfigured one is silent", () => {
  assert.match(page(runRecord("r1"), [], { state: "error", message: "Centurion exited with code 2: <b>skew</b>." }),
    /Gates could not be read from Centurion&#x27;s store: Centurion exited with code 2: &lt;b&gt;skew&lt;\/b&gt;\./);
  assert.doesNotMatch(page(runRecord("r1"), [], { state: "unconfigured" }), /Gates could not be read|class="gate"/);
});

test("the summary, the name and the ids stay inert text", () => {
  const evil = "<img src=x onerror=alert(1)>$(touch /tmp/pwn);`id`'\"&";
  const g = gate("phase-0.gate-1", { run_id: "r<1>", summary: evil });
  const q = question("phase-0.gate-1", "i'd; rm -rf /");
  const out = page(runRecord("r<1>"), [q], ok({ gate: g, interaction: q }));
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /<script>/);
  assert.ok(out.includes("&lt;img src=x onerror=alert(1)&gt;$(touch /tmp/pwn);`id`"));
  // The id is one quoted word in the command, so the shell cannot read it as a second command.
  assert.ok(out.includes("centurion gate approve &#x27;i&#x27;\\&#x27;&#x27;d; rm -rf /&#x27;"));
  assert.match(out, /href="\/runs\/r%3C1%3E"/);
  assert.match(out, /centurion steer &#x27;r&lt;1&gt;&#x27;/);
});

const gatesOf = (fake, rows, root = "root") => fake.mode({ stdout: JSON.stringify({ format: "centurion.gates.v1", root_run_id: "$ROOT", gates: rows, other_interactions: [] }) + "\n" });

test("the reader runs gate list --recorded with the store and the database set, and branches on the exit code", async () => {
  const fake = await runner();
  const config = { program: fake.program, store: fake.store, database: join(fake.dir, "runs.db") };
  try {
    forgetCli();
    await gatesOf(fake, [row()]);
    const read = await readGates(config, "root");
    assert.equal(read.state, "ok");
    assert.equal(read.value.gates[0].name, "spec");
    assert.deepEqual(await fake.calls(), [{ args: ["gate", "list", "root", "--json", "--recorded"], store: fake.store, database: config.database }]);

    // Exit 1 is a failure to read the store, shown with its reason; it is not "not configured".
    forgetCli();
    await fake.mode({ exit: 1, stderr: "error: the store cannot be opened: permission denied" });
    const unreadable = await readGates(config, "root");
    assert.equal(unreadable.state, "error");
    assert.match(unreadable.message, /exited with code 1: error: the store cannot be opened/);

    // Any other exit is an error, and valid-looking output beside it is never parsed.
    forgetCli();
    await fake.mode({ exit: 2, stdout: output([row()]).replace("root", "$ROOT"), stderr: "version_skew: the store is newer\nmore" });
    const failed = await readGates(config, "root");
    assert.equal(failed.state, "error");
    assert.match(failed.message, /exited with code 2: version_skew: the store is newer/);

    // Output outside the contract is an error.
    forgetCli();
    await fake.mode({ stdout: "not json\n" });
    assert.match((await readGates(config, "root")).message, /not centurion\.gates\.v1: the output is not JSON/);

    // The database is optional, and nothing is run for no configuration or for an identifier that is not a run's.
    forgetCli();
    const before = (await fake.calls()).length;
    await gatesOf(fake, []);
    await readGates({ program: fake.program, store: fake.store }, "root");
    assert.equal((await fake.calls()).at(-1).database, undefined);
    assert.deepEqual(await readGates(undefined, "root"), { state: "unconfigured" });
    for (const bad of ["--help", "-x", "", "a b", "a;b", "../x", "x".repeat(129)]) {
      assert.equal((await readGates(config, bad)).state, "error", bad);
    }
    assert.equal((await fake.calls()).length, before + 1);
  } finally {
    forgetCli();
    await fake.close();
  }
});

// A protocol-1 peer: run.get with interactions, and run.list. It keeps the operations it was asked.
async function peer(path, runs, interactions, seen) {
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
          send({ type: "welcome", protocol: 1, ops: ["run.get", "run.list", "bundle.list"] });
          continue;
        }
        seen.push(frame.op);
        const reply = (result) => send({ type: "response", id: frame.id, result });
        if (frame.op === "run.get") {
          const run = runs.find((r) => r.id === frame.args.run_id);
          run
            ? reply({ run, activities: [], interactions: interactions[run.id] ?? [] })
            : send({ type: "response", id: frame.id, error: { code: "not_found", message: "no" } });
        } else if (frame.op === "run.list") reply({ runs, next: null });
        else if (frame.op === "bundle.list") reply({ bundles: [], next: null });
        else socket.destroy();
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return server;
}

test("a run page shows the gates the store records across its tree, joined with the engine's pending questions; with actions off it offers no form and adds no write route", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-gt-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  const runs = [
    runRecord("other", "other"),
    runRecord("kid2", "root", "root", "completed"),
    runRecord("kid1", "root", "root"),
    runRecord("kid3", "root", "root", "running"),
    runRecord("root", "root", null, "waiting_children"),
  ];
  const interactions = {
    kid1: [question("phase-0.gate-0", "int-kid"), { id: "int-free", type: "question", prompt: "Free text?", expires_at: null }],
    kid2: [question("phase-0.gate-0", "int-stale")],
    other: [question("phase-0.gate-0", "int-foreign")],
  };
  const seen = [];
  const daemon = await peer(socket, runs, interactions, seen);
  const gates = [
    row({ run_id: "kid1", key: "phase-0.gate-0", name: "spec", summary: "Approve <b>the</b> spec?", answers: ["approve", "reject", "revise"] }),
    // Its run is finished: nothing is pending and nothing waits.
    row({ run_id: "kid2", key: "phase-0.gate-0", name: "stale", summary: "A finished run's gate" }),
    // Its run runs and has not asked yet.
    row({ run_id: "kid3", key: "phase-1.gate-0", name: "later", summary: "Not asked yet" }),
    row({ run_id: "kid1", key: "phase-9.gate-0", name: "done", summary: "Settled long ago", status: "settled",
      settlement: { decision: "approve", settled_at_ms: 4 } }),
  ];
  await gatesOf(fake, gates);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local",
      EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store, EXPLORER_CENTURION_DATABASE: join(fake.dir, "runs.db") },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    let text;
    for (let i = 0; i < 100 && text === undefined; i++) {
      try {
        const response = await fetch(origin + "/runs/root");
        assert.equal(response.status, 200);
        text = await response.text();
      } catch (error) {
        if (error.name === "AssertionError") throw error;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.ok(text, "the service answered");
    assert.match(text, /<h2>Gate spec<\/h2>/);
    assert.match(text, /<a href="\/runs\/kid1">kid1<\/a> \(child run\)/);
    assert.match(text, /Approve &lt;b&gt;the&lt;\/b&gt; spec\?/);
    assert.match(text, /centurion gate approve int-kid/);
    assert.match(text, /centurion steer root &#x27;/);
    assert.match(text, /centurion annotate send root/);
    // Without EXPLORER_ACTIONS=1 the card offers no form.
    assert.doesNotMatch(text, /<form[^>]*class="gate-|<textarea/);
    assert.match(text, /<h2>Gate later<\/h2>[\s\S]*Waiting for the run/);
    assert.doesNotMatch(text, /Gate stale|Gate done|int-free|int-stale|int-foreign|A finished run/);
    // A sibling's page shows the same gate, since the tree is the unit.
    const sibling = await (await fetch(origin + "/runs/kid2")).text();
    assert.match(sibling, /centurion gate approve int-kid/);
    // The gate list was asked once per root and with the settings; the engine was never asked for the effect log.
    const calls = (await fake.calls()).filter((c) => c.args[0] === "gate");
    assert.ok(calls.length >= 1);
    assert.ok(calls.every((c) => c.args.join(" ") === "gate list root --json --recorded" && c.store === fake.store && c.database === join(fake.dir, "runs.db")));
    assert.ok(!seen.includes("run.effects"));
    const post = await fetch(origin + "/runs/root", { method: "POST", headers: { Origin: origin } });
    assert.equal(post.status, 405);

    // The stage panel's route carries the recorded gate on the question that waits on it, and nothing on another question.
    const stage = await (await fetch(origin + "/runs/kid1/flow/interactions")).json();
    assert.equal(stage.find((i) => i.id === "int-kid").gate.name, "spec");
    assert.equal(stage.find((i) => i.id === "int-kid").gate.revise, true);
    assert.equal(stage.find((i) => i.id === "int-free").gate, undefined);
  } finally {
    web.kill();
    await once(web, "exit");
    daemon.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("without a store the gates are not read and a question stays an ordinary one", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-gt-");
  const socket = join(dir, "d.sock");
  const seen = [];
  const daemon = await peer(socket, [runRecord("root")], { root: [question("phase-0.gate-0", "int-1")] }, seen);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local", EXPLORER_CENTURION: "", EXPLORER_CENTURION_STORE: "" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    let text;
    for (let i = 0; i < 100 && text === undefined; i++) {
      try {
        const response = await fetch(origin + "/runs/root");
        text = await response.text();
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    assert.ok(text);
    assert.match(text, /Awaiting a response/);
    assert.doesNotMatch(text, /centurion gate approve/);
  } finally {
    web.kill();
    await once(web, "exit");
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a gate that says its kind is read, and a question gate is answered with gate answer", () => {
  const [approval, choice, text] = read(output([
    row({ kind: "approval" }),
    row({ key: "phase-1.gate-0", name: "colour", kind: "question", answers: ["answer", "red", "blue"] }),
    row({ key: "phase-2.gate-0", name: "note", kind: "question", answers: ["answer"] }),
  ]));
  assert.deepEqual([approval.kind, choice.kind, text.kind], ["approval", "question", "question"]);
  assert.match(parseGates(output([row({ kind: "vote" })]), "root").unreadable[0].why, /kind/);
  // A Centurion that names no kind: an approval, as before.
  assert.equal(read(output([row()]))[0].kind, undefined);
  assert.deepEqual(gateCommands("int-1", "root-1", choice).map((c) => c.command), [
    "centurion gate answer int-1 red",
    "centurion gate answer int-1 blue",
    "centurion steer root-1 '...'",
  ]);
  assert.deepEqual(gateCommands("int-1", "root-1", text).map((c) => c.command),
    ["centurion gate answer int-1 '...'", "centurion steer root-1 '...'"]);
  const q = question("phase-1.gate-0", "int-2");
  const shown = page(runRecord("root"), [q], ok({ gate: { ...choice, run_id: "root" }, interaction: q }), new Set(["gate.answer", "steer"]));
  assert.match(shown, /<code>centurion gate answer int-2 red<\/code>/);
  assert.doesNotMatch(shown, /gate approve|class="gate-answer"/);
});

test("a settlement that names its actor and source is read", () => {
  const settled = (more) => output([row({ status: "settled",
    settlement: { decision: "approve", by: "local", settled_at_ms: 9, ...more } })]);
  const actor = { kind: "person", name: "owner", delegated: false };
  const [parsed] = read(settled({ actor, source: "daemon" }));
  assert.deepEqual(parsed.settlement, { decision: "approve", by: "local", settled_at_ms: 9 });
  // The source is left out for an answer recorded before the store kept it.
  assert.equal(read(settled({ actor })).length, 1);
  const why = (more) => parseGates(settled(more), "root").unreadable[0].why;
  assert.match(why({ actor: { ...actor, kind: "robot" } }), /actor/);
  assert.match(why({ actor: { ...actor, extra: 1 } }), /actor/);
  assert.match(why({ actor, source: "web" }), /source/);
});
