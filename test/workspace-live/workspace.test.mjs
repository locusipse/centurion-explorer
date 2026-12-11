import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { withExplorer } from "../acceptance/explorer.mjs";

const execute = promisify(execFile);
const host = process.env.CENTURION_BIN;
const claude = process.env.CENTURION_FAKE_CLAUDE;
const bundle = process.env.CENTURION_WORKSPACE_BUNDLE;
const specBundle = process.env.CENTURION_SPEC_BUNDLE;

// A real Centurion run: the fake claude edits a tracked file and creates a new one, then the workflow calls
// workspace.changes (wf.changes), which records each snapshot in Centurion's store. Explorer must show what the store holds, read
// through `centurion workspace history`, and never the effect log, through a real daemon.
test(
  "the workspace page shows the snapshots a real run recorded and offers no way to change anything",
  { timeout: 120000 },
  async () => {
    assert.ok(host && claude && bundle, "Set CENTURION_BIN, CENTURION_FAKE_CLAUDE and CENTURION_WORKSPACE_BUNDLE");
    process.env.CENTURION_WORKFLOW = host;
    process.env.CENTURION_CLAUDE = claude;
    await withExplorer(async ({ dir, cli, page, origin, env }) => {
      const run = (await cli("script", "run", join(dir, "nothing.lua"), "--wait")).id;
      const { id } = JSON.parse(await readFile(join(dir, "started.json"), "utf8"));
      const click = (selector) => Promise.all([page.waitForNavigation(), page.click(selector)]);

      // A run that never took a snapshot says how one is recorded.
      await page.goto(origin + "/runs/" + run);
      await click('a[href$="/workspace"]');
      assert.match(await page.$eval("main", (el) => el.textContent), /No snapshot recorded yet/);

      // The run that did: its latest snapshot first, with the changed files and the diff as text.
      await page.goto(origin + "/runs/" + id);
      await click('a[href$="/workspace"]');
      const text = () => page.$eval("main", (el) => el.textContent);
      assert.match(await text(), /edited/);
      const rows = await page.$$eval('table[aria-label="Changed files"] tbody tr', (trs) =>
        trs.map((tr) => [...tr.children].map((td) => td.textContent)),
      );
      assert.deepEqual(rows.map((r) => r.slice(0, 2)), [["Untracked", "NEW.txt"], ["Modified", "NOTES.md"]]);
      assert.match(await page.$eval(".workspace-diff", (el) => el.textContent), /\+The agent added this line\./);
      assert.match(await page.$eval("dl", (el) => el.textContent), /Base commit[0-9a-f]{40}/);
      // What Explorer shows is what the store holds: the same snapshots, read with the program, oldest first.
      const stored = JSON.parse((await execute(host, ["--database", join(dir, "runs.db"), "--json", "workspace", "history", id], { env })).stdout);
      assert.equal(stored.format, "centurion.workspace.v1");
      assert.equal(stored.snapshots.length, 2);
      assert.ok((await text()).includes(stored.snapshots[1].head), "the latest snapshot's head is shown");
      assert.ok((await text()).includes(stored.snapshots[1].sha256), "and its digest");

      // An earlier snapshot is one click away, and it was taken before the edit.
      await click('#earlier-title ~ div ul a');
      assert.match(await text(), /clean/);
      assert.match(await text(), /No files differ from the base commit/);

      // Read only: no form, no button, and the route refuses a write.
      assert.equal(await page.$("main form, main button"), null);
      const post = await fetch(origin + "/runs/" + id + "/workspace", { method: "POST", headers: { Origin: origin } });
      assert.equal(post.status, 405);
      assert.equal((await page.goto(origin + "/runs/does-not-exist/workspace")).status(), 404);
    }, async ({ dir, cli }) => {
      await mkdir(join(dir, "repo"));
      const repository = await realpath(join(dir, "repo"));
      const git = (...args) => execute("git", ["-C", repository, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
        "-c", "commit.gpgsign=false", ...args]);
      await git("init", "-q", "-b", "main");
      await writeFile(join(repository, "NOTES.md"), "The colour of the sky is teal.\n");
      await writeFile(join(repository, ".gitignore"), "*.log\n");
      await git("add", "-A");
      await git("commit", "-q", "-m", "init");
      const installed = join(dir, "bundle");
      await cp(bundle, installed, { recursive: true });
      const manifest = await readFile(join(installed, "bundle.json"), "utf8");
      await writeFile(join(installed, "bundle.json"), manifest.replaceAll("/REPLACE/WITH/ABSOLUTE/REPOSITORY/PATH", repository));
      await execute(host, ["--database", join(dir, "runs.db"), "bundle", "install", installed]);
      await writeFile(join(dir, "nothing.lua"), "workflow.complete([[{}]])");
      const started = await cli("run", "start", "workflow-changes", "--input", '{"mode":"twice"}', "--wait", "--local");
      assert.equal(started.status, "completed");
      await writeFile(join(dir, "started.json"), JSON.stringify({ id: started.id }));
    }, { centurion: host });
  },
);

// A real Centurion run of the spec test bundle (Centurion ADR-0092): the fake claude edits NOTES.md, the workflow records version 1
// in Centurion's store and waits at a spec gate that takes comments. The test drafts and sends two comments with `centurion
// annotate`, which store the batch and answer the gate `revise`. Explorer's daemon then continues the run: the conductor reads
// the stored batch, the fake claude edits NOTES.md and the workflow records version 2 with an answer for each comment, then a
// third version. Explorer must show what the store holds, read through `annotate history`, and offer no way to change anything.
test(
  "the workspace page shows the spec versions, comments and answers Centurion's store holds, and a revise gate shows the annotate commands",
  { timeout: 180000 },
  async () => {
    assert.ok(host && claude && specBundle, "Set CENTURION_BIN, CENTURION_FAKE_CLAUDE and CENTURION_SPEC_BUNDLE");
    process.env.CENTURION_WORKFLOW = host;
    process.env.CENTURION_CLAUDE = claude;
    await withExplorer(async ({ dir, origin, page, env, store }) => {
      const { recorded, waiting } = JSON.parse(await readFile(join(dir, "started.json"), "utf8"));
      const text = () => page.$eval("main", (el) => el.textContent);
      const history = async () => JSON.parse((await execute(host, ["--database", join(dir, "runs.db"), "--json", "annotate", "history", recorded], { env })).stdout);

      // The record is Centurion's store: a file of its own, beside the engine's database, with the spec tables.
      const stored = await history();
      assert.equal(stored.format, "centurion.spec.v1");

      // The daemon continues the run the send released: wait for the third version.
      let content = "";
      for (let i = 0; i < 300; i++) {
        await page.goto(origin + "/runs/" + recorded + "/workspace");
        content = await text();
        if (/Revision 3 of 3 recorded/.test(content)) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      await page.waitForSelector("#spec-title");
      assert.match(content, /Revision 3 of 3 recorded/);
      assert.match(content, /centurion annotate show /);
      // The blob is the git blob id of the bytes the capability read: 40 hex digits, shown in full.
      assert.match(await page.$eval("#spec-title ~ section dl", (el) => el.textContent), /Blob[0-9a-f]{40}/);
      // The latest version holds the line the agent appended, numbered.
      const lines = await page.$$eval("table.spec-lines tr[id]", (rows) => rows.map((row) => row.textContent));
      assert.equal(lines[0], "1The colour of the sky is teal.");
      assert.match(lines.at(-1), /^2The agent added this line\./);
      // The two comments, and the answer to each, as the store holds them.
      assert.match(content, /Is this the right colour\?/);
      assert.match(content, /Applied in revision 2\. Answer to c1/);
      assert.match(content, /Declined in revision 2\. Answer to c2/);
      assert.match(content, /2 comments from/);
      assert.equal(await page.$("main form, main button, main input, main textarea"), null);

      // What Explorer shows is what the store holds: the same versions and the same answers.
      const final = await history();
      assert.equal(final.conductors.length, 1);
      const [held] = final.conductors;
      assert.deepEqual(held.versions.map((version) => version.revision), [1, 2, 3]);
      assert.equal(held.versions[1].batch_id, held.batches[0].batch_id);
      assert.deepEqual(held.batches[0].comments.map((c) => [c.id, c.answer.verdict, c.answer.revision]), [["c1", "applied", 2], ["c2", "declined", 2]]);
      assert.match(content, new RegExp(held.batches[0].batch_id));
      assert.match(content, new RegExp(held.versions[2].blob));
      assert.ok((await readFile(store)).length > 0, "the store is a file of its own");

      // The gate that takes comments shows the two commands, and the plain commands are still there.
      await page.goto(origin + "/runs/" + waiting);
      await page.waitForSelector(".gate");
      // The gate's name and summary are the store's words; the engine's question is only the reference `centurion gate <key>`.
      assert.equal(await page.$eval(".gate h2", (el) => el.textContent), "Gate spec");
      assert.equal(await page.$eval(".gate-summary", (el) => el.textContent), "Review the spec");
      const commands = await page.$$eval(".gate code", (els) => els.map((el) => el.textContent));
      assert.ok(commands.includes("centurion annotate show " + waiting));
      assert.ok(commands.includes("centurion annotate send " + waiting));
      assert.ok(commands.some((command) => command.startsWith("centurion gate approve ")));
      assert.equal(await page.$(".gate button, .gate form, .gate input"), null);
      // Its own spec section shows version 1, with nothing sent yet.
      await page.goto(origin + "/runs/" + waiting + "/workspace");
      assert.match(await text(), /Revision 1 of 1 recorded/);

      // Read only: every write to a run route is refused.
      for (const path of ["/runs/" + recorded + "/workspace", "/runs/" + recorded, "/runs/" + waiting + "/workspace"])
        for (const method of ["POST", "PUT", "PATCH", "DELETE"])
          assert.equal((await fetch(origin + path, { method, headers: { Origin: origin } })).status, 405, method + " " + path);
    }, async ({ dir, cli, env }) => {
      await mkdir(join(dir, "repo"));
      const repository = await realpath(join(dir, "repo"));
      const git = (...args) => execute("git", ["-C", repository, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
        "-c", "commit.gpgsign=false", ...args]);
      await git("init", "-q", "-b", "main");
      await writeFile(join(repository, "NOTES.md"), "The colour of the sky is teal.\n");
      await git("add", "-A");
      await git("commit", "-q", "-m", "init");
      const installed = join(dir, "bundle");
      await cp(specBundle, installed, { recursive: true });
      const manifest = await readFile(join(installed, "bundle.json"), "utf8");
      await writeFile(join(installed, "bundle.json"), manifest.replaceAll("/REPLACE/WITH/ABSOLUTE/REPOSITORY/PATH", repository));
      await execute(host, ["--database", join(dir, "runs.db"), "bundle", "install", installed]);
      // A run that stops at a gate exits non-zero: the reply is on its standard output all the same.
      const gate = (mode) => cli("run", "start", "workflow-spec", "--input", JSON.stringify({ mode }), "--wait", "--local").catch((error) => {
        if (error.code === undefined || !error.stdout) throw error;
        return JSON.parse(error.stdout);
      });
      const recorded = await gate("record");
      assert.equal(recorded.status, "waiting_user");
      const waiting = await gate("revise");
      assert.equal(waiting.status, "waiting_user");
      // Two comments on version 1, kept as drafts on this machine, then sent: the batch goes into Centurion's store and the
      // gate is answered. The daemon that Explorer is given continues the run.
      const annotate = (...args) => execute(host, ["--database", join(dir, "runs.db"), "annotate", ...args], { env: { ...env, CENTURION_ANNOTATIONS: join(dir, "drafts") } });
      await annotate("add", recorded.id, "--lines", "1", "--kind", "remark", "--text", "Is this the right colour?");
      await annotate("add", recorded.id, "--lines", "1", "--kind", "replace", "--text", "Be exact.", "--with", "The colour of the sky is cyan.");
      const sent = await annotate("send", recorded.id);
      assert.match(sent.stdout, /centurion-store\.db/);
      await writeFile(join(dir, "started.json"), JSON.stringify({ recorded: recorded.id, waiting: waiting.id }));
    }, { centurion: host });
  },
);

// EX20 and EX21 from the browser, against a real `centuriond` that Explorer starts on demand (Explorer ADR 0001 and 0002).
// The `record` run waits at a spec gate that takes comments on version 1. The person drafts one comment of each kind in the tab
// (sessionStorage; nothing is sent), opens the review page and confirms one batch: the store holds one batch of four comments
// under the owner actor, and the loop records versions 2 and 3. A draft left on version 1 is then flagged stale and refused
// `stale_version`. The `revise` run is marked ready on its version 1, and a batch on that version is then refused
// `version_ready`. Set CENTURIOND_BIN to the `centuriond` of the CENTURION_BIN build.
test(
  "a person drafts comments of four kinds in the tab, sends them as one batch and marks a version ready, through centuriond",
  { timeout: 180000 },
  async () => {
    const centuriond = process.env.CENTURIOND_BIN;
    assert.ok(host && claude && specBundle && centuriond, "Set CENTURION_BIN, CENTURIOND_BIN, CENTURION_FAKE_CLAUDE and CENTURION_SPEC_BUNDLE");
    process.env.CENTURION_WORKFLOW = host;
    process.env.CENTURION_CLAUDE = claude;
    await withExplorer(async ({ dir, origin, page, env, store }) => {
      const { recorded, waiting } = JSON.parse(await readFile(join(dir, "started.json"), "utf8"));
      const text = (selector) => page.$eval(selector, (el) => el.innerText);
      const click = (selector) => Promise.all([page.waitForNavigation(), page.click(selector)]);
      const history = async (run) => JSON.parse((await execute(host, ["--database", join(dir, "runs.db"), "--json", "annotate", "history", run], { env })).stdout);
      const actions = async () =>
        (await execute("sqlite3", ["-separator", "|", store,
          "select r.record, a.kind, a.name, r.action, r.principal, r.state, substr(r.request_key, 1, 9) " +
          "from action_records r join actors a using (actor_id) order by r.acted_at_ms, r.record"])).stdout.trim().split("\n").filter(Boolean);
      const drafted = () => page.$$eval(".spec-draft-item", (items) => items.length);
      const draft = async ({ kind, start, text: comment, replacement }) => {
        const before = await drafted();
        await page.select(".spec-draft select[name=kind]", kind);
        await page.type(".spec-draft input[name=start]", String(start));
        if (comment) await page.type(".spec-draft textarea[name=text]", comment);
        if (replacement) await page.type(".spec-draft textarea[name=replacement]", replacement);
        await page.click(".spec-draft button[type=submit]");
        await page.waitForFunction((n) => document.querySelectorAll(".spec-draft-item").length === n, {}, before + 1);
      };

      // The drafting form is the script's: the server sent it hidden. Four drafts, one of each kind, on version 1's one line.
      await page.goto(origin + "/runs/" + recorded + "/workspace");
      await page.waitForSelector(".spec-draft:not([hidden])");
      assert.match(await text(".spec-conductor dl"), /Revision 1 of 1 recorded/);
      for (const each of [
        { kind: "delete", start: 1 },
        { kind: "insert", start: 1, text: "Add the hue.", replacement: "The hue is blue-green." },
        { kind: "replace", start: 1, text: "Be <b>exact</b>.", replacement: "The colour of the sky is cyan." },
        { kind: "remark", start: 1, text: "Is this the right colour?" },
      ]) await draft(each);
      assert.equal(await page.$(".spec-draft-item[data-stale]"), null);
      // A draft lives in the tab and survives a reload; nothing reached the store.
      await page.reload();
      await page.waitForSelector(".spec-draft-item");
      assert.equal(await drafted(), 4);
      assert.match(await page.$eval(".spec-draft-item[data-kind=replace]", (el) => el.innerHTML), /Be &lt;b&gt;exact&lt;\/b&gt;\./);
      assert.deepEqual(await actions(), []);
      assert.equal((await history(recorded)).conductors[0].batches.length, 0);

      // The review page names the run, the conductor, the version and every comment with its quote; confirming sends one batch.
      await click(".spec-send button");
      assert.match(await text("h1"), /^Send a batch of comments$/);
      assert.match(await text(".action-facts"), /Version\s+revision 1 \(NOTES\.md\)[\s\S]*Comments\s+4/);
      assert.deepEqual(await page.$$eval(".action-comments li", (els) => els.map((el) => el.dataset.kind)), ["delete", "insert", "replace", "remark"]);
      assert.deepEqual(await actions(), [], "the review page sent nothing");
      await click('form[method="post"] button');
      assert.match(await text("h1"), /^Sent$/);
      const sent = JSON.parse(await text("pre code"));
      assert.equal(sent.comments, 4);
      assert.equal(sent.actor.name, "owner");
      // The tab's drafts of that version are gone once the batch is sent.
      assert.equal(await page.evaluate((root) => sessionStorage.getItem("centurion-explorer.spec-drafts." + root), recorded), null);

      // The store holds one batch of four under the owner, and the loop answers it in version 2, then records version 3.
      let held;
      for (let i = 0; i < 300; i++) {
        held = (await history(recorded)).conductors[0];
        if (held.versions.length === 3) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      assert.deepEqual(held.versions.map((version) => version.revision), [1, 2, 3]);
      assert.equal(held.batches.length, 1);
      assert.equal(held.batches[0].actor_kind, "person");
      assert.deepEqual(held.batches[0].comments.map((c) => [c.id, c.kind, c.quote]), [
        ["c1", "delete", "The colour of the sky is teal."], ["c2", "insert", "The colour of the sky is teal."],
        ["c3", "replace", "The colour of the sky is teal."], ["c4", "remark", "The colour of the sky is teal."]]);
      assert.equal(held.versions[1].batch_id, held.batches[0].batch_id);
      assert.deepEqual(await actions(), ["spec_batch|person|owner|comment|local|delivered|explorer:"]);

      // A draft made on version 1 and still in the tab once version 3 is shown: flagged stale, never offered for sending, and
      // refused stale_version with nothing stored if its batch is sent anyway. The sent batch shows its stale-pin flag.
      for (let i = 0; i < 40; i++) {
        await page.goto(origin + "/runs/" + recorded + "/workspace");
        if (/Revision 3 of 3 recorded/.test(await text(".spec-conductor dl"))) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      assert.match(await text(".spec-revision"), /Stale pin: this comment was made on revision 1/);
      const [conductor, blob1] = [held.conductor_run_id, held.versions[0].blob];
      await page.evaluate((root, conductor, blob) => sessionStorage.setItem("centurion-explorer.spec-drafts." + root, JSON.stringify([
        { id: "old", conductor, revision: 1, blob, kind: "remark", start: 1, end: 1, text: "Late thought.", quote: "The colour of the sky is teal." }])),
        recorded, conductor, blob1);
      await page.reload();
      await page.waitForSelector(".spec-draft-item[data-stale]");
      assert.match(await text(".spec-draft-item"), /Stale pin: drafted on revision 1/);
      assert.equal(await page.$eval(".spec-send", (el) => el.hidden), true);
      const stale = await page.goto(origin + "/runs/" + recorded + "/actions?" + new URLSearchParams({ action: "spec.send", conductor, blob: blob1,
        comments: JSON.stringify([{ kind: "remark", start: 1, end: 1, text: "Late thought." }]) }));
      assert.equal(stale.status(), 409);
      assert.match(await text("main"), /conflict \(stale_version\)/);
      await click('a[href$="/workspace"]');
      await page.waitForSelector(".spec-draft-item[data-stale]");
      await page.click(".spec-draft-item button");
      await page.waitForFunction(() => document.querySelectorAll(".spec-draft-item").length === 0);
      assert.equal((await history(recorded)).conductors[0].batches.length, 1);

      // Mark ready: the waiting run's version 1 gets a verdict and the run a spec.ready signal; its gate still waits, and a
      // batch on that version is now refused version_ready.
      await page.goto(origin + "/runs/" + waiting + "/workspace");
      await page.waitForSelector(".spec-ready button");
      await click(".spec-ready button");
      assert.match(await text("h1"), /^Mark a spec version ready$/);
      await click('form[method="post"] button');
      assert.match(await text("h1"), /^Sent$/);
      assert.deepEqual((await actions()).slice(1), ["spec_ready|person|owner|ready|local|delivered|explorer:"]);
      await page.goto(origin + "/runs/" + waiting + "/workspace");
      await page.waitForSelector(".spec-draft:not([hidden])");
      await draft({ kind: "remark", start: 1, text: "One more?" });
      await click(".spec-send button");
      await click('form[method="post"] button');
      assert.match(await text("main"), /conflict \(version_ready\)/);
      assert.equal((await history(waiting)).conductors[0].batches.length, 0);
      assert.equal(await page.evaluate((root) => JSON.parse(sessionStorage.getItem("centurion-explorer.spec-drafts." + root)).length, waiting), 1,
        "a refused batch keeps its drafts");
    }, async ({ dir, cli }) => {
      await mkdir(join(dir, "repo"));
      const repository = await realpath(join(dir, "repo"));
      const git = (...args) => execute("git", ["-C", repository, "-c", "user.name=t", "-c", "user.email=t@example.invalid",
        "-c", "commit.gpgsign=false", ...args]);
      await git("init", "-q", "-b", "main");
      await writeFile(join(repository, "NOTES.md"), "The colour of the sky is teal.\n");
      await git("add", "-A");
      await git("commit", "-q", "-m", "init");
      const installed = join(dir, "bundle");
      await cp(specBundle, installed, { recursive: true });
      const manifest = await readFile(join(installed, "bundle.json"), "utf8");
      await writeFile(join(installed, "bundle.json"), manifest.replaceAll("/REPLACE/WITH/ABSOLUTE/REPOSITORY/PATH", repository));
      await execute(host, ["--database", join(dir, "runs.db"), "bundle", "install", installed]);
      const gate = (mode) => cli("run", "start", "workflow-spec", "--input", JSON.stringify({ mode }), "--wait", "--local").catch((error) => {
        if (error.code === undefined || !error.stdout) throw error;
        return JSON.parse(error.stdout);
      });
      const recorded = await gate("record");
      assert.equal(recorded.status, "waiting_user");
      const waiting = await gate("revise");
      assert.equal(waiting.status, "waiting_user");
      await writeFile(join(dir, "started.json"), JSON.stringify({ recorded: recorded.id, waiting: waiting.id }));
    }, { centurion: host, daemonCommand: centuriond, actions: true });
  },
);
