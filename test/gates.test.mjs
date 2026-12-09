import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { detail } from "../dist/pages.js";
import { gateCommands, parseGate, shellQuote } from "../dist/gates.js";

const question = (prompt, id = "int-1", over = {}) => ({ id, type: "question", prompt, expires_at: null, ...over });
const runRecord = (id, root = id, parent = null, status = "waiting_user") => ({
  id, definition_id: "wf", status, parent_run_id: parent, root_run_id: root,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});
const page = (run, interactions, tree) => detail({ run, activities: [], interactions }, false, undefined, tree);

test("a gate is a question whose prompt starts with the exact prefix", () => {
  assert.deepEqual(parseGate(question("[gate spec] Approve the spec?")), { name: "spec", summary: "Approve the spec?" });
  assert.deepEqual(parseGate(question("[gate a.b_c-1] ")), { name: "a.b_c-1", summary: "" });
  assert.deepEqual(parseGate(question("[gate x] line one\n[gate y] line two")), { name: "x", summary: "line one\n[gate y] line two" });
  assert.equal(parseGate(question("[gate " + "n".repeat(64) + "] s"))?.name, "n".repeat(64));
});

test("near misses are ordinary interactions", () => {
  for (const prompt of [
    "[gate spec]",
    "[gate spec]Approve",
    "[Gate spec] x",
    "[gate Spec] x",
    "[gate spec ] x",
    "[gate  spec] x",
    "[gate ] x",
    "[gate sp ec] x",
    "[gate " + "n".repeat(65) + "] x",
    " [gate spec] x",
    "Please [gate spec] x",
    "gate spec x",
    "",
  ])
    assert.equal(parseGate(question(prompt)), undefined, JSON.stringify(prompt));
  for (const type of ["approval", "choice", "text"])
    assert.equal(parseGate({ type, prompt: "[gate spec] x" }), undefined, type);
  assert.equal(parseGate({ type: "question", prompt: undefined }), undefined);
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
});

test("a pending gate shows its name, run, summary and the commands that answer it", () => {
  const out = page(runRecord("r1"), [question("[gate spec] Approve the spec?", "int-7")]);
  assert.match(out, /<h2>Gate spec<\/h2>/);
  assert.match(out, /Run <a href="\/runs\/r1">r1<\/a>/);
  assert.doesNotMatch(out, /child run/);
  assert.match(out, /<p class="gate-summary">Approve the spec\?<\/p>/);
  assert.match(out, /<code>centurion gate approve int-7<\/code>/);
  assert.match(out, /<code>centurion gate reject int-7 --reason &#x27;\.\.\.&#x27;<\/code>/);
  assert.match(out, /<code>centurion steer r1 &#x27;\.\.\.&#x27;<\/code>/);
  assert.match(out, /Explorer cannot answer a gate/);
  assert.doesNotMatch(out, /Awaiting a response/);
  assert.doesNotMatch(out, /<form|<button[^>]*>(?:Approve|Reject)/);
});

test("a gate in a child run names that run and steers the root", () => {
  const child = runRecord("kid", "root", "root");
  const own = page(child, [question("[gate review] ok?", "int-k")]);
  assert.match(own, /<a href="\/runs\/kid">kid<\/a> \(child run\)/);
  assert.match(own, /centurion gate approve int-k/);
  assert.match(own, /centurion steer root &#x27;/);
  // From the root, the child's gate shows too, beside the root's own question.
  const tree = [{ run: "kid", item: question("[gate review] ok?", "int-k") }];
  const out = page(runRecord("root", "root", null, "waiting_children"), [], tree);
  assert.match(out, /<h2>Gate review<\/h2>/);
  assert.match(out, /<a href="\/runs\/kid">kid<\/a> \(child run\)/);
  assert.match(out, /centurion gate approve int-k/);
  assert.match(out, /centurion steer root &#x27;/);
});

test("other interactions are unchanged, and a child run's non-gate question is not promoted", () => {
  const plain = page(runRecord("r1"), [
    question("Pick one?", "i1"),
    question("[gate Spec] near miss", "i2"),
    { id: "i3", type: "approval", prompt: "[gate spec] not a question", expires_at: "later" },
  ]);
  assert.match(plain, /Awaiting a response/);
  assert.match(plain, /Awaiting approval/);
  assert.match(plain, /Expires later/);
  assert.doesNotMatch(plain, /centurion gate/);
  const tree = page(runRecord("root"), [], [{ run: "kid", item: question("Pick one?", "i4") }]);
  assert.doesNotMatch(tree, /pending-work/);
});

test("the summary, ids and names stay inert text", () => {
  const evil = "<img src=x onerror=alert(1)>$(touch /tmp/pwn);`id`'\"&";
  const out = page(runRecord("r<1>"), [question("[gate spec] " + evil, "i'd; rm -rf /")]);
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /<script>/);
  assert.ok(out.includes("&lt;img src=x onerror=alert(1)&gt;$(touch /tmp/pwn);`id`"));
  // The id is one quoted word in the command, so the shell cannot read it as a second command.
  assert.ok(out.includes("centurion gate approve &#x27;i&#x27;\\&#x27;&#x27;d; rm -rf /&#x27;"));
  assert.match(out, /href="\/runs\/r%3C1%3E"/);
  assert.match(out, /centurion steer &#x27;r&lt;1&gt;&#x27;/);
});

// A protocol-1 peer: run.get with interactions, and run.list.
async function peer(path, runs, interactions) {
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

test("a run page shows a gate waiting in another run of its tree, and adds no write route", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-gt-");
  const socket = join(dir, "d.sock");
  const runs = [
    runRecord("other", "other"),
    runRecord("kid2", "root", "root", "completed"),
    runRecord("kid1", "root", "root"),
    runRecord("root", "root", null, "waiting_children"),
  ];
  const interactions = {
    kid1: [question("[gate spec] Approve <b>the</b> spec?", "int-kid"), question("Free text?", "int-free")],
    kid2: [question("[gate stale] finished runs are not read", "int-stale")],
    other: [question("[gate foreign] another tree", "int-foreign")],
  };
  const daemon = await peer(socket, runs, interactions);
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
    assert.doesNotMatch(text, /int-free|int-stale|int-foreign/);
    // A sibling's page shows the same gate, since the tree is the unit.
    const sibling = await (await fetch(origin + "/runs/kid2")).text();
    assert.match(sibling, /centurion gate approve int-kid/);
    const post = await fetch(origin + "/runs/root", { method: "POST", headers: { Origin: origin } });
    assert.equal(post.status, 405);
  } finally {
    web.kill();
    await once(web, "exit");
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});
