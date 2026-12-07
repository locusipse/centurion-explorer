import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { listTerminals, readTerminal } from "../dist/terminal.js";

async function withSocket(response, callback) {
  const root = await mkdtemp("/tmp/explorer-terminal-wire-");
  const path = join(root, "terminals.sock");
  const server = createServer((peer) => {
    peer.once("data", () => peer.end(response()));
  });
  try {
    server.listen(path);
    await once(server, "listening");
    await chmod(path, 0o600);
    await callback(path);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

test("live terminal discovery rejects a row that belongs to another run", async () => {
  await withSocket(
    () => JSON.stringify({ result: { terminals: [{
      run_id: "other-run", session_id: "session-id",
      activity_id: "activity-id", attempt_id: "attempt-id",
    }] } }) + "\n",
    async (path) => assert.rejects(listTerminals(path, "run-id"), /Invalid terminal list/),
  );
});

test("the local terminal adapter discards content on a withheld frame", async () => {
  await withSocket(
    () => JSON.stringify({ result: {
      state: "withheld", screen: { text: "should stay private" },
    } }) + "\n",
    async (path) => assert.deepEqual(await readTerminal(path, "session-id", 0), { state: "withheld" }),
  );
});

test("the adapter refuses a socket accessible to another user and an oversized response", async () => {
  await withSocket(
    () => "x".repeat(256 * 1024 + 1) + "\n",
    async (path) => {
      await assert.rejects(listTerminals(path, "run-id"), /Terminal feed unavailable/);
      await chmod(path, 0o666);
      await assert.rejects(listTerminals(path, "run-id"), /Terminal feed unavailable/);
    },
  );
});
