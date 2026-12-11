import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { withExplorer } from "./explorer.mjs";

const execute = promisify(execFile);

// Explorer starts and holds `centuriond` (Explorer ADR 0002), against a real daemon: with no daemon serving the database,
// opening Explorer starts one with a short cooldown; it stays up past that cooldown while a run page is open, held for the
// page's event stream, and retires once the page closes.

test("Explorer starts centuriond, holds it past its cooldown while a page is open, and lets it retire after", { timeout: 90000 }, async () => {
  const centuriond = process.env.CENTURIOND_BIN;
  const centurion = process.env.CENTURION_BIN;
  assert.ok(centuriond && centurion, "Set CENTURIOND_BIN to centuriond and CENTURION_BIN to the centurion CLI of the same build");
  let run;
  await withExplorer(
    async ({ db, page, origin, socket }) => {
      const status = async () =>
        JSON.parse((await execute(centuriond, ["--database", db, "serve", "status", "--json"])).stdout);
      // The service's readiness check was the first request: it started the daemon, which logs beside the database. The
      // browser takes longer to launch than the cooldown, so that daemon may have retired; the page starts it again.
      assert.match(await readFile(db + ".serve.log", "utf8"), /serving .*retiring after 2000ms idle/);
      await page.goto(origin + "/runs/" + run);
      await page.waitForSelector('#overview [data-state="waiting_user"]');
      const started = await status();
      assert.equal(started.served, true);
      assert.equal(started.daemon.mode, "on_demand");
      assert.equal(started.daemon.idle_exit_ms, 2000);
      await sleep(5000);
      const open = await status();
      assert.equal(open.served, true, "the daemon retired while the page was open");
      assert.equal(open.daemon.pid, started.daemon.pid);
      assert.equal(open.daemon.reason, "held");
      assert.match(open.daemon.holds[0].reason, /^explorer: \d+ browser connections$/);

      await page.goto("about:blank");
      for (let i = 0; i < 60 && (await status()).served; i++) await sleep(250);
      assert.equal((await status()).served, false, "the daemon kept running after the page closed");
      await assert.rejects(access(socket));
    },
    async ({ dir }) => {
      const script = join(dir, "review.lua");
      await writeFile(script, 'workflow.complete(workflow.interact("approval",[[{"version":1,"type":"approval","prompt":"Publish?"}]]))');
      // In-process, so that no daemon serves the database when Explorer starts.
      const { stdout } = await execute(centurion, ["--database", join(dir, "runs.db"), "--daemon", "never", "--json", "script", "run", script]);
      run = JSON.parse(stdout).id;
    },
    { daemonCommand: centuriond, idleExit: "2s" },
  );
});
