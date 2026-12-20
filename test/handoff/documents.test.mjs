import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import puppeteer from "puppeteer-core";

test("the saved reviewer opens both original documents and navigates to the producing planner", async () => {
  const dir = process.env.HANDOFF_EVIDENCE;
  const { run_id, status } = JSON.parse(
    await readFile(join(dir, "verdict.json"), "utf8"),
  );
  assert.equal(status, "pass");
  const rows = (await readFile(join(dir, "run.jsonl"), "utf8"))
    .trimEnd()
    .split("\n")
    .map((s) => JSON.parse(s));
  const docs = rows.find(
    (r) => r.record === "activity" && r.command_key === "Reviewer",
  ).input.documents_v1;
  assert.notEqual(
    await readFile(join(dir, "tech-spec.md"), "utf8"),
    docs[0].text,
  );
  const browser = await puppeteer.launch({
    browser: "firefox",
    executablePath: process.env.FIREFOX_BIN,
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(
      new URL("/runs/" + run_id + "/flow", process.env.EXPLORER_ORIGIN).href,
    );
    const wait = (selector) => page.waitForSelector("#host >>> " + selector);
    await (await wait('#outline button[title="Reviewer"]')).click();
    await (await wait('[data-act="tab:Documents"]')).click();
    for (const [i, doc] of docs.entries()) {
      await (await wait(".retained select")).select("inputs-" + i);
      await page.waitForFunction(
        (name) =>
          document
            .querySelector("#host")
            .shadowRoot.querySelector(".retained select")
            ?.selectedOptions[0]?.textContent.includes(name),
        {},
        doc.name,
      );
      await (await wait('.retained-reader [data-act="format:Text"]')).click();
      assert.equal(
        await page.$eval(
          "#host >>> .retained-reader article",
          (el) => el.textContent,
        ),
        doc.text,
      );
    }
    await (await wait(".producer button")).click();
    await page.waitForFunction(
      (id) => {
        const root = document.querySelector("#host").shadowRoot;
        return (
          root.querySelector("#inspect h2")?.textContent === "Planner" &&
          root
            .querySelector(".retained-reader article")
            ?.textContent.includes('"tasks"') &&
          root.querySelector(".retained")?.textContent.includes(id)
        );
      },
      {},
      docs[1].source.attempt_id,
    );
  } finally {
    await browser.close();
  }
});
