import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withExplorer } from "./explorer.mjs";

const job = "8".repeat(32);
const revision = "1".repeat(64);
const ordered = "2".repeat(64);
const parallel = "3".repeat(64);
const source = "colours-candidate";
const movie = "fixture movie bytes";
const movieDigest = createHash("sha256").update(movie).digest("hex");

test("review an exact live eval budget, reopen a background job, and compare its result", { timeout: 90000 }, () =>
  withExplorer(async ({ dir, page, origin }) => {
    const store = join(dir, "evals");
    const created = join(store, "approved.json");
    const fields = { op: "live_start", source, revision, profile: "codex-exec", approved_cost_cents: "5" };
    await page.goto(origin + "/evals?live=" + source);
    const review = await page.$eval(".eval-live-review", node => node.textContent);
    for (const value of [ordered, parallel, "codex-exec", "2 US cents", "5 US cents"])
      assert.ok(review.includes(value));
    assert.equal(await page.$eval('input[name="confirmed"]', node => node.checked), false);
    const unapproved = await fetch(origin + "/evals", {
      method: "POST", body: new URLSearchParams(fields), headers: { Origin: origin },
    });
    assert.equal(unapproved.status, 400);
    const crossOrigin = await fetch(origin + "/evals", {
      method: "POST", body: new URLSearchParams({ ...fields, confirmed: "yes" }),
      headers: { Origin: "https://elsewhere.test" },
    });
    assert.equal(crossOrigin.status, 403);
    await assert.rejects(access(created));
    await page.click('input[name="confirmed"]');
    await Promise.all([page.waitForNavigation(), page.click(".eval-live-approve button")]);
    assert.equal(page.url(), origin + "/evals?job=" + job);
    assert.equal(await page.$eval("#live-eval-state", node => node.textContent), "queued");
    const download = origin + `/evals?job=${job}&format=walkthrough`;
    assert.equal((await fetch(download)).status, 404);
    assert.deepEqual(JSON.parse(await readFile(created)), {
      ...fields, approved_cost_cents: 5, confirmed: true,
    });

    await page.goto(origin + "/evals");
    await Promise.all([page.waitForNavigation(), page.click(`a[href="/evals?job=${job}"]`)]);
    await writeFile(join(store, "state"), "running");
    await page.waitForFunction(() => document.querySelector("#live-eval-state")?.textContent === "running");
    await writeFile(join(store, "state"), "finished");
    await page.waitForFunction(() => document.querySelector("#live-eval-state")?.textContent === "finished");
    const result = await page.$eval("main", node => node.textContent);
    assert.match(result, /complete.*ordered-run.*parallel-run.*Retained evidence.*walkthrough\.mp4/s);
    assert.equal(await page.$eval('a[href$="format=walkthrough"]', node => node.href), download);
    const response = await fetch(download);
    assert.equal(response.headers.get("content-type"), "video/mp4");
    assert.equal(await response.text(), movie);
    const path = join(store, "evidence", "colours-end-to-end.mp4");
    await writeFile(path, "changed after grading");
    assert.equal((await fetch(download)).status, 404);
    await writeFile(join(store, "other.mp4"), movie);
    await unlink(path);
    await symlink(join(store, "other.mp4"), path);
    assert.equal((await fetch(download)).status, 404);
    await page.goto(origin + "/evals?left=baseline&right=" + job);
    await page.waitForSelector(".eval-compare");
    assert.match(await page.$eval(".eval-compare", node => node.textContent), /Eval revision.*codex-exec.*walkthrough.*pass/s);
    await writeFile(join(store, "state"), "interrupted");
    assert.equal((await page.goto(origin + "/evals?job=" + job)).status(), 200);
    assert.equal(await page.$eval("#live-eval-state", node => node.textContent), "interrupted");
    assert.match(await page.$eval('[role="alert"]', node => node.textContent), /worker stopped/);
    assert.match(await page.$eval("main", node => node.textContent), /Verdict.*incomplete/s);
  }, async ({ dir }) => {
    const fixture = join(dir, "workbench", "workbench");
    await mkdir(fixture, { recursive: true });
    await mkdir(join(dir, "evals", "evidence"), { recursive: true });
    await writeFile(join(dir, "evals", "evidence", "colours-end-to-end.mp4"), movie);
    await writeFile(join(fixture, "__init__.py"), "");
    await writeFile(join(fixture, "__main__.py"), fixtureProgram);
  }, { evalRunner: true }));

const fixtureProgram = `
import json
from pathlib import Path
import sys

store = Path(sys.argv[2])
request = json.load(sys.stdin)
source = {
    'id': '${source}', 'label': 'Fresh Colours', 'revision': '${revision}',
    'profile': 'codex-exec', 'estimated_cost_cents': 2, 'approved_cost_cents': 5,
    'case_sha256': {'ordered': '${ordered}', 'parallel': '${parallel}'},
}
verdict = {'status': 'pass', 'grader_version': 1, 'profile': 'codex-exec', 'stages': {
    'explorer': {'status': 'pass', 'checks': {'walkthrough': {'status': 'pass', 'evidence': 'walkthrough.mp4',
                                                           'sha256': '${movieDigest}'}}},
}}
job = dict(source, id='${job}', source=source['id'], state='queued', stage='queued',
           created_at='2026-12-08T16:00:00Z', updated_at='2026-12-08T16:01:00Z')
accepted = store / 'approved.json'
flag = store / 'state'
if flag.exists():
    job.update(state=flag.read_text(), stage='launch')
if job['state'] == 'finished':
    job.update(stage='complete', report=verdict, evidence_path=str((store / 'evidence').resolve()),
               run_ids={'ordered': 'ordered-run', 'parallel': 'parallel-run'})
if job['state'] == 'interrupted':
    job.update(stage='interrupted', error='The worker stopped before recording a verdict.',
               report=dict(verdict, status='incomplete'))
definition = {'revision': source['revision'], 'id': 'Fresh Colours', 'kind': 'colours', 'source': source['id']}
if request['op'] == 'list':
    runs = [{'id': 'baseline', 'definition': dict(definition, id='Baseline'), 'report': verdict, 'started_at': job['created_at']}]
    if job['state'] == 'finished':
        runs += [{'id': job['id'], 'definition': definition, 'report': verdict, 'started_at': job['created_at']}]
    print(json.dumps({'sources': [], 'definitions': [], 'runs': runs,
                      'live_sources': [source], 'live_jobs': [job] if accepted.exists() else []}))
elif request['op'] == 'live_start':
    accepted.write_text(json.dumps(request))
    print(json.dumps(job))
else:
    assert request == {'op': 'live_status', 'id': job['id']}
    assert accepted.exists()
    print(json.dumps(job))
`;
