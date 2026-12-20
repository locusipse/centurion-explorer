import type { ReactNode } from "react";

type CaseDigests = { ordered: string; parallel: string };

export type Check = {
  expected?: unknown;
  actual?: unknown;
  status: string;
  evidence?: string;
  sha256?: string;
  detail?: string;
  quote?: string;
  overlap_ns?: number;
  minimum_ms?: number;
};

export type EvalReport = {
  status: string;
  grader_version: number;
  profile?: string;
  centurion_run_id?: string;
  definition_id?: string;
  stages: Record<string, { status: string; checks: Record<string, Check> }>;
};

export type LiveSource = {
  id: string;
  label: string;
  revision: string;
  profile: string;
  case_sha256: CaseDigests;
  estimated_cost_cents: number;
  approved_cost_cents: number;
  minimum_overlap_ms?: number;
};

export type LiveJob = {
  id: string;
  source: string;
  revision: string;
  profile: string;
  case_sha256: CaseDigests;
  state: "queued" | "running" | "finished" | "interrupted";
  stage: string;
  estimated_cost_cents: number;
  approved_cost_cents: number;
  minimum_overlap_ms?: number;
  created_at: string;
  updated_at: string;
  run_ids?: { ordered?: string; parallel?: string };
  report?: EvalReport;
  evidence_path?: string;
  error?: string;
};

export function liveJobUrl(id: string): string {
  return "/evals?job=" + encodeURIComponent(id);
}

export function liveJobActive(job: LiveJob): boolean {
  return job.state === "queued" || job.state === "running";
}

export function canRegrade(job: LiveJob): boolean {
  return !liveJobActive(job) && job.report?.status === "incomplete" &&
    !!job.run_ids?.ordered && !!job.run_ids?.parallel;
}

export function liveWalkthroughDigest(job: LiveJob): string | undefined {
  const check = job.report?.stages.explorer?.checks.walkthrough;
  if (job.state === "finished" && check?.status === "pass" && check.sha256 && /^[a-f0-9]{64}$/.test(check.sha256))
    return check.sha256;
}

function label(value: string): string {
  return value.replaceAll("_", " ");
}

function cents(value: number): string {
  return value + " US cents";
}

export function LiveEvals({ sources, jobs, selected }: {
  sources: LiveSource[];
  jobs: LiveJob[];
  selected: string | null;
}) {
  if (!sources.length && !jobs.length) return null;
  const source = sources.find(candidate => candidate.id === selected);
  return (
    <section aria-labelledby="live-eval-heading">
      <h2 id="live-eval-heading">Live evals</h2>
      {sources.length > 0 && <form action="/evals" className="eval-live-select">
        <label>Reviewed submission
          <select name="live" defaultValue={source?.id ?? ""} required>
            <option value="" disabled>Select a reviewed submission</option>
            {sources.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.label} · {candidate.profile}</option>)}
          </select>
        </label>
        <button>Review live launch</button>
      </form>}
      {selected && !source && <p role="status">The reviewed submission is unavailable.</p>}
      {source && <div className="eval-live-review">
        <h3>Review live launch</h3>
        <dl>
          <dt>Submission</dt><dd>{source.label}</dd>
          <dt>Execution profile</dt><dd>{source.profile}</dd>
          <dt>Ordered SHA-256</dt><dd><code>{source.case_sha256.ordered}</code></dd>
          <dt>Parallel SHA-256</dt><dd><code>{source.case_sha256.parallel}</code></dd>
          <dt>Estimated cost</dt><dd>{cents(source.estimated_cost_cents)}</dd>
          <dt>Approved budget</dt><dd>{cents(source.approved_cost_cents)}</dd>
          {source.minimum_overlap_ms !== undefined && <><dt>Minimum overlap</dt><dd>{source.minimum_overlap_ms} ms</dd></>}
        </dl>
        <form method="post" action="/evals" className="eval-live-approve">
          <input type="hidden" name="op" value="live_start" />
          <input type="hidden" name="source" value={source.id} />
          <input type="hidden" name="revision" value={source.revision} />
          <input type="hidden" name="profile" value={source.profile} />
          <input type="hidden" name="approved_cost_cents" value={source.approved_cost_cents} />
          <label><input type="checkbox" name="confirmed" value="yes" required /> I approve this live run and its budget.</label>
          <button>Launch live eval</button>
        </form>
      </div>}
      {jobs.length > 0 && <table className="eval-live-jobs">
        <caption>Live job history</caption>
        <thead><tr><th scope="col">Submission</th><th scope="col">State</th><th scope="col">Verdict</th><th scope="col">Submitted</th></tr></thead>
        <tbody>{jobs.map(job => <tr key={job.id}>
          <td><a href={liveJobUrl(job.id)}>{job.source}</a><div>{job.profile}</div></td>
          <td>{label(job.state)}</td>
          <td>{job.report?.status ?? "—"}</td>
          <td>{job.created_at}</td>
        </tr>)}</tbody>
      </table>}
    </section>
  );
}

export function LiveJobDetail({ job, children }: { job: LiveJob; children?: ReactNode }) {
  return <>
    <p><a href="/evals">Back to evals</a></p>
    <h1>Live eval</h1>
    <dl className="eval-live-summary">
      <dt>Submission</dt><dd>{job.source}</dd>
      <dt>Job ID</dt><dd><code>{job.id}</code></dd>
      <dt>State</dt><dd id="live-eval-state" role="status">{label(job.state)}</dd>
      <dt>Stage</dt><dd id="live-eval-stage" role="status">{label(job.stage)}</dd>
      <dt>Execution profile</dt><dd>{job.profile}</dd>
      <dt>Ordered SHA-256</dt><dd><code>{job.case_sha256.ordered}</code></dd>
      <dt>Parallel SHA-256</dt><dd><code>{job.case_sha256.parallel}</code></dd>
      {job.run_ids?.ordered && <><dt>Ordered run ID</dt><dd><code>{job.run_ids.ordered}</code></dd></>}
      {job.run_ids?.parallel && <><dt>Parallel run ID</dt><dd><code>{job.run_ids.parallel}</code></dd></>}
      <dt>Estimated cost</dt><dd>{cents(job.estimated_cost_cents)}</dd>
      <dt>Approved budget</dt><dd>{cents(job.approved_cost_cents)}</dd>
      {job.minimum_overlap_ms !== undefined && <><dt>Minimum overlap</dt><dd>{job.minimum_overlap_ms} ms</dd></>}
      <dt>Submitted</dt><dd>{job.created_at}</dd>
      <dt>Last updated</dt><dd id="live-eval-updated">{job.updated_at}</dd>
      {job.report && <><dt>Verdict</dt><dd>{job.report.status}</dd></>}
      {job.evidence_path && <><dt>Retained evidence</dt><dd><code>{job.evidence_path}</code></dd></>}
    </dl>
    {liveWalkthroughDigest(job) && <p><a href={liveJobUrl(job.id) + "&format=walkthrough"}>Download walkthrough</a></p>}
    {job.error && <p role="alert">{job.error}</p>}
    {canRegrade(job) &&
      <form method="post" action="/evals" className="eval-live-regrade">
        <input type="hidden" name="op" value="live_regrade" />
        <input type="hidden" name="id" value={job.id} />
        <button>Regrade retained evidence</button>
      </form>}
    {liveJobActive(job) && <>
      <p>The job continues in Workbench if you close this page.</p>
      <p><a href={liveJobUrl(job.id)}>Refresh status</a></p>
      <script type="module" src="/eval-job.js" />
    </>}
    {children}
  </>;
}

export function liveStartRequest(input: URLSearchParams) {
  const source = input.get("source");
  const profile = input.get("profile");
  const revision = input.get("revision");
  const rawBudget = input.get("approved_cost_cents");
  const budget = Number(rawBudget);
  if (!source || !profile || !revision || !rawBudget || !/^\d+$/.test(rawBudget) || !Number.isSafeInteger(budget))
    throw Error("Review the registered submission and budget before launching.");
  if (input.get("confirmed") !== "yes") throw Error("Approve the live run and its budget before launching.");
  return { op: "live_start", source, revision, profile, approved_cost_cents: budget, confirmed: true };
}
