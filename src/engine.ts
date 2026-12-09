import { createConnection } from "node:net";
import { once } from "node:events";

export class EngineError extends Error {
  constructor(
    readonly code: string,
    message: string,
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

export async function* messages(
  path: string,
  scope: string,
  op: "bundle.list" | "bundle.get" | "run.list" | "run.get" | "run.effects" | "run.follow",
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
          throw new EngineError(error.code, error.message);
        }
        if (!ready && msg.type === "welcome" && msg.protocol === 1) {
          if (!msg.ops.includes(op)) throw new EngineError("unsupported", op);
          ready = true;
          if (op === "run.follow") clearTimeout(timeout);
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

export async function query<T>(
  path: string,
  scope: string,
  op: "bundle.list" | "bundle.get" | "run.list" | "run.get" | "run.effects",
  args: object,
): Promise<T> {
  for await (const msg of messages(path, scope, op, args)) {
    if (msg.type === "response") return msg.result as T;
    throw new Error("Expected a daemon response");
  }
  throw new Error("Daemon disconnected");
}

/** One file of a recorded workspace snapshot (centurion.workspace@1, Centurion ADR-0089). */
export interface SnapshotFile {
  path: string;
  /** `A`, `M`, `D`, `T`, or `?` for an untracked file that is not ignored. */
  status: string;
  added: number;
  removed: number;
  path_truncated?: boolean;
}
/** The output of a successful `workspace.changes` call. All text came from an agent's files: treat it as untrusted. */
export interface Snapshot {
  base_commit: string;
  head: string;
  files: SnapshotFile[];
  diff: string;
  truncated: boolean;
}
/** The output of a `workspace.changes` call that read nothing: `no_worktree` or `git_failed`. */
export interface SnapshotError {
  error: string;
}
