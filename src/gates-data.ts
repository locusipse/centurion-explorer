import { query, EngineError, type Detail, type Run, type RunPage } from "./engine.js";
import { readCli, refuse, exactly, integer, isRecord, only, oneLine, plain, runId, size, type CliConfig, type CliRead } from "./centurion-cli.js";
import { joinGates, type Gate, type GatesView, type Held, type Pending } from "./gates.js";
import type { Source } from "./hosted.js";

// What Explorer shows of a gate comes from Centurion's store: `centurion gate list <root> --json --recorded`, the contract
// `centurion.gates.v1`. The mode reads the store alone, with no engine database or daemon. The engine
// supplies only what it alone knows: whether a question is pending, and its id. Nothing is read out of a prompt.

/** A gate as the store lists it. */
export interface RecordedGate extends Gate {
  status: "open" | "settled";
  opened_at_ms: number;
  settlement?: { decision: string; reason?: string; by?: string; settled_at_ms: number };
}

// The store's own bounds: at most 8 answers of 32 bytes, a summary of 16 KiB, a name of 64.
const maxGates = 256;
const maxSummary = 16 * 1024;
const maxAnswers = 8;
const maxDecision = 32;
const maxReason = 8192;
const name = /^[a-z0-9._-]{1,64}$/;
// Worst case: 256 gates of a 16 KiB summary with every character a two-byte JSON escape, plus the rest of each row.
const maxBuffer = 12 * 1024 * 1024;

function parseSettlement(value: unknown): NonNullable<RecordedGate["settlement"]> {
  if (!isRecord(value) || !only(value, ["decision", "reason", "by", "actor", "source", "settled_at_ms"]) || !("decision" in value) || !("settled_at_ms" in value))
    return refuse("a settlement has the wrong members");
  // Who answered (`actor`) and from where (`source`) are checked and not shown.
  const { decision, reason, by, actor, source, settled_at_ms } = value;
  if (actor !== undefined && !(isRecord(actor) && exactly(actor, ["kind", "name", "delegated"]) &&
    (actor.kind === "person" || actor.kind === "workflow") && oneLine(actor.name, 64) && typeof actor.delegated === "boolean"))
    return refuse("a settlement's actor is not valid");
  if (source !== undefined && source !== "daemon" && source !== "local" && source !== "workflow")
    return refuse("a settlement's source is unknown");
  if (!oneLine(decision, maxDecision)) return refuse("a settlement's decision is outside its bounds");
  if (reason !== undefined && !plain(reason, 1, maxReason)) return refuse("a settlement's reason is outside its bounds");
  if (by !== undefined && !oneLine(by, 128)) return refuse("a settlement's approver is outside its bounds");
  if (!integer(settled_at_ms, 0, Number.MAX_SAFE_INTEGER)) return refuse("a settlement's time is not a number");
  return {
    decision,
    ...(reason === undefined ? {} : { reason }),
    ...(by === undefined ? {} : { by }),
    settled_at_ms,
  };
}

function parseGate(value: unknown): RecordedGate {
  const keys = ["run_id", "key", "name", "summary", "answers", "opened_at_ms", "status", "settlement", "kind"];
  if (!isRecord(value) || !only(value, keys) || !keys.filter((key) => key !== "settlement" && key !== "kind").every((key) => key in value))
    return refuse("a gate has the wrong members");
  const { run_id, key, name: gateName, summary, answers, opened_at_ms, status, settlement, kind } = value;
  if (typeof run_id !== "string" || !runId.test(run_id)) return refuse("a gate's run id is not valid");
  if (!oneLine(key, 64) || !/^[A-Za-z0-9._-]+$/.test(key)) return refuse("a gate's key is not valid");
  if (typeof gateName !== "string" || !name.test(gateName)) return refuse("a gate's name is not valid");
  if (!plain(summary, 1, maxSummary)) return refuse("a gate's summary is outside its bounds");
  if (!Array.isArray(answers) || answers.length < 1 || answers.length > maxAnswers || !answers.every((a) => oneLine(a, maxDecision)))
    return refuse("a gate's answers are outside their bounds");
  if (new Set(answers).size !== answers.length) return refuse("a gate lists an answer twice");
  if (kind !== undefined && kind !== "approval" && kind !== "question") return refuse("a gate has an unknown kind");
  if (!integer(opened_at_ms, 0, Number.MAX_SAFE_INTEGER)) return refuse("a gate's time is not a number");
  if (status !== "open" && status !== "settled") return refuse("a gate has an unknown status");
  if ((status === "settled") !== (settlement !== undefined)) return refuse("a gate's status does not match its settlement");
  return {
    run_id,
    key,
    name: gateName,
    summary,
    answers: answers as string[],
    ...(kind === undefined ? {} : { kind }),
    revise: (answers as string[]).includes("revise"),
    opened_at_ms,
    status,
    ...(settlement === undefined ? {} : { settlement: parseSettlement(settlement) }),
  };
}

/** Validates the output of `centurion gate list <root> --json --recorded`. Anything outside the contract throws `Refused`. */
export function parseGates(text: string, root: string): RecordedGate[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("the output is not JSON");
  }
  if (!isRecord(value) || !exactly(value, ["format", "root_run_id", "gates", "other_interactions"])) return refuse("the output has the wrong members");
  if (value.format !== "centurion.gates.v1") return refuse("the format is not centurion.gates.v1");
  if (value.root_run_id !== root) return refuse("the output is about another run");
  // The store-only mode knows no interaction: a list that names one did not come from it.
  if (!Array.isArray(value.other_interactions) || value.other_interactions.length !== 0) return refuse("the output lists interactions");
  if (!Array.isArray(value.gates) || value.gates.length > maxGates) return refuse("more than " + maxGates + " gates");
  const gates = value.gates.map(parseGate);
  const seen = new Set<string>();
  for (const gate of gates) {
    const id = JSON.stringify([gate.run_id, gate.key]);
    if (seen.has(id)) return refuse("a gate is listed twice");
    seen.add(id);
  }
  return gates;
}

/**
 * Reads the gates the store holds for a root run. `root` must come from a scoped `run.get` of the same request. Anything
 * but `ok` carries no gates.
 */
export function readGates(config: CliConfig | undefined, root: string, now?: () => number, owner?: Run): Promise<CliRead<RecordedGate[]>> {
  return readCli(
    config,
    {
      command: ["gate", "list"],
      // A new pending interaction must never reuse the previous gate's store response.
      revision: owner && JSON.stringify([owner.id, owner.last_event_sequence]),
      subject: root,
      flags: ["--json", "--recorded"],
      format: "centurion.gates.v1",
      maxBuffer,
      parse: (stdout) => parseGates(stdout, root),
    },
    now,
  );
}

// A run list page holds at most 1,000 runs. The tree is a root and its descendants, all newer than the root.
const pageLimit = 1000;
const maxPages = 10;

/** The ids of the run tree, root first. The daemon has no tree filter, so this reads the run list newest first. */
export async function treeRuns(
  source: Source,
  run: Run,
): Promise<{ ids: string[]; incomplete: boolean; statuses: Map<string, string> }> {
  const root = run.root_run_id;
  const ids = new Set<string>([root, run.id]);
  // What the run list says of each member; the opened run is known better than the list.
  const statuses = new Map<string, string>([[run.id, run.status]]);
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await query<RunPage>(source.socket, source.scope, "run.list", {
      status: "all",
      limit: pageLimit,
      ...(after ? { after } : {}),
    });
    let seenRoot = false;
    for (const member of result.runs) {
      if (member.root_run_id === root) {
        ids.add(member.id);
        if (!statuses.has(member.id)) statuses.set(member.id, member.status);
      }
      if (member.id === root) seenRoot = true;
    }
    // A run is created after its parent, so nothing older than the root belongs to the tree.
    if (seenRoot || !result.next) return { ids: [...ids], incomplete: false, statuses };
    after = result.next;
  }
  return { ids: [...ids], incomplete: true, statuses };
}

const final = new Set(["completed", "failed", "cancelled", "nondeterministic"]);
const isFinal = (status: string | undefined) => status !== undefined && final.has(status);

/**
 * The open gates of an opened run's tree, each joined with the pending question that waits on it. The store lists the gates;
 * the engine says which question is pending: the opened run's own, and those of the other unfinished members, read with
 * `run.get` and the workspace view's paging of `run.list`. A gate with no pending question is shown as waiting for the run
 * unless its run has finished. A tree that cannot be read leaves the gates it cannot join out of the list rather than hide the page.
 */
export async function treeGates(source: Source, run: Run, own: Pending[]): Promise<GatesView> {
  const read = await readGates(source.centurion, run.root_run_id, undefined, run);
  if (read.state !== "ok") return read;
  const open = read.value.filter((gate) => gate.status === "open");
  if (!open.length) return { state: "ok", views: [] };
  const held: Held[] = own.map((item) => ({ run: run.id, item }));
  let statuses = new Map<string, string>([[run.id, run.status]]);
  try {
    const tree = await treeRuns(source, run);
    statuses = tree.statuses;
    const reads = await Promise.all(
      tree.ids
        .filter((id) => id !== run.id && !isFinal(tree.statuses.get(id)))
        .map(async (id): Promise<Held[]> => {
          try {
            const { interactions } = await query<Detail>(source.socket, source.scope, "run.get", { run_id: id });
            return interactions.map((item) => ({ run: id, item }));
          } catch (error) {
            if (error instanceof EngineError) return [];
            throw error;
          }
        }),
    );
    held.push(...reads.flat());
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  // A gate of a run known to be finished holds nothing pending; a run the tree read did not reach is assumed to run.
  return { state: "ok", views: joinGates(open, held, (id) => !isFinal(statuses.get(id))) };
}

/** The gates of the opened run's own questions, for the stage panel: the open gates of its root joined with this run's questions. */
export async function runGates(source: Source, run: Run, own: Pending[]): Promise<Map<string, Gate>> {
  const read = await readGates(source.centurion, run.root_run_id, undefined, run);
  const found = new Map<string, Gate>();
  if (read.state !== "ok") return found;
  const open = read.value.filter((gate) => gate.status === "open");
  for (const view of joinGates(open, own.map((item) => ({ run: run.id, item })), () => false))
    if (view.interaction) found.set(view.interaction.id, view.gate);
  return found;
}
