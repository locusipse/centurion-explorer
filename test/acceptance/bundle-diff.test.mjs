import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";

async function install({ dir, cli }) {
  for (const version of [1, 2, 3]) {
    const root = join(dir, "release-gate-" + version);
    await mkdir(root);
    const first = version === 1;
    await writeFile(
      join(root, "bundle.json"),
      JSON.stringify({
        schema_version: 1,
        name: "release-gate",
        version,
        entry: "gate.lua",
        lua_version: "5.5",
        engine_version: "lua-5.5-v10",
        authorized_principals: [version === 3 ? "other" : "local"],
        input_contract: {
          schema_version: 1,
          additional_properties: false,
          required: { score: "number" },
          optional: first ? {} : { reviewer: "string" },
        },
      }),
    );
    await writeFile(
      join(root, "gate.lua"),
      [
        'local rules = require("rules")',
        "local input = json.decode(workflow.input())",
        "",
        "if input.score " + (first ? ">=" : ">") + " rules.minimum then",
        '  return workflow.complete([[{"decision":"approved"}]])',
        "end",
        'return workflow.fail([[{"code":"below_threshold"}]])',
        "",
      ].join("\n"),
    );
    await writeFile(join(root, "rules.lua"), "return { minimum = 80 }\n");
    await writeFile(
      join(root, first ? "legacy.lua" : "audit.lua"),
      "return { enabled = true }\n",
    );
    await writeFile(
      join(root, "labels.lua"),
      first ? 'return "approved"\n' : 'return "accepted"\n',
    );
    await cli("bundle", "install", root);
  }
}
test(
  "an author traces a failed run through a version diff to the passing run",
  { timeout: 90000 },
  () =>
    withExplorer(async ({ cli, origin, page }) => {
      const start = (version) =>
        cli(
          "run",
          "start",
          "release-gate@" + version,
          "--input",
          '{"score":80}',
        );
      const passed = await start(1),
        failed = await start(2);
      const click = (selector) =>
        Promise.all([page.waitForNavigation(), page.click(selector)]);
      await page.goto(origin + "/runs/" + failed.id);
      await page.waitForSelector('#overview [data-state="failed"]');
      await click('a[href="/bundles/release-gate/2"]');
      await click('a[href$="/compare"]');
      const base = origin + "/bundles/release-gate/2/compare";
      const file = (name) =>
        'nav[aria-label="Compared files"] a[href*="' + name + '"]';
      const tree = await page.$eval(
        '[aria-label="Compared files"]',
        (n) => n.textContent,
      );
      for (const label of [
        "Entry scriptChanged",
        "Input contractChanged",
        "auditAdded",
        "legacyRemoved",
        "rulesUnchanged",
        "labelsChanged",
      ])
        assert.ok(tree.includes(label), label);
      assert.equal(
        await page.$eval(".del code", (n) => n.textContent),
        "if input.score >= rules.minimum then",
      );
      assert.equal(
        await page.$eval(".add code", (n) => n.textContent),
        "if input.score > rules.minimum then",
      );
      if (process.env.EXPLORER_SCREENSHOT_DIR) {
        await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.EXPLORER_SCREENSHOT_DIR, "bundle-diff.png"),
        });
      }
      await click('.diff-toggle a[href*="unified"]');
      assert.equal(
        await page.$$eval(".line-diff tr:has(.del) .add", (n) => n.length),
        0,
      );
      await click(file("contract"));
      assert.match(
        await page.$eval(".line-diff", (n) => n.textContent),
        /reviewer/,
      );
      await page.waitForSelector(".hljs-attr");
      await click(file("audit"));
      assert.equal(await page.$(".del"), null);
      await click(file("legacy"));
      assert.equal(await page.$(".add"), null);
      await page.select("select[name=left]", "2");
      await page.select("select[name=right]", "1");
      await click("form button");
      assert.match(await page.$eval(".add code", (n) => n.textContent), />=/);
      await click('a[href="/bundles/release-gate/1/runs"]');
      await click('a[href="/runs/' + passed.id + '"]');
      await page.waitForSelector('#overview [data-state="completed"]');
      for (const query of ["?right=3", "?left=3", "?file=missing"])
        assert.equal((await fetch(base + query)).status, 404);
    }, install),
);
