import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { manifest } from "../manifest.mjs";
import { withExplorer } from "./explorer.mjs";

const ordered = (kept, fields) => (kept ? fields : Object.fromEntries(Object.entries(fields).reverse()));
async function install({ dir, cli }) {
  for (const version of [1, 2, 3]) {
    const root = join(dir, "release-gate-" + version);
    await mkdir(root);
    const first = version === 1;
    await writeFile(
      join(root, "bundle.json"),
      // Every member after version 1 is written in the opposite order, so only what differs in meaning differs.
      JSON.stringify(ordered(first, manifest({
        options: { minimum: { default: first ? 80 : 90, min: 50, max: 100 } },
        name: "release-gate",
        version,
        entry: "gate.lua",
        lua_version: "5.5",
        engine_version: "lua-5.5-v10",
        authorized_principals: [version === 3 ? "other" : "local"],
        input_contract: {
          schema_version: 1,
          additional_properties: false,
          required: { score: first ? "number" : "any" },
        },
      }))),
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
        "ManifestChanged",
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
        /"any"/,
      );
      await page.waitForSelector(".hljs-attr");
      await click(file("manifest"));
      // The keys are in a fixed order on both sides, so the unchanged members give no lines although they were written apart.
      const removed = await page.$$eval(".line-diff .del code", (all) => all.map((n) => n.textContent.trim()));
      assert.ok(removed.includes('"default": 80,') && removed.includes('"version": 1'), removed.join("\n"));
      assert.ok(!removed.some((line) => /"(purpose|schema_version|effects|min|max)"/.test(line)), removed.join("\n"));
      await page.goto(origin + "/bundles/release-gate/2?file=manifest");
      assert.match(await page.$eval(".file-pane", (n) => n.textContent), /"options"/);
      // The workspace view shows the same file.
      await page.goto(origin + "/#view=Workflows&name=release-gate&version=2&file=manifest");
      await page.waitForSelector('pierce/button[data-file="manifest"][aria-pressed="true"]');
      const preview = await page.waitForSelector("pierce/.definition .preview");
      await page.waitForFunction((element) => element.textContent.includes('"options"'), {}, preview);
      await page.goto(base + "?left=1&right=2&view=unified");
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
