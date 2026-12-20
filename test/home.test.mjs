import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { centurionHome, defaultDatabase, defaultSocket, parseConfig, readConfig } from "../dist/home.js";
import { fakeDaemon } from "./fake-daemon.mjs";

// Explorer finds the database as `centurion` does without a flag (Centurion ADR-0114, change P-107): $CENTURION_DATABASE, else
// [daemon] database from <home>/config.toml (relative to the home), else <home>/data/centurion.db, with the home from
// $CENTURION_HOME, else ~/.centurion. Every test names its own home in a temp directory, so none reads the real ~/.centurion.

const home = () => mkdtemp(join(tmpdir(), "explorer-home-"));

test("the reader takes tables, strings, integers, booleans, comments and blank lines", () => {
  const config = parseConfig(
    [
      "# written by the installer",
      "",
      "[daemon]",
      'database = "data/centurion.db"  # relative to the home',
      'idle_exit = "5m"',
      "retries = -3",
      "verbose = true",
      "quiet=false",
      "",
      "[explorer]",
      "port = 4317",
      'quote = "a \\"b\\" \\\\ \\u00e9\\n"',
    ].join("\n"),
    "config.toml",
  );
  assert.deepEqual(config, {
    daemon: { database: "data/centurion.db", idle_exit: "5m", retries: -3, verbose: true, quiet: false },
    explorer: { port: 4317, quote: 'a "b" \\ é\n' },
  });
});

test("an empty file and a CRLF file read", () => {
  assert.deepEqual(parseConfig("", "c"), {});
  assert.deepEqual(parseConfig("[daemon]\r\nidle_exit = \"1m\"\r\n", "c"), { daemon: { idle_exit: "1m" } });
});

test("anything else fails with the file and the line", () => {
  const cases = [
    ["[daemon]\nlist = [1, 2]", 2, /an array/],
    ["[daemon]\ninline = { a = 1 }", 2, /an inline table/],
    ["[[daemon]]", 1, /an array of tables/],
    ["[a.b]", 1, /dotted/],
    ["[daemon]\na.b = 1", 2, /dotted/],
    ["\n\n[daemon]\nname = 'literal'", 4, /a literal string/],
    ["[daemon]\nname = \"\"\"multi\"\"\"", 2, /multi-line/],
    ["[daemon]\nname = \"open", 2, /not closed/],
    ["[daemon]\nname = \"a\\qb\"", 2, /escape/],
    ["[daemon]\nratio = 1.5", 2, /not a string, integer or boolean/],
    ["[daemon]\nwhen = 1979-05-27", 2, /not a string, integer or boolean/],
    ["[daemon]\nflag = True", 2, /not a string, integer or boolean/],
    ["[daemon]\nflag =", 2, /missing value/],
    ["[daemon]\nname = \"a\" tail", 2, /text after the value/],
    ["[daemon]\nnot a pair", 2, /not a key = value/],
    ["[daemon\nx = 1", 1, /malformed table header/],
    ["[daemon]\na = 1\na = 2", 3, /key a again/],
    ["[daemon]\n[daemon]", 2, /table \[daemon\] again/],
  ];
  for (const [text, line, why] of cases) {
    assert.throws(() => parseConfig(text, "/h/config.toml"), (error) => {
      assert.match(error.message, new RegExp("^/h/config\\.toml:" + line + ": "), text);
      assert.match(error.message, why, text);
      return true;
    });
  }
});

test("a missing config.toml is an empty one, and an unreadable construct names the real file", async () => {
  const dir = await home();
  try {
    assert.deepEqual(readConfig(dir), {});
    await writeFile(join(dir, "config.toml"), "[daemon]\nx = [1]\n");
    assert.throws(() => readConfig(dir), (error) => error.message.startsWith(join(dir, "config.toml") + ":2: "));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the home is CENTURION_HOME when set and not empty, else ~/.centurion", () => {
  assert.equal(centurionHome({ CENTURION_HOME: "/x/h" }, "/u"), "/x/h");
  assert.equal(centurionHome({ CENTURION_HOME: "" }, "/u"), join("/u", ".centurion"));
  assert.equal(centurionHome({}, "/u"), join("/u", ".centurion"));
  assert.equal(centurionHome({}), join(homedir(), ".centurion"));
});

test("each step of the order wins over the ones after it", async () => {
  const dir = await home();
  const other = await home();
  try {
    // Nothing set, no config.toml: the home's default.
    assert.equal(defaultDatabase({ CENTURION_HOME: dir }), join(dir, "data", "centurion.db"));
    assert.equal(defaultSocket({ CENTURION_HOME: dir }), join(dir, "data", "centurion.db.sock"));
    // The default home comes from the user's home directory when CENTURION_HOME is unset or empty.
    assert.equal(defaultDatabase({}, dir), join(dir, ".centurion", "data", "centurion.db"));
    assert.equal(defaultDatabase({ CENTURION_HOME: "" }, dir), join(dir, ".centurion", "data", "centurion.db"));

    // config.toml's database: relative to the home, or absolute as written; a table without it falls through.
    await writeFile(join(dir, "config.toml"), '[daemon]\ndatabase = "state/runs.db"\nidle_exit = "1m"\n');
    assert.equal(defaultDatabase({ CENTURION_HOME: dir }), join(dir, "state", "runs.db"));
    assert.equal(defaultSocket({ CENTURION_HOME: dir }), join(dir, "state", "runs.db.sock"));
    await writeFile(join(dir, "config.toml"), '[daemon]\ndatabase = "' + join(other, "abs.db") + '"\n');
    assert.equal(defaultDatabase({ CENTURION_HOME: dir }), join(other, "abs.db"));
    await writeFile(join(dir, "config.toml"), '[daemon]\nidle_exit = "1m"\n[other]\ndatabase = "no.db"\n');
    assert.equal(defaultDatabase({ CENTURION_HOME: dir }), join(dir, "data", "centurion.db"));

    // CENTURION_DATABASE beats config.toml; an empty one does not.
    await writeFile(join(dir, "config.toml"), '[daemon]\ndatabase = "state/runs.db"\n');
    assert.equal(defaultDatabase({ CENTURION_HOME: dir, CENTURION_DATABASE: join(other, "env.db") }), join(other, "env.db"));
    assert.equal(defaultDatabase({ CENTURION_HOME: dir, CENTURION_DATABASE: "" }), join(dir, "state", "runs.db"));
    assert.equal(defaultDatabase({ CENTURION_DATABASE: "rel.db" }, dir), resolve("rel.db"));

    // A config.toml the reader cannot read fails, and a database that is not a string is refused.
    await writeFile(join(dir, "config.toml"), "[daemon]\ndatabase = 3\n");
    assert.throws(() => defaultDatabase({ CENTURION_HOME: dir }), /\[daemon\] database must be a non-empty string/);
    await writeFile(join(dir, "config.toml"), '[daemon]\ndatabase = ["a"]\n');
    assert.throws(() => defaultDatabase({ CENTURION_HOME: dir }), /config\.toml:2: an array/);
    // The environment's database wins before the file is read, as in centurion.
    assert.equal(defaultDatabase({ CENTURION_HOME: dir, CENTURION_DATABASE: join(other, "e.db") }), join(other, "e.db"));
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});

// The service itself: with neither EXPLORER_SOCKET nor EXPLORER_HOSTED_CONFIG it connects to <database>.sock.
async function serve(env, socket) {
  const daemon = await fakeDaemon(socket, { runs: [] });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: {
      ...process.env, PORT: String(port), EXPLORER_SOCKET: "", EXPLORER_HOSTED_CONFIG: "", EXPLORER_DAEMON_COMMAND: "",
      CENTURION_HOME: "", CENTURION_DATABASE: "", HOME: tmpdir(), ...env,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  web.stderr.on("data", (chunk) => (stderr += chunk));
  const origin = "http://127.0.0.1:" + port;
  for (let i = 0; i < 100; i++) {
    if (web.exitCode !== null) return { exited: stderr, close: async () => daemon.close() };
    try {
      await fetch(origin + "/style.css");
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  const response = await fetch(origin + "/runs");
  await response.text();
  return {
    daemon, origin, status: response.status,
    close: async () => {
      web.kill();
      await once(web, "exit");
      daemon.close();
    },
  };
}

test("the service reads <database>.sock from CENTURION_DATABASE, config.toml and the default home", async () => {
  const dir = await home();
  try {
    await mkdir(join(dir, "env"), { recursive: true });
    await mkdir(join(dir, "state"), { recursive: true });
    await mkdir(join(dir, "data"), { recursive: true });
    // CENTURION_DATABASE
    let web = await serve({ CENTURION_HOME: dir, CENTURION_DATABASE: join(dir, "env", "e.db") }, join(dir, "env", "e.db.sock"));
    try {
      assert.equal(web.status, 200);
      assert.ok(web.daemon.seen.some((frame) => frame.op === "run.list"));
    } finally {
      await web.close();
    }
    // config.toml's database, relative to the home
    await writeFile(join(dir, "config.toml"), '[daemon]\ndatabase = "state/runs.db"\n');
    web = await serve({ CENTURION_HOME: dir }, join(dir, "state", "runs.db.sock"));
    try {
      assert.equal(web.status, 200);
      assert.ok(web.daemon.seen.some((frame) => frame.op === "run.list"));
    } finally {
      await web.close();
    }
    // the default, <home>/data/centurion.db
    await rm(join(dir, "config.toml"));
    web = await serve({ CENTURION_HOME: dir }, join(dir, "data", "centurion.db.sock"));
    try {
      assert.equal(web.status, 200);
      assert.ok(web.daemon.seen.some((frame) => frame.op === "run.list"));
    } finally {
      await web.close();
    }
    // the default home is ~/.centurion under HOME
    await mkdir(join(dir, ".centurion", "data"), { recursive: true });
    web = await serve({ HOME: dir }, join(dir, ".centurion", "data", "centurion.db.sock"));
    try {
      assert.equal(web.status, 200);
      assert.ok(web.daemon.seen.some((frame) => frame.op === "run.list"));
    } finally {
      await web.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the service fails at start when config.toml cannot be read", async () => {
  const dir = await home();
  try {
    await writeFile(join(dir, "config.toml"), "[daemon]\ndatabase = [1]\n");
    const web = await serve({ CENTURION_HOME: dir }, join(dir, "unused.sock"));
    try {
      assert.match(web.exited ?? "", /config\.toml:2: an array/);
    } finally {
      await web.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the workspace owns home and graph links while run queries and specialist pages remain available", async () => {
  const dir = await home();
  const socket = join(dir, "viewer.sock");
  const web = await serve({ EXPLORER_SOCKET: socket }, socket);
  try {
    const root = await fetch(web.origin);
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    const html = await root.text();
    assert.match(html, /data-standalone/);
    assert.equal(await (await fetch(web.origin + "/prototype")).text(), html);
    const history = await (await fetch(web.origin + "/runs")).text();
    assert.match(history, /workspace-shell.css/);
    assert.match(history, /href="\/#view=Overview"/);
    const run = await fetch(web.origin + "/?id=example", { redirect: "manual" });
    assert.equal(run.headers.get("location"), "/runs/example");
    for (const path of ["/classic", "/flow-ui.js", "/flow-ui.css"]) {
      assert.equal((await fetch(web.origin + path)).status, 404);
    }
  } finally {
    await web.close();
    await rm(dir, { recursive: true, force: true });
  }
});
