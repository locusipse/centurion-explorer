import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { query } from "../../dist/engine.js";
import { manifest } from "../manifest.mjs";
import { withExplorer } from "./explorer.mjs";

// Root → report → check. The immediate parent differs from the root, so a
// swapped link cannot accidentally pass by pointing at the same run.
async function installBundles({ dir, cli }) {
  for (const [name, lua] of [
    ["check", 'workflow.fail([[{"code":"missing_receipt","line":17}]])'],
    ["report", 'workflow.complete(workflow.child("validate","check","{}"))'],
  ]) {
    const bundle = join(dir, name);
    await mkdir(bundle);
    await writeFile(
      join(bundle, "bundle.json"),
      JSON.stringify(manifest({
        name,
        children: name === "report" ? ["check@1"] : [],
        version: 1,
        entry: "main.lua",
        lua_version: "5.5",
        engine_version: "lua-5.5-v7",
        authorized_principals: ["local"],
        input_contract: {
          schema_version: 1,
          additional_properties: false,
          required: {},
        },
      })),
    );
    await writeFile(join(bundle, "main.lua"), lua);
    await cli("bundle", "install", bundle);
  }
}
test(
  "a reviewer can inspect a failed child and navigate to its parent and root",
  { timeout: 90000 },
  () =>
    withExplorer(async ({ dir, cli, page, origin, socket }) => {
      const script = join(dir, "release.lua");
      await writeFile(
        script,
        'workflow.complete(workflow.child("report","report","{}"))',
      );
      const { id: root } = await cli(
        "script",
        "run",
        script,
        "--engine-version",
        "lua-5.5-v7",
      );
      await page.goto(origin + "/runs/" + root);
      await page.waitForSelector('#overview [data-state="failed"]');
      const { runs } = await query(socket, "local", "run.list", {
        status: "failed",
      });
      const parent = runs.find((r) => r.parent_run_id === root);
      assert.ok(parent, "the root spawned a failed report");
      const child = runs.find((r) => r.parent_run_id === parent.id);
      assert.equal(child?.root_run_id, root);
      await page.goto(origin + "/runs/" + child.id);
      const error = await page.waitForSelector(
        "#overview details::-p-text(Error)",
      );
      await error.click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll("#overview details[open] pre")].some(
          (el) => el.textContent.includes("missing_receipt"),
        ),
      );
      if (process.env.EXPLORER_SCREENSHOT_DIR) {
        await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.EXPLORER_SCREENSHOT_DIR, "failed-child.png"),
        });
      }
      for (const [label, id] of [
        ["Parent", parent.id],
        ["Root", root],
      ]) {
        const href = await page.$$eval(
          "#overview dt",
          (terms, label) =>
            terms
              .find((t) => t.textContent === label)
              ?.nextElementSibling.querySelector("a")
              ?.getAttribute("href"),
          label,
        );
        assert.equal(href, "/runs/" + id);
        await Promise.all([
          page.waitForNavigation(),
          page.locator('#overview a[href="' + href + '"]').click(),
        ]);
        assert.equal(page.url(), origin + href);
        assert.equal(
          await page.$eval("main > .mono", (e) => e.textContent),
          id,
        );
        await page.goto(origin + "/runs/" + child.id);
      }
    }, installBundles),
);
