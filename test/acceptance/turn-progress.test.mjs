import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";

// Streaming model turns against a real Centurion (Centurion ADR-0116 section 10, change P-110). The daemon runs a one-turn
// bundle on the vendor `anthropic` against a fake Messages API on 127.0.0.1, named by `[anthropic] base_url` in a scratch
// Centurion home, with a key that is not a real one. The fake streams a thinking block and then holds the reply; while it
// holds, the capability writes the turn's progress row to Centurion's store, `centurion turn progress` lists it, and the run
// page shows it. When the reply ends, the row is gone and the page says the run has finished. Set CENTURION_BIN to a Centurion
// build that has `turn progress`. No model is called.
const host = process.env.CENTURION_BIN;

const event = (data) => "event: " + data.type + "\ndata: " + JSON.stringify(data) + "\n\n";

/** A fake Messages API: one reply, held after its thinking block until `release` is called. */
async function fakeApi() {
  let release;
  const released = new Promise((resolve) => (release = resolve));
  const bodies = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    bodies.push({ headers: req.headers, body: JSON.parse(body) });
    res.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_test" });
    res.write(event({ type: "message_start", message: { id: "msg_1", type: "message", role: "assistant",
      model: "claude-opus-5-5", content: [], usage: { input_tokens: 40, cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0, output_tokens: 1 } } }));
    res.write(event({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } }));
    // Deltas once a second until released, so the progress row is written and kept fresh.
    const ticking = setInterval(() => res.write(event({ type: "content_block_delta", index: 0,
      delta: { type: "thinking_delta", thinking: "considering " } })), 1000);
    await released;
    clearInterval(ticking);
    res.write(event({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "c2ln" } }));
    res.write(event({ type: "content_block_stop", index: 0 }));
    res.write(event({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }));
    res.write(event({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "teal" } }));
    res.write(event({ type: "content_block_stop", index: 1 }));
    res.write(event({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30 } }));
    res.end(event({ type: "message_stop" }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: "http://127.0.0.1:" + server.address().port, release, bodies, close: () => server.close() };
}

test("a streaming anthropic turn shows on its run page while it streams, and is gone when it ends", { timeout: 180000 }, async () => {
  assert.ok(host, "Set CENTURION_BIN to a Centurion build that has turn progress");
  process.env.CENTURION_WORKFLOW = host;
  const api = await fakeApi();
  const home = await mkdtemp("/tmp/explorer-home-");
  const saved = { home: process.env.CENTURION_HOME, key: process.env.ANTHROPIC_API_KEY };
  await writeFile(join(home, "config.toml"), "[anthropic]\nbase_url = \"" + api.url + "\"\n");
  process.env.CENTURION_HOME = home;
  process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-a-key";
  try {
    await withExplorer(
      async ({ cli, page, origin }) => {
        // Through the daemon, so the turn streams there and writes its row.
        const started = await cli("run", "start", "api-turn", "--input", "{}");
        await page.goto(origin + "/runs/" + started.id);
        await page.waitForSelector("#turns-rows tr", { timeout: 60000 });
        const row = await page.$eval("#turns-rows tr", (el) => [...el.cells].map((cell) => cell.textContent));
        assert.equal(row[0], started.id);
        assert.match(row[1], / · attempt /);
        assert.equal(row[2], "claude-opus-5-5");
        assert.match(row[3], /^\d[\d,]*$/);
        assert.equal(row[4], "thinking");
        assert.match(await page.$eval("#turns-state", (el) => el.textContent), /^1 turn streaming$/);
        // The command the page reads lists the same row, and the key went to the API, never to the page.
        const listed = await cli("turn", "progress", started.id);
        assert.equal(listed.format, "centurion.turn_progress.v1");
        assert.equal(listed.turns.length, 1);
        assert.equal(api.bodies[0].headers["x-api-key"], "sk-ant-test-not-a-key");
        assert.doesNotMatch(await page.content(), /sk-ant-test/);
        // The row is live: the output token estimate grows as thinking streams, without a reload.
        const first = Number(row[3].replaceAll(",", ""));
        await page.waitForFunction((seen) => Number(document.querySelector("#turns-rows tr")?.cells[3].textContent.replaceAll(",", "")) > seen,
          { timeout: 30000 }, first);
        if (process.env.EXPLORER_SCREENSHOT_DIR) {
          await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
          await page.screenshot({ path: join(process.env.EXPLORER_SCREENSHOT_DIR, "streaming-turns.png"), fullPage: true });
        }

        api.release();
        await page.waitForFunction(() => document.querySelector("#turns-state")?.textContent === "The run has finished.",
          { timeout: 60000 });
        assert.equal(await page.$$eval("#turns-rows tr", (rows) => rows.length), 0);
        assert.deepEqual((await cli("turn", "progress", started.id)).turns, []);
        const shown = await cli("run", "show", started.id);
        assert.equal(shown.status ?? shown.run?.status, "completed", JSON.stringify(shown));
      },
      async ({ dir, cli }) => {
        const bundle = join(dir, "api-turn");
        await mkdir(bundle);
        await writeFile(join(bundle, "bundle.json"), JSON.stringify({
          schema_version: 1, name: "api-turn", version: 1, entry: "main.lua", lua_version: "5.5", engine_version: "lua-5.5-v11",
          input_contract: { schema_version: 1, additional_properties: false, required: {} },
          authorized_principals: ["local"],
          grants: [{ capability: "turn.call", limits: { vendors: ["anthropic"], models: { anthropic: ["claude-opus-5-5"] },
            efforts: { anthropic: ["low"] }, max_budget_usd: 1, max_deadline_ms: 120000 } }],
        }));
        await writeFile(join(bundle, "main.lua"), [
          'local wf = require("centurion.workflow")',
          "local reply = wf.model({",
          '  vendor = "anthropic", model = "claude-opus-5-5", effort = "low",',
          '  messages = { { role = "user", content = { { type = "text", text = "What colour?" } } } },',
          "  deadline_ms = 60000,",
          "})",
          "return workflow.complete(json.encode(reply))",
          "",
        ].join("\n"));
        // In-process: no daemon serves the database yet, and none is to be started for the install.
        await cli("--daemon", "never", "bundle", "install", bundle);
      },
      { centurion: host },
    );
  } finally {
    api.release();
    api.close();
    for (const [name, value] of [["CENTURION_HOME", saved.home], ["ANTHROPIC_API_KEY", saved.key]])
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    await rm(home, { recursive: true, force: true });
  }
});
