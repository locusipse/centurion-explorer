import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { query } from "../../dist/engine.js";
import { withExplorer } from "./explorer.mjs";

test(
  "an operator finds an older failure by page, status and exact ID",
  { timeout: 120000 },
  () =>
    withExplorer(async ({ dir, cli, page, origin, socket }) => {
      const failed = join(dir, "release.lua"),
        done = join(dir, "report.lua");
      await writeFile(failed, 'workflow.fail([[{"code":"review_failed"}]])');
      await writeFile(done, 'workflow.complete([[{"result":"ok"}]])');
      const start = async (file, scope = "local") =>
        (
          await cli(
            "--principal",
            scope,
            "script",
            "run",
            file,
            "--engine-version",
            "lua-5.5-v7",
          )
        ).id;
      const failureId = await start(failed);
      for (let i = 0; i < 50; i++) await start(done);
      const privateId = await start(done, "other");
      const expected = await query(socket, "local", "run.list", {
        status: "all",
        limit: 100,
      });
      const ids = expected.runs.map((run) => run.id);
      assert.equal(ids.length, 51);
      assert.equal(ids.at(-1), failureId);
      assert.ok(!ids.includes(privateId));
      await page.goto(origin + "/runs");
      const displayed = () =>
        page.$$eval("tbody small", (els) => els.map((e) => e.textContent));
      const click = (selector) =>
        Promise.all([page.waitForNavigation(), page.click(selector)]);
      assert.deepEqual(await displayed(), ids.slice(0, 50));
      await click('a[href*="after="]');
      assert.deepEqual(await displayed(), ids.slice(50));
      if (process.env.EXPLORER_SCREENSHOT_DIR) {
        await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.EXPLORER_SCREENSHOT_DIR, "older-runs.png"),
        });
      }
      await page.select("select[name=status]", "failed");
      await click("form:has(select) button");
      assert.equal(new URL(page.url()).searchParams.has("after"), false);
      assert.deepEqual(await displayed(), [failureId]);
      await page.goto(origin + "/runs");
      await page.type("input[name=id]", failureId);
      await click("form:has(input[name=id]) button");
      assert.equal(page.url(), origin + "/runs/" + failureId);
      await page.waitForSelector('#overview [data-state="failed"]');
      assert.equal(await page.$('main a[href^="/bundles/"]'), null);
      assert.match(
        await page.$eval("#overview", (el) => el.textContent),
        /review_failed/,
      );
      assert.equal(
        (await page.goto(origin + "/runs/" + privateId)).status(),
        404,
      );
    }),
);
