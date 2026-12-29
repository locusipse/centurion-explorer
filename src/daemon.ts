import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, isAbsolute } from "node:path";
import { performance } from "node:perf_hooks";
import { EngineError, outcomeOf } from "./engine.js";
import { telemetry } from "./telemetry.js";

/**
 * Explorer starts and holds `centuriond` (the engine's on-demand daemon, followed by a client that does not link the
 * engine's client module). With `EXPLORER_DAEMON_COMMAND` set, in local mode only, a request that finds no daemon on the
 * socket runs the command detached with `--idle-exit` and waits for `welcome`; while at least one browser connection is open
 * (an HTTP request in flight or a server-sent event stream), one socket connection holds the daemon with `daemon.hold`. It
 * never takes the daemon lock, never creates or removes the socket file (it does make the database's folder when that is missing), and consults no pid: when several clients race to
 * start, the lock picks the one that serves and the others exit.
 */
export interface DaemonSettings {
  /** The absolute path of the daemon binary (`centuriond`). */
  command: string;
  /** The absolute path of the engine database the daemon serves. */
  database: string;
  /** `<database>.sock`, the only socket a daemon started this way listens on. */
  socket: string;
  /** The scope of the holding connection's handshake (`EXPLORER_SCOPE`). */
  scope: string;
  /** The daemon's cooldown, passed as `--idle-exit` (default `5m`). */
  idleExit: string;
  /** How long to wait for `welcome` after starting (default 10 s). */
  waitMs: number;
}

const duration = /^(0|[1-9]\d{0,8}(ms|s|m))$/;

function milliseconds(text: string) {
  const match = /^(\d+)(ms|s|m)?$/.exec(text)!;
  return Number(match[1]) * ({ ms: 1, s: 1000, m: 60000 } as const)[(match[2] ?? "ms") as "ms" | "s" | "m"];
}

/**
 * Reads the start-and-hold settings from the environment. Undefined without `EXPLORER_DAEMON_COMMAND` or in hosted mode
 * (`EXPLORER_HOSTED_CONFIG`), where Explorer never starts or holds a daemon. A setting that contradicts the ADR is an error at
 * Explorer's start: a relative command or database, or an `EXPLORER_SOCKET` other than `<database>.sock`.
 */
export function daemonSettings(env: NodeJS.ProcessEnv): DaemonSettings | undefined {
  const command = env.EXPLORER_DAEMON_COMMAND;
  if (!command || env.EXPLORER_HOSTED_CONFIG) return undefined;
  if (!isAbsolute(command)) throw Error("EXPLORER_DAEMON_COMMAND must be an absolute path");
  const database = env.EXPLORER_CENTURION_DATABASE;
  if (!database || !isAbsolute(database))
    throw Error("EXPLORER_DAEMON_COMMAND needs EXPLORER_CENTURION_DATABASE, the absolute path of the engine database");
  const socket = database + ".sock";
  if (env.EXPLORER_SOCKET && env.EXPLORER_SOCKET !== socket)
    throw Error("With EXPLORER_DAEMON_COMMAND, EXPLORER_SOCKET must be " + socket);
  const idleExit = env.EXPLORER_DAEMON_IDLE_EXIT || "5m";
  if (!duration.test(idleExit)) throw Error("EXPLORER_DAEMON_IDLE_EXIT must be a cooldown such as 500ms, 60s or 5m");
  const wait = env.EXPLORER_DAEMON_WAIT || "10s";
  if (!duration.test(wait) || milliseconds(wait) === 0) throw Error("EXPLORER_DAEMON_WAIT must be a duration such as 500ms or 10s");
  return { command, database, socket, scope: env.EXPLORER_SCOPE || "local", idleExit, waitMs: milliseconds(wait) };
}

/** The daemon did not answer `welcome` by the deadline after Explorer started it. The page names the log. */
export class DaemonStartError extends Error {
  constructor(readonly log: string) {
    super("The daemon did not start. Its log is " + log + ".");
  }
}

/** Nothing accepts on the socket: the file is absent, nothing listens, or a retiring daemon closed before its welcome. */
function absent(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  return code === "ENOENT" || code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EPIPE" ||
    (error instanceof Error && error.message === "Daemon disconnected");
}

/** The daemon is going: a request answered `unavailable` with `retiring`. */
function retiring(error: unknown) {
  return error instanceof EngineError && error.code === "unavailable" &&
    (error.details as { reason?: unknown } | undefined)?.reason === "retiring";
}

/** Whether an error a read saw means the daemon is going or gone, so the hold must be taken again from a new daemon. */
export function daemonGone(error: unknown) {
  return retiring(error) || absent(error);
}

function frame(value: unknown) {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The one connection that holds the daemon. It sends only `daemon.hold` and `daemon.release`. */
class Link {
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
  private next = 1;
  readonly closed: Promise<void>;
  isClosed = false;
  /** Set when a read saw the daemon going: wait for this connection to close, then start the next daemon. */
  going = false;
  holdId?: string;
  reported = 0;
  reportedAt = 0;

  private constructor(private socket: Socket, readonly ops: string[]) {
    this.closed = new Promise((resolve) => socket.once("close", () => {
      this.isClosed = true;
      for (const { reject } of this.pending.values()) reject(new Error("Daemon disconnected"));
      this.pending.clear();
      resolve();
    }));
  }

  /** Connects and handshakes; fails as `absent` when nothing accepts or the daemon closes before its welcome. */
  static open(path: string, scope: string, timeoutMs: number): Promise<Link> {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ path });
      let link: Link | undefined;
      let buffer = Buffer.alloc(0);
      const timer = setTimeout(() => socket.destroy(new Error("Daemon timeout")), timeoutMs);
      const fail = (error: unknown) => {
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      socket.once("connect", () => socket.write(frame({ type: "hello", protocols: [1], client: "centurion-explorer", scope })));
      socket.on("error", (error) => (link ? undefined : fail(error)));
      socket.once("close", () => (link ? undefined : fail(new Error("Daemon disconnected"))));
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32BE()) {
          const length = buffer.readUInt32BE();
          if (length > 1024 * 1024) return fail(new Error("Oversized daemon frame"));
          let msg;
          try {
            msg = JSON.parse(buffer.toString("utf8", 4, length + 4));
          } catch (error) {
            return fail(error);
          }
          buffer = buffer.subarray(length + 4);
          if (!link) {
            if (msg.type === "error") return fail(new EngineError(msg.error?.code ?? msg.code, msg.error?.message ?? msg.message));
            if (msg.type !== "welcome" || msg.protocol !== 1) return fail(new Error("Unexpected daemon response"));
            clearTimeout(timer);
            link = new Link(socket, Array.isArray(msg.ops) ? msg.ops : []);
            resolve(link);
          } else link.receive(msg);
        }
      });
    });
  }

  private receive(msg: { id?: number; type?: string; result?: unknown; error?: { code: string; message: string; details?: unknown } }) {
    const waiter = msg.id === undefined ? undefined : this.pending.get(msg.id);
    if (!waiter) return;
    this.pending.delete(msg.id!);
    if (msg.error) waiter.reject(new EngineError(msg.error.code, msg.error.message, msg.error.details));
    else waiter.resolve(msg.result);
  }

  /** Sends one request, measured as `explorer.socket.duration` by operation and outcome. */
  request<T>(op: "daemon.hold" | "daemon.release", args: object): Promise<T> {
    if (this.isClosed) return Promise.reject(new Error("Daemon disconnected"));
    const id = this.next++;
    const started = performance.now();
    const answer = new Promise<T>((resolve, reject) => this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject }));
    this.socket.write(frame({ type: "request", id, op, args }));
    const measure = (outcome: string) =>
      telemetry.record("explorer.socket.duration", "ms", performance.now() - started, { operation: op, outcome });
    answer.then(() => measure("ok"), (error) => measure(outcomeOf(error)));
    return answer;
  }

  /** Waits until the daemon closes this connection (it exits after its drain), at most `ms`, then closes it. */
  async gone(ms: number) {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.closed, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
    clearTimeout(timer);
    this.close();
  }

  close() {
    this.socket.destroy();
  }
}

/** Options for tests: how often the hold's reason may change (by default at most once per 30 seconds). */
export interface KeeperOptions {
  reasonEveryMs?: number;
}

/**
 * Starts the daemon on demand and holds it while Explorer has open browser connections. `enter` counts a
 * connection and resolves once a daemon answers and is held; `leave` uncounts it, and at zero the hold is released and its
 * connection closed. All changes to the hold run one at a time.
 */
export class DaemonKeeper {
  private count = 0;
  private link?: Link;
  private work?: Promise<void>;
  private child?: ChildProcess;
  private childExited = true;
  private reasonTimer?: NodeJS.Timeout;
  private readonly reasonEveryMs: number;
  /** Every start, for tests: the arguments Explorer passed. */
  readonly starts: string[][] = [];

  constructor(readonly settings: DaemonSettings, options: KeeperOptions = {}) {
    this.reasonEveryMs = options.reasonEveryMs ?? 30000;
  }

  /** The number of open browser connections. */
  get connections() {
    return this.count;
  }

  /** Counts one browser connection; resolves when a daemon serves and is held, or rejects with why it could not be. */
  enter(): Promise<void> {
    this.count++;
    return this.settle();
  }

  /** Uncounts one browser connection; at zero the hold is released. */
  leave() {
    this.count = Math.max(0, this.count - 1);
    this.settle().catch(() => {});
  }

  /** A read saw the daemon going (`retiring`, or nothing accepting): wait for it to go, then start and hold the next one. */
  noticed(error: unknown) {
    if (!daemonGone(error) || !this.link) return;
    this.link.going = true;
    this.settle().catch(() => {});
  }

  /** Releases the hold and forgets every connection, as when Explorer stops. */
  async close() {
    this.count = 0;
    clearTimeout(this.reasonTimer);
    await this.settle().catch(() => {});
  }

  private settle(): Promise<void> {
    this.work ??= this.converge().finally(() => {
      this.work = undefined;
    });
    return this.work;
  }

  /** Brings the hold to what the count asks for: held while it is above zero, released at zero. */
  private async converge() {
    for (;;) {
      if (this.link?.isClosed && !this.link.going) this.link = undefined;
      if (this.count > 0) {
        if (this.link?.going) {
          // Wait until the going daemon exits (past its 10-second drain), then start the next.
          await this.link.gone(15000);
          this.link = undefined;
          continue;
        }
        if (!this.link) {
          this.link = await this.acquire();
          continue;
        }
        await this.report(this.link);
        return;
      }
      clearTimeout(this.reasonTimer);
      if (this.link) {
        const link = this.link;
        this.link = undefined;
        if (link.holdId && !link.isClosed)
          await Promise.race([link.request("daemon.release", { hold_id: link.holdId }).catch(() => {}), sleep(2000)]);
        link.close();
        continue;
      }
      return;
    }
  }

  private reason() {
    return "explorer: " + this.count + " browser connections";
  }

  /** Connects to the daemon, starting it when nothing accepts, and takes the hold. */
  private async acquire(): Promise<Link> {
    const { socket, scope, waitMs, database } = this.settings;
    let deadline: number | undefined;
    for (;;) {
      let link: Link;
      try {
        link = await Link.open(socket, scope, deadline ? Math.max(100, deadline - Date.now()) : 10000);
      } catch (error) {
        if (!absent(error)) throw error;
        deadline ??= Date.now() + waitMs;
        if (Date.now() >= deadline) throw new DaemonStartError(database + ".serve.log");
        // A daemon that lost the race for the lock, or found a retiring one still holding it, exits at once: start again.
        if (this.childExited) this.start();
        await sleep(100);
        continue;
      }
      link.closed.then(() => {
        if (this.link === link && this.count > 0) this.settle().catch(() => {});
      });
      if (!link.ops.includes("daemon.hold")) return link;
      try {
        link.holdId = (await link.request<{ hold_id: string }>("daemon.hold", { reason: this.reason() })).hold_id;
        link.reported = this.count;
        link.reportedAt = Date.now();
        telemetry.log("info", "explorer.daemon", "daemon held", { hold_id: link.holdId, connections: this.count });
        return link;
      } catch (error) {
        if (retiring(error) || absent(error)) {
          await link.gone(15000);
          continue;
        }
        if (error instanceof EngineError && error.code === "unsupported") return link;
        link.close();
        throw error;
      }
    }
  }

  /** Updates the hold's reason to the current count, by holding again and releasing the old hold, at most once per window. */
  private async report(link: Link) {
    if (!link.holdId || link.reported === this.count) return;
    const wait = link.reportedAt + this.reasonEveryMs - Date.now();
    if (wait > 0) {
      if (!this.reasonTimer) {
        this.reasonTimer = setTimeout(() => {
          this.reasonTimer = undefined;
          this.settle().catch(() => {});
        }, wait);
        this.reasonTimer.unref();
      }
      return;
    }
    const old = link.holdId;
    try {
      link.holdId = (await link.request<{ hold_id: string }>("daemon.hold", { reason: this.reason() })).hold_id;
      link.reported = this.count;
      link.reportedAt = Date.now();
      await link.request("daemon.release", { hold_id: old });
    } catch {
      // The connection is going; its close starts the next daemon if the count is still above zero.
    }
  }

  /** Runs the daemon command detached in its own session, input closed and output appended to `<database>.serve.log`. */
  private start() {
    const { command, database, idleExit } = this.settings;
    const args = ["--database", database, "--idle-exit", idleExit];
    this.starts.push(args);
    // Neither the log nor the daemon's lock can be opened in a folder that is not there, as on a first run.
    mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
    const log = openSync(database + ".serve.log", "a", 0o600);
    try {
      const child = spawn(command, args, { detached: true, stdio: ["ignore", log, log] });
      this.child = child;
      this.childExited = false;
      const exited = () => {
        if (this.child === child) this.childExited = true;
      };
      child.once("exit", exited);
      child.once("error", exited);
      child.unref();
      telemetry.log("info", "explorer.daemon", "daemon started", { idle_exit: idleExit });
    } finally {
      closeSync(log);
    }
  }
}
