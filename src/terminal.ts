import { lstat } from "node:fs/promises";
import { connect } from "node:net";
import { dirname, isAbsolute } from "node:path";

const replyLimit = 256 * 1024;
const requestTimeout = 1000;

export interface Terminal {
  session_id: string;
  run_id: string;
  activity_id: string;
  attempt_id: string;
}

export type Snapshot =
  | { state: "unavailable" | "withheld" | "waiting" }
  | { state: "unchanged"; revision: number }
  | {
      state: "ready";
      revision: number;
      screen: { columns: number; rows: number; text: string };
    };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function integer(value: unknown, maximum = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= maximum;
}

export function terminalId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
}

async function query(
  path: string,
  method: "terminal.list" | "terminal.snapshot",
  args: Record<string, string | number>,
): Promise<unknown> {
  const uid = process.geteuid?.();
  if (!isAbsolute(path) || uid === undefined)
    throw new Error("Terminal feed unavailable");
  const [parent, endpoint] = await Promise.all([
    lstat(dirname(path)),
    lstat(path),
  ]);
  if (
    !parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o077) ||
    !endpoint.isSocket() || endpoint.uid !== uid || (endpoint.mode & 0o077)
  ) {
    throw new Error("Terminal feed unavailable");
  }
  const request = JSON.stringify({ method, arguments: args }) + "\n";
  if (Buffer.byteLength(request) > 2048) throw new Error("Invalid terminal request");
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const timer = setTimeout(() => finish(), requestTimeout);
    const chunks: Buffer[] = [];
    let bytes = 0;
    let settled = false;
    function finish(frame?: string) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      try {
        const result = frame && record(JSON.parse(frame)).result;
        if (!result || typeof result !== "object") throw new Error();
        resolve(result);
      } catch {
        reject(new Error("Terminal feed unavailable"));
      }
    }
    socket.on("error", () => finish());
    socket.on("end", () => finish());
    socket.on("close", () => finish());
    socket.once("connect", () => socket.write(request));
    socket.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > replyLimit) return finish();
      const newline = chunk.indexOf(10);
      if (newline !== -1 && newline !== chunk.length - 1) return finish();
      chunks.push(chunk);
      if (newline !== -1) finish(Buffer.concat(chunks, bytes).toString("utf8"));
    });
  });
}

export async function listTerminals(path: string, run: string): Promise<Terminal[]> {
  if (!terminalId(run)) throw new Error("Invalid run");
  const response = record(await query(path, "terminal.list", { run_id: run }));
  if (!Array.isArray(response.terminals) || response.terminals.length > 256)
    throw new Error("Invalid terminal list");
  const found = new Set<string>();
  return response.terminals.map((value: unknown) => {
    const { session_id, run_id, activity_id, attempt_id } = record(value);
    if (
      run_id !== run || !terminalId(session_id) || !terminalId(activity_id) ||
      !terminalId(attempt_id) || found.has(session_id)
    ) throw new Error("Invalid terminal list");
    found.add(session_id);
    return { session_id, run_id, activity_id, attempt_id };
  });
}

export async function readTerminal(path: string, id: string, after: number): Promise<Snapshot> {
  if (!terminalId(id) || (after !== 0 && !integer(after)))
    throw new Error("Invalid terminal request");
  const { state, revision, screen: raw } = record(
    await query(path, "terminal.snapshot", { session_id: id, after_revision: after }),
  );
  if (state === "unavailable" || state === "withheld" || state === "waiting")
    return { state };
  if (state === "unchanged" && revision === after && integer(revision))
    return { state, revision };
  const { columns, rows, text } = record(raw);
  if (
    state !== "ready" || !integer(revision) || !integer(columns, 512) ||
    !integer(rows, 512) || typeof text !== "string" ||
    Buffer.byteLength(text) > 64 * 1024
  ) throw new Error("Invalid terminal snapshot");
  return { state, revision, screen: { columns, rows, text } };
}
