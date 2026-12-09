import { query, EngineError, type Run, type RunPage, type Snapshot, type SnapshotFile } from "./engine.js";
import { captureReasons } from "./recording.js";
import type { Effect } from "./logs.js";
import type { Source } from "./hosted.js";

/** What Explorer shows for one recorded `workspace.changes` call. */
export type Entry = {
  run: string;
  call: number;
  label: string;
  at: number;
  state: string;
} & (
  | { kind: "snapshot"; snapshot: Snapshot }
  | { kind: "error"; code: string }
  | { kind: "withheld"; reason: string }
  | { kind: "unfinished" }
  | { kind: "malformed" }
);

export interface WorkspaceView {
  /** The run the person opened. */
  run: string;
  root: string;
  /** Runs read, root included. */
  runs: number;
  /** The run list ended before the tree was known to be complete. */
  incomplete: boolean;
  /** Oldest first. */
  entries: Entry[];
}

// The capability's own bounds (Centurion ADR-0089 section 7). A recorded output past them is not a snapshot.
const maxFiles = 256;
const maxPath = 1024 + 8;
const maxDiff = 65536;
const maxLabel = 128;
const statuses = new Set(["A", "M", "D", "T", "?"]);
const commit = /^[0-9a-f]{40,64}$/;
// A run list page holds at most 1,000 runs. The tree is a root and its descendants, all newer than the root.
const pageLimit = 1000;
const maxPages = 10;

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseFile(value: unknown): SnapshotFile | undefined {
  if (!isRecord(value)) return;
  const { path, status, added, removed, path_truncated } = value;
  if (typeof path !== "string" || path.length > maxPath) return;
  if (typeof status !== "string" || !statuses.has(status)) return;
  if (!count(added) || !count(removed)) return;
  return { path, status, added, removed, ...(path_truncated === true ? { path_truncated: true } : {}) };
}

/** Validates a recorded snapshot. Anything outside the capability's contract is refused, never repaired. */
export function parseSnapshot(value: unknown): Snapshot | undefined {
  if (!isRecord(value)) return;
  const { base_commit, head, files, diff, truncated } = value;
  if (typeof base_commit !== "string" || !commit.test(base_commit)) return;
  if (typeof head !== "string" || !commit.test(head)) return;
  if (!Array.isArray(files) || files.length > maxFiles) return;
  if (typeof diff !== "string" || diff.length > maxDiff) return;
  if (typeof truncated !== "boolean") return;
  const parsed = files.map(parseFile);
  if (parsed.some((file) => file === undefined)) return;
  return { base_commit, head, files: parsed as SnapshotFile[], diff, truncated };
}

export const isWorkspaceCall = (call: Effect) => call.capability === "workspace.changes" && call.capability_version === 1;

/** Turns one recorded call into an entry. Input and output are as the effect log kept them. */
export function entryOf(run: string, call: Effect): Entry {
  const input = call.input;
  const label = isRecord(input) && typeof input.label === "string" && input.label.length <= maxLabel ? input.label : "";
  const base = { run, call: call.id, label, at: call.started_at_ms, state: call.state };
  if (call.state !== "finished") return { ...base, kind: "unfinished" };
  if (call.capture !== "full" || call.output === undefined)
    return { ...base, kind: "withheld", reason: captureReasons[call.capture] ?? "The effect log kept no payload for this call." };
  if (isRecord(call.output) && typeof call.output.error === "string") {
    const code = /^[a-z_]{1,40}$/.test(call.output.error) ? call.output.error : "unknown";
    return { ...base, kind: "error", code };
  }
  const snapshot = parseSnapshot(call.output);
  return snapshot ? { ...base, kind: "snapshot", snapshot } : { ...base, kind: "malformed" };
}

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

/** Collects every recorded workspace snapshot of a run's tree, oldest first. */
export async function collect(source: Source, run: Run): Promise<WorkspaceView> {
  const { ids, incomplete } = await treeRuns(source, run);
  const reads = await Promise.all(
    ids.map(async (id) => {
      try {
        const { calls } = await query<{ calls: Effect[] }>(source.socket, source.scope, "run.effects", { run_id: id });
        return calls.filter(isWorkspaceCall).map((call) => entryOf(id, call));
      } catch (error) {
        // The opened run must read; a member that cannot is left out rather than hiding the rest.
        if (id === run.id || !(error instanceof EngineError)) throw error;
        return [];
      }
    }),
  );
  const entries = reads.flat().sort((a, b) => a.at - b.at || a.run.localeCompare(b.run) || a.call - b.call);
  return { run: run.id, root: run.root_run_id, runs: ids.length, incomplete, entries };
}
