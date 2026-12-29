import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { fakeDaemon } from "./fake-daemon.mjs";

const frame = (value) => {
  const bytes = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length);
  return Buffer.concat([header, bytes]);
};

test("a client that leaves while the fake daemon writes to it does not end the fake", async (t) => {
  const dir = await mkdtemp("/tmp/explorer-fd-");
  const socket = join(dir, "d.sock");
  const daemon = await fakeDaemon(socket, { workspace: { watch: () => ({ events: [] }) } });
  t.after(async () => {
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 20; i++) {
    const client = connect(socket);
    await once(client, "connect");
    client.write(Buffer.concat([frame({ type: "hello" }), frame({ type: "request", id: "1", op: "centurion.workspace.watch", args: {} })]));
    await once(client, "data");
    while (!daemon.watching()) await new Promise(setImmediate);
    client.destroy();
    // The fake has not yet seen the client go, so it writes to a closed socket.
    daemon.emit("x".repeat(1024 * 1024));
    while (daemon.watching()) await new Promise(setImmediate);
  }
  assert.equal(daemon.watching(), 0);
});
