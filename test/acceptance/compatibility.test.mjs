import assert from "node:assert/strict";
import { get } from "node:http";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { query } from "../../dist/engine.js";
import { withExplorer } from "./explorer.mjs";

// Replay a real run through a protocol-1 peer whose welcome omits run.effects.
// Also exercise a peer that rejects the version handshake.
async function legacyPeer(path, run, events) {
  let compatible = true;
  const server = createServer((socket) => {
    let pending = Buffer.alloc(0);
    function send(value) {
      const bytes = Buffer.from(JSON.stringify(value)),
        header = Buffer.alloc(4);
      header.writeUInt32BE(bytes.length);
      socket.write(Buffer.concat([header, bytes]));
    }
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (
        pending.length >= 4 &&
        pending.length >= 4 + pending.readUInt32BE()
      ) {
        const end = 4 + pending.readUInt32BE(),
          frame = JSON.parse(pending.subarray(4, end));
        pending = pending.subarray(end);
        if (frame.type === "hello") {
          if (compatible)
            send({
              type: "welcome",
              protocol: 1,
              ops: ["run.get", "run.follow"],
            });
          else {
            send({
              type: "error",
              code: "unsupported_protocol",
              message: "no common protocol version",
              supported: [2],
            });
            socket.end();
          }
        } else if (frame.args.run_id !== run.run.id) {
          send({
            type: "response",
            id: frame.id,
            error: { code: "not_found", message: "Unknown run" },
          });
        } else if (frame.op === "run.get") {
          send({ type: "response", id: frame.id, result: run });
        } else if (frame.op === "run.follow") {
          for (const data of events.filter(
            (e) => e.sequence > frame.args.after_sequence,
          ))
            send({ type: "event", id: frame.id, data });
          send({
            type: "end",
            id: frame.id,
            reason: "terminal",
            cursor: run.run.last_event_sequence,
          });
        } else {
          socket.destroy();
        }
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return {
    rejectHandshake() {
      compatible = false;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
test(
  "local access, payload display and daemon compatibility",
  { timeout: 60000 },
  () =>
    withExplorer(async ({ dir, cli, page, origin, socket, stopDaemon }) => {
      await page.goto(origin + "/runs");
      assert.match(await page.$eval("main", (el) => el.textContent), /No runs/);
      const script = join(dir, "receipt.lua");
      await writeFile(script, "workflow.complete(workflow.input())");
      const input = JSON.stringify({ receipt: "<em>review receipt</em>" });
      const { id } = await cli(
        "script",
        "run",
        script,
        "--input",
        input,
        "--wait",
      );
      const { id: privateId } = await cli(
        "--principal",
        "other",
        "script",
        "run",
        script,
        "--input",
        input,
        "--wait",
      );
      const url = origin + "/runs/" + id;
      await page.goto(url);
      await page.waitForFunction(
        () =>
          document.querySelector("#connection").textContent ===
          "History complete",
      );
      assert.match(
        await page.$eval("#overview", (el) => el.textContent),
        /<em>review receipt<\/em>/,
      );
      assert.equal(await page.$("#overview em"), null);
      for (const suffix of ["", "/logs"]) {
        const denied = await fetch(
          origin +
            "/runs/" +
            privateId +
            suffix +
            "?scope=other&socket=ignored",
        );
        const missing = await fetch(origin + "/runs/missing" + suffix);
        assert.equal(denied.status, 404);
        assert.equal(missing.status, 404);
        assert.equal(await denied.text(), await missing.text());
      }
      for (const headers of [
        { Host: "outside.example" },
        { Origin: "http://outside.example" },
      ])
        assert.equal(
          await new Promise((resolve, reject) =>
            get(url, { headers }, (r) => {
              r.resume();
              resolve(r.statusCode);
            }).once("error", reject),
          ),
          403,
        );
      const run = await query(socket, "local", "run.get", { run_id: id });
      const replay = await (await fetch(url + "/events")).text();
      const events = [...replay.matchAll(/^id: \d+\ndata: (.+)$/gm)].map((m) =>
        JSON.parse(m[1]),
      );
      assert.ok(events.length > 0);
      await page.goto("about:blank");
      await stopDaemon();
      const peer = await legacyPeer(socket, run, events);
      try {
        await page.goto(url + "/logs");
        assert.match(
          await page.$eval("main", (el) => el.textContent),
          /does not provide/,
        );
        await page.goto(url);
        await page.waitForFunction(
          () =>
            document.querySelector("#connection").textContent ===
            "History complete",
        );
        assert.equal(
          await page.$$eval("#events details", (els) => els.length),
          events.length,
        );
        assert.equal((await fetch(origin + "/runs/missing/logs")).status, 404);
        peer.rejectHandshake();
        const mismatch = await fetch(url);
        assert.equal(mismatch.status, 502);
        assert.match(await mismatch.text(), /no compatible protocol version/);
      } finally {
        await peer.close();
      }
    }),
);
