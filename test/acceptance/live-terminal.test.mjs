import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";

test("Explorer opens only the owning run's terminal and clears withdrawn frames", { timeout: 120000 }, async () => {
  const directory = await mkdtemp("/tmp/explorer-live-");
  const socket = join(directory, "terminals.sock");
  let runs = [];
  let snapshot = {
    state: "ready",
    revision: 1,
    screen: { columns: 80, rows: 24, text: "<script>never execute</script>\nready" },
  };
  const requests = [];
  const feed = createServer((client) => {
    let pending = "";
    client.on("data", (chunk) => {
      pending += chunk;
      if (!pending.endsWith("\n")) return;
      const request = JSON.parse(pending);
      requests.push(request);
      const result = request.method === "terminal.list"
        ? { terminals: runs.filter((row) => !request.arguments.run_id || row.run_id === request.arguments.run_id) }
        : request.arguments.after_revision === snapshot.revision && snapshot.state === "ready"
          ? { state: "unchanged", revision: snapshot.revision }
          : snapshot;
      client.end(JSON.stringify({ result }) + "\n");
    });
  });
  try {
    feed.listen(socket);
    await once(feed, "listening");
    await chmod(socket, 0o600);
    await withExplorer(async ({ dir, cli, page, origin }) => {
      const lua = join(dir, "wait.lua");
      await writeFile(lua, 'workflow.sleep("wait", 60000)\nworkflow.complete("{}")');
      const start = async (scope) => (await cli(
        "--principal", scope, "script", "run", lua, "--engine-version", "lua-5.5-v7",
      )).id;
      const owned = await start("local");
      const hidden = await start("other");
      runs = [
        { run_id: owned, session_id: "live-a", activity_id: "activity-a", attempt_id: "attempt-a" },
        { run_id: hidden, session_id: "live-b", activity_id: "activity-b", attempt_id: "attempt-b" },
      ];
      const runUrl = origin + "/runs/" + owned;
      const hiddenUrl = origin + "/runs/" + hidden;
      assert.equal((await fetch(hiddenUrl + "/terminals/live-b/screen?attempt=attempt-b")).status, 404);
      assert.equal(requests.length, 0);
      assert.equal((await fetch(runUrl + "/terminals/live-b")).status, 404);
      await page.goto(runUrl);
      await Promise.all([page.waitForNavigation(), page.click('a[href$="/terminals"]')]);
      await Promise.all([page.waitForNavigation(), page.click('a[href$="/live-a"]')]);
      await page.waitForFunction(() => document.querySelector("#terminal-screen").textContent.includes("ready"));
      assert.equal(new URL(page.url()).searchParams.get("attempt"), "attempt-a");
      assert.equal(await page.$("#terminal-screen script"), null);
      assert.match(await page.$eval("#terminal-state", (node) => node.textContent), /80 × 24/);
      if (process.env.CENTURION_TERMINAL_CLI) {
        const tui = spawn(process.env.CENTURION_TERMINAL_CLI, ["terminal", "attach", socket, "live-a"]);
        const exited = once(tui, "exit");
        try {
          const [screen] = await once(tui.stdout, "data");
          assert.match(screen.toString(), /never execute/);
        } finally {
          tui.kill("SIGINT");
          await exited;
        }
        assert.ok(runs.some((entry) => entry.session_id === "live-a"));
      }
      snapshot = { state: "withheld" };
      await page.waitForFunction(() => document.querySelector("#terminal-state").textContent.includes("withheld"));
      assert.equal(await page.$eval("#terminal-screen", (node) => node.textContent), "");
      runs = runs.filter((entry) => entry.session_id !== "live-a");
      await page.waitForFunction(() => document.querySelector("#terminal-state").textContent.includes("no longer live"));
      assert.ok(requests.every(({ method }) => method === "terminal.list" || method === "terminal.snapshot"));
    }, undefined, { terminalSocket: socket });
  } finally {
    await new Promise((resolve) => feed.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
});
