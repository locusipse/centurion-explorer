import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";

test("compare two final runs and reject a missing peer", {timeout: 90000}, () =>
  withExplorer(async ({ dir, cli, page, origin }) => {
    const ids = [];
    for (const [name, script] of [
      ["baseline", 'workflow.complete([[{"state":"ready"}]])'],
      ["candidate", 'workflow.fail([[{"code":"missing_receipt"}]])'],
    ]) {
      const path = join(dir, name + ".lua");
      await writeFile(path, script);
      ids.push((await cli("script", "run", path, "--engine-version", "lua-5.5-v7")).id);
    }
    await page.goto(origin + "/runs/" + ids[0]);
    await page.waitForSelector('input[name="right"]');
    await page.type('input[name="right"]', ids[1]);
    await Promise.all([page.waitForNavigation(), page.click('form[action="/compare"] button')]);
    const text = await page.$eval("table", el => el.textContent);
    for (const expected of [...ids, "completed", "failed", "missing_receipt", " ms"]) assert.ok(text.includes(expected), text);
    if (process.env.EXPLORER_SCREENSHOT_DIR) {
      await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, {recursive:true});
      await page.screenshot({path:join(process.env.EXPLORER_SCREENSHOT_DIR,"comparison.png")});
    }
    const response = await page.goto(origin + "/compare?left=" + ids[0] + "&right=00000000-0000-4000-8000-000000000000");
    assert.equal(response.status(), 404);
    assert.ok(!(await page.content()).includes(ids[0]));
  }));
