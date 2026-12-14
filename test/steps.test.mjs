import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { describe, duration } from "../dist/steps.js";
import { detail, inputSummary } from "../dist/pages.js";

// The run page says what ran (change P-123): one line per activity from the run's recorded calls (`run.effects`), the
// activities running now, and a collapsed input that names its keys.

const call = (id, activity, capability, input, output, over = {}) => ({
  id, activity_id: activity, attempt_id: "1", position: id, capability, capability_version: 1, implementation: "x",
  rule: "r", state: "finished", capture: "full", started_at_ms: 1_000 * id, finished_at_ms: 1_000 * id + 500, input_digest: "d",
  input, output, ...over,
});
const git = (...args) => ["git", "-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false", ...args];

test("an agent call is described by its stage, vendor, model, effort, outcome and cost", () => {
  const steps = describe([call(1, "a1", "agent.run",
    { prompt: "[stage:build]\nYou carry out one step", vendor: "claude", model: "claude-sonnet-5-5", effort: "high" },
    { outcome: "completed", vendor: "claude", model: "claude-sonnet-5-5", cost_usd: 0.1569 },
    { finished_at_ms: 1_000 + 37_800 })]);
  assert.deepEqual(steps.a1, {
    text: "build agent: claude claude-sonnet-5-5 high, completed, $0.16, 38 s",
    state: "finished", started_at_ms: 1_000, finished_at_ms: 38_800,
  });
});

test("a blocked agent call names the tools it was denied", () => {
  const steps = describe([call(1, "b", "agent.run", { prompt: "[stage:build] x", vendor: "claude", model: "m" },
    { outcome: "blocked", cost_usd: 0.15, permission_denials: [{ tool_name: "Write" }, { tool_name: "Write" }, { tool_name: "Bash" }] })]);
  assert.match(steps.b.text, /^build agent: claude m, blocked \(denied: Write, Bash\), \$0\.15, /);
});

test("a refused tool use is named with its target when the result has one", () => {
  const steps = describe([call(1, "b", "agent.run", { prompt: "[stage:build] x", vendor: "claude", model: "m" },
    { outcome: "blocked", permission_denials: [{ tool_name: "Write", target: "/tmp/scratch.txt" }, { tool_name: "Grep", target: "TODO in src" }, { tool_name: "Read" }] })]);
  assert.match(steps.b.text, /^build agent: claude m, blocked \(denied: Write \/tmp\/scratch\.txt, Grep TODO in src, Read\), /);
});

test("a check is described by its command and exit status, past the git calls around it", () => {
  const steps = describe([
    call(1, "c1", "process.exec", { argv: git("ls-files", "--others") }, { exit_status: 0 }),
    call(2, "c1", "process.exec", { argv: ["sh", "-c", "npm ci && npm test"] }, { exit_status: 1 }),
  ]);
  assert.equal(steps.c1.text, "command: sh -c npm ci && npm test, exit 1, 2 s");
  const timed = describe([call(1, "t", "process.exec", { argv: ["make", "test"] }, { timed_out: true })]);
  assert.match(timed.t.text, /^command: make test, timed out/);
});

test("a commit is described by its subject; other git work by its subcommands", () => {
  const steps = describe([
    call(1, "k", "process.exec", { argv: git("add", "-A") }, { exit_status: 0 }),
    call(2, "k", "process.exec", { argv: git("commit", "-q", "-F", "-"), stdin: "feat: name the action\n\nBody" }, { exit_status: 0 }),
    call(3, "g", "process.exec", { argv: git("rev-parse", "HEAD") }, { exit_status: 0 }),
  ]);
  assert.match(steps.k.text, /^commit: feat: name the action, /);
  assert.match(steps.g.text, /^git rev-parse, /);
});

test("a call still running has no duration, and the activity says it runs", () => {
  const steps = describe([call(1, "r", "agent.run", { prompt: "[stage:review] x", vendor: "codex" }, undefined,
    { state: "started", finished_at_ms: undefined })]);
  assert.equal(steps.r.state, "running");
  assert.equal(steps.r.text, "review agent: codex");
  assert.equal(steps.r.finished_at_ms, undefined);
});

test("a call recorded without its input or output names only its capability, and a line is never longer than 240", () => {
  const steps = describe([
    call(1, "m", "agent.run", undefined, undefined, { capture: "metadata" }),
    call(2, "long", "process.exec", { argv: ["sh", "-c", "x".repeat(500)] }, { exit_status: 0 }),
  ]);
  assert.match(steps.m.text, /^agent\.run, /);
  assert.ok(Array.from(steps.long.text).length <= 240);
  assert.match(steps.long.text, /…, exit 0/);
});

test("durations read in milliseconds, seconds and minutes", () => {
  assert.equal(duration(850), "850 ms");
  assert.equal(duration(38_000), "38 s");
  assert.equal(duration(245_000), "4 min 5 s");
});

test("a collapsed input names its keys and size", () => {
  assert.equal(inputSummary({ prompt: "x", branch: "b" }), "Input: prompt, branch (27 bytes)");
  assert.equal(inputSummary({}), "Input: empty");
  assert.equal(inputSummary(null), "Input (4 bytes)");
  const many = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["k" + i, i]));
  assert.match(inputSummary(many), /^Input: k0, k1, k2, k3, k4, k5, k6, k7, and 2 more \(\d+ bytes\)$/);
  const run = { id: "r", definition_id: "wf", status: "running", parent_run_id: null, root_run_id: "r", last_event_sequence: 1,
    created_at: "t", updated_at: "t", input: { prompt: "p" }, result: null, error: null };
  const page = detail({ run, activities: [], interactions: [] });
  assert.match(page, /<summary>Input: prompt \(14 bytes\)<\/summary>/);
  assert.match(page, /<section id="running-now"[^>]*hidden/);
  assert.doesNotMatch(detail({ run: { ...run, status: "completed" }, activities: [], interactions: [] }), /running-now/);
});

// A protocol-1 peer with run.get and, unless told otherwise, run.effects.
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
        else if (frame.op === "run.list") reply({ runs, next: null });
        else socket.destroy();
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return server;
}

async function serve(daemonSocket, extra = {}) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: daemonSocket, EXPLORER_SCOPE: "local", ...extra },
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
  return { origin, close: async () => { web.kill(); await once(web, "exit"); } };
}

const record = (id) => ({
  id, definition_id: "wf", status: "running", parent_run_id: null, root_run_id: id, last_event_sequence: 1,
  created_at: "t", updated_at: "t", input: null, result: null, error: null,
});

test("the steps route answers one line per activity, and a daemon without run.effects gives none", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-steps-");
  const with_ = join(dir, "a.sock"), without = join(dir, "b.sock");
  const effects = { r: [call(1, "c1", "process.exec", { argv: ["make", "test"] }, { exit_status: 0 })] };
  const a = await peer(with_, [record("r")], effects);
  const b = await peer(without, [record("r")], effects, { effectsOp: false });
  const one = await serve(with_), two = await serve(without);
  try {
    const answer = await fetch(one.origin + "/runs/r/steps");
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.deepEqual(await answer.json(), { state: "ok", steps: { c1: { text: "command: make test, exit 0, 500 ms", state: "finished", started_at_ms: 1_000, finished_at_ms: 1_500 } } });
    assert.deepEqual(await (await fetch(two.origin + "/runs/r/steps")).json(), { state: "unavailable", steps: {} });
    assert.equal((await fetch(one.origin + "/runs/r/steps", { method: "POST" })).status, 405);
    // With a trace URL, each step links to its span: the root's trace, the call's attempt and position (change P-126).
    const traced = await serve(with_, { EXPLORER_TRACE_URL: "http://127.0.0.1:3000/t/{trace_id}/{span_id}" });
    try {
      const { steps } = await (await fetch(traced.origin + "/runs/r/steps")).json();
      assert.match(steps.c1.trace_url, /^http:\/\/127\.0\.0\.1:3000\/t\/[0-9a-f]{32}\/[0-9a-f]{16}$/);
    } finally {
      await traced.close();
    }
  } finally {
    await one.close();
    await two.close();
    a.close();
    b.close();
    await rm(dir, { recursive: true, force: true });
  }
});
