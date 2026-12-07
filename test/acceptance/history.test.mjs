import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";
import { query } from "../../dist/engine.js";

test(
  "a viewer holds its place across daemon restart and catches up without duplicate events",
  { timeout: 60000 },
  () =>
    withExplorer(
      async ({ dir, cli, page, origin, socket, stopDaemon, startDaemon }) => {
        const script = join(dir, "review.lua");
        await writeFile(
          script,
          'workflow.complete(workflow.interact("approval",[[{"version":1,"type":"approval","prompt":"Publish the report?"}]]))',
        );
        const { id } = await cli("script", "run", script);
        const url = origin + "/runs/" + id;
        await page.goto(url);
        await page.waitForSelector('#overview [data-state="waiting_user"]');
        const { run, interactions } = await query(socket, "local", "run.get", {
          run_id: id,
        });
        await page.waitForSelector("#event-" + run.last_event_sequence);
        await page.click("#event-1 summary");
        const visible = () =>
          page.$$eval("#events details", (rows) => rows.map((row) => row.id));
        const before = await visible();
        await stopDaemon();
        await page.waitForFunction(() =>
          document
            .querySelector("#connection")
            .textContent.includes("reconnecting"),
        );
        assert.deepEqual(await visible(), before);
        assert.equal((await fetch(origin + "/runs")).status, 503);
        await startDaemon();
        await cli("interaction", "answer", interactions[0].id, "approve");
        await page.waitForSelector('#overview [data-state="completed"]');
        assert.deepEqual(await visible(), before);
        assert.match(
          await page.$eval("#latest", (b) => b.textContent),
          /\d+ newer/,
        );
        if (process.env.EXPLORER_SCREENSHOT_DIR) {
          await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
          await page.screenshot({
            path: join(
              process.env.EXPLORER_SCREENSHOT_DIR,
              "history-catch-up.png",
            ),
          });
        }
        await page.waitForFunction(
          () =>
            document.querySelector("#connection").textContent ===
            "History complete",
        );
        const loading = await page.$eval("#latest", (button) => {
          button.click();
          return document.querySelector("#connection").textContent;
        });
        assert.equal(loading, "Loading history…");
        await page.waitForFunction(
          () =>
            document.querySelector("#connection").textContent ===
            "History complete",
        );
        const after = await visible();
        const replay = await (await fetch(url + "/events")).text();
        assert.deepEqual(
          after,
          [...replay.matchAll(/^id: (\d+)$/gm)].map((m) => "event-" + m[1]),
        );
        const shared = await page.browser().newPage();
        await shared.goto(url + "#event-2");
        await shared.waitForSelector("#event-2[open]");
      },
    ),
);

test(
  "long histories page backward, filter and open an event outside the first window",
  { timeout: 90000 },
  () =>
    withExplorer(async ({ dir, cli, page, origin }) => {
      const script = join(dir, "timers.lua");
      await writeFile(
        script,
        'for i=1,60 do workflow.sleep("step-"..i, 1) end\nworkflow.complete("{}")',
      );
      const { id } = await cli(
        "script",
        "run",
        script,
        "--engine-version",
        "lua-5.5-v8",
        "--wait",
        "--timeout",
        "45",
      );
      const url = origin + "/runs/" + id;
      await page.goto(url);
      await page.waitForFunction(
        () =>
          document.querySelector("#connection").textContent ===
          "History complete",
      );
      const windowIds = () =>
        page.$$eval("#events details", (els) =>
          els.map((e) => Number(e.id.slice(6))),
        );
      const latestIds = await windowIds();
      assert.equal(latestIds.length, 100);
      assert.ok(latestIds[0] > 1);
      await page.click("#older");
      await page.waitForSelector("#event-1");
      await page.type("#event-filter", "timer");
      assert.ok(
        await page.$$eval(
          "#events details:not([hidden])",
          (els) => els.length > 0 && els.length < 100,
        ),
      );
      await page.goto(url + "#event-105");
      await page.waitForSelector("#event-105[open]");
      await page.goto(url + "#event-999999");
      await page.waitForFunction(() =>
        document
          .querySelector("#connection")
          .textContent.includes("unavailable"),
      );
    }),
);
