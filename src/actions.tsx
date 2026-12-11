import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { isRecord, plain, runId } from "./centurion-cli.js";
import { EngineError, mutate, operations, query, type Detail, type MutationOp } from "./engine.js";
import { FormRefused, formData } from "./evals.js";
import { readGates, runGates } from "./gates-data.js";
import { gateGrant } from "./gates.js";
import type { Source } from "./hosted.js";
import { layout } from "./pages.js";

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

/**
 * The actions the route offers so far: answering a gate and steering. A batch is drafted in the browser and, with ready,
 * reviewed against the spec record; until that is built the route refuses both before any call.
 */
const offered: ReadonlySet<string> = new Set<Action>(["gate.answer", "steer"]);

/** The form limit of the eval launch, which the route reuses for every action it offers. */
export const formLimit = 16 * 1024;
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
 * 2 seconds. An unmapped scope, or a list that does not have the expected shape, holds no grant.
 */
export function actorGrants(source: Source, now = Date.now()): Promise<Set<string>> {
  const id = source.socket + "\0" + source.scope;
  const cached = grantCache.get(id);
  if (cached && now - cached.at < grantsTtlMs) return cached.grants;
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

/**
 * The grants a gate card offers a form for (spec, "Per-action visibility"): those Explorer's actor holds whose operation
 * `centuriond` lists in `welcome.ops`, among `gate.answer` and `begin` (`centurion.gate.answer`) and `steer` (`centurion.steer`).
 * Call it only when the route exists. The review page and the POST check all of it again; this decides only what is shown.
 */
export async function offeredGrants(source: Source): Promise<Set<string>> {
  const ops = await operations(source.socket, source.scope);
  if (!ops.includes("centurion.actor.list")) return new Set();
  const held = await actorGrants(source);
  const offer: [string, MutationOp][] = [["gate.answer", "centurion.gate.answer"], ["begin", "centurion.gate.answer"], ["steer", "centurion.steer"]];
  return new Set(offer.filter(([grant, op]) => held.has(grant) && ops.includes(op)).map(([grant]) => grant));
}

/** A request the route turns down before it calls `centuriond`. */
class Refusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** What one action does, read and checked in this request: shown on the review page and sent by the POST. */
interface Plan {
  action: Action;
  run: string;
  /** The interaction of a gate answer, the root run of a steer. */
  target: string;
  /** The action grant `centuriond` will check. */
  grant: string;
  /** The form fields that carry the action, besides `action` and `nonce`. */
  fields: [string, string][];
  /** The operation's arguments, without the request key. */
  args: Record<string, string>;
  /** What is confirmed, as label and value: rendered as inert text. */
  facts: [string, string][];
}

const fieldsOf: Record<string, string[]> = {
  "gate.answer": ["interaction", "gate", "decision", "reason"],
  steer: ["note"],
};

/**
 * Reads and checks everything an action needs, for the review page and again for the POST: the operation is listed, the
 * run is one a scoped `run.get` returns, the target is what it says, and Explorer's actor holds the grant.
 *
 * The review page needs the gate's question pending. The POST of a form already sent may find it settled by that very form
 * (a resubmit, a retry after a lost answer): it then names the gate by the key the review page put in the form, which must be
 * a gate of this run in the store, and lets `centuriond` replay the first answer or refuse.
 */
async function plan(source: Source, runParam: string, input: URLSearchParams, extra: string[], posted: boolean): Promise<Plan> {
  const action = input.get("action") ?? "";
  if (!offered.has(action)) throw new Refusal(400, "Explorer does not offer this action.");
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
      facts: [["Gate", gate.name], ["Interaction", interaction], ["Run", run.id], ["Decision", decision],
        ...(reason ? [["Reason", reason] as [string, string]] : [])],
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
      facts: [["Root run", root], ["Note", note]],
    };
  }
  if (!(await actorGrants(source)).has(result.grant))
    throw new Refusal(403, "Explorer's actor does not hold the " + result.grant + " grant.");
  return { ...result, run: run.id };
}

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);
const titles: Record<string, string> = { "gate.answer": "Answer a gate", steer: "Steer a run" };

function Facts({ facts }: { facts: [string, string][] }) {
  return <dl className="action-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd><code>{value}</code></dd></div>)}</dl>;
}

function review(step: Plan) {
  return layout(titles[step.action], <>
    <h1>{titles[step.action]}</h1>
    <p>Confirm what Explorer will send to Centurion. Nothing has been sent yet.</p>
    <Facts facts={step.facts} />
    <form method="post" action={runUrl(step.run) + "/actions"}>
      <input type="hidden" name="action" value={step.action} />
      {step.fields.map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <input type="hidden" name="nonce" value={randomBytes(16).toString("hex")} />
      <button type="submit">Confirm</button>
    </form>
    <a href={runUrl(step.run)}>Back to the run</a>
  </>);
}

const reasonOf = (error: EngineError) =>
  isRecord(error.details) && typeof error.details.reason === "string" && /^[a-z_]{1,64}$/.test(error.details.reason)
    ? error.details.reason
    : undefined;

function refused(res: ServerResponse, run: string, status: number, message: string, code?: string, reason?: string) {
  res.writeHead(status).end(layout("Action refused", <>
    <h1>Action refused</h1>
    <p role="alert">{message}</p>
    {code && <p>Code <code>{code}</code>{reason && <> (<code>{reason}</code>)</>}</p>}
    {runId.test(run) && <a href={runUrl(run)}>Back to the run, read again</a>}
  </>));
}

function failure(res: ServerResponse, run: string, error: unknown) {
  if (error instanceof Refusal) return refused(res, run, error.status, error.message);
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
    const input = await formData(req, formLimit, "The action's fields");
    const once = input.get("nonce") ?? "";
    if (!nonce.test(once)) throw new Refusal(400, "Open the review page and confirm from there.");
    const step = await plan(source, run, input, ["action", "nonce"], true);
    const key = requestKey(step.run, step.target, step.action, source.scope, once);
    const result = await mutate<unknown>(source.socket, source.scope, operationOf[step.action], { ...step.args, request_key: key });
    const shown = JSON.stringify(result ?? null);
    res.end(layout("Action sent", <>
      <h1>Sent</h1>
      <p>Centurion accepted the action. Read the run again to see its state.</p>
      <Facts facts={step.facts} />
      <pre><code>{shown.length > 4096 ? shown.slice(0, 4096) + "…" : shown}</code></pre>
      <a href={runUrl(step.run)}>Back to the run</a>
    </>));
  } catch (error) {
    failure(res, run, error);
  }
}
