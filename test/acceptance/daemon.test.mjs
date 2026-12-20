import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { withExplorer } from "./explorer.mjs";

const execute = promisify(execFile);

test("active history browsing holds centuriond, idle tabs release it and input reconnects", { timeout: 120000 }, async () => {
  const centuriond = process.env.CENTURIOND_BIN;
  const centurion = process.env.CENTURION_BIN;
  assert.ok(centuriond && centurion, "Set CENTURIOND_BIN to centuriond and CENTURION_BIN to the centurion CLI of the same build");
  let run, completed;
  await withExplorer(
    async ({ db, page, origin, socket }) => {
      const status = async () =>
        JSON.parse((await execute(centuriond, ["--database", db, "serve", "status", "--json"])).stdout);
      const retired = async () => {
        for (let i = 0; i < 60 && (await status()).served; i++) await sleep(250);
        assert.equal((await status()).served, false, "the daemon kept running after inactivity");
        await assert.rejects(access(socket));
      };
      // The service's readiness check was the first request: it started the daemon, which logs beside the database. The
      // browser takes longer to launch than the cooldown, so that daemon may have retired; the page starts it again.
      assert.match(await readFile(db + ".serve.log", "utf8"), /serving .*retiring after 3500ms idle/);
      await page.goto(origin + "/runs/" + run + "/flow");
      const connection = (label) => page.waitForFunction(
        (expected) => document.querySelector("#host")?.shadowRoot?.querySelector(".connection")?.textContent.includes(expected),
        { timeout: 15000 }, label,
      );
      await connection("Live");
      assert.ok(page.url().includes(run));
      const started = await status();
      assert.equal(started.served, true);
      assert.equal(started.daemon.mode, "on_demand");
      assert.equal(started.daemon.idle_exit_ms, 3500);
      for (let i = 0; i < 4; i++) {
        await sleep(1500);
        await page.keyboard.press("ArrowDown");
      }
      const open = await status();
      assert.equal(open.served, true, "the daemon retired while the page was open");
      assert.equal(open.daemon.pid, started.daemon.pid);
      assert.equal(open.daemon.reason, "held");
      assert.match(open.daemon.holds[0].reason, /^explorer: \d+ browser connections$/);

      await connection("Paused");
      const selected = page.url();
      await retired();
      await sleep(3000);
      assert.equal((await status()).served, false, "background updates restarted the daemon");
      await page.mouse.move(140, 180);
      await connection("Live");
      assert.equal(page.url(), selected);
      const resumed = await status();
      assert.ok(resumed.served);
      assert.notEqual(resumed.daemon.pid, started.daemon.pid);
      // Completed history has no event stream. Browsing should sustain the
      // same process through snapshot reads, then cease without closing the tab.
      await page.goto(origin + "/runs/" + completed + "/flow");
      await connection("Live");
      for (let i = 0; i < 4; i++) {
        await sleep(1500);
        await page.mouse.move(150 + i, 180);
      }
      assert.equal((await status()).daemon.pid, resumed.daemon.pid);
      await connection("Paused");
      await retired();

      // The standalone history page has its own SSE reader and step polls.
      await page.goto(origin + "/runs/" + run);
      await page.waitForSelector('#overview [data-state="waiting_user"]');
      await page.waitForSelector("#events details");
      await page.$eval("#events details", (row) => { row.open = true; });
      const ids = () => page.$$eval("#events details", (rows) => rows.map((row) => row.id));
      const before = await ids();
      await page.waitForFunction(() => document.querySelector("#connection").textContent.includes("Paused"));
      await retired();
      await page.mouse.move(200, 220);
      await page.waitForFunction(() => document.querySelector("#connection").textContent.includes("Following"));
      assert.deepEqual(await ids(), before);
      assert.ok(await page.$("#events details[open]"));
      await page.goto("about:blank");
      await retired();
    },
    async ({ dir }) => {
      const script = join(dir, "review.lua");
      await writeFile(script, 'workflow.complete(workflow.interact("approval",[[{"version":1,"type":"approval","prompt":"Publish?"}]]))');
      // In-process, so that no daemon serves the database when Explorer starts.
      const { stdout } = await execute(centurion, ["--database", join(dir, "runs.db"), "--daemon", "never", "--json", "script", "run", script]);
      run = JSON.parse(stdout).id;
      await writeFile(script, 'workflow.complete("done")');
      const result = await execute(centurion, ["--database", join(dir, "runs.db"), "--daemon", "never", "--json", "script", "run", script]);
      completed = JSON.parse(result.stdout).id;
    },
    { daemonCommand: centuriond, idleExit: "3500ms" },
  );
});
