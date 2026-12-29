import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";
import { manifest } from "../manifest.mjs";

const entry = [
  'local review = require("checks.release")',
  "local input = json.decode(workflow.input())",
  "",
  'if input.channel == "hold" then',
  '  workflow.interact("approve", [[{"version":1,"type":"approval","prompt":"Publish release?"}]])',
  "end",
  "return workflow.complete(json.encode(review.summary(input.channel)))",
].join("\n");
const moduleSource =
  "local M = {}\nfunction M.summary(channel)\n  return {channel = channel, ready = true}\nend\nreturn M";

test(
  "navigate historical runs and inspect the installed version after its source directory is removed",
  { timeout: 90000 },
  () =>
    withExplorer(
      async ({ page, cli, origin, dir, stopDaemon, startDaemon }) => {
        for (const channel of ["nightly", "beta", "stable", "hold"]) {
          await cli(
            "run",
            "start",
            "release-review",
            "--input",
            JSON.stringify({ channel }),
          );
        }
        await stopDaemon();
        await cli("bundle", "install", join(dir, "release-review-2"));
        await startDaemon();
        await page.goto(origin);
        await page.waitForSelector("#host >>> .review .entry");
        assert.equal(await page.$eval("#host >>> .strip strong", el=>el.textContent), "4");
        const snap = async (name) => {
          if (process.env.EXPLORER_SCREENSHOT_DIR) {
            await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, {
              recursive: true,
            });
            await page.screenshot({
              path: join(process.env.EXPLORER_SCREENSHOT_DIR, name + ".png"),
            });
          }
        };
        const click = async (selector) =>
          Promise.all([page.waitForNavigation(), page.click(selector)]);
        await snap("dashboard");
        await page.goto(await page.$eval("#host >>> .review a",el=>el.href));
        await page.waitForSelector("#tools >>> #bar");
        assert.equal(await page.$$eval("tbody tr", (r) => r.length), 4);
        await page.select("select[name=status]", "completed");
        await click("form:has(select) button");
        assert.equal(await page.$$eval("tbody tr", (r) => r.length), 3);
        await click("tbody tr:first-child a");
        assert.equal(await page.$eval("h1", el => el.textContent), "release-review @1");
        await snap("run-bundle-link");
        await click('a[href="/bundles/release-review/1"]');
        assert.equal(await page.$eval("code.language-lua", el => el.textContent), entry);
        await click('.sidebar a[href="/bundles"]');
        assert.ok(await page.$('a[href="/bundles/release-review/2"]'));
        assert.equal(await page.$('a[href*="internal-only"]'), null);
        await click('a[href="/bundles/release-review/1"]');
        assert.equal(
          await page.$eval("code.language-lua", (el) => el.textContent),
          entry,
        );
        await page.waitForSelector("code .hljs-keyword");
        await snap("bundle-source");
        await click('a[href*="module=checks.release"]');
        assert.equal(
          await page.$eval("code.language-lua", (el) => el.textContent),
          moduleSource,
        );
        await click('a[href*="file=contract"]');
        await page.waitForSelector("code.language-json .hljs-attr");
        assert.equal(
          await page.$eval(
            "code",
            (el) => JSON.parse(el.textContent).required.channel,
          ),
          "string",
        );
        assert.equal(
          (await fetch(origin + "/bundles/internal-only/1")).status,
          404,
        );
        assert.equal(
          (
            await fetch(
              origin + "/bundles/release-review/1?file=module&module=missing",
            )
          ).status,
          404,
        );
        await click('a[href="/bundles/release-review/1/runs"]');
        assert.equal(await page.$$eval("tbody tr", rows => rows.length), 4);
        await snap("bundle-runs");
        // Put a full page of newer runs from another version ahead of the older matches.
        for (let i = 0; i < 51; i++) {
          await cli("run", "start", "release-review@2", "--wait", "--input", '{"channel":"nightly"}');
        }
        await page.select("select[name=status]", "completed");
        await click("form:has(select) button");
        assert.equal(await page.$$eval("tbody tr", rows => rows.length), 3);
        await page.goto(origin + "/bundles/release-review/2/runs?status=completed");
        assert.equal(await page.$$eval("tbody tr", rows => rows.length), 50);
        const first = await page.$$eval("tbody small", cells => cells.map(c => c.textContent));
        await click('a[href*="after="]');
        assert.ok(page.url().includes("/release-review/2/runs?status=completed"));
        assert.equal(await page.$$eval("tbody tr", rows => rows.length), 1);
        assert.ok(!first.includes(await page.$eval("tbody small", c => c.textContent)));
        assert.equal((await fetch(origin + "/bundles/internal-only/1/runs")).status, 404);
        await page.goto(origin + "/bundles/release-review/1?file=contract");
        await page.setViewport({ width: 390, height: 844 });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
      },
      async ({ dir, cli }) => {
        for (const [name, user] of [
          ["release-review", "local"],
          ["internal-only", "other"],
        ]) {
          const root = join(dir, name);
          await mkdir(join(root, "checks"), { recursive: true });
          await writeFile(
            join(root, "bundle.json"),
            JSON.stringify(manifest({
              name,
              version: 1,
              entry: "workflow.lua",
              lua_version: "5.5",
              engine_version: "lua-5.5-v10",
              input_contract: {
                schema_version: 1,
                additional_properties: false,
                required: { channel: "string" },
              },
              authorized_principals: [user],
            })),
          );
          await writeFile(join(root, "workflow.lua"), entry);
          await writeFile(join(root, "checks", "release.lua"), moduleSource);
          await cli("bundle", "install", root);
          if (name === "release-review") {
            const next = join(dir, "release-review-2");
            await rename(root, next);
            const installed = JSON.parse(await readFile(join(next, "bundle.json"), "utf8"));
            installed.version = 2;
            await writeFile(join(next, "bundle.json"), JSON.stringify(installed));
            await writeFile(join(next, "workflow.lua"), 'workflow.complete("{}")');
          } else {
            await rm(root, { recursive: true });
          }
        }
      },
    ),
);
