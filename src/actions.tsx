import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isRecord, only, plain, runId, size } from "./centurion-cli.js";
import { EngineError, mutate, operations, query, type Detail, type MutationOp } from "./engine.js";
import { FormRefused, formData } from "./evals.js";
import { readGates, runGates } from "./gates-data.js";
import { gateGrant } from "./gates.js";
import type { Source } from "./hosted.js";
import { layout } from "./pages.js";
import { readSpec, specLines, type Kind, type SpecVersion } from "./spec-data.js";

// The action route (Explorer ADR 0001): `GET /runs/:id/actions` is the review step and `POST /runs/:id/actions` the action.
// It exists only locally with EXPLORER_ACTIONS=1, never hosted, and only for an operation `centuriond` lists in `welcome.ops`.
// Explorer acts as its configured scope; `centuriond` resolves it to a person actor, checks the grant and records the action
// (Centurion ADR-0101, ADR-0102). Explorer only decides what to offer. This module is the only one that sends a mutation.

/** The actions of the route, as the form names them. */
export type Action = "gate.answer" | "steer" | "spec.send" | "spec.ready";

/** The `centuriond` operation each action calls (Centurion ADR-0102 section 1). */
export const operationOf: Record<Action, MutationOp> = {
  "gate.answer": "centurion.gate.answer",
  steer: "centurion.steer",
  "spec.send": "centurion.spec.send",
  "spec.ready": "centurion.spec.ready",
};

/** The actions the route offers. */
const offered: ReadonlySet<string> = new Set<Action>(["gate.answer", "steer", "spec.send", "spec.ready"]);

/** The form limit of the eval launch, which the route reuses for every action but a batch. */
export const formLimit = 16 * 1024;
/** A batch's form limit: enough for a 60 KiB batch URL-encoded (Explorer ADR 0001 section 3). */
export const batchFormLimit = 192 * 1024;
/** The most comments in a batch, and the most bytes of its canonical form (Centurion ADR-0092 section 5). */
export const maxBatchComments = 64;
export const maxBatchBytes = 60 * 1024;
const maxCommentText = 2048;
const maxQuote = 2048;
const maxReplacement = 4096;
const kinds = new Set<string>(["delete", "insert", "replace", "remark"]);
const blobId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A steering note and a gate's reason, in bytes. */
export const maxNote = 8 * 1024;
const nonce = /^[0-9a-f]{32}$/;
const decisions = new Set(["approve", "reject"]);
const grantsTtlMs = 2000;

/** The route exists only in local mode with `EXPLORER_ACTIONS=1`. With `EXPLORER_HOSTED_CONFIG` set it never exists. */
export function actionsEnabled(env: NodeJS.ProcessEnv) {
  return !env.EXPLORER_HOSTED_CONFIG && env.EXPLORER_ACTIONS === "1";
}

/**
 * The request key `centuriond` receives: derived from the run, the target, the action, the scope and the review page's nonce,
 * so a resubmit, a retry or a double click of one rendered form carries the same key, and the key serves nothing else.
 */
export function requestKey(run: string, target: string, action: Action, scope: string, once: string) {
  return "explorer:" + createHash("sha256").update(JSON.stringify([run, target, action, scope, once])).digest("hex");
}

const grantCache = new Map<string, { at: number; grants: Promise<Set<string>> }>();

/** Forgets the cached grants (for tests). */
export function forgetGrants() {
  grantCache.clear();
}

/**
 * The grants of the person actor whose principal is Explorer's scope, read with `centurion.actor.list` at most once per
 * 2 seconds for display. Confirmation rechecks grants. An unmapped scope, or a list that does not have the expected shape, holds no grant.
 */
export function actorGrants(source: Source, now = Date.now(), fresh = false): Promise<Set<string>> {
  const id = source.socket + "\0" + source.scope;
  const cached = grantCache.get(id);
  if (!fresh && cached && now - cached.at < grantsTtlMs) return cached.grants;
  const grants = query<unknown>(source.socket, source.scope, "centurion.actor.list", {}).then((result) => {
    const actors = isRecord(result) && Array.isArray(result.actors) ? result.actors : [];
    const mine = actors.filter((actor) => isRecord(actor) && actor.kind === "person" && actor.principal === source.scope);
    // Two person actors for one principal is not a mapping Explorer can act on.
    if (mine.length !== 1) return new Set<string>();
    const held = (mine[0] as Record<string, unknown>).grants;
    return new Set(Array.isArray(held) ? held.filter((grant): grant is string => typeof grant === "string") : []);
  });
  grantCache.set(id, { at: now, grants });
  grants.catch(() => grantCache.delete(id));
  return grants;
}

/** The grants a gate card offers a form for, each with the operation it calls. */
export const gateOffer: readonly [string, MutationOp][] = [
  ["gate.answer", "centurion.gate.answer"], ["begin", "centurion.gate.answer"], ["steer", "centurion.steer"],
];
/** The grants the spec section offers a form for: drafting and sending a batch (`comment`), and marking a version ready. */
export const specOffer: readonly [string, MutationOp][] = [["comment", "centurion.spec.send"], ["ready", "centurion.spec.ready"]];

/**
 * The grants a page offers a form for (spec, "Per-action visibility"): those of @p offer that Explorer's actor holds and whose
 * operation `centuriond` lists in `welcome.ops`. Call it only when the route exists. The review page and the POST check all of
 * it again; this decides only what is shown.
 */
export async function offeredGrants(source: Source, offer: readonly [string, MutationOp][] = gateOffer): Promise<Set<string>> {
  const ops = await operations(source.socket, source.scope);
  if (!ops.includes("centurion.actor.list")) return new Set();
  const held = await actorGrants(source);
  return new Set(offer.filter(([grant, op]) => held.has(grant) && ops.includes(op)).map(([grant]) => grant));
}

/**
 * A request the route turns down before it calls `centuriond`. A batch refused for what `centuriond` would refuse carries the
 * code and reason it would give (Explorer ADR 0001 section 3).
 */
class Refusal extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly reason?: string) {
    super(message);
  }
}

/** One comment of a batch, as the browser drafts it: the quote is not the browser's, it is read from the version. */
export interface Draft {
  kind: Kind;
  start: number;
  end: number;
  text: string;
  replacement?: string;
}

/** One comment as `centurion.spec.send` takes it (Centurion ADR-0102 section 1), in the store's key order. */
export interface SentComment {
  id: string;
  kind: Kind;
  lines: { start: number; end: number };
  quote: string;
  replacement?: string;
  text: string;
}

const invalidBatch = (message: string) => new Refusal(400, message, "invalid", "invalid_batch");

/**
 * Reads the drafts of a batch from the form's `comments` field: a JSON array of `{kind, start, end, text, replacement?}`, at
 * most 64, each within the bounds of Centurion ADR-0092 section 5. Nothing is repaired.
 */
export function parseDrafts(field: string): Draft[] {
  let value: unknown;
  try {
    value = JSON.parse(field);
  } catch {
    throw invalidBatch("The batch is not a list of comments.");
  }
  if (!Array.isArray(value) || value.length === 0) throw invalidBatch("The batch holds no comment.");
  if (value.length > maxBatchComments)
    throw new Refusal(400, "A batch holds at most " + maxBatchComments + " comments: send some of them now, the rest after.",
      "invalid", "too_many_comments");
  return value.map((item, index): Draft => {
    const which = "Comment " + (index + 1);
    if (!isRecord(item) || !only(item, ["kind", "start", "end", "text", "replacement"])) throw invalidBatch(which + " has the wrong fields.");
    const { kind, start, end, text, replacement } = item;
    if (typeof kind !== "string" || !kinds.has(kind)) throw invalidBatch(which + " has no kind of delete, insert, replace or remark.");
    if (!Number.isInteger(start) || !Number.isInteger(end) || (start as number) < 1 || (end as number) < (start as number))
      throw invalidBatch(which + " does not name lines from a first to a last.");
    // A deletion may say nothing; any other comment says something.
    if (!(kind === "delete" && text === "") && !plain(text, 1, maxCommentText)) throw invalidBatch(which + "'s text is empty or over 2 KiB.");
    const replaces = kind === "insert" || kind === "replace";
    if (replaces && !plain(replacement, 1, maxReplacement)) throw invalidBatch(which + " needs a replacement of at most 4 KiB.");
    if (!replaces && replacement !== undefined) throw invalidBatch(which + " has a replacement its kind does not take.");
    return { kind: kind as Kind, start: start as number, end: end as number, text: text as string,
      ...(replaces ? { replacement: replacement as string } : {}) };
  });
}

/**
 * The comments a batch sends on @p version: each draft's quote is the text of its lines in that version, and the comments are
 * numbered `c1`, `c2`, ... in the order drafted. A line past the version's end, a quote over 2 KiB, or a batch whose canonical
 * comments pass 60 KiB is refused with the code `centuriond` would give.
 */
export function batchComments(drafts: Draft[], version: Pick<SpecVersion, "text">): SentComment[] {
  const lines = specLines(version.text);
  const comments = drafts.map((draft, index): SentComment => {
    if (draft.end > lines.length) throw invalidBatch("Comment " + (index + 1) + " names a line the version does not have.");
    const quote = lines.slice(draft.start - 1, draft.end).join("\n");
    if (size(quote) > maxQuote) throw invalidBatch("Comment " + (index + 1) + " quotes more than 2 KiB: comment on fewer lines.");
    return { id: "c" + (index + 1), kind: draft.kind, lines: { start: draft.start, end: draft.end }, quote,
      ...(draft.replacement === undefined ? {} : { replacement: draft.replacement }), text: draft.text };
  });
  // The comments alone: `centuriond` measures the whole batch, which adds its ids and gate, and decides at the edge.
  if (size(JSON.stringify(comments)) > maxBatchBytes)
    throw new Refusal(400, "The batch is over 60 KiB: send some of the comments now, the rest after.", "invalid", "batch_too_large");
  return comments;
}

/** What one action does, read and checked in this request: shown on the review page and sent by the POST. */
interface Plan {
  action: Action;
  run: string;
  /** The interaction of a gate answer, the root run of a steer, the conductor run and blob of a batch or ready. */
  target: string;
  /** The action grant `centuriond` will check. */
  grant: string;
  /** The form fields that carry the action, besides `action` and `nonce`. */
  fields: [string, string][];
  /** The operation's arguments, without the request key. */
  args: Record<string, unknown>;
  /** What is confirmed, as label and value: rendered as inert text. */
  facts: [string, string][];
  /** The review page's button, naming what it sends. */
  label: string;
  /** A batch's comments, each confirmed in full. */
  comments?: SentComment[];
  /** The spec version a batch was sent on, so the page that shows it sent can clear its drafts from the tab. */
  drafts?: { root: string; conductor: string; blob: string };
}

const fieldsOf: Record<string, string[]> = {
  "gate.answer": ["interaction", "gate", "decision", "reason"],
  steer: ["note"],
  "spec.send": ["conductor", "blob", "comments"],
  "spec.ready": ["conductor", "blob"],
};

/**
 * The conductor and version a batch or ready names, from the spec record of the run's root read in this request: the
 * conductor must be one the store holds for that root, and the blob one of its recorded versions.
 */
async function specVersion(source: Source, root: string, input: URLSearchParams, latestOnly: boolean) {
  const conductor = input.get("conductor") ?? "";
  const blob = input.get("blob") ?? "";
  if (!runId.test(conductor) || !blobId.test(blob)) throw new Refusal(400, "The form does not name a conductor run and a spec version.");
  const read = await readSpec(source.centurion, root);
  if (read.state !== "ok") throw new Refusal(503, "The spec record of the run could not be read from Centurion's store.");
  const held = read.history.conductors.find((each) => each.conductor_run_id === conductor);
  if (!held) throw new Refusal(404, "No conductor of this run's tree recorded a spec with that run.");
  // Identical content may be recorded again. Pin prototype reviews to the displayed revision as well as the blob.
  if (latestOnly) {
    const latest = held.versions.at(-1);
    if (!latest || latest.blob !== blob || String(latest.revision) !== input.get("revision"))
      throw new Refusal(409, "Refresh to review the latest revision.");
    return { conductor, version: latest, latest, current: true };
  }
  const version = held.versions.find((each) => each.blob === blob);
  if (!version) throw new Refusal(400, "The conductor recorded no spec version " + blob + ".", "invalid", "no_version");
  const latest = held.versions.at(-1) as SpecVersion;
  return { conductor, version, latest, current: latest.blob === blob };
}

/**
 * Reads and checks everything an action needs, for the review page and again for the POST: the operation is listed, the
 * run is one a scoped `run.get` returns, the target is what it says, and Explorer's actor holds the grant.
 *
 * The review page needs the gate's question pending. The POST of a form already sent may find it settled by that very form
 * (a resubmit, a retry after a lost answer): it then names the gate by the key the review page put in the form, which must be
 * a gate of this run in the store, and lets `centuriond` replay the first answer or refuse.
 */
async function plan(source: Source, runParam: string, input: URLSearchParams, extra: string[], posted: boolean, latestOnly = false): Promise<Plan> {
  const action = input.get("action") ?? "";
  if (!offered.has(action)) throw new Refusal(400, "Explorer does not offer this action.");
  const pinned = latestOnly && (action === "spec.send" || action === "spec.ready");
  if (pinned) extra = [...extra, "revision"];
  for (const key of input.keys())
    if (![...fieldsOf[action], ...extra].includes(key)) throw new Refusal(400, "The form has a field this action does not take.");
  if (new Set(input.keys()).size !== [...input.keys()].length) throw new Refusal(400, "The form names a field twice.");
  if (!runId.test(runParam)) throw new EngineError("not_found", "Not a run");
  const ops = await operations(source.socket, source.scope);
  if (!ops.includes(operationOf[action as Action]) || !ops.includes("centurion.actor.list"))
    throw new Refusal(405, "The daemon does not offer this action.");
  const { run, interactions } = await query<Detail>(source.socket, source.scope, "run.get", { run_id: runParam });
  let result: Omit<Plan, "run">;
  if (action === "gate.answer") {
    const interaction = input.get("interaction") ?? "";
    const decision = input.get("decision") ?? "";
    const reason = input.get("reason") ?? "";
    if (!runId.test(interaction)) throw new Refusal(404, "No open gate of this run waits on that interaction.");
    const key = input.get("gate");
    const pending = interactions.find((item) => item.id === interaction);
    // The gate comes from Centurion's store and its question from the engine, joined by run and exact reference.
    let gate = pending && (await runGates(source, run, interactions)).get(pending.id);
    if (!pending && posted && key) {
      const read = await readGates(source.centurion, run.root_run_id);
      // The store's read is reused for 2 seconds, so the gate may still show open there.
      gate = read.state === "ok" ? read.value.find((g) => g.run_id === run.id && g.key === key) : undefined;
    }
    if (!gate || (posted && gate.key !== key)) throw new Refusal(404, "No open gate of this run waits on that interaction.");
    if (!decisions.has(decision) || !gate.answers.includes(decision)) throw new Refusal(400, "Answer the gate approve or reject.");
    if (reason && !plain(reason, 1, maxNote)) throw new Refusal(400, "The reason is outside its bounds.");
    result = {
      action,
      target: interaction,
      grant: gateGrant(gate),
      fields: [["interaction", interaction], ["gate", gate.key], ["decision", decision], ...(reason ? [["reason", reason] as [string, string]] : [])],
      args: { target: interaction, decision, ...(reason ? { reason } : {}) },
      label: "Send " + decision + " for gate " + gate.name,
      facts: [["Gate", gate.name], ["Interaction", interaction], ["Run", run.id], ["Decision", decision],
        ...(reason ? [["Reason", reason] as [string, string]] : [])],
    };
  } else if (action === "spec.send") {
    const drafts = parseDrafts(input.get("comments") ?? "");
    const { conductor, version, latest, current } = await specVersion(source, run.root_run_id, input, latestOnly);
    // A batch is never moved to another version: drafts on an earlier one are refused, as `centuriond` would refuse them.
    if (!current)
      throw new Refusal(409, "The comments are on revision " + version.revision + ", and the latest is revision " + latest.revision +
        ". Nothing was sent. Your drafts are kept and flagged stale: discard them and draft again on the latest version.",
        "conflict", "stale_version");
    const comments = batchComments(drafts, version);
    result = {
      action,
      target: conductor + "/" + version.blob,
      grant: "comment",
      fields: [["conductor", conductor], ["blob", version.blob], ["comments", JSON.stringify(drafts)]],
      args: { run_id: run.id, conductor_run_id: conductor, blob: version.blob, comments },
      label: "Send " + comments.length + " comment" + (comments.length === 1 ? "" : "s"),
      facts: [["Run", run.id], ["Conductor run", conductor], ["Version", "revision " + version.revision + " (" + version.path + ")"],
        ["Blob", version.blob], ["Comments", String(comments.length)]],
      comments,
      drafts: { root: run.root_run_id, conductor, blob: version.blob },
    };
  } else if (action === "spec.ready") {
    const { conductor, version, current } = await specVersion(source, run.root_run_id, input, latestOnly);
    result = {
      action,
      target: conductor + "/" + version.blob,
      grant: "ready",
      fields: [["conductor", conductor], ["blob", version.blob]],
      args: { run_id: run.id, conductor_run_id: conductor, blob: version.blob },
      label: (current ? "Mark" : "Record") + " version " + version.revision + " ready",
      facts: [["Run", run.id], ["Conductor run", conductor],
        ["Version", "revision " + version.revision + " (" + version.path + ")" + (current ? "" : ", not the latest: the verdict is recorded and reaches no run")],
        ["Blob", version.blob]],
    };
  } else {
    const note = input.get("note") ?? "";
    if (!plain(note, 1, maxNote)) throw new Refusal(400, "Write a note of at most 8 KiB.");
    const root = run.root_run_id;
    result = {
      action: "steer",
      target: root,
      grant: "steer",
      fields: [["note", note]],
      args: { run_id: root, note },
      label: "Send the steering note",
      facts: [["Root run", root], ["Note", note]],
    };
  }
  if (!(await actorGrants(source, Date.now(), posted)).has(result.grant))
    throw new Refusal(403, "Explorer's actor does not hold the " + result.grant + " grant.");
  if (pinned) result.fields.push(["revision", input.get("revision")!]);
  return { ...result, run: run.id };
}

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);
const titles: Record<string, string> = {
  "gate.answer": "Answer a gate", steer: "Steer a run", "spec.send": "Send a batch of comments", "spec.ready": "Mark a spec version ready",
};
const kindNames: Record<string, string> = { delete: "Delete", insert: "Insert", replace: "Replace", remark: "Remark" };

function Facts({ facts }: { facts: [string, string][] }) {
  return <dl className="action-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}</dl>;
}

/** A batch's comments, each in full. Every text in them was written by a person: it renders as text. */
function Comments({ comments }: { comments?: SentComment[] }) {
  if (!comments) return null;
  return (
    <ol className="action-comments">
      {comments.map((comment) => (
        <li key={comment.id} data-comment={comment.id} data-kind={comment.kind}>
          <p>
            <strong>{kindNames[comment.kind]}</strong> on {comment.lines.start === comment.lines.end
              ? "line " + comment.lines.start : "lines " + comment.lines.start + " to " + comment.lines.end}
          </p>
          <pre className="spec-text spec-quote" aria-label="Quote">{comment.quote}</pre>
          {comment.text && <p className="spec-text">{comment.text}</p>}
          {comment.replacement !== undefined && <pre className="spec-text spec-replacement" aria-label="Replacement">{comment.replacement}</pre>}
        </li>
      ))}
    </ol>
  );
}

function review(step: Plan) {
  return layout(titles[step.action], <>
    <h1>{titles[step.action]}</h1>
    <p>Check what Explorer will send to Centurion. Nothing has been sent yet.</p>
    <Facts facts={step.facts} />
    <Comments comments={step.comments} />
    <form method="post" action={runUrl(step.run) + "/actions"}>
      <input type="hidden" name="action" value={step.action} />
      {step.fields.map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <input type="hidden" name="nonce" value={randomBytes(16).toString("hex")} />
      <button type="submit">{step.label}</button>
    </form>
    <a href={runUrl(step.run)}>Back to the run</a>
  </>);
}

const reasonOf = (error: EngineError) =>
  isRecord(error.details) && typeof error.details.reason === "string" && /^[a-z_]{1,64}$/.test(error.details.reason)
    ? error.details.reason
    : undefined;

function refused(res: ServerResponse, run: string, status: number, message: string, code?: string, reason?: string) {
  const workspace = reason === "stale_version" || reason === "version_ready" || reason === "no_version";
  res.writeHead(status).end(layout("Action refused", <>
    <h1>Action refused</h1>
    <p role="alert">{message}</p>
    {code && <p>Code <code>{code}</code>{reason && <> (<code>{reason}</code>)</>}</p>}
    {runId.test(run) && <a href={runUrl(run) + (workspace ? "/workspace" : "")}>{workspace ? "Back to the spec, read again" : "Back to the run, read again"}</a>}
  </>));
}

function failure(res: ServerResponse, run: string, error: unknown) {
  if (error instanceof Refusal) return refused(res, run, error.status, error.message, error.code, error.reason);
  if (error instanceof FormRefused) return refused(res, run, error.status, error.message);
  if (error instanceof EngineError) {
    const status = { not_found: 404, invalid: 400, conflict: 409, unsupported: 502 }[error.code] ?? 503;
    const message = error.code === "conflict"
      ? "This form was already sent with other content. Nothing was changed by this request."
      : error.code === "not_found" ? "The run or what the form names is not available to Explorer." : "Centurion refused the action.";
    return refused(res, run, status, message, error.code, reasonOf(error));
  }
  return refused(res, run, 503, "Cannot reach the daemon. The run's state is unknown: read it again.");
}

/**
 * Serves `/runs/:id/actions` when the route is switched on. The Host, Origin and fetch-site checks and the content security
 * policy were applied to the request by the server already; the POST also needs an `Origin` that equals Explorer's exactly.
 */
export async function serveActions(req: IncomingMessage, res: ServerResponse, url: URL, origin: string, source: Source, run: string) {
  if (req.method === "GET") {
    try {
      res.end(review(await plan(source, run, url.searchParams, ["action"], false)));
    } catch (error) {
      failure(res, run, error);
    }
    return;
  }
  if (req.headers.origin !== origin) {
    res.writeHead(403).end();
    return;
  }
  try {
    // A batch may take 192 KiB; every other action the eval launch's 16 KiB.
    const input = await formData(req, batchFormLimit, "The action's fields");
    if (input.get("action") !== "spec.send" && size(input.toString()) > formLimit)
      throw new FormRefused(413, "The action's fields exceed the form limit.");
    // A prototype review carries the draft in the body, outside browser history.
    // It can only return a review. Confirmation uses the regular nonce and mutation path.
    const phase = req.headers["x-explorer-decision"];
    if (phase !== undefined) {
      if (process.env.EXPLORER_PROTOTYPE !== "1" || !offered.has(input.get("action") ?? ""))
        throw new Refusal(404, "Unknown action.");
      if (phase === "review") {
        const { action, facts, fields, label, comments } = await plan(source, run, input, ["action"], false, true);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
          facts, label, comments, confirmation: { action, ...Object.fromEntries(fields), nonce: randomBytes(16).toString("hex") },
        }));
        return;
      }
      if (phase !== "confirm") throw new Refusal(400, "Unknown review step.");
    }
    const once = input.get("nonce") ?? "";
    if (!nonce.test(once)) throw new Refusal(400, "Open the review page and send from its button.");
    const step = await plan(source, run, input, ["action", "nonce"], true, phase === "confirm");
    const key = requestKey(step.run, step.target, step.action, source.scope, once);
    const result = await mutate<unknown>(source.socket, source.scope, operationOf[step.action], { ...step.args, request_key: key });
    if (phase === "confirm") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ accepted: true }));
      return;
    }
    const shown = JSON.stringify(result ?? null);
    res.end(layout("Action sent", <>
      <h1>Sent</h1>
      <p>Centurion accepted the action. Read the run again to see its state.</p>
      <Facts facts={step.facts} />
      <Comments comments={step.comments} />
      <pre><code>{shown.length > 4096 ? shown.slice(0, 4096) + "…" : shown}</code></pre>
      {step.drafts && <>
        {/* The drafts of this version are sent: the tab's script removes them from sessionStorage. */}
        <div hidden data-drafts-sent="" data-root={step.drafts.root} data-conductor={step.drafts.conductor} data-blob={step.drafts.blob} />
        <script type="module" src="/spec-drafts.js" />
      </>}
      <a href={runUrl(step.run) + (step.drafts ? "/workspace" : "")}>{step.drafts ? "Back to the spec" : "Back to the run"}</a>
    </>));
  } catch (error) {
    failure(res, run, error);
  }
}
