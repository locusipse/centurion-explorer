import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { streamHistory } from "../dist/stream.js";

test(
  "follow resumes at the cursor, skips duplicates and releases the daemon socket when the browser leaves",
  { timeout: 5000 },
  async (t) => {
    const dir = await mkdtemp("/tmp/explorer-stream-"),
      path = join(dir, "daemon.sock");
    t.after(() => rm(dir, { recursive: true, force: true }));
    let followArgs;
    let closed;
    const released = new Promise((resolve) => {
      closed = resolve;
    });
    const daemon = createServer((socket) => {
      function send(msg) {
        const body = Buffer.from(JSON.stringify(msg)),
          header = Buffer.alloc(4);
        header.writeUInt32BE(body.length);
        socket.write(Buffer.concat([header, body]));
      }
      let pending = Buffer.alloc(0);
      socket.on("data", (data) => {
        pending = Buffer.concat([pending, data]);
        while (
          pending.length >= 4 &&
          pending.length >= 4 + pending.readUInt32BE()
        ) {
          const end = 4 + pending.readUInt32BE(),
            msg = JSON.parse(pending.subarray(4, end));
          pending = pending.subarray(end);
          if (msg.type === "hello")
            send({
              type: "welcome",
              protocol: 1,
              ops: ["run.get", "run.follow"],
            });
          if (msg.op === "run.get")
            send({
              type: "response",
              id: 1,
              result: {
                run: { status: "waiting_signal", last_event_sequence: 6 },
              },
            });
          if (msg.op === "run.follow") {
            followArgs = msg.args;
            socket.once("close", closed);
            for (const sequence of [5, 6])
              send({
                type: "event",
                id: 1,
                data: { sequence, type: "workflow.test" },
              });
          }
        }
      });
    });
    daemon.listen(path);
    await once(daemon, "listening");
    t.after(() => daemon.close());
    const server = httpServer((req, res) =>
      streamHistory(res, path, "local", "r", 5),
    );
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const abort = new AbortController();
    try {
      const response = await fetch(
        "http://127.0.0.1:" + server.address().port,
        { signal: abort.signal },
      );
      let text = "";
      for await (const chunk of response.body) {
        text += Buffer.from(chunk).toString();
        if (text.includes("id: 6")) break;
      }
      assert.match(text, /id: 6/);
      assert.doesNotMatch(text, /id: 5/);
      assert.deepEqual(followArgs, {
        run_id: "r",
        after_sequence: 5,
        until_settled: false,
      });
    } finally {
      abort.abort();
    }
    await released;
  },
);
