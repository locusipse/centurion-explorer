import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";

const { version } = JSON.parse(await readFile("package.json", "utf8"));

/**
 * Runs the program with arguments. The port is free and a started server would keep running until the timeout, so an exit
 * shows that none was started. The daemon setting is one that stops a start, so the arguments are read before the settings.
 */
async function run(t, ...args) {
  return start(t, args);
}

/** As `run`, with more settings, and with `closed` a reader of stdout that has gone before anything is written. */
async function start(t, args, { env = {}, closed = false } = {}) {
  const dir = await mkdtemp("/tmp/explorer-cli-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const holder = createServer();
  holder.listen(0, "127.0.0.1");
  await once(holder, "listening");
  const port = holder.address().port;
  holder.close();
  await once(holder, "close");
  const control = join(dir, "control.sock");
  const web = spawn(process.execPath, ["dist/server.js", ...args], {
    env: { ...process.env, PORT: String(port), HOME: dir, CENTURION_HOME: dir, EXPLORER_SOCKET: "", EXPLORER_HOSTED_CONFIG: "",
      EXPLORER_DAEMON_COMMAND: "relative", OTEL_EXPORTER_OTLP_ENDPOINT: "", CTRN_CONTROL: control, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10000,
  });
  let out = "", errors = "";
  if (closed) web.stdout.destroy();
  else web.stdout.on("data", (chunk) => (out += chunk));
  web.stderr.on("data", (chunk) => (errors += chunk));
  const [code] = await once(web, "close");
  await assert.rejects(access(control), { code: "ENOENT" }, "no control socket is made");
  return { code, out, errors, port };
}

for (const flag of ["--help", "-h"])
  test(flag + " prints what Explorer does, its settings and its address, and starts nothing", async (t) => {
    const { code, out, errors, port } = await run(t, flag);
    assert.equal(code, 0);
    assert.equal(errors, "");
    assert.match(out, /^Usage: centurion-explorer \[--help \| --version\]\n/);
    assert.match(out, /workflow runs/);
    assert.ok(out.includes("http://127.0.0.1:" + port + "/"));
    for (const name of ["PORT", "EXPLORER_SOCKET", "EXPLORER_DAEMON_COMMAND", "CENTURION_HOME", "OTEL_EXPORTER_OTLP_ENDPOINT"])
      assert.match(out, new RegExp("\\b" + name + "\\b"));
  });

test("--version prints the version of package.json and starts nothing", async (t) => {
  const { code, out, errors } = await run(t, "--version");
  assert.deepEqual({ code, out, errors }, { code: 0, out: "centurion-explorer " + version + "\n", errors: "" });
});

for (const args of [["serve"], ["--port", "1"], ["--help", "--verbose"]])
  test("the unknown argument in `" + args.join(" ") + "` prints usage to stderr and exits 2", async (t) => {
    const { code, out, errors } = await run(t, ...args);
    assert.equal(code, 2);
    assert.equal(out, "");
    assert.match(errors, /^Unknown argument: (serve|--port|--verbose)\n\nUsage: centurion-explorer /);
  });

test("an empty PORT counts as not set in the address of the usage", async (t) => {
  const { code, out } = await start(t, ["--help"], { env: { PORT: "" } });
  assert.equal(code, 0);
  assert.ok(out.includes("http://127.0.0.1:4317/"), out);
});

test("output longer than a pipe holds arrives whole", async (t) => {
  const long = "x".repeat(100_000);
  const { code, errors } = await run(t, long);
  assert.equal(code, 2);
  assert.ok(errors.startsWith("Unknown argument: " + long + "\n\nUsage: "), "cut at " + errors.length);
  assert.ok(errors.endsWith("beyond this machine\n"), "cut at " + errors.length);
});

test("a reader that has closed gets no stack trace", async (t) => {
  const { code, errors } = await start(t, ["--help"], { closed: true });
  assert.deepEqual({ code, errors }, { code: 0, errors: "" });
});
