import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute } from "node:path";

import { layout } from "./pages.js";
import {
  LiveEvals, LiveJobDetail, canRegrade, liveWalkthroughDigest, liveJobUrl, liveStartRequest,
  type Check, type EvalReport, type LiveJob, type LiveSource,
} from "./live-evals.js";
import { liveWalkthrough } from "./eval-walkthrough.js";

type Definition = {
  revision: string;
  id: string;
  kind: "colours" | "workflow" | "document-handoff";
  source: string;
  minimum_overlap_ms?: number;
  expected_status?: string;
  expected_result?: unknown;
};
type Run = {
  id: string;
  started_at: string;
  definition: Definition;
  report: EvalReport;
};
type Dashboard = {
  sources: string[];
  definitions: Definition[];
  runs: Run[];
  live_sources?: LiveSource[];
  live_jobs?: LiveJob[];
};
type Runner = { checkout: string; store: string; centurion: string };

export function configuredEvalRunner(): Runner | undefined {
  if (process.env.EXPLORER_HOSTED_CONFIG) return;
  const checkout = process.env.EXPLORER_EVAL_WORKBENCH;
  const store = process.env.EXPLORER_EVAL_STORE;
  if (!checkout || !store || !isAbsolute(checkout) || !isAbsolute(store)) return;
  return { checkout, store, centurion: process.env.EXPLORER_EVAL_CENTURION ?? "centurion" };
}

function invoke<T>(runner: Runner, request: object) {
  return new Promise<T>((resolve, reject) => {
    const process = execFile("python3", [
      "-m", "workbench", "evals", runner.store, "--centurion", runner.centurion,
    ], { cwd: runner.checkout, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (failure, stdout) => {
      try {
        const value = JSON.parse(stdout);
        if (failure)
          reject(Error(typeof value?.error === "string" ? value.error : "Workbench could not finish the request."));
        else resolve(value as T);
      } catch {
        reject(Error("Workbench did not return an eval response."));
      }
    });
    process.stdin?.on("error", () => {});
    process.stdin?.end(JSON.stringify(request));
  });
}

// Keep expected payloads, raw evidence and local workbench paths out of the prototype.
export async function evaluationHistory(runner: Runner, edit: string | null = null) {
  const { runs, sources = [], definitions = [], live_sources = [], live_jobs = [] } = await invoke<Dashboard>(runner, { op: "list" });
  if (edit !== null) {
    const selected = definitions.find(d => d.revision === edit);
    return selected && /^[a-f0-9]{64}$/.test(edit)
      ? { revision: selected.revision, expected_result: selected.expected_result } : undefined;
  }
  const history = runs.map(({ id, started_at, definition, report }) => ({
    id, started_at, name: definition.id, revision: definition.revision,
    status: report.status, grader: report.grader_version, profile: report.profile,
    stages: Object.entries(report.stages).map(([name, stage]) => ({
      name, status: stage.status,
      checks: Object.entries(stage.checks).map(([name, check]) => ({
        name, status: check.status, detail: check.detail,
        ...(name === "workflow_status" && typeof check.expected === "string" && typeof check.actual === "string"
          ? { expected: check.expected, actual: check.actual } : {}),
        overlap_ns: check.overlap_ns, minimum_ms: check.minimum_ms,
      })),
    })),
  }));
  return {
    sources, runs: history,
    jobs: live_jobs.map(job => {
      const { id, source, revision, profile, state, stage, created_at, updated_at,
        estimated_cost_cents, approved_cost_cents, minimum_overlap_ms, run_ids, case_sha256, report } = job;
      return {
        canRegrade: canRegrade(job), walkthrough: !!liveWalkthroughDigest(job),
        id, source, revision, profile, state, stage, created_at, updated_at, estimated_cost_cents, approved_cost_cents,
        minimum_overlap_ms, run_ids, case_sha256, verdict: report?.status,
      };
    }),
    definitions: definitions.map(({ id, revision, source, kind, expected_status, expected_result, minimum_overlap_ms }) =>
      ({ id, revision, source, kind, expected_status, checks_result: expected_result !== undefined, minimum_overlap_ms })),
    live: live_sources.map(({ id, label, revision, profile, case_sha256, estimated_cost_cents, approved_cost_cents, minimum_overlap_ms }) =>
      ({ id, label, revision, profile, case_sha256, estimated_cost_cents, approved_cost_cents, minimum_overlap_ms })),
  };
}

function flatten(report: EvalReport): Map<string, Check> {
  return new Map(Object.entries(report.stages).flatMap(([stage, report]) =>
    Object.entries(report.checks).map(([id, check]) => [stage + " / " + id, check]),
  ));
}

function title(run: Run) {
  return run.definition.id + " · " + run.report.status + " · " + run.started_at;
}

function CheckResult({ check }: { check?: Check }) {
  if (!check) return <>Unavailable</>;
  return <>
    {check.status}
    {typeof check.overlap_ns === "number" && <div>{check.overlap_ns / 1_000_000} ms observed</div>}
    {typeof check.minimum_ms === "number" && <div>{check.minimum_ms} ms required</div>}
  </>;
}

function Compare({ runs, left, right }: { runs: Run[]; left: string | null; right: string | null }) {
  const baseline = runs.find(run => run.id === left);
  const candidate = runs.find(run => run.id === right);
  if (runs.length < 2) return null;
  const before = baseline && flatten(baseline.report);
  const after = candidate && flatten(candidate.report);
  const changed = (key: string) => {
    const left = before?.get(key), right = after?.get(key);
    return left?.status !== right?.status || left?.overlap_ns !== right?.overlap_ns ||
      left?.minimum_ms !== right?.minimum_ms;
  };
  const checks = [...new Set([...(before?.keys() ?? []), ...(after?.keys() ?? [])])]
    .sort((a, b) => Number(changed(b)) - Number(changed(a)) || a.localeCompare(b));
  return (
    <section className="eval-comparison">
      <h2>Compare eval runs</h2>
      <form action="/evals" className="tools">
        <label>Baseline <select name="left" defaultValue={left ?? runs[1].id}>
          {runs.map(run => <option key={run.id} value={run.id}>{title(run)}</option>)}
        </select></label>
        <label>Candidate <select name="right" defaultValue={right ?? runs[0].id}>
          {runs.map(run => <option key={run.id} value={run.id}>{title(run)}</option>)}
        </select></label>
        <button>Compare</button>
      </form>
      {baseline && candidate && <table className="eval-compare">
        <thead><tr><th scope="col">Evidence</th><th scope="col">Baseline</th><th scope="col">Candidate</th></tr></thead>
        <tbody>
          <tr><th scope="row">Eval revision</th><td className="mono">{baseline.definition.revision.slice(0, 12)}</td><td className="mono">{candidate.definition.revision.slice(0, 12)}</td></tr>
          <tr><th scope="row">Execution profile</th><td>{baseline.report.profile ?? "—"}</td><td>{candidate.report.profile ?? "—"}</td></tr>
          <tr><th scope="row">Grader version</th><td>{baseline.report.grader_version}</td><td>{candidate.report.grader_version}</td></tr>
          <tr><th scope="row">Settings</th>{[baseline, candidate].map(run => (
            <td key={run.id}>
              <details>
                <summary>{run.definition.source}</summary>
                <pre>{JSON.stringify(run.definition, null, 2)}</pre>
              </details>
            </td>
          ))}</tr>
          {checks.map(check => <tr key={check}>
            <th scope="row">{check}</th>
            <td><CheckResult check={before?.get(check)} /></td>
            <td><CheckResult check={after?.get(check)} /></td>
          </tr>)}
        </tbody>
      </table>}
    </section>
  );
}

function ReportChecks({ report }: { report: EvalReport }) {
  return <table><thead><tr><th scope="col">Check</th><th scope="col">Verdict</th><th scope="col">Evidence</th></tr></thead>
    <tbody>{[...flatten(report)].map(([label, check]) =>
      <tr key={label}><th scope="row">{label}</th><td><CheckResult check={check} /></td>
        <td>{check.evidence}{check.detail && <p>{check.detail}</p>}{check.quote && <blockquote>{check.quote}</blockquote>}</td></tr>,
    )}</tbody>
  </table>;
}

function page(state: Dashboard, url: URL) {
  const selected = state.definitions.find(item => item.revision === url.searchParams.get("edit"));
  const focused = url.searchParams.get("run");
  return layout("Evals", <>
    <h1>Evals</h1>
    <LiveEvals sources={state.live_sources ?? []} jobs={state.live_jobs ?? []} selected={url.searchParams.get("live")} />
    <section>
      <h2>{selected ? "Edit eval revision" : "Configure an eval"}</h2>
      {state.sources.length === 0 ? <p>Register retained evidence in Workbench to configure an eval.</p> :
        <form method="post" action="/evals" className="eval-form">
          <input type="hidden" name="op" value="save" />
          <label>Eval name <input name="id" required pattern="[a-z0-9][a-z0-9-]{0,63}" defaultValue={selected?.id} /></label>
          <label>Evidence source <select name="source" defaultValue={selected?.source}>
            {state.sources.map(source => <option key={source}>{source}</option>)}
          </select></label>
          <label>Eval kind <select name="kind" defaultValue={selected?.kind ?? "colours"}>
            <option value="colours">Colours scenario</option>
            <option value="workflow">Centurion workflow replay</option>
            <option value="document-handoff">New document-handoff workflow</option>
          </select></label>
          <fieldset>
            <legend>Colours settings</legend>
            <label>Minimum overlap (ms) <input type="number" name="minimum" min="1" max="3600000" defaultValue={selected?.minimum_overlap_ms ?? 1} /></label>
          </fieldset>
          <fieldset>
            <legend>Workflow replay settings</legend>
            <label>Expected status <select name="expected_status" defaultValue={selected?.expected_status ?? "completed"}>
              {["completed", "failed", "cancelled", "nondeterministic"].map(value => <option key={value}>{value}</option>)}
            </select></label>
            <label>Expected result (optional JSON)
              <textarea name="expected_result" rows={3} defaultValue={selected?.expected_result === undefined ? "" : JSON.stringify(selected.expected_result, null, 2)} />
            </label>
          </fieldset>
          <button>Save revision</button>
        </form>}
    </section>
    <section>
      <h2>Saved revisions</h2>
      {state.definitions.length ? <table>
        <thead><tr><th scope="col">Eval</th><th scope="col">Source</th><th scope="col">Revision</th><th scope="col">Actions</th></tr></thead>
        <tbody>{state.definitions.map(definition => (
          <tr key={definition.revision}>
            <td>{definition.id}</td><td>{definition.source}</td><td className="mono">{definition.revision.slice(0, 12)}</td>
            <td>
              <a href={"/evals?edit=" + definition.revision}>Edit settings</a>
              <form method="post" action="/evals" className="eval-run">
                <input type="hidden" name="op" value="run" />
                <input type="hidden" name="revision" value={definition.revision} />
                <button>Run eval</button>
              </form>
            </td>
          </tr>
        ))}</tbody>
      </table> : <p>No saved revisions.</p>}
    </section>
    <Compare runs={state.runs} left={url.searchParams.get("left")} right={url.searchParams.get("right")} />
    <section>
      <h2>Run history</h2>
      {state.runs.map(run => <details key={run.id} id={"eval-run-" + run.id} open={run.id === focused}>
        <summary>{title(run)}</summary>
        <p>Revision <code>{run.definition.revision}</code></p>
        {run.report.profile && <p>Execution profile <code>{run.report.profile}</code></p>}
        {run.report.centurion_run_id && <p>
          {run.definition.kind === "document-handoff"
            ? <>Centurion run <code>{run.report.centurion_run_id}</code></>
            : <a href={"/runs/" + encodeURIComponent(run.report.centurion_run_id)}>Centurion run</a>}
        </p>}
        {run.report.definition_id && <p>Workflow definition <code>{run.report.definition_id}</code></p>}
        <ReportChecks report={run.report} />
      </details>)}
      {!state.runs.length && <p>No evals have run.</p>}
    </section>
  </>, "evals");
}

/** A form that is not URL-encoded, or is past its limit. `status` is the HTTP answer the action route gives it. */
export class FormRefused extends Error {
  constructor(readonly status: 413 | 415, message: string) {
    super(message);
  }
}

/** The body of a same-origin form POST: URL-encoded only, at most `limit` bytes (16 KiB, the eval launch's). */
export async function formData(req: IncomingMessage, limit = 16 * 1024, what = "Eval settings") {
  if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")
    throw new FormRefused(415, "Submit the form as a URL-encoded form.");
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > limit) throw new FormRefused(413, what + " exceed the form limit.");
  }
  return new URLSearchParams(body);
}

export async function serveEvals(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  origin: string,
  runner: Runner,
) {
  if (req.method === "GET") {
    try {
      const id = url.searchParams.get("job");
      if (id === null) {
        res.end(page(await invoke<Dashboard>(runner, { op: "list" }), url));
      } else {
        if (!/^[a-f0-9]{32}$/.test(id)) {
          res.writeHead(404).end(layout("Live eval unavailable", "Unknown live eval job.", "evals"));
          return;
        }
        const job = await invoke<LiveJob>(runner, { op: "live_status", id });
        const format = url.searchParams.get("format");
        if (format === "json") {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" })
            .end(JSON.stringify({ state: job.state, stage: job.stage, updated_at: job.updated_at }));
        } else if (format === "walkthrough") {
          const bytes = await liveWalkthrough(job).catch(() => undefined);
          if (!bytes) {
            res.writeHead(404).end(layout("Walkthrough unavailable", "The retained walkthrough is unavailable.", "evals"));
            return;
          }
          res.writeHead(200, {
            "Content-Type": "video/mp4",
            "Content-Length": bytes.length,
            "Content-Disposition": 'attachment; filename="colours-end-to-end.mp4"',
          }).end(bytes);
        } else {
          res.end(layout("Live eval", <LiveJobDetail job={job}>
            {job.report && <section>
              <h2>Eval checks</h2>
              <a href={"/evals?right=" + encodeURIComponent(job.id)}>Compare this run</a>
              <ReportChecks report={job.report} />
            </section>}
          </LiveJobDetail>, "evals"));
        }
      }
    } catch (error) {
      res.writeHead(503).end(layout("Evals unavailable", (error as Error).message, "evals"));
    }
    return;
  }
  if (req.method !== "POST") { res.writeHead(405, { Allow: "GET, POST" }).end(); return; }
  if (req.headers.origin !== origin) { res.writeHead(403).end(); return; }

  try {
    const input = await formData(req);
    const op = input.get("op");
    const intent = req.headers["x-explorer-evaluation"];
    const prototype = intent !== undefined;
    const allowed = intent === "save" ? op === "save" :
      intent === "launch" && (op === "run" || op === "live_start" || op === "live_regrade");
    if (prototype && (process.env.EXPLORER_PROTOTYPE !== "1" || !allowed)) {
      res.writeHead(404).end();
      return;
    }
    let launchId: string | undefined;
    let location: string;
    if (op === "save") {
      const kind = input.get("kind");
      const raw = input.get("expected_result")?.trim();
      const definition = {
        id: input.get("id"), source: input.get("source"), kind,
        ...(kind === "colours" ? { minimum_overlap_ms: Number(input.get("minimum")) } :
          kind === "workflow" ? { expected_status: input.get("expected_status"),
            ...(raw ? { expected_result: JSON.parse(raw) } : {}) } : {}),
      };
      const saved = await invoke<Definition>(runner, { op, definition });
      if (prototype) {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify({ revision: saved.revision }));
        return;
      }
      location = "/evals?edit=" + encodeURIComponent(saved.revision);
    } else if (op === "run") {
      const result = await invoke<Run>(runner, { op, revision: input.get("revision") });
      launchId = result.id;
      location = "/evals?run=" + encodeURIComponent(result.id) + "#eval-run-" + encodeURIComponent(result.id);
    } else if (op === "live_start") {
      const job = await invoke<LiveJob>(runner, liveStartRequest(input));
      launchId = job.id;
      location = liveJobUrl(job.id);
    } else if (op === "live_regrade") {
      const id = input.get("id");
      if (!id || !/^[a-f0-9]{32}$/.test(id)) throw Error("Unknown live eval job.");
      const job = await invoke<LiveJob>(runner, { op, id });
      launchId = job.id;
      location = liveJobUrl(job.id);
    } else {
      throw Error("Unknown eval operation.");
    }
    if (prototype) {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
        .end(JSON.stringify({ id: launchId }));
      return;
    }
    res.writeHead(303, { Location: location }).end();
  } catch (error) {
    res.writeHead(400).end(layout("Eval request failed", <><p role="alert">{(error as Error).message}</p><a href="/evals">Back to evals</a></>, "evals"));
  }
}
