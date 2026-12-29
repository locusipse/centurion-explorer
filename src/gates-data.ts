import { query, EngineError, type Detail, type Run, type RunPage } from "./engine.js";
import { readCli, refuse, Refused, exactly, integer, isRecord, only, plain, runId, size, type CliConfig, type CliRead } from "./centurion-cli.js";
import { joinGates, shellQuote, type Gate, type GatesView, type Held, type Pending } from "./gates.js";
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

/** The gates of a list: those read, and of each of the others why not, with its run when that can be read. */
export interface GateList {
  gates: RecordedGate[];
  unreadable: { why: string; run?: string }[];
}

// Centurion's own bounds. A summary is 16 KiB, or 32 KiB for a gate that shows a publication, which the list does not mark.
const maxGates = 256;
const maxSummary = 32 * 1024;
const maxAnswers = 8;
const maxReason = 8192;
const name = /^[a-z0-9._-]{1,64}$/;
const decisionWord = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const gateKey = /^phase-[0-9]{1,6}\.gate-[0-9]{1,6}$/;
const word = (value: unknown): value is string => typeof value === "string" && decisionWord.test(value);
// An identifier in Centurion is any UTF-8 without control characters; unlike a text it may be spaces.
const token = (value: unknown, max: number): value is string =>
  typeof value === "string" && size(value) >= 1 && size(value) <= max && !/[\u0000-\u001f\u007f]/.test(value);
// Worst case: 256 gates whose summary (32 KiB) and reason (8 KiB) JSON writes as two bytes each, plus the rest of each row.
const maxBuffer = 24 * 1024 * 1024;

function parseSettlement(value: unknown): NonNullable<RecordedGate["settlement"]> {
  if (!isRecord(value) || !only(value, ["decision", "reason", "by", "actor", "source", "settled_at_ms"]) || !("decision" in value) || !("settled_at_ms" in value))
    return refuse("a settlement has the wrong members");
  // Who answered (`actor`) and from where (`source`) are checked and not shown.
  const { decision, reason, by, actor, source, settled_at_ms } = value;
  if (actor !== undefined && !(isRecord(actor) && exactly(actor, ["kind", "name", "delegated"]) &&
    (actor.kind === "person" || actor.kind === "workflow") && typeof actor.name === "string" && name.test(actor.name) && typeof actor.delegated === "boolean"))
    return refuse("a settlement's actor is not valid");
  if (source !== undefined && source !== "daemon" && source !== "local" && source !== "workflow")
    return refuse("a settlement's source is unknown");
  if (!word(decision)) return refuse("a settlement's decision is outside its bounds");
  if (reason !== undefined && !plain(reason, 1, maxReason)) return refuse("a settlement's reason is outside its bounds");
  if (by !== undefined && !token(by, 128)) return refuse("a settlement's approver is outside its bounds");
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
  if (typeof key !== "string" || !gateKey.test(key)) return refuse("a gate's key is not valid");
  if (typeof gateName !== "string" || !name.test(gateName)) return refuse("a gate's name is not valid");
  if (!plain(summary, 1, maxSummary)) return refuse("a gate's summary is outside its bounds");
  if (!Array.isArray(answers) || answers.length < 1 || answers.length > maxAnswers || !answers.every(word))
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

/**
 * Validates the output of `centurion gate list <root> --json --recorded`. A list outside the contract throws `Refused`. A
 * gate outside it is left out and its reason kept, so that one gate does not hide the others of the tree; none is repaired.
 */
export function parseGates(text: string, root: string): GateList {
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
  const list: GateList = { gates: [], unreadable: [] };
  const seen = new Set<string>();
  for (const row of value.gates) {
    let gate: RecordedGate;
    try {
      gate = parseGate(row);
    } catch (refused) {
      if (!(refused instanceof Refused)) throw refused;
      const run = isRecord(row) && typeof row.run_id === "string" && runId.test(row.run_id) ? row.run_id : undefined;
      list.unreadable.push({ why: refused.message, run });
      continue;
    }
    const id = JSON.stringify([gate.run_id, gate.key]);
    // Which of the two is the gate cannot be told: the whole list is refused.
    if (seen.has(id)) return refuse("a gate is listed twice");
    seen.add(id);
    list.gates.push(gate);
  }
  return list;
}

/**
 * What a page says of the gates of a list that could not be read; nothing when all were. Such a gate may be open, so the
 * words name its run and the command that lists the gates of the tree of @p root.
 */
export function unreadableNotice({ unreadable }: GateList, root: string): { unreadable?: string } {
  const count = unreadable.length;
  if (!count) return {};
  const runs = [...new Set(unreadable.flatMap(({ run }) => run ?? []))];
  const named = runs.length > 3 ? runs.slice(0, 3).join(", ") + " and " + (runs.length - 3) + " more"
    : runs.length > 1 ? runs.slice(0, -1).join(", ") + " and " + runs.at(-1) : runs[0];
  const where = !named ? "this run's tree" : (runs.length > 1 ? "runs " : "run ") + named;
  const [gates, not, they, them] = count === 1
    ? ["1 gate", "is not shown: ", "It", "it"]
    : [count + " gates", "are not shown; the first: ", "They", "them"];
  return {
    unreadable: gates + " of " + where + " could not be read from Centurion's store and " + not + unreadable[0].why + ". " +
      they + " may be waiting for an answer. To see " + them + ", run: centurion gate list " + shellQuote(root),
  };
}

/**
 * Reads the gates the store holds for a root run. `root` must come from a scoped `run.get` of the same request. Anything
 * but `ok` carries no gates.
 */
export function readGates(config: CliConfig | undefined, root: string, now?: () => number, owner?: Run): Promise<CliRead<GateList>> {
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
  const open = read.value.gates.filter((gate) => gate.status === "open");
  const notice = unreadableNotice(read.value, run.root_run_id);
  if (!open.length) return { state: "ok", views: [], ...notice };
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
  return { state: "ok", views: joinGates(open, held, (id) => !isFinal(statuses.get(id))), ...notice };
}

/** The gates of the opened run's own questions, for the stage panel: the open gates of its root joined with this run's questions. */
export async function runGates(source: Source, run: Run, own: Pending[]): Promise<Map<string, Gate>> {
  const read = await readGates(source.centurion, run.root_run_id, undefined, run);
  const found = new Map<string, Gate>();
  if (read.state !== "ok") return found;
  const open = read.value.gates.filter((gate) => gate.status === "open");
  for (const view of joinGates(open, own.map((item) => ({ run: run.id, item })), () => false))
    if (view.interaction) found.set(view.interaction.id, view.gate);
  return found;
}
