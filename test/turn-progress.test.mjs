import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { forgetCli } from "../dist/centurion-cli.js";
import { activityLogs } from "../dist/logs.js";
import { detail } from "../dist/pages.js";
import { parseTurns, readTurns } from "../dist/turn-progress-data.js";
import { runner } from "./fake-centurion.mjs";

// The running model turns of a run tree (Centurion ADR-0116 section 10, change P-110; ADR-0123, change P-146): Explorer
// reads them only through `centurion turn progress <root> --json`, centurion.turn_progress.v2 (or v1 from an older
// Centurion), for the root of a scoped run.get.

const row = (activity, over = {}) => ({
  caller_run_id: "kid", activity_id: activity, attempt_id: "1", model: "claude-opus-5-5", output_tokens: 120,
  block_type: "thinking", started_at_ms: 1_000, last_event_at_ms: 1_500, ...over,
});
const content = {
  vendor: "claude", text: "Reading the files.", tools: [{ tool: "Read", target: "a.txt", status: "ran" }], tools_truncated: false,
  input_tokens: 30, cache_read_tokens: null, cache_write_tokens: null,
};
const row2 = (activity, over = {}) => ({ ...row(activity), ...content, ...over });
const outputOf = (turns, root = "root", format = "centurion.turn_progress.v1") => JSON.stringify({ format, root_run_id: root, turns });
const output2 = (turns, root = "root") => outputOf(turns, root, "centurion.turn_progress.v2");

test("the turn progress output is read oldest first, and anything outside the contract is refused", () => {
  const turns = parseTurns(outputOf([row("b", { started_at_ms: 2_000 }), row("a", { block_type: "" })]), "root");
  assert.deepEqual(turns.map((t) => [t.activity, t.block]), [["b", "thinking"], ["a", ""]].reverse());
  assert.deepEqual(turns[0], {
    caller: "kid", activity: "a", attempt: "1", model: "claude-opus-5-5", outputTokens: 120, block: "", startedAt: 1_000,
    lastEventAt: 1_500, vendor: "anthropic", text: "", tools: [], toolsTruncated: false, inputTokens: null,
    cacheReadTokens: null, cacheWriteTokens: null,
  });
  assert.deepEqual(parseTurns(outputOf([]), "root"), []);
  const refused = (text, pattern) => assert.throws(() => parseTurns(text, "root"), pattern);
  refused("not json", /not JSON/);
  refused(JSON.stringify({ format: "centurion.turn_progress.v3", root_run_id: "root", turns: [] }), /format/);
  refused(outputOf([], "other"), /another run/);
  refused(outputOf([{ ...row("a"), text: "a reply" }]), /wrong members/);
  refused(outputOf([row("a", { block_type: "image" })]), /block type/);
  refused(outputOf([row("a", { caller_run_id: "../x" })]), /calling run/);
  refused(outputOf([row("a", { output_tokens: -1 })]), /output tokens/);
  refused(outputOf([row("a", { started_at_ms: "now" })]), /times/);
  refused(outputOf(Array.from({ length: 257 }, (_, i) => row("a" + i))), /more than 256/);
});

test("v2 adds the turn's vendor, text, tool uses and usage, within their bounds", () => {
  const [turn] = parseTurns(output2([row2("a")]), "root");
  assert.equal(turn.vendor, "claude");
  assert.equal(turn.text, "Reading the files.");
  assert.deepEqual(turn.tools, [{ tool: "Read", target: "a.txt", status: "ran" }]);
  assert.equal(turn.inputTokens, 30);
  assert.equal(turn.cacheReadTokens, null);
  const refused = (turns, pattern) => assert.throws(() => parseTurns(output2(turns), "root"), pattern);
  refused([row("a")], /wrong members/);
  refused([row2("a", { vendor: "openai" })], /vendor/);
  refused([row2("a", { text: "é".repeat(2049) })], /4096/);
  refused([row2("a", { tools: Array.from({ length: 65 }, () => content.tools[0]) })], /tool uses/);
  refused([row2("a", { tools: [{ tool: "Read", target: "x".repeat(513), status: "ran" }] })], /target/);
  refused([row2("a", { tools: [{ tool: "Read", target: null, status: "maybe" }] })], /status/);
  refused([row2("a", { input_tokens: -1 })], /token counts/);
});

test("a running turn's call on the activity logs page has the live section and its script; a finished one has not", () => {
  const call = (over = {}) => ({
    id: 1, activity_id: "phase-0.turn-1", attempt_id: "att-1", position: 0, capability: "turn.call", capability_version: 1,
    implementation: "x", rule: "once", state: "running", capture: "full", started_at_ms: 1_000, input_digest: "d", ...over,
  });
  const running = activityLogs("kid", "", [call()]);
  assert.match(running, /<section class="live-turn" data-run="kid" data-activity="phase-0.turn-1" data-attempt="att-1">/);
  assert.match(running, /src="\/turn-live.js"/);
  assert.match(running, /<details class="effect" id="call-1" open="">/);
  const done = activityLogs("kid", "", [call({ state: "completed", finished_at_ms: 2_000 })]);
  assert.doesNotMatch(done, /live-turn|turn-live.js/);
  const agent = activityLogs("kid", "", [call({ capability: "agent.run" })]);
  assert.doesNotMatch(agent, /live-turn/);
});

test("readTurns runs turn progress for the root, and nothing without a configuration or a run id", async () => {
  const fake = await runner();
  const config = { program: fake.program, store: fake.store };
  try {
    forgetCli();
    await fake.mode({ stdout: outputOf([row("a")]).replaceAll('"root"', '"$ROOT"') });
    const read = await readTurns(config, "root");
    assert.equal(read.state, "ok");
    assert.equal(read.value.length, 1);
    const calls = await fake.calls();
    assert.deepEqual(calls.map((c) => c.args), [["turn", "progress", "root", "--json"]]);
    assert.equal(calls[0].store, fake.store);

    forgetCli();
    await fake.mode({ stderr: "error: workflow run root not found\n", exit: 1 });
    assert.equal((await readTurns(config, "root")).state, "error");

    forgetCli();
    const before = (await fake.calls()).length;
    assert.deepEqual(await readTurns(undefined, "root"), { state: "unconfigured" });
    for (const id of ["--help", "", "a b", "../x"]) assert.equal((await readTurns(config, id)).state, "error", id);
    assert.equal((await fake.calls()).length, before);
  } finally {
    forgetCli();
    await fake.close();
  }
});

const record = (id, root, status, parent = null) => ({
  id, definition_id: "wf", status, parent_run_id: parent, root_run_id: root,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});

test("the run page has the streaming turns section only while the run is not finished", () => {
  const running = detail({ run: record("root", "root", "running"), activities: [], interactions: [] });
  assert.match(running, /<section id="turns"/);
  assert.match(running, /Streaming model turns/);
  assert.match(running, /src="\/turn-progress.js"/);
  const done = detail({ run: record("root", "root", "completed"), activities: [], interactions: [] });
  assert.doesNotMatch(done, /id="turns"|turn-progress.js/);
});

// A protocol-1 peer with run.get only, that records every operation it is asked.
async function peer(path, runs, ops) {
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
          send({ type: "welcome", protocol: 1, ops: ["run.get", "run.list"] });
          continue;
        }
        ops.push(frame.op);
        const run = runs.find((r) => r.id === frame.args.run_id);
        if (frame.op === "run.get" && run) send({ type: "response", id: frame.id, result: { run, activities: [], interactions: [] } });
        else send({ type: "response", id: frame.id, error: { code: "not_found", message: "no" } });
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return server;
}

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
  return { origin, close: async () => { web.kill(); await once(web, "exit"); } };
}

test("the turns route reads the root's rows through the program for a run the daemon knows", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-turns-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  const ops = [];
  const daemon = await peer(socket, [record("root", "root", "running"), record("kid", "root", "running", "root"),
    record("done", "done", "completed")], ops);
  await fake.mode({ stdout: output2([row2("a")]).replaceAll('"root"', '"$ROOT"') });
  const web = await serve(socket, { EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store });
  try {
    // From a child's page, the root is what is read.
    const kid = await fetch(web.origin + "/runs/kid/turns");
    assert.equal(kid.status, 200);
    assert.equal(kid.headers.get("cache-control"), "no-store");
    const body = await kid.json();
    assert.equal(body.finished, false);
    assert.equal(body.state, "ok");
    assert.deepEqual(body.turns.map((t) => [t.caller, t.activity, t.outputTokens, t.vendor, t.text]),
      [["kid", "a", 120, "claude", "Reading the files."]]);
    // A finished run says so with no turn, and runs no program: the poller stops.
    assert.deepEqual(await (await fetch(web.origin + "/runs/done/turns")).json(), { finished: true, state: "ok", turns: [] });
    // A run the daemon does not know reaches no program, and a write is refused.
    assert.equal((await fetch(web.origin + "/runs/nope/turns")).status, 404);
    for (const method of ["POST", "DELETE"])
      assert.equal((await fetch(web.origin + "/runs/root/turns", { method, headers: { Origin: web.origin } })).status, 405);
    // The page's script is served.
    for (const path of ["/turn-progress.js", "/turn-live.js"]) {
      const script = await fetch(web.origin + path);
      assert.equal(script.status, 200);
      assert.match(script.headers.get("content-type"), /javascript/);
    }
    const calls = await fake.calls();
    assert.deepEqual([...new Set(calls.map((c) => c.args.join(" ")))].sort(), ["turn progress root --json"]);
    assert.ok(ops.every((op) => op === "run.get"), JSON.stringify(ops));
  } finally {
    await web.close();
    daemon.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("without the program configured the route says so and lists nothing", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-turns-");
  const socket = join(dir, "d.sock");
  const daemon = await peer(socket, [record("root", "root", "running")], []);
  const web = await serve(socket, { EXPLORER_CENTURION: "", EXPLORER_CENTURION_STORE: "" });
  try {
    assert.deepEqual(await (await fetch(web.origin + "/runs/root/turns")).json(), { finished: false, state: "unconfigured", turns: [] });
  } finally {
    await web.close();
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});
