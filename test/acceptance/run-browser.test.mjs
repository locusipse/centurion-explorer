import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";
import puppeteer from "puppeteer-core";
import { query } from "../../dist/engine.js";

const execute = promisify(execFile);

async function untilReady(probe, child) {
  let last;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null || child.signalCode)
      throw Error("Service exited during startup");
    try {
      return await probe();
    } catch (error) {
      last = error;
      await sleep(50);
    }
  }
  throw last;
}

async function stop(child) {
  if (child.exitCode !== null || child.signalCode || !child.pid) return;
  const stopped = once(child, "exit");
  child.kill();
  await stopped;
}

async function localPort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test(
  "an operator finds an older failure by page, status and exact ID",
  { timeout: 120000 },
  async () => {
    const engine = process.env.CENTURION_WORKFLOW ?? "centurion-workflow";
    const firefox = process.env.FIREFOX_BIN;
    assert.ok(firefox, "Set FIREFOX_BIN to a Firefox executable");
    // Keep the daemon's Unix socket path within the macOS length limit.
    const dir = await mkdtemp("/tmp/explorer-browse-"),
      db = join(dir, "runs.db"),
      socket = db + ".sock";
    const args = ["--database", db, "--json"];
    let daemon, web, browser;
    try {
      const failed = join(dir, "release.lua"),
        done = join(dir, "report.lua");
      await writeFile(failed, 'workflow.fail([[{"code":"review_failed"}]])');
      await writeFile(done, 'workflow.complete([[{"result":"ok"}]])');
      daemon = spawn(engine, [...args, "serve"], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      await once(daemon, "spawn");
      await untilReady(() => access(socket), daemon);
      const start = async (file, scope = "local") =>
        JSON.parse(
          (
            await execute(engine, [
              ...args,
              "--principal",
              scope,
              "script",
              "run",
              file,
              "--engine-version",
              "lua-5.5-v7",
            ])
          ).stdout,
        ).id;
      const failureId = await start(failed);
      for (let i = 0; i < 50; i++) await start(done);
      const privateId = await start(done, "other");
      const expected = await query(socket, "local", "run.list", {
        status: "all",
        limit: 100,
      });
      const ids = expected.runs.map((run) => run.id);
      assert.equal(ids.length, 51);
      assert.equal(ids.at(-1), failureId);
      assert.ok(!ids.includes(privateId));
      const port = await localPort(),
        origin = "http://127.0.0.1:" + port;
      web = spawn(process.execPath, ["dist/server.js"], {
        env: {
          ...process.env,
          PORT: String(port),
          EXPLORER_SOCKET: socket,
          EXPLORER_SCOPE: "local",
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      await once(web, "spawn");
      await untilReady(async () => {
        assert.equal((await fetch(origin + "/runs")).status, 200);
      }, web);
      browser = await puppeteer.launch({
        browser: "firefox",
        executablePath: firefox,
        headless: true,
      });
      const page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 900 });
      await page.goto(origin + "/runs");
      const displayed = () =>
        page.$$eval("tbody small", (els) => els.map((e) => e.textContent));
      const click = (selector) =>
        Promise.all([page.waitForNavigation(), page.click(selector)]);
      assert.deepEqual(await displayed(), ids.slice(0, 50));
      await click('a[href*="after="]');
      assert.deepEqual(await displayed(), ids.slice(50));
      if (process.env.EXPLORER_SCREENSHOT_DIR) {
        await mkdir(process.env.EXPLORER_SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.EXPLORER_SCREENSHOT_DIR, "older-runs.png"),
        });
      }
      await page.select("select[name=status]", "failed");
      await click("form:has(select) button");
      assert.equal(new URL(page.url()).searchParams.has("after"), false);
      assert.deepEqual(await displayed(), [failureId]);
      await page.goto(origin + "/runs");
      await page.type("input[name=id]", failureId);
      await click("form:has(input[name=id]) button");
      assert.equal(page.url(), origin + "/runs/" + failureId);
      await page.waitForSelector('#overview [data-state="failed"]');
      assert.match(
        await page.$eval("#overview", (el) => el.textContent),
        /review_failed/,
      );
      assert.equal(
        (await page.goto(origin + "/runs/" + privateId)).status(),
        404,
      );
    } finally {
      try {
        await browser?.close();
      } finally {
        if (web) await stop(web);
        if (daemon) await stop(daemon);
        await rm(dir, { recursive: true, force: true });
      }
    }
  },
);
