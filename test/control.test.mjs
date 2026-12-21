import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { once } from "node:events";
import { retireWhenIdle } from "../dist/server-idle.js";

async function request(path, command) {
  const client = connect(path);
  client.write(command + "\n");
  let reply = "";
  for await (const data of client) reply += data;
  return reply && JSON.parse(reply);
}

for (const timeout of [0, 300000]) {
  test(`private status and targeted shutdown (idle ${timeout})`, async (t) => {
    const path = `/tmp/ctrn-test-${process.pid}-${timeout}.sock`;
    const server = createServer();
    t.after(() => server.close());
    process.env.CTRN_CONTROL = path;
    retireWhenIdle(server, timeout, () => {});
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const before = await request(path, "status");
    assert.equal(before.pid, process.pid);
    assert.equal(await request(path, "stop 1"), "");
    assert.ok(server.listening);
    await new Promise(resolve => setTimeout(resolve, 50));
    const after = await request(path, "status");
    if (timeout) assert.ok(after.retires_in_ms <= before.retires_in_ms - 30);
    else assert.equal(after.retires_in_ms, -2);
    assert.equal((await request(path, "stop " + process.pid)).pid, process.pid);
    assert.equal(server.listening, false);
  });
}
