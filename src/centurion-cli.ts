import { execFile } from "node:child_process";

// How Explorer reads what Centurion keeps in its own store: it runs the `centurion` program and reads one JSON contract
// from its output. Explorer reads no SQL, no store file and no effect log for it: what Centurion
// records about a run is its application data, and the program's contract is how another program reads it.
// This module owns the child process; each data module (spec-data, gates-data, workspace-data) owns its contract and its
// bounds. An output that breaks a contract is refused with `Refused` and never repaired.

/**
 * The program and the files Explorer is configured with (EXPLORER_CENTURION, EXPLORER_CENTURION_STORE and, optionally,
 * EXPLORER_CENTURION_DATABASE).
 */
export interface CliConfig {
  program: string;
  /** An absolute path, passed to the program as CENTURION_STORE. */
  store: string;
  /**
   * The engine database the store belongs to, passed to the program as CENTURION_DATABASE so the store's identity check
   * means something. Without it the program checks the store against its own default database, which may differ.
   */
  database?: string;
}

/** What one call gave. Anything but `ok` carries no data. */
export type CliRead<T> = { state: "ok"; value: T } | { state: "unconfigured" } | { state: "error"; message: string };

/** The output is outside its contract or the contract's bounds. */
export class Refused extends Error {}
export const refuse = (reason: string): never => {
  throw new Refused(reason);
};

/** How long a read is reused, how long a call may take, and the default bound on its output. */
export const ttlMs = 2000;
export const timeoutMs = 10_000;
export const defaultMaxBuffer = 4 * 1024 * 1024;
const cacheLimit = 128;

/** A run identifier as Explorer passes it to the program: it can never read as an option. */
export const runId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** How one call is made: the program's subcommand, the run it is about, the contract it answers with. */
export interface Call<T> {
  /** The words before the run id, such as `["annotate", "history"]`. */
  command: string[];
  /** Optional observed revision for cache and in-flight isolation. Never passed to the CLI. */
  revision?: string;
  /** The run id. It must come from a scoped `run.get` of the same request; a value that is not a run id is refused. */
  subject: string;
  /** The words after the run id, such as `["--json"]`. */
  flags: string[];
  /** The contract's name, for the message when an output breaks it. */
  format: string;
  /** The most output read. A bigger output is an error, not a truncation. */
  maxBuffer?: number;
  /** Checks the output and returns the value, or throws `Refused`. */
  parse: (stdout: string) => T;
  /**
   * For a command whose exit code says "nothing recorded" rather than "failed": given a non-zero exit code and the whole of
   * standard error, returns the value that means nothing, or `undefined` when the exit is a failure. Without it every
   * non-zero exit is a failure.
   */
  nothing?: (code: number, stderr: string) => T | undefined;
}

const reason = (stderr: string) => {
  const first = stderr.split("\n").find((line) => line.trim()) ?? "";
  // The program's own words, cut, with control characters gone. They render as text.
  return first.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
};

/**
 * Runs the program once. Stdin is closed, so a program that waits for input ends. Exit 0 is parsed; any other exit is an
 * error and its output is never parsed, unless the call's `nothing` claims it. Exit 1 is no "not configured" state: a call
 * always sets CENTURION_STORE, so the commands' "no store configured" cannot arise. A store the program cannot open or read
 * (a 0600 store of another user, say) is exit 2 for `annotate history` and exit 1 or 2 for `gate list --recorded`, and
 * the reason it prints to stderr is shown. "Not configured" is only the missing settings, decided before any call.
 */
function run<T>(config: CliConfig, call: Call<T>): Promise<CliRead<T>> {
  return new Promise((resolve) => {
    if (!runId.test(call.subject)) return resolve({ state: "error", message: "The run identifier is not one Explorer passes to Centurion." });
    const maxBuffer = call.maxBuffer ?? defaultMaxBuffer;
    const env: NodeJS.ProcessEnv = { ...process.env, CENTURION_STORE: config.store };
    if (config.database) env.CENTURION_DATABASE = config.database;
    const child = execFile(
      config.program,
      [...call.command, call.subject, ...call.flags],
      { env, timeout: timeoutMs, maxBuffer, encoding: "utf8", windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          try {
            return resolve({ state: "ok", value: call.parse(stdout) });
          } catch (refused) {
            // Never rethrown here: an exception in this callback would end the server and leave the read unresolved.
            const why = refused instanceof Refused ? refused.message : "the output could not be checked";
            return resolve({ state: "error", message: "Centurion's output is not " + call.format + ": " + why + "." });
          }
        }
        const code = (error as { code?: string | number }).code;
        const said = reason(typeof stderr === "string" ? stderr : "");
        if ((error as { killed?: boolean }).killed) return resolve({ state: "error", message: "Centurion did not answer within " + timeoutMs / 1000 + " seconds." });
        if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
          return resolve({ state: "error", message: "Centurion's output is larger than the bounds of " + call.format + " allow." });
        if (code === "ENOENT" || code === "EACCES")
          return resolve({ state: "error", message: "Centurion could not be started (" + code + ")." });
        const none = typeof code === "number" && call.nothing ? call.nothing(code, typeof stderr === "string" ? stderr : "") : undefined;
        if (none !== undefined) return resolve({ state: "ok", value: none });
        resolve({
          state: "error",
          message: "Centurion exited with " + (typeof code === "number" ? "code " + code : String(code ?? "an error")) + (said ? ": " + said : "") + ".",
        });
      },
    );
    child.stdin?.end();
  });
}

const cache = new Map<string, { at: number; read: CliRead<unknown> }>();
const flights = new Map<string, Promise<CliRead<unknown>>>();

/** Forgets every cached read. For tests. */
export function forgetCli() {
  cache.clear();
  flights.clear();
}

/**
 * Makes one call to the program. A read, failure included, is reused for `ttlMs` and at most one call per program, files, command
 * and run is in flight, so a page does not spawn the program for each request. With no configuration nothing is run.
 */
export function readCli<T>(config: CliConfig | undefined, call: Call<T>, now: () => number = Date.now): Promise<CliRead<T>> {
  if (!config) return Promise.resolve({ state: "unconfigured" });
  const key = JSON.stringify([config.program, config.store, config.database ?? null, call.command, call.subject, call.flags, call.revision]);
  const hit = cache.get(key);
  if (hit && now() - hit.at < ttlMs) return Promise.resolve(hit.read as CliRead<T>);
  const flying = flights.get(key);
  if (flying) return flying as Promise<CliRead<T>>;
  const started = run(config, call)
    .then((read) => {
      cache.delete(key);
      cache.set(key, { at: now(), read });
      while (cache.size > cacheLimit) cache.delete(cache.keys().next().value as string);
      return read;
    })
    .finally(() => flights.delete(key));
  flights.set(key, started);
  return started;
}

/** The shared parts of the bounds every contract checks. */
export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
export const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));
export const exactly = (value: Record<string, unknown>, keys: string[]) => only(value, keys) && keys.every((key) => key in value);
export const size = (text: string) => Buffer.byteLength(text);

const control = /[\u0000-\u0008\u000b-\u001f\u007f]/;
// Centurion's blank: ASCII white space alone. A no-break or an ideographic space is text to it.
const blank = /^[ \t\n\v\f\r]*$/;

/** UTF-8 that holds no control character other than a tab or a line feed. Lone surrogates never survive the encoding. */
export function plain(text: unknown, min: number, max: number): text is string {
  if (typeof text !== "string" || size(text) < min || size(text) > max) return false;
  if (Buffer.from(text).toString() !== text || control.test(text)) return false;
  return min === 0 || !blank.test(text);
}

export function oneLine(text: unknown, max: number): text is string {
  return typeof text === "string" && size(text) >= 1 && size(text) <= max && !/[\u0000-\u001f\u007f]/.test(text)
    && Buffer.from(text).toString() === text && /\S/.test(text);
}
