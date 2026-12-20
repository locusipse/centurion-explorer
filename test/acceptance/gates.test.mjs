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

// EX21 against a real Centurion: the `workflow-gate` test bundle opens gates with the workflow library (`wf.gate`), which
// records each gate in Centurion's store and asks the engine the question `centurion gate <key>`. Explorer takes the gate's name
// and summary from the store (`gate list --recorded`) and the pending question's id from the engine, and shows the commands that
// answer it. With the action route on (Explorer ADR 0001) and `centuriond` serving, started on demand by Explorer (ADR 0002), the
// card also offers the forms its actor's grants allow; a steer and an answer sent from the browser are recorded in the store with
// the actor and the grant (Centurion ADR-0102). Set CENTURION_BIN to a Centurion build that has `gate list --recorded`,
// CENTURIOND_BIN to the `centuriond` of the same build, and CENTURION_GATE_BUNDLE to its
// `src/host/testdata/bundles/workflow-gate` (the sibling `workflow-gate-child` is installed too).
const centuriond = process.env.CENTURIOND_BIN;

test(
  "an open gate shows its recorded name, summary and commands, and the forms that steer the run and answer it through centuriond",
  { timeout: 180000 },
  async () => {
    assert.ok(host && gateBundle && centuriond, "Set CENTURION_BIN, CENTURIOND_BIN and CENTURION_GATE_BUNDLE");
    process.env.CENTURION_WORKFLOW = host;
    await withExplorer(
      async ({ dir, cli, page, origin, socket, store }) => {
        const { steer, parent } = JSON.parse(await readFile(join(dir, "started.json"), "utf8"));
        const follow = async (selector) => {
          const button = await page.waitForSelector(selector, {visible:true});
          await button.evaluate(async el => {
            await document.fonts.ready;
            el.scrollIntoView({block:"center"});
          });
          try {
            await Promise.all([page.waitForNavigation({waitUntil:"domcontentloaded"}), button.click()]);
          } catch (cause) {
            throw new Error("Navigation failed after " + selector + " at " + page.url(), {cause});
          }
        };
        const text = (selector) => page.$eval(selector, (el) => el.innerText);
        // The service's readiness check started centuriond; read through it once it answers.
        let pending;
        for (let i = 0; i < 200 && !pending; i++) {
          try {
            const { interactions } = await query(socket, "local", "run.get", { run_id: steer });
            pending = interactions[0];
          } catch {}
          if (!pending) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(pending, "the run is waiting on a gate");
        const interaction = pending.id;
        // The engine's question is a reference. The gate's words are the store's.
        assert.equal(pending.prompt.startsWith("centurion gate "), true);
        const actions = async () =>
          (await execute("sqlite3", ["-separator", "|", store,
            "select r.record, a.kind, a.name, r.action, r.principal, r.state, substr(r.request_key, 1, 9) " +
            "from action_records r join actors a using (actor_id) order by r.acted_at_ms, r.record"])).stdout.trim().split("\n").filter(Boolean);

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
        // The owner actor of `local` holds every grant: both forms, with a button for each decision the gate takes.
        assert.deepEqual(await page.$$eval(".gate form", (els) => els.map((el) => el.className)), ["gate-answer", "gate-steer"]);
        assert.deepEqual(await page.$$eval(".gate-answer button", (els) => els.map((el) => el.value)), ["approve", "reject"]);

        // The redesigned graph links to the same gate with the same grants.
        await follow('a[href$="/flow"]');
        await (await page.waitForSelector('#host >>> [data-act="view:Decisions"]')).click();
        await page.waitForSelector("#host >>> .gate-controls [data-choice]");
        assert.match(await text("#host >>> .decisions"), /Gate · one/);
        assert.deepEqual(await page.$$eval("#host >>> .gate-commands code", nodes=>nodes.map(n=>n.textContent)), commands);
        assert.deepEqual(await page.$$eval("#host >>> .gate-controls [data-choice]", nodes=>nodes.map(n=>n.dataset.choice)), ["approve","reject","steer"]);

        // Steer: the form opens the review page, which names the root run and the note; confirming sends it as Explorer's actor.
        await page.goto(origin + "/runs/" + steer);
        await page.waitForSelector(".gate-steer textarea");
        await page.type(".gate-steer textarea", "look at <b>the tests</b>");
        assert.equal(await page.$eval(".gate-steer textarea", el => el.value), "look at <b>the tests</b>");
        await follow(".gate-steer button");
        assert.match(await text("h1"), /^Steer a run$/);
        assert.match(await text(".action-facts"), new RegExp("Root run\\s+" + steer + "\\s+Note\\s+look at <b>the tests</b>"));
        assert.deepEqual(await actions(), [], "the review page sent nothing");
        await follow('form[method="post"] button');
        assert.match(await text("h1"), /^Sent$/);
        const steered = JSON.parse(await text("pre code"));
        assert.equal(steered.actor.name, "owner");
        assert.equal(steered.grant, "steer");

        // Answer: the approve button opens the review page naming the gate, the interaction, the run and the decision.
        await page.goto(origin + "/runs/" + steer);
        await page.waitForSelector(".gate-answer button");
        await follow('.gate-answer button[value="approve"]');
        assert.match(await text("h1"), /^Answer a gate$/);
        assert.match(await text(".action-facts"),
          new RegExp("Gate\\s+one\\s+Interaction\\s+" + interaction + "\\s+Run\\s+" + steer + "\\s+Decision\\s+approve"));
        await follow('form[method="post"] button');
        assert.match(await text("h1"), /^Sent$/);

        // The store names the actor and the grant of each action, its principal and Explorer's request key, and that it reached
        // the run; the engine's direct answer was never used.
        assert.deepEqual(await actions(), [
          "steering_note|person|owner|steer|local|delivered|explorer:",
          "gate_answer|person|owner|gate.answer|local|delivered|explorer:",
        ]);

        // The gate leaves the page, and the next gate of the run takes its place.
        let next;
        for (let i = 0; i < 100 && !next; i++) {
          const { interactions } = await query(socket, "local", "run.get", { run_id: steer });
          next = interactions.find((item) => item.id !== interaction);
          if (!next) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(next, "the run asked its second gate");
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

        // A gate in a child run shows on the root's page, marked as the child's, and its forms act on the child run.
        const { runs } = await query(socket, "local", "run.list", { status: "all", limit: 100 });
        const child = runs.find((run) => run.parent_run_id === parent)?.id;
        assert.ok(child, "the parent started a child run");
        await page.goto(origin + "/runs/" + parent);
        await page.waitForSelector(".pending-work .gate");
        assert.match(await text(".gate h2"), /^Gate child-check$/);
        assert.match(await text(".gate-summary"), /^child run asks: proceed\?$/);
        assert.match(await text(".pending-work"), /\(child run\)/);
        assert.equal(await page.$eval(".gate-answer", (el) => el.getAttribute("action")), "/runs/" + child + "/actions");

        // Every route but the action route still refuses a write.
        const post = await fetch(origin + "/runs/" + steer, { method: "POST", headers: { Origin: origin } });
        assert.equal(post.status, 405);

        // The second gate answered from the CLI, through the same daemon: the first drain read the note sent from the browser.
        await cli("gate", "approve", next.id);
        let done;
        for (let i = 0; i < 200; i++) {
          const { run } = await query(socket, "local", "run.get", { run_id: steer });
          if (run.status === "completed") {
            done = run;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(done, "the run completed");
        assert.match(JSON.stringify(done.result), /look at <b>the tests<\/b>/);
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
      { centurion: host, daemonCommand: centuriond, actions: true },
    );
  },
);
