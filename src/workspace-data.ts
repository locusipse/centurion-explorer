import type { Snapshot, SnapshotFile } from "./engine.js";
import type { Source } from "./hosted.js";
import { exactly, integer, isRecord, only, readCli, refuse, runId, size, type CliConfig, type CliRead } from "./centurion-cli.js";
import { readSpec, type SpecRead } from "./spec-data.js";

// What Explorer shows of a run's workspace snapshots comes from Centurion's store: `centurion workspace history <root> --json`,
// the contract `centurion.workspace.v1` (Centurion ADR-0095 section 3). Explorer reads no effect log for it: a snapshot is
// Centurion's application data, the store holds the row, and a call that failed or was withheld recorded no row.

/** What Explorer shows for one snapshot the store holds. */
export interface Entry {
  /** The run that took the snapshot (`writer_run_id`). */
  run: string;
  /** The call's key in that run, such as `phase-0.changes-1`. */
  key: string;
  label: string;
  /** When the store recorded it, in milliseconds. */
  at: number;
  sha256: string;
  snapshot: Snapshot;
}

/** The snapshots of one writer run, oldest first. */
export interface Group {
  run: string;
  entries: Entry[];
}

export interface WorkspaceView {
  /** The run the person opened. */
  run: string;
  root: string;
  /** What Centurion's store holds of the root's workspace snapshots, oldest first; not configured, or an error, or the list. */
  snapshots: CliRead<Entry[]>;
  /** What Centurion's store holds of the root run's spec (ADR-0092): read through `centurion annotate history`. */
  spec?: SpecRead;
}

// The store's own bounds (Centurion ADR-0095 section 1 and migration 0005; ADR-0089 section 7 for the file list).
const maxSnapshots = 256;
const maxFiles = 256;
const maxPath = 1024 + 8;
const maxDiff = 32768;
const maxLabel = 128;
const statuses = new Set(["A", "M", "D", "T", "?"]);
const commit = /^[0-9a-f]{40}$/;
const digest = /^[0-9a-f]{64}$/;
const key = /^[A-Za-z0-9._-]{1,64}$/;
// Worst case: 256 snapshots of a 32 KiB diff, a 32 KiB file list and the rest, every character escaped in JSON.
const maxBuffer = 32 * 1024 * 1024;

const count = (n: unknown): n is number => integer(n, 0, Number.MAX_SAFE_INTEGER);

function parseFile(value: unknown): SnapshotFile {
  const required = ["path", "status", "added", "removed"];
  if (!isRecord(value) || !only(value, [...required, "path_truncated"]) || !required.every((name) => name in value))
    return refuse("a file has the wrong members");
  const { path, status, added, removed, path_truncated } = value;
  if (typeof path !== "string" || size(path) > maxPath) return refuse("a file's path is outside its bounds");
  if (typeof status !== "string" || !statuses.has(status)) return refuse("a file's status is unknown");
  if (!count(added) || !count(removed)) return refuse("a file's counts are not numbers");
  if (path_truncated !== undefined && path_truncated !== true) return refuse("a file's path_truncated is not true");
  return { path, status, added, removed, ...(path_truncated === true ? { path_truncated: true } : {}) };
}

function parseEntry(value: unknown): Entry {
  const keys = ["writer_run_id", "key", "label", "base_commit", "head", "files", "diff", "truncated", "sha256", "recorded_at_ms"];
  if (!isRecord(value) || !exactly(value, keys)) return refuse("a snapshot has the wrong members");
  const { writer_run_id, key: callKey, label, base_commit, head, files, diff, truncated, sha256, recorded_at_ms } = value;
  if (typeof writer_run_id !== "string" || !runId.test(writer_run_id)) return refuse("a snapshot's writer run id is not valid");
  if (typeof callKey !== "string" || !key.test(callKey)) return refuse("a snapshot's key is not valid");
  // A label is one line of at most 128 bytes, and may be empty.
  if (typeof label !== "string" || size(label) > maxLabel || /[\u0000-\u001f\u007f]/.test(label) || Buffer.from(label).toString() !== label)
    return refuse("a snapshot's label is outside its bounds");
  if (typeof base_commit !== "string" || !commit.test(base_commit)) return refuse("a snapshot's base commit is not a commit id");
  if (typeof head !== "string" || !commit.test(head)) return refuse("a snapshot's head is not a commit id");
  if (!Array.isArray(files) || files.length > maxFiles) return refuse("a snapshot lists more than " + maxFiles + " files");
  if (typeof diff !== "string" || size(diff) > maxDiff) return refuse("a snapshot's diff is outside its bounds");
  if (typeof truncated !== "boolean") return refuse("a snapshot's truncated is not a boolean");
  if (typeof sha256 !== "string" || !digest.test(sha256)) return refuse("a snapshot's digest is not a SHA-256");
  if (!count(recorded_at_ms)) return refuse("a snapshot's time is not a number");
  return {
    run: writer_run_id,
    key: callKey,
    label,
    at: recorded_at_ms,
    sha256,
    snapshot: { base_commit, head, files: files.map(parseFile), diff, truncated },
  };
}

/** Validates the output of `centurion workspace history <root> --json`, and returns its snapshots oldest first. Anything outside the contract throws `Refused`. */
export function parseSnapshots(text: string, root: string): Entry[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("the output is not JSON");
  }
  if (!isRecord(value) || !exactly(value, ["format", "root_run_id", "snapshots"])) return refuse("the output has the wrong members");
  if (value.format !== "centurion.workspace.v1") return refuse("the format is not centurion.workspace.v1");
  if (value.root_run_id !== root) return refuse("the output is about another run");
  if (!Array.isArray(value.snapshots) || value.snapshots.length > maxSnapshots) return refuse("more than " + maxSnapshots + " snapshots");
  const entries = value.snapshots.map(parseEntry);
  const seen = new Set<string>();
  for (const entry of entries) {
    const id = JSON.stringify([entry.run, entry.key]);
    if (seen.has(id)) return refuse("a snapshot is listed twice");
    seen.add(id);
  }
  return entries.sort((a, b) => a.at - b.at || a.run.localeCompare(b.run) || a.key.localeCompare(b.key));
}

/**
 * The command exits 1 with this line when the store holds no snapshot for the root (it also exits 1 for a store it cannot
 * read, whose line is another). Only this exact line is "nothing recorded"; every other exit is a failure.
 */
export const noSnapshotLine = (root: string) => "error: no workspace snapshot recorded for " + root;

/**
 * Reads the snapshots Centurion's store holds for a root run. `root` must come from a scoped `run.get` of the same request.
 * Anything but `ok` carries no snapshots.
 */
export function readSnapshots(config: CliConfig | undefined, root: string, now?: () => number): Promise<CliRead<Entry[]>> {
  return readCli(
    config,
    {
      command: ["workspace", "history"],
      subject: root,
      flags: ["--json"],
      format: "centurion.workspace.v1",
      maxBuffer,
      parse: (stdout) => parseSnapshots(stdout, root),
      nothing: (code, stderr) => (code === 1 && stderr.split("\n").some((line) => line.trim() === noSnapshotLine(root)) ? [] : undefined),
    },
    now,
  );
}

/** The entries of each writer run, oldest first within a writer; the writers are ordered by their first snapshot. */
export function groupByWriter(entries: Entry[]): Group[] {
  const groups = new Map<string, Group>();
  for (const entry of entries) {
    const group = groups.get(entry.run) ?? { run: entry.run, entries: [] };
    group.entries.push(entry);
    groups.set(entry.run, group);
  }
  return [...groups.values()];
}

/**
 * Collects what Centurion's store holds of a run's workspace: its snapshots and its spec record. `run` came from a scoped
 * `run.get` of this request, so its root is the only run id the reader is given. The engine is not asked anything more.
 */
export async function collect(source: Source, run: { id: string; root_run_id: string }): Promise<WorkspaceView> {
  const [snapshots, spec] = await Promise.all([readSnapshots(source.centurion, run.root_run_id), readSpec(source.centurion, run.root_run_id)]);
  return { run: run.id, root: run.root_run_id, snapshots, spec };
}
