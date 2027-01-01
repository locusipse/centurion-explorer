import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";

// On macOS a server may bind 127.0.0.1 beside one that listens on all addresses, and would take its connections.
for (const address of ["127.0.0.1", "0.0.0.0", "::"])
  test("a port taken on " + address + " ends the server with one line that names the port and PORT", async (t) => {
    const dir = await mkdtemp("/tmp/explorer-port-");
    const holder = createServer();
    holder.listen(0, address);
    await once(holder, "listening");
    t.after(async () => {
      holder.close();
      await rm(dir, { recursive: true, force: true });
    });
    const port = holder.address().port;
    const control = join(dir, "control.sock");
    const web = spawn(process.execPath, ["dist/server.js"], {
      env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: join(dir, "none.sock"), EXPLORER_HOSTED_CONFIG: "",
        EXPLORER_DAEMON_COMMAND: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", CTRN_CONTROL: control },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10000,
    });
    let out = "", errors = "";
    web.stdout.on("data", (chunk) => (out += chunk));
    web.stderr.on("data", (chunk) => (errors += chunk));
    const [code] = await once(web, "close");
    assert.equal(code, 1);
    assert.equal(errors, "Port " + port + " on 127.0.0.1 is already in use. Set PORT to another port.\n");
    assert.equal(out, "");
    await assert.rejects(access(control), { code: "ENOENT" }, "the control socket is not left behind");
  });

// Port 4317 is taken here, by this test or by whatever already holds it, so a server that uses the default says so and ends.
test("an empty PORT counts as not set: the server takes the default port", async (t) => {
  const dir = await mkdtemp("/tmp/explorer-port-");
  const holder = createServer();
  holder.on("error", (error) => assert.equal(error.code, "EADDRINUSE"));
  holder.listen(4317, "127.0.0.1");
  await new Promise((resolve) => holder.once("listening", resolve).once("error", resolve));
  t.after(async () => {
    holder.close();
    await rm(dir, { recursive: true, force: true });
  });
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: "", EXPLORER_SOCKET: join(dir, "none.sock"), EXPLORER_HOSTED_CONFIG: "",
      EXPLORER_DAEMON_COMMAND: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", CTRN_CONTROL: "" },
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 10000,
  });
  let errors = "";
  web.stderr.on("data", (chunk) => (errors += chunk));
  const [code] = await once(web, "close");
  assert.deepEqual({ code, errors }, { code: 1, errors: "Port 4317 on 127.0.0.1 is already in use. Set PORT to another port.\n" });
});
