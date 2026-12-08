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
    await page.goto(
      new URL("/runs/" + run_id + "/flow", process.env.EXPLORER_ORIGIN).href,
    );
    await page.waitForSelector(".flow-caption strong");
    await page.waitForFunction(
      () =>
        document.querySelector(".flow-caption strong")?.textContent ===
        "Finished",
    );
    await page.$$eval(".stage-button", (buttons) =>
      buttons
        .find((b) => b.querySelector("strong")?.textContent === "Reviewer")
        .click(),
    );
    await page.waitForSelector(".stage-document button");
    for (const doc of docs) {
      const content = await page.$$eval(
        ".stage-document",
        (cards, name) =>
          cards
            .find((d) => d.querySelector("summary").textContent === name)
            ?.querySelector("pre")?.textContent,
        doc.name,
      );
      assert.equal(content, doc.text);
    }
    await page.$$eval(".stage-document button", (buttons) =>
      buttons.find((b) => b.textContent.includes("Planner")).click(),
    );
    await page.waitForFunction(
      () =>
        document.querySelector(".stage-inspector h2")?.textContent ===
        "Planner",
    );
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".stage-document pre")].some((p) =>
        p.textContent.includes('"tasks"'),
      ),
    );
    assert.ok(
      (await page.$eval(".stage-inspector", (el) => el.textContent)).includes(
        docs[1].source.attempt_id,
      ),
    );
  } finally {
    await browser.close();
  }
});
