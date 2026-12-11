import { createConnection } from "node:net";
import { once } from "node:events";

export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** The daemon's `details`, such as Centurion's refusal reason (`details.reason`). */
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface Run {
  id: string;
  definition_id: string;
  status: string;
  parent_run_id: string | null;
  root_run_id: string;
  last_event_sequence: number;
  created_at: string;
  updated_at: string;
  input: unknown;
  result: unknown;
  error: unknown;
}
export interface RunPage {
  runs: Run[];
  next: string | null;
}
export interface Detail {
  run: Run;
  activities: {
    type: string;
    activities: number;
    served?: boolean;
    served_by?: string | null;
  }[];
  interactions: {
    id: string;
    type: string;
    prompt: string;
    expires_at: string | null;
  }[];
}

function frame(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

/**
 * The engine's read operations Explorer uses, Centurion's one read of its actors (Centurion ADR-0101), and Centurion's three
 * reads of a run's workspace (Centurion ADR-0103, Explorer ADR 0003): two answers and one stream.
 */
export const readOps = [
  "bundle.list", "bundle.get", "run.list", "run.get", "run.effects", "run.follow", "centurion.actor.list",
  "centurion.workspace.tree", "centurion.workspace.file", "centurion.workspace.watch",
] as const;
/** The read operations that answer with a stream of `event` frames and one `end`, not one `response`. */
export const streamOps = ["run.follow", "centurion.workspace.watch"] as const;
export type StreamOp = (typeof streamOps)[number];
const streams = new Set<string>(streamOps);
/**
 * Centurion's write operations on `centuriond` (Centurion ADR-0102). Only the action module sends them (Explorer ADR 0001
 * section 6): the read client below refuses each of them before it writes to the socket.
 */
export const mutationOps = [
  "centurion.gate.answer", "centurion.steer", "centurion.spec.send", "centurion.spec.ready",
] as const;
export type ReadOp = (typeof readOps)[number];
export type MutationOp = (typeof mutationOps)[number];
export type Op = ReadOp | MutationOp;

const reads = new Set<string>(readOps);
const mutations = new Set<string>(mutationOps);

function readOnly(op: string) {
  if (!reads.has(op)) throw new EngineError("invalid", "The read client sends no " + op);
}

/** One request on its own connection: hello, welcome, then the request when `op` is given, or the welcome itself when not. */
async function* exchange(
  path: string,
  scope: string,
  op: Op | null,
  args: object,
  signal?: AbortSignal,
) {
  const socket = createConnection({ path, signal });
  const timeout = setTimeout(
    () => socket.destroy(new Error("Daemon timeout")),
    10000,
  );
  try {
    await once(socket, "connect");
    socket.write(
      frame({
        type: "hello",
        protocols: [1],
        client: "centurion-explorer",
        scope,
      }),
    );
    let pending = Buffer.alloc(0);
    let ready = false;
    for await (const chunk of socket) {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4) {
        const length = pending.readUInt32BE();
        if (length > 64 * 1024 * 1024)
          throw new Error("Oversized engine frame");
        if (pending.length < length + 4) break;
        const msg = JSON.parse(pending.toString("utf8", 4, length + 4));
        pending = pending.subarray(length + 4);
        if (msg.type === "error" || msg.error) {
          const error = msg.error ?? msg;
          throw new EngineError(error.code, error.message, error.details);
        }
        if (!ready && msg.type === "welcome" && msg.protocol === 1) {
          if (op === null) {
            yield msg;
            return;
          }
          if (!msg.ops.includes(op)) throw new EngineError("unsupported", op);
          ready = true;
          // A stream stays open as long as the caller reads it; only the handshake and one-answer reads time out.
          if (streams.has(op)) clearTimeout(timeout);
          socket.write(frame({ type: "request", id: 1, op, args }));
        } else if (ready && msg.id === 1) {
          yield msg;
        } else throw new Error("Unexpected daemon response");
      }
    }
    throw new Error("Daemon disconnected");
  } finally {
    clearTimeout(timeout);
    socket.destroy();
  }
}

/** The messages of one read. A mutation name is refused before anything is written to the socket. */
export async function* messages(
  path: string,
  scope: string,
  op: ReadOp,
  args: object,
  signal?: AbortSignal,
) {
  readOnly(op);
  yield* exchange(path, scope, op, args, signal);
}

/** The read client every read route uses. A mutation name is refused before anything is written to the socket. */
export async function query<T>(
  path: string,
  scope: string,
  op: Exclude<ReadOp, StreamOp>,
  args: object,
): Promise<T> {
  readOnly(op);
  for await (const msg of exchange(path, scope, op, args)) {
    if (msg.type === "response") return msg.result as T;
    throw new Error("Expected a daemon response");
  }
  throw new Error("Daemon disconnected");
}

/** The operations the daemon on `path` lists in its `welcome`. */
export async function operations(path: string, scope: string): Promise<string[]> {
  for await (const msg of exchange(path, scope, null, {})) {
    return Array.isArray(msg.ops) ? msg.ops.filter((op: unknown): op is string => typeof op === "string") : [];
  }
  throw new Error("Daemon disconnected");
}

/**
 * Sends one of Centurion's write operations. Only the action module calls this (Explorer ADR 0001 section 6, asserted by a
 * test): it refuses a read name, and a mutation without its request key.
 */
export async function mutate<T>(
  path: string,
  scope: string,
  op: MutationOp,
  args: { request_key: string } & object,
): Promise<T> {
  if (!mutations.has(op)) throw new EngineError("invalid", op + " is not a mutation");
  if (typeof args.request_key !== "string" || !args.request_key || Buffer.byteLength(args.request_key) > 128)
    throw new EngineError("invalid", "A mutation needs a request key");
  for await (const msg of exchange(path, scope, op, args)) {
    if (msg.type === "response") return msg.result as T;
    throw new Error("Expected a daemon response");
  }
  throw new Error("Daemon disconnected");
}

/** One file of a workspace snapshot, as `centurion workspace history --json` lists it (centurion.workspace.v1, Centurion ADR-0095). */
export interface SnapshotFile {
  path: string;
  /** `A`, `M`, `D`, `T`, or `?` for an untracked file that is not ignored. */
  status: string;
  added: number;
  removed: number;
  path_truncated?: boolean;
}
/** What a snapshot records of the worktree. All text came from an agent's files: treat it as untrusted. */
export interface Snapshot {
  base_commit: string;
  head: string;
  files: SnapshotFile[];
  diff: string;
  truncated: boolean;
}
