import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { serverIdleMs } from "../dist/server-idle.js";
import { DaemonKeeper, daemonSettings } from "../dist/daemon.js";

// Explorer starts and holds `centuriond`: it starts the daemon command when no daemon answers and waits
// for `welcome`, failing with the log's path past the deadline; it holds the daemon while a browser connection is open and
// releases it at zero; a retiring daemon leads to a wait, a new start and a new hold; hosted mode starts nothing.

const fakeCenturiond = new URL("./fake-centuriond.mjs", import.meta.url).pathname;

async function setup(env = {}, file = "runs.db") {
  const dir = await mkdtemp("/tmp/explorer-hold-");
  const database = join(dir, file);
  const command = join(dir, "centuriond");
  const exports = Object.entries(env).map(([key, value]) => "export " + key + "='" + value + "'\n").join("");
  await writeFile(command, "#!/bin/sh\n" + exports + 'exec "' + process.execPath + '" "' + fakeCenturiond + '" "$@"\n');
  await chmod(command, 0o755);
  const events = async () =>
    (await readFile(database + ".events", "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return {
    dir, database, command, events,
    until: async (check, what) => {
      for (let i = 0; i < 200; i++) {
        const found = check(await events());
        if (found) return found;
        await sleep(25);
      }
      assert.fail("timed out waiting for " + what + ": " + JSON.stringify(await events()));
    },
    close: async () => {
      for (const pid of new Set((await events()).map((entry) => entry.pid))) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {}
      }
      await sleep(100);
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function service(env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: "", EXPLORER_SCOPE: "local", EXPLORER_HOSTED_CONFIG: "",
      EXPLORER_CENTURION: "", EXPLORER_CENTURION_STORE: "", ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  // Even a stylesheet request takes a hold. Wait for listen without touching the daemon.
  const lines = createInterface({ input: web.stdout });
  try {
    const [line] = await once(lines, "line", { signal: AbortSignal.timeout(10000) });
    assert.equal(line, "Centurion Explorer at " + origin + "/");
  } catch (error) {
    web.kill();
    throw error;
  } finally {
    lines.close();
  }
  return {
    origin,
    web,
    close: async () => {
      if (web.exitCode !== null || web.signalCode) return;
      web.kill();
      await once(web, "exit");
    },
  };
}

/** Opens a run's event stream and returns once its first bytes arrive; the stream stays open until `abort`. */
async function stream(origin) {
  const abort = new AbortController();
  const response = await fetch(origin + "/runs/r1/events", { signal: abort.signal });
  const reader = response.body.getReader();
  await reader.read();
  const ended = (async () => {
    try {
      while (!(await reader.read()).done);
    } catch {}
  })();
  return { abort: () => abort.abort(), ended };
}

const released = (hold) => (e) => e.event === "release" && e.pid === hold.pid && e.hold_id === hold.hold_id;
const held = (pid) => (events) => events.find((e) => e.event === "hold" && (pid === undefined || e.pid === pid));

test("the settings: off without the command and in hosted mode, the default cooldown and wait, and contradictions refused", () => {
  assert.equal(daemonSettings({}), undefined);
  assert.equal(daemonSettings({ EXPLORER_DAEMON_COMMAND: "/bin/centuriond", EXPLORER_CENTURION_DATABASE: "/d/runs.db",
    EXPLORER_HOSTED_CONFIG: "/policy.json" }), undefined);
  assert.deepEqual(daemonSettings({ EXPLORER_DAEMON_COMMAND: "/bin/centuriond", EXPLORER_CENTURION_DATABASE: "/d/runs.db" }), {
    command: "/bin/centuriond", database: "/d/runs.db", socket: "/d/runs.db.sock", scope: "local", idleExit: "5m", waitMs: 10000,
  });
  const base = { EXPLORER_DAEMON_COMMAND: "/bin/centuriond", EXPLORER_CENTURION_DATABASE: "/d/runs.db" };
  assert.equal(daemonSettings({ ...base, EXPLORER_SOCKET: "/d/runs.db.sock" }).socket, "/d/runs.db.sock");
  assert.throws(() => daemonSettings({ ...base, EXPLORER_SOCKET: "/d/other.sock" }), /EXPLORER_SOCKET must be \/d\/runs\.db\.sock/);
  assert.throws(() => daemonSettings({ ...base, EXPLORER_DAEMON_COMMAND: "centuriond" }), /absolute/);
  assert.throws(() => daemonSettings({ EXPLORER_DAEMON_COMMAND: "/bin/centuriond" }), /EXPLORER_CENTURION_DATABASE/);
  assert.throws(() => daemonSettings({ ...base, EXPLORER_CENTURION_DATABASE: "runs.db" }), /EXPLORER_CENTURION_DATABASE/);
  assert.throws(() => daemonSettings({ ...base, EXPLORER_DAEMON_IDLE_EXIT: "5 minutes" }), /IDLE_EXIT/);
  assert.throws(() => daemonSettings({ ...base, EXPLORER_DAEMON_WAIT: "0" }), /DAEMON_WAIT/);
  assert.equal(daemonSettings({ ...base, EXPLORER_DAEMON_IDLE_EXIT: "2s", EXPLORER_DAEMON_WAIT: "500ms" }).waitMs, 500);
});

test("a database folder that does not exist yet is made, private to the user, before the daemon starts", async () => {
  // As on a machine where nothing of Centurion has run: the daemon command does not make the folder itself.
  const fake = await setup({}, "home/data/runs.db");
  const web = await service({ EXPLORER_DAEMON_COMMAND: fake.command, EXPLORER_CENTURION_DATABASE: fake.database });
  try {
    const response = await fetch(web.origin + "/runs");
    assert.equal(response.status, 200);
    await response.text();
    for (const folder of ["home", "home/data"])
      assert.equal((await stat(join(fake.dir, folder))).mode & 0o777, 0o700, folder);
  } finally {
    await web.close();
    await fake.close();
  }
});

test("with no daemon, a request starts the command, holds the daemon while it is in flight and releases it after", async () => {
  const fake = await setup();
  const web = await service({ EXPLORER_DAEMON_COMMAND: fake.command, EXPLORER_CENTURION_DATABASE: fake.database });
  try {
    assert.deepEqual(await fake.events(), [], "listening does not start the daemon");
    const response = await fetch(web.origin + "/runs");
    assert.equal(response.status, 200);
    await response.text();
    const pageHold = await fake.until(held(), "the page hold");
    const events = await fake.until((all) => all.some(released(pageHold)) && all, "the page release");
    const start = events.find((e) => e.event === "start");
    assert.deepEqual(start.args, ["--database", fake.database, "--idle-exit", "5m"]);
    assert.ok(events.some((e) => e.event === "serving"));
    assert.equal(events.find((e) => e.event === "hold").reason, "explorer: 1 browser connections");
    assert.equal(events.filter((e) => e.event === "start").length, 1);
    // Detached in its own session, and its output goes to the log beside the database.
    await readFile(fake.database + ".serve.log");

    // An open event stream is a browser connection: the daemon is held until the stream closes.
    const open = await stream(web.origin);
    const streamHold = await fake.until((all) => held()(all.slice(events.length)), "the stream's hold");
    assert.notEqual(streamHold.hold_id, pageHold.hold_id);
    await fake.until((all) => all.some((e) => e.event === "follow"), "the open follow");
    await sleep(200);
    assert.ok(!(await fake.events()).some(released(streamHold)), "released while the stream is open");
    open.abort();
    await fake.until((all) => all.some(released(streamHold)), "the release after the stream");
    // A daemon that already answers is joined, not started again.
    assert.equal((await fake.events()).filter((e) => e.event === "start").length, 1);
  } finally {
    await web.close();
    await fake.close();
  }
});

test("a daemon that never answers fails the request past the deadline, naming its log", async () => {
  const fake = await setup({ FAKE_NEVER_LISTEN: "1" });
  const web = await service({ EXPLORER_DAEMON_COMMAND: fake.command, EXPLORER_CENTURION_DATABASE: fake.database,
    EXPLORER_DAEMON_WAIT: "500ms" });
  try {
    const started = Date.now();
    const response = await fetch(web.origin + "/runs");
    assert.equal(response.status, 503);
    const page = await response.text();
    assert.ok(page.includes(fake.database + ".serve.log"), page);
    assert.match(page, /did not start/);
    assert.ok(Date.now() - started >= 450);
  } finally {
    await web.close();
    await fake.close();
  }
});

test("a retiring daemon: Explorer waits for it to go, starts the next one and holds it", async () => {
  const fake = await setup();
  const web = await service({ EXPLORER_DAEMON_COMMAND: fake.command, EXPLORER_CENTURION_DATABASE: fake.database });
  try {
    const open = await stream(web.origin);
    const first = await fake.until(held(), "the first hold");
    await fake.until((all) => all.some((e) => e.event === "follow"), "the open follow");
    process.kill(first.pid, "SIGUSR2");
    // The follow ends with `shutdown`; the browser reconnects, as EventSource does, while the old daemon still drains.
    await open.ended;
    const response = await fetch(web.origin + "/runs");
    assert.equal(response.status, 200);
    await response.text();
    const events = await fake.events();
    const next = events.find((e) => e.event === "serving" && e.pid !== first.pid);
    assert.ok(next, "a second daemon serves");
    assert.ok(events.some((e) => e.event === "hold" && e.pid === next.pid), "the second daemon is held");
    assert.ok(events.some((e) => e.event === "exit" && e.pid === first.pid), "the first daemon exited");
  } finally {
    await web.close();
    await fake.close();
  }
});

test("the keeper holds across a retirement while a connection is open, and reports the count at most once per window", async () => {
  const fake = await setup({ FAKE_DRAIN_MS: "100" });
  const keeper = new DaemonKeeper({ command: fake.command, database: fake.database, socket: fake.database + ".sock",
    scope: "local", idleExit: "2s", waitMs: 10000 }, { reasonEveryMs: 300 });
  try {
    await keeper.enter();
    assert.deepEqual(keeper.starts, [["--database", fake.database, "--idle-exit", "2s"]]);
    const first = await fake.until(held(), "the first hold");
    assert.equal(first.reason, "explorer: 1 browser connections");

    await keeper.enter();
    const second = await fake.until((all) => all.find((e) => e.event === "hold" && e.reason === "explorer: 2 browser connections"),
      "the updated reason");
    assert.notEqual(second.hold_id, first.hold_id);
    await fake.until((all) => all.find((e) => e.event === "release" && e.hold_id === first.hold_id), "the old hold's release");
    keeper.leave();

    // With one connection still counted, the daemon retires: the keeper waits for it to exit, starts the next and holds it.
    process.kill(first.pid, "SIGUSR2");
    const next = await fake.until((all) => all.find((e) => e.event === "hold" && e.pid !== first.pid), "the next daemon's hold");
    assert.equal(keeper.starts.length >= 2, true);
    keeper.leave();
    await fake.until((all) => all.find((e) => e.event === "release" && e.pid === next.pid), "the release at zero");
    assert.equal(keeper.connections, 0);
  } finally {
    await keeper.close();
    await fake.close();
  }
});

test("Explorer never takes the daemon lock, never creates or removes the socket file, and consults no pid", async () => {
  const source = await readFile(new URL("../src/daemon.ts", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  for (const forbidden of [/serve\.lock/, /\bflock\b/, /\bunlink/, /\brm(Sync)?\(/, /\.listen\(/, /createServer/, /process\.kill/, /\.pid\b/])
    assert.doesNotMatch(code, forbidden);
});

test("only on-demand local servers retire by default, independently of the daemon timer", () => {
  const local = { EXPLORER_DAEMON_COMMAND: "/bin/centuriond", EXPLORER_DAEMON_IDLE_EXIT: "2s" };
  assert.equal(serverIdleMs(local), 300000);
  assert.equal(serverIdleMs({}), 0);
  assert.equal(serverIdleMs({ ...local, EXPLORER_IDLE_EXIT: "0" }), 0);
  assert.equal(serverIdleMs({ EXPLORER_IDLE_EXIT: "1s" }), 1000);
  assert.equal(serverIdleMs({ EXPLORER_IDLE_EXIT: "3m" }), 180000);
  assert.equal(serverIdleMs({ ...local, EXPLORER_HOSTED_CONFIG: "/policy", EXPLORER_IDLE_EXIT: "50ms" }), 0);
  for (const invalid of ["-1", "1", "3h", "0ms", "40000m"])
    assert.throws(() => serverIdleMs({ EXPLORER_IDLE_EXIT: invalid }), /EXPLORER_IDLE_EXIT/);
});

test("an unused listener exits cleanly without starting Centurion", async () => {
  const fake = await setup();
  const server = await service({ EXPLORER_IDLE_EXIT: "400ms", EXPLORER_DAEMON_COMMAND: fake.command,
    EXPLORER_CENTURION_DATABASE: fake.database });
  try {
    assert.deepEqual(await once(server.web, "exit", { signal: AbortSignal.timeout(5000) }), [0, null]);
    assert.deepEqual(await fake.events(), []);
    await assert.rejects(fetch(server.origin));
  } finally {
    await server.close();
    await fake.close();
  }
});

test("the final stream starts the server cooldown and new history reads reset it", async () => {
  const fake = await setup();
  const server = await service({ EXPLORER_IDLE_EXIT: "1200ms", EXPLORER_DAEMON_COMMAND: fake.command,
    EXPLORER_CENTURION_DATABASE: fake.database });
  try {
    const first = await stream(server.origin);
    const second = await stream(server.origin);
    first.abort();
    await first.ended;
    await sleep(1500);
    assert.equal(server.web.exitCode, null);
    second.abort();
    await second.ended;
    await sleep(600);
    const response = await fetch(server.origin + "/runs");
    assert.equal(response.status, 200);
    await response.text();
    const start = Date.now();
    const result = await once(server.web, "exit", { signal: AbortSignal.timeout(8000) });
    assert.deepEqual(result, [0, null]);
    assert.ok(Date.now() - start >= 1050);
    await assert.rejects(fetch(server.origin));
  } finally {
    await server.close();
    await fake.close();
  }
});
