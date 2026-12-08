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
          await page.waitForSelector(".stage-button .pulsing");
          const waiting = await page.$(".stage-button:has(.pulsing)");
          await waiting.click();
          await page.waitForFunction(() =>
            document
              .querySelector(".stage-inspector")
              ?.textContent.includes("review-report"),
          );
          assert.equal(
            await page.$eval(
              ".stage-button .pulsing",
              (el) => getComputedStyle(el, "::before").animationName,
            ),
            reducedMotion ? "none" : "stage-pulse",
          );
          await page.waitForFunction(() =>
            document
              .querySelector(".stage-inspector")
              .innerText.includes("Publish the report"),
          );
          assert.ok(await page.$(".react-flow__edge-path"));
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
          await page.waitForFunction(
            () =>
              document.querySelector(".flow-caption strong").textContent ===
              "Finished",
          );
          assert.match(
            await page.$eval(".stage-inspector", (el) => el.textContent),
            /Answered/,
          );
          assert.equal(await page.$(".stage-button .pulsing"), null);
          await page.click('button[aria-label="Close stage details"]');
          assert.equal(await page.$(".stage-inspector"), null);
          await page.goto(path + "/flow");
          await page.waitForFunction(
            () =>
              document.querySelector(".flow-caption strong")?.textContent ===
              "Finished",
          );
          assert.equal(
            await page.$$eval(".stage-button", (els) => els.length),
            4,
          );
        },
        undefined,
        { reducedMotion },
      ),
  );
