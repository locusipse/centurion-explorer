import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";
import { query } from "../../dist/engine.js";

for (const reducedMotion of [false, true])
  test(
    "a waiting stage follows through completion with reduced motion " +
      reducedMotion,
    { timeout: 60000 },
    () =>
      withExplorer(
        async ({ dir, cli, page, origin, socket }) => {
          const script = join(dir, "review.lua");
          await writeFile(
            script,
            'workflow.sleep("prepare-report", 1)\nworkflow.complete(workflow.interact("review-report",[[{"version":1,"type":"approval","prompt":"Publish the report?"}]]))',
          );
          const { id } = await cli(
            "script",
            "run",
            script,
            "--engine-version",
            "lua-5.5-v8",
          );
          const path = origin + "/runs/" + id;
          await page.goto(path);
          await Promise.all([
            page.waitForNavigation(),
            page.click('a[href$="/flow"]'),
          ]);
          const wait = (selector) =>
            page.waitForSelector("#host >>> " + selector);
          await (await wait(".card.Waiting")).click();
          assert.match(
            await page.$eval("#host >>> #inspect", (n) => n.textContent),
            /review-report/,
          );
          assert.equal(
            await page.$eval(
              "#host >>> .card.Waiting .cardfoot svg",
              (n) => getComputedStyle(n).animationName,
            ),
            reducedMotion ? "none" : "pending-stage",
          );
          assert.ok(await wait(".world path[marker-end]"));
          await (await wait('[data-act="view:Decisions"]')).click();
          await page.waitForFunction(() =>
            document
              .querySelector("#host")
              .shadowRoot.querySelector(".decisions")
              ?.textContent.includes("Publish the report"),
          );
          await (await wait('[data-act="view:Graph"]')).click();
          if (!reducedMotion && process.env.EXPLORER_SCREENSHOT_DIR) {
            await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, {
              recursive: true,
            });
            await page.screenshot({
              path: join(process.env.EXPLORER_SCREENSHOT_DIR, "live-stage.png"),
            });
          }
          const { interactions } = await query(socket, "local", "run.get", {
            run_id: id,
          });
          await cli("interaction", "answer", interactions[0].id, "approve");
          await wait(".card.Answered");
          assert.match(
            await page.$eval("#host >>> #inspect", (el) => el.textContent),
            /Answered/,
          );
          assert.equal(await page.$("#host >>> .card.Waiting"), null);
          await page.click('#host >>> [aria-label="Close inspector"]');
          assert.equal(
            await page.$eval("#host >>> #inspect", (el) => el.hidden),
            true,
          );
          await page.goto(path + "/flow");
          await wait(".card.Answered");
          assert.equal(
            await page.$$eval("#host >>> #outline .stage", (els) => els.length),
            4,
          );
        },
        undefined,
        { reducedMotion },
      ),
  );
