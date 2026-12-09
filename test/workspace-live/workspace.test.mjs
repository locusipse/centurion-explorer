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

// A real Centurion run: the fake claude edits a tracked file and creates a new one, then the workflow calls
// workspace.changes (wf.changes). Explorer must show what the effect log recorded, through a real daemon.
test(
  "the workspace page shows the snapshots a real run recorded and offers no way to change anything",
  { timeout: 120000 },
  async () => {
    assert.ok(host && claude && bundle, "Set CENTURION_BIN, CENTURION_FAKE_CLAUDE and CENTURION_WORKSPACE_BUNDLE");
    process.env.CENTURION_WORKFLOW = host;
    process.env.CENTURION_CLAUDE = claude;
    await withExplorer(async ({ dir, cli, page, origin }) => {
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

      // An earlier snapshot is one click away, and it was taken before the edit.
      await click('#earlier-title ~ ul a');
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
    });
  },
);
