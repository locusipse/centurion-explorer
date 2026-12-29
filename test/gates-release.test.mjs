import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { forgetCli } from "../dist/centurion-cli.js";
import { query } from "../dist/engine.js";
import { decisions } from "../dist/prototype-decisions.js";

// Gates as a released Centurion writes them, not as a fake does. Set EXPLORER_TEST_CENTURION_RELEASE to the `bin` directory
// of Centurion 0.4.0, which holds `centurion` and `centuriond`.
const release = process.env.EXPLORER_TEST_CENTURION_RELEASE;
const execute = promisify(execFile);

async function until(probe) {
  let last;
  for (let i = 0; i < 200; i++) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await sleep(50);
  }
  throw last ?? Error("timed out");
}

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  await new Promise((done) => listener.close(done));
  return port;
}

test("Centurion 0.4.0's open approval, open questions, answered and rejected gates all show",
  { skip: release ? false : "set EXPLORER_TEST_CENTURION_RELEASE to the bin directory of Centurion 0.4.0", timeout: 60000 },
  async (t) => {
    const program = join(release, "centurion");
    assert.match((await execute(program, ["version"])).stdout, /\b0\.4\.0\b/);
    const dir = await mkdtemp("/tmp/explorer-rel-");
    const database = join(dir, "runs.db"), store = join(dir, "store.db"), socket = database + ".sock";
    const env = { ...process.env, HOME: dir, CENTURION_HOME: join(dir, ".centurion"), CENTURION_STORE: store, CENTURION_DATABASE: database };
    const children = [];
    const start = (file, args, more = {}) => {
      const child = spawn(file, args, { env: { ...env, ...more }, stdio: "ignore" });
      children.push(child);
      return child;
    };
    t.after(async () => {
      forgetCli();
      for (const child of children.reverse()) {
        if (child.exitCode !== null || child.signalCode) continue;
        const gone = once(child, "exit");
        child.kill();
        await gone;
      }
      await rm(dir, { recursive: true, force: true });
    });
    const cli = async (...args) => (await execute(program, ["--json", ...args], { env })).stdout;

    start(join(release, "centuriond"), ["--database", database]);
    await until(() => access(socket).then(() => true));
    await cli("bundle", "install", resolve("test/fixtures/gates-release"));
    const waiting = async (mode) => {
      const started = JSON.parse(await cli("run", "start", "gates-release@1", "--input", JSON.stringify({ mode })));
      const id = started.run_id ?? started.run?.id ?? started.id;
      await until(async () => (await query(socket, "local", "run.get", { run_id: id })).interactions.length);
      return id;
    };
    const approval = await waiting("approval"), choice = await waiting("choice"), text = await waiting("text");
    const answered = await waiting("choice"), rejected = await waiting("approval"), blank = await waiting("approval");
    await cli("gate", "answer", answered, "blue");
    await cli("gate", "reject", rejected, "--reason", "The plan has no tests");
    // A reason of only a no-break space is one Centurion takes.
    await cli("gate", "reject", blank, "--reason", "\u00a0");

    const port = await freePort(), origin = "http://127.0.0.1:" + port;
    start(process.execPath, ["dist/server.js"], { PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local",
      EXPLORER_CENTURION: program, EXPLORER_CENTURION_STORE: store, EXPLORER_CENTURION_DATABASE: database,
      EXPLORER_HOSTED_CONFIG: "", EXPLORER_DAEMON_COMMAND: "", OTEL_EXPORTER_OTLP_ENDPOINT: "" });
    const page = (id) => until(async () => {
      const response = await fetch(origin + "/runs/" + id);
      return response.ok && response.text();
    });
    for (const [id, expected] of [
      [approval, [/<h2>Gate review<\/h2>/, /Review the plan before the build step/, /centurion gate approve /, /centurion gate reject /]],
      [choice, [/<h2>Gate colour<\/h2>/, /Which colour\?/, /centurion gate answer [^<]* red</, /centurion gate answer [^<]* blue</]],
      [text, [/<h2>Gate why<\/h2>/, /centurion gate answer [^<]* &#x27;\.\.\.&#x27;</]],
    ]) {
      const shown = await page(id);
      for (const pattern of expected) assert.match(shown, pattern);
      assert.doesNotMatch(shown, /gate-error/);
    }

    const source = { socket, scope: "local", centurion: { program, store, database } };
    const settled = async (id) => {
      const data = await until(async () => {
        forgetCli();
        const read = await decisions(source, id);
        return read.settled.length && read;
      });
      assert.equal(data.store, "ok");
      assert.equal(data.unreadable, undefined);
      return data.settled.map((g) => [g.name, g.settlement.decision, g.settlement.reason]);
    };
    assert.deepEqual(await settled(answered), [["colour", "blue", undefined]]);
    assert.deepEqual(await settled(rejected), [["review", "reject", "The plan has no tests"]]);
    assert.deepEqual(await settled(blank), [["review", "reject", "\u00a0"]]);
  });
