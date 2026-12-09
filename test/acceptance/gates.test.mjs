import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";
import { query } from "../../dist/engine.js";

// The read side of EX21: a run waiting on a `[gate spec]` question shows the gate and the commands that
// answer it. Explorer offers no way to answer from the browser.
test(
  "a pending gate shows its commands on the run page and in the stage panel, and offers no way to answer",
  { timeout: 60000 },
  () =>
    withExplorer(async ({ dir, cli, page, origin, socket }) => {
      const prompt = "[gate spec] Approve <b>the spec</b>?";
      const script = join(dir, "gate.lua");
      await writeFile(
        script,
        'workflow.sleep("prepare", 1)\nworkflow.complete(workflow.interact("gate-1", [[' +
          JSON.stringify({ version: 1, type: "question", prompt }) +
          "]]))",
      );
      const { id } = await cli("script", "run", script, "--engine-version", "lua-5.5-v8");
      const run = id;
      let interaction;
      for (let i = 0; i < 100 && !interaction; i++) {
        const { interactions } = await query(socket, "local", "run.get", { run_id: run });
        interaction = interactions[0]?.id;
        if (!interaction) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.ok(interaction, "the run is waiting on the gate");

      const text = (selector) => page.$eval(selector, (el) => el.innerText);
      await page.goto(origin + "/runs/" + run);
      await page.waitForSelector(".pending-work .gate");
      assert.match(await text(".gate h2"), /^Gate spec$/);
      assert.match(await text(".gate-summary"), /^Approve <b>the spec<\/b>\?$/);
      assert.equal(await page.$(".gate-summary b"), null, "the summary is text, not markup");
      const commands = await page.$$eval(".gate-commands code", (els) => els.map((el) => el.textContent));
      assert.deepEqual(commands, [
        "centurion gate approve " + interaction,
        "centurion gate reject " + interaction + " --reason '...'",
        "centurion steer " + run + " '...'",
      ]);
      assert.equal(await page.$("main form button, .gate button, .gate form, .gate input"), null);

      // The same gate in the workflow graph's stage panel.
      await Promise.all([page.waitForNavigation(), page.click('a[href$="/flow"]')]);
      await page.waitForSelector(".stage-button .pulsing");
      await (await page.$(".stage-button:has(.pulsing)")).click();
      await page.waitForSelector(".stage-inspector .gate");
      assert.match(await text(".stage-inspector .gate h2"), /^Gate spec$/);
      assert.deepEqual(
        await page.$$eval(".stage-inspector .gate-commands code", (els) => els.map((el) => el.textContent)),
        commands,
      );
      assert.equal(await page.$(".stage-inspector .gate button, .stage-inspector .gate form"), null);

      // Explorer has no route to answer: a write is refused.
      const post = await fetch(origin + "/runs/" + run, { method: "POST", headers: { Origin: origin } });
      assert.equal(post.status, 405);

      // Answered from the CLI, the gate leaves the page: the interaction is no longer pending.
      await cli("interaction", "answer", interaction, "approve");
      await page.goto(origin + "/runs/" + run);
      assert.equal(await page.$(".gate"), null);
    }),
);
