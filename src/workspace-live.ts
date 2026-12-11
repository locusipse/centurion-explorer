import type { ServerResponse } from "node:http";
import { once } from "node:events";
import { EngineError, messages, operations, query } from "./engine.js";
import { exactly, integer, isRecord, only, refuse, Refused, runId, size } from "./centurion-cli.js";
import type { Source } from "./hosted.js";

// The live workspace (EX19, Explorer ADR 0003): the file tree, a file's contents, the changes as agents make them, and the
// workspace at a spec version. All of it comes from Centurion's three operations on `centuriond` (Centurion ADR-0103), called on
// the socket Explorer already uses with its configured scope. Explorer never reads the worktree from disk, never reads the
// engine for it, and runs no git: a path is only ever an argument of an operation, and confinement is the daemon's. Every
// answer is checked against ADR-0103's shapes and bounds, and refused when it breaks one, never repaired.

export const treeOp = "centurion.workspace.tree";
export const fileOp = "centurion.workspace.file";
export const watchOp = "centurion.workspace.watch";

/** Whether the daemon serves the live part: `welcome.ops` lists the tree and the file read (Explorer ADR 0003 section 2). */
export const liveServed = (ops: readonly string[]) => ops.includes(treeOp) && ops.includes(fileOp);

/** The operations the daemon on the source's socket lists; a daemon that cannot be asked serves no live part. */
export const servedOps = (source: Source): Promise<string[]> => operations(source.socket, source.scope).catch(() => []);

// ADR-0103 section 3: paths of at most 1,024 bytes (a longer one is cut and marked), at most 10,000 entries, files of at most
// 1 MiB. The snapshot's diff is at most 32 KiB (ADR-0095).
export const maxPathBytes = 1024;
const maxEntries = 10_000;
const maxFileBytes = 1024 * 1024;
const maxDiff = 32768;
const commit = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const digest = /^[0-9a-f]{64}$/;
const callKey = /^[A-Za-z0-9._-]{1,64}$/;
const kinds = new Set(["file", "symlink", "missing"]);
const changes = new Set(["A", "M", "D", "T", "?"]);

/** The reasons ADR-0103 gives a refused path; each is a note on the page, not an error page (Explorer ADR 0003 section 5). */
export const pathReasons = ["path_refused", "outside_worktree", "target_refused", "not_a_file", "too_large"] as const;
export type PathReason = (typeof pathReasons)[number];

/** A spec version, as Explorer names it in a query: its conductor run and its revision (`at=<conductor>:<revision>`). */
export interface At {
  conductor: string;
  revision: number;
}

/** One entry of the live tree. */
export interface LiveEntry {
  path: string;
  path_truncated?: true;
  size: number;
  kind: "file" | "symlink" | "missing";
  tracked: boolean;
}

/** The live tree: the file set of the root run's worktree, or `no_worktree` before an agent made one. */
export interface LiveTree {
  state: "live" | "no_worktree";
  files: LiveEntry[];
  truncated: boolean;
}

/** What the daemon says of the spec version an answer is about. */
export interface VersionInfo {
  revision: number;
  conductor_run_id: string;
  spec_path: string;
  recorded_at_ms: number;
}

/** One entry of the tree at a spec version. `size` is null where the version's size is not recorded. */
export interface VersionEntry {
  path: string;
  path_truncated?: true;
  size: number | null;
  kind: "file" | "symlink";
  /** The snapshot's status for a changed file (`A`, `M`, `T`, `?`); null for a file as it is at the base commit. */
  change: string | null;
}

/** The tree at a spec version: the base commit's tree with the snapshot's changes applied, and the spec file. */
export interface VersionTree {
  state: "at_version";
  at: VersionInfo;
  snapshot: { writer_run_id: string; key: string; recorded_at_ms: number; base_commit: string; head: string; truncated: boolean } | null;
  /** Where the base tree came from: `git`, `not_recorded` (the commit is gone) or `none` (no snapshot before the version). */
  base_tree: "git" | "not_recorded" | "none";
  files: VersionEntry[];
  truncated: boolean;
}

/** A file's bytes as the daemon sends them: valid UTF-8 comes with its text, anything else is `binary` with no content. */
export interface Contents {
  bytes: number;
  sha256: string;
  encoding: "utf-8" | "binary";
  text?: string;
}

/** One file, live or at a spec version, with the state the daemon gives it (Centurion ADR-0103 sections 3 and 4). */
export type WorkspaceFile =
  | ({ state: "live"; path: string; path_truncated?: true } & Contents)
  | ({ state: "exact"; source: "spec_version" | "git"; path: string; path_truncated?: true; at: VersionInfo } & Contents)
  | { state: "diff_only"; path: string; path_truncated?: true; at: VersionInfo; diff: string }
  | { state: "not_recorded" | "no_snapshot"; path: string; path_truncated?: true; at: VersionInfo };

/** One event of the watch, after its first: a file added, changed or removed. */
export type WatchChange =
  | ({ type: "added" | "changed"; sha256?: string } & LiveEntry)
  | { type: "removed"; path: string; path_truncated?: true };
export type WatchEvent = ({ type: "tree" } & LiveTree) | WatchChange;

/** A path from the query, checked for shape only (Explorer ADR 0003 section 3): not empty, at most 1,024 bytes, no NUL. */
export const pathShape = (path: string | null): path is string =>
  path !== null && path !== "" && size(path) <= maxPathBytes && !path.includes("\0");

/** `<conductor>:<revision>`, split at the last colon, since a run id may hold one. Anything else is not a version. */
export function parseAt(value: string | null): At | undefined {
  if (value === null) return undefined;
  const colon = value.lastIndexOf(":");
  const conductor = value.slice(0, colon);
  const revision = value.slice(colon + 1);
  if (colon < 1 || !runId.test(conductor) || !/^[1-9]\d{0,8}$/.test(revision)) return undefined;
  return { conductor, revision: Number(revision) };
}

export const atQuery = (at: At) => at.conductor + ":" + at.revision;

/** The `at` argument of an operation: always with the conductor, so `conductor_required` cannot occur (ADR 0003 section 4). */
const atArgument = (at: At) => ({ revision: at.revision, conductor_run_id: at.conductor });

const count = (n: unknown): n is number => integer(n, 0, Number.MAX_SAFE_INTEGER);

function parsePath(value: Record<string, unknown>) {
  const { path, path_truncated } = value;
  if (typeof path !== "string" || size(path) > maxPathBytes) return refuse("a path is outside its bounds");
  if (path_truncated !== undefined && path_truncated !== true) return refuse("a path's path_truncated is not true");
  return { path, ...(path_truncated === true ? { path_truncated: true as const } : {}) };
}

function parseLiveEntry(value: unknown): LiveEntry {
  const keys = ["path", "size", "kind", "tracked"];
  if (!isRecord(value) || !only(value, [...keys, "path_truncated"]) || !keys.every((key) => key in value))
    return refuse("a file has the wrong members");
  const { size: bytes, kind, tracked } = value;
  if (!count(bytes)) return refuse("a file's size is not a number");
  if (typeof kind !== "string" || !kinds.has(kind)) return refuse("a file's kind is unknown");
  if (typeof tracked !== "boolean") return refuse("a file's tracked is not a boolean");
  return { ...parsePath(value), size: bytes, kind: kind as LiveEntry["kind"], tracked };
}

function parseEntries<T>(files: unknown, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(files) || files.length > maxEntries) return refuse("more than " + maxEntries + " files");
  return files.map(parse);
}

function parseLiveTree(value: Record<string, unknown>): LiveTree {
  const { state, files, truncated } = value;
  if (state !== "live" && state !== "no_worktree") return refuse("the tree's state is unknown");
  if (typeof truncated !== "boolean") return refuse("the tree's truncated is not a boolean");
  return { state, files: parseEntries(files, parseLiveEntry), truncated };
}

function parseVersionInfo(value: unknown): VersionInfo {
  if (!isRecord(value) || !exactly(value, ["revision", "conductor_run_id", "spec_path", "recorded_at_ms"])) return refuse("the version has the wrong members");
  const { revision, conductor_run_id, spec_path, recorded_at_ms } = value;
  if (!integer(revision, 1, Number.MAX_SAFE_INTEGER)) return refuse("the version's revision is not a revision");
  if (typeof conductor_run_id !== "string" || !runId.test(conductor_run_id)) return refuse("the version's conductor is not a run id");
  if (typeof spec_path !== "string" || size(spec_path) > maxPathBytes) return refuse("the version's spec path is outside its bounds");
  if (!count(recorded_at_ms)) return refuse("the version's time is not a number");
  return { revision, conductor_run_id, spec_path, recorded_at_ms };
}

function parseVersionEntry(value: unknown): VersionEntry {
  const keys = ["path", "size", "kind", "change"];
  if (!isRecord(value) || !only(value, [...keys, "path_truncated"]) || !keys.every((key) => key in value))
    return refuse("a file has the wrong members");
  const { size: bytes, kind, change } = value;
  if (bytes !== null && !count(bytes)) return refuse("a file's size is not a number");
  if (kind !== "file" && kind !== "symlink") return refuse("a file's kind is unknown");
  if (change !== null && (typeof change !== "string" || !changes.has(change))) return refuse("a file's change is unknown");
  return { ...parsePath(value), size: bytes, kind, change };
}

function parseSnapshot(value: unknown): VersionTree["snapshot"] {
  if (value === null) return null;
  const keys = ["writer_run_id", "key", "recorded_at_ms", "base_commit", "head", "truncated"];
  if (!isRecord(value) || !exactly(value, keys)) return refuse("the snapshot has the wrong members");
  const { writer_run_id, key, recorded_at_ms, base_commit, head, truncated } = value;
  if (typeof writer_run_id !== "string" || !runId.test(writer_run_id)) return refuse("the snapshot's writer is not a run id");
  if (typeof key !== "string" || !callKey.test(key)) return refuse("the snapshot's key is not valid");
  if (!count(recorded_at_ms)) return refuse("the snapshot's time is not a number");
  if (typeof base_commit !== "string" || !commit.test(base_commit)) return refuse("the snapshot's base commit is not a commit id");
  if (typeof head !== "string" || !commit.test(head)) return refuse("the snapshot's head is not a commit id");
  if (typeof truncated !== "boolean") return refuse("the snapshot's truncated is not a boolean");
  return { writer_run_id, key, recorded_at_ms, base_commit, head, truncated };
}

/** Checks an answer of `centurion.workspace.tree`, live or at a version, for the root run. Anything else throws `Refused`. */
export function parseTree(value: unknown): LiveTree | VersionTree {
  if (!isRecord(value)) return refuse("the tree is not an object");
  if (typeof value.root_run_id !== "string" || !runId.test(value.root_run_id)) return refuse("the tree's root is not a run id");
  if (value.state === "at_version") {
    if (!exactly(value, ["root_run_id", "state", "at", "snapshot", "base_tree", "files", "truncated"])) return refuse("the tree has the wrong members");
    const { base_tree, truncated } = value;
    if (base_tree !== "git" && base_tree !== "not_recorded" && base_tree !== "none") return refuse("the tree's base is unknown");
    if (typeof truncated !== "boolean") return refuse("the tree's truncated is not a boolean");
    return {
      state: "at_version",
      at: parseVersionInfo(value.at),
      snapshot: parseSnapshot(value.snapshot),
      base_tree,
      files: parseEntries(value.files, parseVersionEntry),
      truncated,
    };
  }
  if (!exactly(value, ["root_run_id", "state", "files", "truncated"])) return refuse("the tree has the wrong members");
  return parseLiveTree(value);
}

function parseContents(value: Record<string, unknown>): Contents {
  const { bytes, sha256, encoding, text } = value;
  if (!integer(bytes, 0, maxFileBytes)) return refuse("the file's size is outside its bounds");
  if (typeof sha256 !== "string" || !digest.test(sha256)) return refuse("the file's digest is not a SHA-256");
  if (encoding === "utf-8") {
    if (typeof text !== "string" || size(text) !== bytes) return refuse("the file's text is not its bytes");
    return { bytes, sha256, encoding, text };
  }
  if (encoding !== "binary" || text !== undefined) return refuse("the file's encoding is unknown");
  return { bytes, sha256, encoding };
}

/** Checks an answer of `centurion.workspace.file`. Anything outside ADR-0103's shapes throws `Refused`. */
export function parseFile(value: unknown, at: boolean): WorkspaceFile {
  if (!isRecord(value)) return refuse("the file is not an object");
  const named = parsePath(value);
  const contents = ["bytes", "sha256", "encoding"];
  const text = value.encoding === "utf-8" ? ["text"] : [];
  const { state } = value;
  if (!at) {
    if (state !== "live") return refuse("a live file's state is not live");
    if (!exactly(value, ["path", "state", ...contents, ...text]) && !exactly(value, ["path", "path_truncated", "state", ...contents, ...text]))
      return refuse("the file has the wrong members");
    return { state, ...named, ...parseContents(value) };
  }
  const has = (keys: string[]) => exactly(value, ["path", "state", "at", ...keys]) || exactly(value, ["path", "path_truncated", "state", "at", ...keys]);
  const version = () => parseVersionInfo(value.at);
  if (state === "exact") {
    if (!has(["source", ...contents, ...text])) return refuse("the file has the wrong members");
    if (value.source !== "spec_version" && value.source !== "git") return refuse("the file's source is unknown");
    return { state, source: value.source, ...named, at: version(), ...parseContents(value) };
  }
  if (state === "diff_only") {
    if (!has(["diff"])) return refuse("the file has the wrong members");
    if (typeof value.diff !== "string" || size(value.diff) > maxDiff) return refuse("the file's diff is outside its bounds");
    return { state, ...named, at: version(), diff: value.diff };
  }
  if (state === "not_recorded" || state === "no_snapshot") {
    if (!has([])) return refuse("the file has the wrong members");
    return { state, ...named, at: version() };
  }
  return refuse("the file's state is unknown");
}

/** Checks one event of `centurion.workspace.watch`. Anything outside ADR-0103 section 5 throws `Refused`. */
export function parseWatchEvent(value: unknown): WatchEvent {
  if (!isRecord(value)) return refuse("an event is not an object");
  const { type } = value;
  if (type === "tree") {
    if (!exactly(value, ["type", "state", "files", "truncated"])) return refuse("a tree event has the wrong members");
    return { type, ...parseLiveTree(value) };
  }
  if (type === "removed") {
    if (!only(value, ["type", "path", "path_truncated"]) || !("path" in value)) return refuse("a removed event has the wrong members");
    return { type, ...parsePath(value) };
  }
  if (type === "added" || type === "changed") {
    const { type: _, sha256, ...entry } = value;
    if (sha256 !== undefined && (typeof sha256 !== "string" || !digest.test(sha256))) return refuse("an event's digest is not a SHA-256");
    return { type, ...parseLiveEntry(entry), ...(sha256 !== undefined ? { sha256: sha256 as string } : {}) };
  }
  return refuse("an event's type is unknown");
}

/** What reading the tree gave: the tree, or why there is none to show. */
export type TreeRead =
  | { state: "ok"; tree: LiveTree | VersionTree }
  | { state: "refused"; code: string; reason?: string; message: string };

/** What reading one file gave. `refused` is a refusal the page shows as a note; anything else is thrown. */
export type FileRead =
  | { state: "ok"; file: WorkspaceFile }
  | { state: "refused"; code: string; reason?: string; size?: number; message: string };

const reasonOf = (details: unknown) =>
  isRecord(details) && typeof details.reason === "string" && /^[a-z_]{1,64}$/.test(details.reason) ? details.reason : undefined;
const sizeOf = (details: unknown) => (isRecord(details) && count(details.size) ? details.size : undefined);

/**
 * A daemon refusal the page shows as a note: a refused path or argument (`invalid`), a file or run the caller cannot see
 * (`not_found`), and the daemon's own `unavailable` reasons. Every other error is the route's to handle.
 */
function refusalOf(error: unknown) {
  if (error instanceof Refused) return { code: "refused", message: "The daemon's answer is outside Centurion ADR-0103: " + error.message + "." };
  if (!(error instanceof EngineError) || !["invalid", "not_found", "unavailable"].includes(error.code)) throw error;
  return { code: error.code, reason: reasonOf(error.details), size: sizeOf(error.details), message: error.code };
}

/** Reads the live tree, or the tree at a spec version, of the run's root. The run id reaches the daemon as given. */
export async function readTree(source: Source, run: string, at?: At): Promise<TreeRead> {
  try {
    const answer = await query<unknown>(source.socket, source.scope, treeOp, { run_id: run, ...(at ? { at: atArgument(at) } : {}) });
    return { state: "ok", tree: parseTree(answer) };
  } catch (error) {
    return { state: "refused", ...refusalOf(error) };
  }
}

/** Reads one file, live or at a spec version. `path` passed the shape check; it is only ever an argument of the operation. */
export async function readWorkspaceFile(source: Source, run: string, path: string, at?: At): Promise<FileRead> {
  try {
    const answer = await query<unknown>(source.socket, source.scope, fileOp, { run_id: run, path, ...(at ? { at: atArgument(at) } : {}) });
    return { state: "ok", file: parseFile(answer, Boolean(at)) };
  } catch (error) {
    return { state: "refused", ...refusalOf(error) };
  }
}

/**
 * Bridges `centurion.workspace.watch` to server-sent events, as `run.follow` is bridged (src/stream.ts). Each checked event is
 * one `data:` line. Closing the HTTP stream aborts the read, which closes the daemon connection and so ends the watch. A
 * `shutdown` end (the daemon retired) is sent as `event: shutdown` and the response ends, so the browser reconnects after the
 * retry delay and gets the whole tree again from a daemon that is back. A refusal or an event outside the contract is sent as
 * `event: unavailable`, after which the browser stops.
 */
export async function streamWorkspace(res: ServerResponse, source: Source, run: string) {
  const stop = new AbortController();
  res.once("close", () => stop.abort());
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
  res.write("retry: 2000\n\n");
  const send = async (text: string) => {
    if (!res.write(text)) await once(res, "drain", { signal: stop.signal });
  };
  try {
    for await (const msg of messages(source.socket, source.scope, watchOp, { run_id: run }, stop.signal)) {
      if (msg.type === "end") {
        if (msg.reason === "shutdown") await send("event: shutdown\ndata: {}\n\n");
        break;
      }
      if (msg.type !== "event") throw new Refused("a frame that is not an event");
      await send("data: " + JSON.stringify(parseWatchEvent(msg.data)) + "\n\n");
    }
  } catch (error) {
    if (!stop.signal.aborted) {
      if (error instanceof Refused) await send("event: unavailable\ndata: " + JSON.stringify("refused") + "\n\n").catch(() => {});
      else if (error instanceof EngineError && ["not_found", "unsupported", "unsupported_protocol", "invalid"].includes(error.code))
        await send("event: unavailable\ndata: " + JSON.stringify(error.code) + "\n\n").catch(() => {});
    }
  } finally {
    res.end();
  }
}
