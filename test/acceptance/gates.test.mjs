import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { withExplorer } from "./explorer.mjs";
import { query } from "../../dist/engine.js";

const execute = promisify(execFile);
const host = process.env.CENTURION_BIN;
const gateBundle = process.env.CENTURION_GATE_BUNDLE;

// The read side of EX21 against a real Centurion: the `workflow-gate` test bundle opens gates with the workflow library
// (`wf.gate`), which records each gate in Centurion's store and asks the engine the question `centurion gate <key>`. Explorer
// takes the gate's name and summary from the store (`gate list --recorded`) and the pending question's id from the engine, and
// shows the commands that answer it. It offers no way to answer from the browser. Set CENTURION_BIN to a Centurion build that has
// `gate list --recorded` and CENTURION_GATE_BUNDLE to its `src/host/testdata/bundles/workflow-gate` (the sibling
// `workflow-gate-child` is installed too).
test(
  "an open gate shows its recorded name and summary and the commands that answer it, on the run page and in the stage panel",
  { timeout: 120000 },
  async () => {
    assert.ok(host && gateBundle, "Set CENTURION_BIN and CENTURION_GATE_BUNDLE");
    process.env.CENTURION_WORKFLOW = host;
    await withExplorer(
      async ({ dir, cli, page, origin, socket }) => {
        const { steer, parent } = JSON.parse(await readFile(join(dir, "started.json"), "utf8"));
        const pending = async (run, after) => {
          for (let i = 0; i < 100; i++) {
            const { interactions } = await query(socket, "local", "run.get", { run_id: run });
            const found = interactions.find((item) => item.id !== after);
            if (found) return found;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
          assert.fail("the run is waiting on a gate");
        };
        const text = (selector) => page.$eval(selector, (el) => el.innerText);
        const interaction = (await pending(steer)).id;
        // The engine's question is a reference. The gate's words are the store's.
        assert.equal((await pending(steer)).prompt.startsWith("centurion gate "), true);

        await page.goto(origin + "/runs/" + steer);
        await page.waitForSelector(".pending-work .gate");
        assert.match(await text(".gate h2"), /^Gate one$/);
        assert.match(await text(".gate-summary"), /^first stop$/);
        const commands = await page.$$eval(".gate-commands code", (els) => els.map((el) => el.textContent));
        assert.deepEqual(commands, [
          "centurion gate approve " + interaction,
          "centurion gate reject " + interaction + " --reason '...'",
          "centurion steer " + steer + " '...'",
        ]);
        assert.equal(await page.$("main form button, .gate button, .gate form, .gate input"), null);

        // The same gate in the workflow graph's stage panel.
        await Promise.all([page.waitForNavigation(), page.click('a[href$="/flow"]')]);
        await page.waitForSelector(".stage-button .pulsing");
        await (await page.$(".stage-button:has(.pulsing)")).click();
        await page.waitForSelector(".stage-inspector .gate");
        assert.match(await text(".stage-inspector .gate h2"), /^Gate one$/);
        assert.deepEqual(
          await page.$$eval(".stage-inspector .gate-commands code", (els) => els.map((el) => el.textContent)),
          commands,
        );
        assert.equal(await page.$(".stage-inspector .gate button, .stage-inspector .gate form"), null);

        // A gate in a child run shows on the root's page, marked as the child's.
        const { runs } = await query(socket, "local", "run.list", { status: "all", limit: 100 });
        const child = runs.find((run) => run.parent_run_id === parent)?.id;
        assert.ok(child, "the parent started a child run");
        await pending(child);
        await page.goto(origin + "/runs/" + parent);
        await page.waitForSelector(".pending-work .gate");
        assert.match(await text(".gate h2"), /^Gate child-check$/);
        assert.match(await text(".gate-summary"), /^child run asks: proceed\?$/);
        assert.match(await text(".pending-work"), /\(child run\)/);

        // Explorer has no route to answer: a write is refused.
        const post = await fetch(origin + "/runs/" + steer, { method: "POST", headers: { Origin: origin } });
        assert.equal(post.status, 405);

        // Answered from the CLI, the gate leaves the page, and the next gate of the run takes its place.
        await cli("gate", "approve", interaction);
        const next = await pending(steer, interaction);
        // A read of the store is reused for two seconds, so the page may show the settled gate until then.
        for (let i = 0; i < 40; i++) {
          await page.goto(origin + "/runs/" + steer);
          await page.waitForSelector(".pending-work .gate");
          if (/^Gate two$/.test(await text(".gate h2"))) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        assert.match(await text(".gate h2"), /^Gate two$/);
        assert.match(await text(".gate-summary"), /^second stop$/);
        assert.match(await text(".gate-commands code"), new RegExp("centurion gate approve " + next.id));
      },
      async ({ dir, cli }) => {
        await mkdir(join(dir, "repo"));
        const repository = await realpath(join(dir, "repo"));
        // The bundle's agent grant names a git work tree; no agent runs in these modes.
        await execute("git", ["-C", repository, "init", "-q", "-b", "main"]);
        for (const source of [gateBundle, join(dirname(gateBundle), "workflow-gate-child")]) {
          const installed = join(dir, source.split("/").at(-1));
          await cp(source, installed, { recursive: true });
          const manifest = await readFile(join(installed, "bundle.json"), "utf8");
          await writeFile(join(installed, "bundle.json"), manifest.replaceAll("/REPLACE/WITH/ABSOLUTE/REPOSITORY/PATH", repository));
          await execute(host, ["--database", join(dir, "runs.db"), "bundle", "install", installed]);
        }
        // A run that stops at a gate exits non-zero: the reply is on its standard output all the same.
        const start = (mode) =>
          cli("run", "start", "workflow-gate", "--input", JSON.stringify({ mode }), "--wait", "--local").catch((error) => {
            if (error.code === undefined || !error.stdout) throw error;
            return JSON.parse(error.stdout);
          });
        const steer = await start("steer");
        assert.equal(steer.status, "waiting_user");
        const parent = await start("child");
        assert.equal(parent.status, "waiting_children");
        await writeFile(join(dir, "started.json"), JSON.stringify({ steer: steer.id, parent: parent.id }));
      },
      { centurion: host },
    );
  },
);
