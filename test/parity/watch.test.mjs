import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { query } from "../../dist/engine.js";
import { withExplorer } from "../acceptance/explorer.mjs";

test("terminal and browser agree before and after approval", { timeout: 45000 }, () =>
  withExplorer(async ({ dir, cli, page, origin, socket }) => {
    const script = join(dir, "review.lua");
    await writeFile(script,
      'workflow.complete(workflow.interact("approval",[[{"version":1,"type":"approval","prompt":"Publish the report?"}]]))');
    const { id } = await cli("script", "run", script);
    await page.goto(origin + "/runs/" + id);
    const viewer = spawn(process.env.CENTURION_WORKFLOW, [
      "--database", join(dir, "runs.db"), "run", "watch", id,
    ], { stdio: ["ignore", "pipe", "inherit"], timeout: 30000 });
    const lines = createInterface({ input: viewer.stdout });
    const closed = once(viewer, "close");
    const events = [];
    let approved = false, result, status;
    try {
      for await (const line of lines) {
        const event = line.match(/^\s*(\d+)  (\S+)$/);
        if (event) events.push([Number(event[1]), event[2]]);
        if (line.startsWith("Status   ")) status = line.slice(9);
        if (line.startsWith("Result   ")) result = JSON.parse(line.slice(9));
        if (!approved && line === "Awaiting approval   Publish the report?") {
          assert.equal(status, "waiting_user");
          await page.waitForSelector('#overview [data-state="waiting_user"]');
          assert.match(await page.$eval("#overview", el => el.innerText),
            /Awaiting approval\s+Publish the report\?/);
          const detail = await query(socket, "local", "run.get", { run_id: id });
          await cli("interaction", "answer", detail.interactions[0].id, "approve");
          approved = true;
        }
      }
      assert.deepEqual(await closed, [0, null]);
      assert.ok(approved);
      assert.equal(status, "completed");
      await page.waitForSelector('#overview [data-state="completed"]');
      await page.waitForFunction(() => document.querySelector("#connection").textContent === "History complete");
      const rows = await page.$$eval("#events details", elements => elements.map(el => [
        Number(el.id.slice(6)), el.querySelector("summary").innerText,
      ]));
      assert.deepEqual(events.map(([seq]) => seq), rows.map(([seq]) => seq));
      for (const [i, [, type]] of events.entries()) assert.ok(rows[i][1].includes(type));
      const browserResult = await page.$$eval("#overview details", elements =>
        JSON.parse(elements.find(el => el.querySelector("summary").textContent === "Result").querySelector("pre").textContent));
      assert.deepEqual(result, browserResult);
    } finally {
      viewer.kill();
      lines.close();
    }
  })
);
