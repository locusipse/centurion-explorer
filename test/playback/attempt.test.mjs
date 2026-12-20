import assert from "node:assert/strict";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "../acceptance/explorer.mjs";
import { query } from "../../dist/engine.js";

for (const policy of ["full", "metadata"]) {
  test(
    "recorded retry with " + policy + " capture",
    { timeout: 60000 },
    async () => {
      assert.ok(
        process.env.CENTURION_PLAYBACK_FIXTURE,
        "Set CENTURION_PLAYBACK_FIXTURE to the generated fixture directory",
      );
      const source = join(process.env.CENTURION_PLAYBACK_FIXTURE, policy);
      await withExplorer(
        async ({ page, origin, socket }) => {
          const {
            runs: [run],
          } = await query(socket, "local", "run.list", { status: "all" });
          assert.equal(run.status, "completed");
          const { calls } = await query(socket, "local", "run.effects", {
            run_id: run.id,
          });
          assert.equal(calls.length, 2);
          assert.notEqual(calls[0].attempt_id, calls[1].attempt_id);
          await page.goto(origin + "/runs/" + run.id + "/flow");
          const wait = selector => page.waitForSelector("#host >>> " + selector);
          await (await wait('#outline button[title*="capture"]')).click();
          await (await wait('[data-act="tab:Attempts"]')).click();
          await page.waitForFunction(() => document.querySelector("#host").shadowRoot.querySelectorAll(".attempt").length === 2);
          for (const [i,call] of calls.entries()) {
            const attempt = (await page.$$("#host >>> .attempt"))[i];
            const text = await attempt.evaluate(el=>el.textContent);
            assert.ok(text.includes(call.attempt_id));
            assert.match(text, policy==="full" ? /full capture/i : /metadata|not captured/i);
            await (await attempt.$(".call-row")).click();
            await (await wait('[data-act="tab:Input"]')).click();
            if (policy === "full") {
              await (await wait('#body [data-act="format:JSON"]')).click();
              const raw=await page.$eval("#host >>> #body article",el=>el.textContent);
              assert.ok(raw.includes(JSON.stringify(call.input,null,2)));
            } else assert.equal(await page.$("#host >>> #body article"),null);
            await (await wait('[data-act="tab:Attempts"]')).click();
          }
          for (const call of calls) {
            const pane = origin + "/runs/" + run.id + "/terminals/closed-session?attempt=" + call.attempt_id;
            assert.equal((await page.goto(pane)).status(), 200);
            assert.equal((await page.reload()).status(), 200);
            assert.match(await page.$eval("#terminal-state", (node) => node.textContent), /no longer live.*Outcome:/);
            if (policy === "metadata") {
              assert.match(await page.$eval("#terminal-state", (node) => node.textContent), /Metadata only by capture policy/);
              assert.equal(await page.$("#terminal-replay"), null);
            } else {
              assert.ok((await page.$eval("#terminal-replay", (node) => node.href)).endsWith("/recordings/" + call.id));
            }
          }
          const missing = origin + "/runs/" + run.id + "/terminals/closed-session?attempt=wrong-attempt";
          assert.equal((await fetch(missing)).status, 404);
          const logs = origin + "/runs/" + run.id + "/logs";
          await page.goto(logs);
          const retry = calls[1].attempt_id;
          await page.click('a[href$="#attempt-' + retry + '"]');
          assert.equal(await page.$eval(":target h3 small", (el) => el.textContent), retry);
          if (process.env.EXPLORER_SCREENSHOT_DIR && policy === "full") {
            await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
            await page.screenshot({ path: join(process.env.EXPLORER_SCREENSHOT_DIR, "retry-logs.png") });
          }
          if (policy === "metadata") {
            assert.equal(
              await page.$$eval(
                ".attempt",
                (rows) =>
                  rows.filter((row) =>
                    row.innerText.includes("Metadata only by capture policy"),
                  ).length,
              ),
              2,
            );
            assert.equal(await page.$("a[href*='/recordings/']"), null);
            const direct = await (
              await fetch(logs + "/recordings/" + calls[0].id)
            ).text();
            assert.ok(!direct.includes('id="terminal-output"'));
            return;
          }
          for (const [i, expected] of [
            "Missing report",
            "Report ready",
          ].entries()) {
            await page.click('a[href$="/recordings/' + calls[i].id + '"]');
            await page.waitForSelector(".ap-overlay-start");
            await page.click(".ap-overlay-start");
            await page.waitForFunction(
              (text) =>
                document
                  .querySelector("#terminal-player")
                  .textContent.includes(text),
              {},
              expected,
            );
            const screen = await page.$eval(
              "#terminal-player",
              (el) => el.textContent,
            );
            assert.ok(!screen.includes(i ? "Missing report" : "Report ready"));
            if (process.env.EXPLORER_SCREENSHOT_DIR) {
              await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, {
                recursive: true,
              });
              await page.screenshot({
                path: join(
                  process.env.EXPLORER_SCREENSHOT_DIR,
                  "attempt-" + (i + 1) + ".png",
                ),
              });
            }
            await page.click('a[href*="#call-"]');
            await page.waitForSelector("#call-" + calls[i].id);
            assert.equal(new URL(page.url()).hash, "#call-" + calls[i].id);
          }
        },
        ({ dir }) =>
          copyFile(join(source, "centurion.db"), join(dir, "runs.db")),
        { recordingsDirectory: source, terminalSocket: join(source, "closed.sock") },
      );
    },
  );
}
