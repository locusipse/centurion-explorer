import { exactly, integer, isRecord, oneLine, only, plain, readCli, refuse, Refused, runId, size, type CliConfig, type CliRead } from "./centurion-cli.js";
export { forgetCli as forgetSpec, ttlMs, timeoutMs } from "./centurion-cli.js";

// What Explorer reads of a spec under review: Centurion's store, through `centurion annotate history <root> --json`, the
// contract `centurion.spec.v1` (Centurion ADR-0092 sections 6 and 9). Explorer reads no SQL, no effect log and no child input
// for it. The program's output is checked against the bounds of that ADR and refused when it breaks one, never repaired.

export type Verdict = "applied" | "declined" | "answered";
export type Kind = "delete" | "insert" | "replace" | "remark";

/** The answer the revision loop recorded for one comment, and the revision that carried it. */
export interface Answer {
  verdict: Verdict;
  text: string;
  revision: number;
}

/** One comment of a batch. Every text is a person's or a workflow's: untrusted. */
export interface Comment {
  id: string;
  kind: Kind;
  lines: { start: number; end: number };
  quote: string;
  requirement_id?: string;
  text: string;
  replacement?: string;
  answer?: Answer;
}

/** A sent batch. `by_claimed` is a copy of the sender's principal, not an authority (R74, R75). */
export interface Batch {
  batch_id: string;
  /** The run that opened the gate this batch answers, and the gate's key in the store: the two columns of its gate row. */
  gate_run_id: string;
  gate_key: string;
  spec_path: string;
  blob: string;
  actor_kind: "person" | "workflow";
  by_claimed: string;
  sent_at_ms: number;
  comments: Comment[];
}

/** One recorded version of the spec. */
export interface SpecVersion {
  revision: number;
  path: string;
  /** The git blob id the store holds for `text`. */
  blob: string;
  bytes: number;
  lines: number;
  text: string;
  /** The batch this version answers; absent for version 1. */
  batch_id?: string;
  recorded_at_ms: number;
}

/** What one conductor run (the run that asked the spec gate) recorded. */
export interface Conductor {
  conductor_run_id: string;
  /** By revision, oldest first. */
  versions: SpecVersion[];
  /** In the order the store lists them: oldest sent first. */
  batches: Batch[];
}

export interface SpecHistory {
  run_id: string;
  conductors: Conductor[];
}

/** What reading the store gave. Anything but `ok` carries no spec data. */
export type SpecRead =
  | { state: "ok"; history: SpecHistory }
  | { state: "unconfigured" }
  | { state: "error"; message: string };

/** The program and the store Explorer is configured with (EXPLORER_CENTURION, EXPLORER_CENTURION_STORE, EXPLORER_CENTURION_DATABASE). */
export type SpecConfig = CliConfig;

/** What one comment shows: whether its pin holds. */
export interface Pinned {
  batch: Batch;
  comment: Comment;
  /** The revision of the recorded version the batch was on, or undefined when the store holds no version with its blob. */
  pinnedRevision?: number;
  /** The quote is the text of those lines in the version the batch names: `undefined` when that version is not recorded. */
  quoteHolds?: boolean;
  /** Older than the latest version: its line numbers are not the lines of the text shown. */
  older: boolean;
}

/** A conductor's record as the page shows it. */
export interface ConductorView {
  conductor_run_id: string;
  versions: SpecVersion[];
  latest?: SpecVersion;
  /** Newest sent first, each comment with the state of its pin. */
  batches: { batch: Batch; answered: boolean; comments: Pinned[] }[];
}

// The contract's own bounds (Centurion ADR-0092 sections 1, 2 and 6).
const maxText = 65536;
const maxComments = 64;
/** At most 64 batches a root run, orphans included (ADR-0092 section 1). */
const maxBatches = 64;
/**
 * Explorer's own ceiling, not the contract's: ADR-0092 bounds `annotate history` per conductor and per root but not in total,
 * and says a reader sets its own ceiling and treats an overflow as an error. More conductors than batches is not a record the
 * delivery chain makes, and the bound keeps the page and the output buffer finite.
 */
const maxConductors = 64;
/** A conductor records at most 9 versions: version 1 and one per revision, with `max_revisions` at most 8 (ADR-0092 section 7). */
const maxVersions = 9;
/** Every version after the first of a conductor answers a distinct batch, so a root holds at most this many versions in all. */
const maxVersionsInRoot = maxBatches + maxConductors;
const maxId = 32;
const maxQuote = 2048;
const maxComment = 2048;
const maxReplacement = 4096;
const maxAnswer = 1024;
const maxLine = 10_000_000;
const hex64 = /^[0-9a-f]{64}$/;
const blobId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ids = /^[a-z0-9._-]{1,32}$/;
const requirement = /^[A-Za-z0-9._-]{1,64}$/;
const kinds = new Set<string>(["delete", "insert", "replace", "remark"]);
const verdicts = new Set<string>(["applied", "declined", "answered"]);

// The worst case the bounds allow, with every character a two-byte JSON escape: 128 versions of 64 KiB (maxVersionsInRoot) is 16 MiB, and 64
// batches of a 60 KiB canonical form plus 64 answers of 1 KiB each is about 13.5 MiB. 48 MiB leaves room for the markup.
export const maxBuffer = 48 * 1024 * 1024;

/** The lines of a text as the store counts them: a last line without a line feed counts, and the empty text has none. */
export function specLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** A relative path of a worktree: no empty, `.`, `..` or `.git` segment, no backslash, no control byte. */
function relativePath(path: unknown): path is string {
  if (!oneLine(path, 256) || path.startsWith("/") || path.includes("\\")) return false;
  return path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
}

function parseAnswer(value: unknown): Answer {
  if (!isRecord(value) || !exactly(value, ["verdict", "text", "revision"])) return refuse("an answer has the wrong members");
  const { verdict, text, revision } = value;
  if (typeof verdict !== "string" || !verdicts.has(verdict)) return refuse("an answer has an unknown verdict");
  if (!plain(text, 1, maxAnswer)) return refuse("an answer's text is outside its bounds");
  if (!integer(revision, 1, maxVersions)) return refuse("an answer names a revision outside its bounds");
  return { verdict: verdict as Verdict, text, revision };
}

function parseComment(value: unknown, seen: Set<string>): Comment {
  if (
    !isRecord(value) ||
    !only(value, ["id", "kind", "lines", "quote", "requirement_id", "text", "replacement", "answer"]) ||
    !["id", "kind", "lines", "quote", "text"].every((key) => key in value)
  )
    return refuse("a comment has the wrong members");
  const { id, kind, lines, quote, requirement_id, text, replacement, answer } = value;
  if (typeof id !== "string" || !ids.test(id) || id.length > maxId || seen.has(id)) return refuse("a comment id is not valid");
  if (typeof kind !== "string" || !kinds.has(kind)) return refuse("a comment has an unknown kind");
  if (!isRecord(lines) || !exactly(lines, ["start", "end"])) return refuse("a comment's lines are not a range");
  if (!integer(lines.start, 1, maxLine) || !integer(lines.end, 1, maxLine) || lines.start > lines.end)
    return refuse("a comment's lines are outside their bounds");
  if (typeof quote !== "string" || size(quote) > maxQuote || Buffer.from(quote).toString() !== quote)
    return refuse("a comment's quote is outside its bounds");
  if (requirement_id !== undefined && (typeof requirement_id !== "string" || !requirement.test(requirement_id)))
    return refuse("a comment's requirement id is not valid");
  // The comment may be empty only for a delete. A replacement is required for insert and replace and refused otherwise.
  if (!(kind === "delete" && text === "") && !plain(text, 1, maxComment)) return refuse("a comment's text is outside its bounds");
  if (kind === "insert" || kind === "replace") {
    if (!plain(replacement, 1, maxReplacement)) return refuse("a comment's replacement is outside its bounds");
  } else if (replacement !== undefined) return refuse("a comment has a replacement its kind does not take");
  seen.add(id);
  return {
    id,
    kind: kind as Kind,
    lines: { start: lines.start, end: lines.end },
    quote,
    ...(requirement_id === undefined ? {} : { requirement_id }),
    text: text as string,
    ...(replacement === undefined ? {} : { replacement: replacement as string }),
    ...(answer === undefined ? {} : { answer: parseAnswer(answer) }),
  };
}

function parseBatch(value: unknown): Batch {
  if (!isRecord(value) || !exactly(value, ["batch_id", "gate_run_id", "gate_key", "spec_path", "blob", "actor_kind", "by_claimed", "sent_at_ms", "comments"]))
    return refuse("a batch has the wrong members");
  const { batch_id, gate_run_id, gate_key, spec_path, blob, actor_kind, by_claimed, sent_at_ms, comments } = value;
  if (typeof batch_id !== "string" || !hex64.test(batch_id)) return refuse("a batch id is not a SHA-256");
  if (!oneLine(gate_run_id, 128)) return refuse("a batch's gate run is outside its bounds");
  if (!oneLine(gate_key, 64)) return refuse("a batch's gate key is outside its bounds");
  if (!relativePath(spec_path)) return refuse("a batch's spec path is not a relative path");
  if (typeof blob !== "string" || !blobId.test(blob)) return refuse("a batch's blob is not a git object id");
  if (actor_kind !== "person" && actor_kind !== "workflow") return refuse("a batch has an unknown actor kind");
  if (!oneLine(by_claimed, 128)) return refuse("a batch's claimed actor is outside its bounds");
  if (!integer(sent_at_ms, 0, Number.MAX_SAFE_INTEGER)) return refuse("a batch's time is not a number");
  if (!Array.isArray(comments) || comments.length < 1 || comments.length > maxComments)
    return refuse("a batch has no comment or more than " + maxComments);
  const seen = new Set<string>();
  return {
    batch_id,
    gate_run_id,
    gate_key,
    spec_path,
    blob,
    actor_kind,
    by_claimed,
    sent_at_ms,
    comments: comments.map((each) => parseComment(each, seen)),
  };
}

function parseVersion(value: unknown): SpecVersion {
  if (
    !isRecord(value) ||
    !only(value, ["revision", "path", "blob", "bytes", "lines", "text", "batch_id", "recorded_at_ms"]) ||
    !["revision", "path", "blob", "bytes", "lines", "text", "recorded_at_ms"].every((key) => key in value)
  )
    return refuse("a version has the wrong members");
  const { revision, path, blob, bytes, lines, text, batch_id, recorded_at_ms } = value;
  if (!integer(revision, 1, maxVersions)) return refuse("a revision is outside its bounds");
  if (!relativePath(path)) return refuse("a version's path is not a relative path");
  if (typeof blob !== "string" || !blobId.test(blob)) return refuse("a version's blob is not a git object id");
  if (typeof text !== "string" || size(text) > maxText || text.includes("\0") || Buffer.from(text).toString() !== text)
    return refuse("a version's text is outside its bounds");
  if (bytes !== size(text) || lines !== specLines(text).length) return refuse("a version's size does not describe its text");
  if (batch_id !== undefined && (typeof batch_id !== "string" || !hex64.test(batch_id)))
    return refuse("a version's batch id is not a SHA-256");
  if (!integer(recorded_at_ms, 0, Number.MAX_SAFE_INTEGER)) return refuse("a version's time is not a number");
  return {
    revision,
    path,
    blob,
    bytes,
    lines: lines as number,
    text,
    ...(batch_id === undefined ? {} : { batch_id: batch_id as string }),
    recorded_at_ms,
  };
}

function parseConductor(value: unknown): Conductor {
  if (!isRecord(value) || !exactly(value, ["conductor_run_id", "versions", "batches"]))
    return refuse("a conductor has the wrong members");
  const { conductor_run_id, versions, batches } = value;
  if (typeof conductor_run_id !== "string" || !runId.test(conductor_run_id)) return refuse("a conductor run id is not valid");
  if (!Array.isArray(versions) || versions.length > maxVersions) return refuse("a conductor has too many versions");
  if (!Array.isArray(batches) || batches.length > maxBatches) return refuse("a conductor has too many batches");
  const parsedVersions = versions.map(parseVersion);
  parsedVersions.forEach((version, i) => {
    if (i > 0 && version.revision <= parsedVersions[i - 1].revision) refuse("revisions are not in order");
  });
  const seen = new Set<string>();
  const parsedBatches = batches.map(parseBatch);
  for (const batch of parsedBatches) {
    if (seen.has(batch.batch_id)) refuse("a batch is listed twice");
    seen.add(batch.batch_id);
  }
  // An answer names the revision that carried it, and that revision answers this batch.
  for (const batch of parsedBatches)
    for (const comment of batch.comments)
      if (comment.answer) {
        const carried = parsedVersions.find((version) => version.revision === comment.answer?.revision);
        if (carried?.batch_id !== batch.batch_id) refuse("an answer names a revision that does not answer its batch");
      }
  // A version that answers a batch carries exactly one answer for each comment of it, and no two versions answer one batch.
  const answering = new Set<string>();
  for (const version of parsedVersions) {
    if (version.batch_id === undefined) continue;
    const batch = parsedBatches.find((each) => each.batch_id === version.batch_id);
    if (!batch) return refuse("a version answers a batch that is not listed");
    if (answering.has(batch.batch_id)) return refuse("two versions answer one batch");
    answering.add(batch.batch_id);
    if (!batch.comments.every((comment) => comment.answer?.revision === version.revision))
      return refuse("a version does not carry exactly one answer for each comment of the batch it answers");
  }
  return { conductor_run_id, versions: parsedVersions, batches: parsedBatches };
}

/**
 * Validates the output of `centurion annotate history <root> --json`. Anything outside `centurion.spec.v1` or ADR-0092's
 * bounds throws a `Refused`; nothing is repaired.
 */
export function parseHistory(text: string, root: string): SpecHistory {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("the output is not JSON");
  }
  if (!isRecord(value) || !exactly(value, ["format", "run_id", "conductors"])) return refuse("the output has the wrong members");
  if (value.format !== "centurion.spec.v1") return refuse("the format is not centurion.spec.v1");
  if (value.run_id !== root) return refuse("the output is about another run");
  if (!Array.isArray(value.conductors) || value.conductors.length > maxConductors) return refuse("too many conductors");
  const conductors = value.conductors.map(parseConductor);
  if (new Set(conductors.map((c) => c.conductor_run_id)).size !== conductors.length) return refuse("a conductor is listed twice");
  if (conductors.reduce((sum, c) => sum + c.batches.length, 0) > maxBatches) return refuse("more than " + maxBatches + " batches");
  if (conductors.reduce((sum, c) => sum + c.versions.length, 0) > maxVersionsInRoot) return refuse("too many versions");
  return { run_id: root, conductors };
}

/** The text of lines `start` to `end` (1-based, inclusive) of a version, or undefined when they pass its last line. */
function linesOf(text: string, start: number, end: number): string | undefined {
  const lines = specLines(text);
  return end > lines.length ? undefined : lines.slice(start - 1, end).join("\n");
}

/** What the page shows of one conductor: its latest version, and each batch newest first with the state of every pin. */
export function conductorView(conductor: Conductor): ConductorView {
  const latest = conductor.versions.at(-1);
  const batches = [...conductor.batches]
    .sort((a, b) => b.sent_at_ms - a.sent_at_ms || b.batch_id.localeCompare(a.batch_id))
    .map((batch) => {
      const pinned = conductor.versions.find((version) => version.blob === batch.blob && version.path === batch.spec_path);
      const older = batch.blob !== latest?.blob || batch.spec_path !== latest?.path;
      return {
        batch,
        answered: batch.comments.some((comment) => comment.answer),
        comments: batch.comments.map((comment): Pinned => {
          const text = pinned && linesOf(pinned.text, comment.lines.start, comment.lines.end);
          return {
            batch,
            comment,
            older,
            ...(pinned ? { pinnedRevision: pinned.revision } : {}),
            ...(text === undefined ? {} : { quoteHolds: text === comment.quote }),
          };
        }),
      };
    });
  return { conductor_run_id: conductor.conductor_run_id, versions: conductor.versions, ...(latest ? { latest } : {}), batches };
}

/**
 * Reads the spec history of one root run. `root` must come from a scoped `run.get` of the same request: this is the only place
 * a run identifier reaches the program for spec data. A read is reused for `ttlMs`, and at most one call per root is in flight.
 * With no configuration nothing is run.
 */
export async function readSpec(config: SpecConfig | undefined, root: string, now: () => number = Date.now): Promise<SpecRead> {
  const read: CliRead<SpecHistory> = await readCli(
    config,
    {
      command: ["annotate", "history"],
      subject: root,
      flags: ["--json"],
      format: "centurion.spec.v1",
      maxBuffer,
      parse: (stdout) => parseHistory(stdout, root),
    },
    now,
  );
  return read.state === "ok" ? { state: "ok", history: read.value } : read;
}
