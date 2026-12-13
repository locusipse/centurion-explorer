import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * Centurion's home and its `config.toml` (Centurion ADR-0114), read the way `centurion` reads them so that Explorer finds the
 * same database without a flag. A small reader for the subset the installer writes, with no TOML package: `[table]` headers and
 * `key = value` lines with a basic string, integer or boolean value, comments and blank lines. Anything else is an error that
 * names the file and line; unknown tables and keys are the caller's to ignore.
 */
export type TomlValue = string | number | boolean;
export type Toml = Record<string, Record<string, TomlValue>>;

const escapes: Record<string, string> = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" };

/** Parses the basic string that starts a value and returns it with the rest of the line after its closing quote. */
function basicString(text: string, fail: (why: string) => never): [string, string] {
  let value = "";
  for (let i = 1; i < text.length; i++) {
    const char = text[i]!;
    if (char === '"') return [value, text.slice(i + 1)];
    if (char !== "\\") {
      value += char;
      continue;
    }
    const next = text[++i];
    if (next !== undefined && next in escapes) value += escapes[next];
    else if (next === "u" || next === "U") {
      const width = next === "u" ? 4 : 8;
      const hex = text.slice(i + 1, i + 1 + width);
      const point = /^[0-9a-fA-F]+$/.test(hex) && hex.length === width ? parseInt(hex, 16) : NaN;
      if (!(point <= 0x10ffff) || (point >= 0xd800 && point <= 0xdfff)) fail("an invalid unicode escape in a string");
      value += String.fromCodePoint(point);
      i += width;
    } else fail("an unsupported escape in a string");
  }
  return fail("a string that is not closed on its line");
}

/**
 * Reads `config.toml` text. `file` names the file in an error. Keys before any header belong to the table `""`.
 * @throws Error naming the file, the line and the unsupported construct.
 */
export function parseConfig(text: string, file: string): Toml {
  const tables: Toml = {};
  let table = "";
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const fail = (why: string): never => {
      throw Error(file + ":" + (index + 1) + ": " + why + " (config.toml supports only [table] headers and key = string, integer or boolean)");
    };
    const line = lines[index]!.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      if (line.startsWith("[[")) fail("an array of tables");
      const header = /^\[\s*([A-Za-z0-9_-]+)\s*\]\s*(#.*)?$/.exec(line);
      if (!header) fail(line.includes(".") ? "a dotted or quoted table name" : "a malformed table header");
      table = header![1]!;
      if (Object.hasOwn(tables, table)) fail("the table [" + table + "] again");
      tables[table] = {};
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/.exec(line);
    if (!pair) fail(/^["']|\./.test(line) ? "a dotted or quoted key" : "a line that is not a key = value");
    const key = pair![1]!;
    const rest = pair![2]!;
    const entries = (tables[table] ??= {});
    if (Object.hasOwn(entries, key)) fail("the key " + key + " again in " + (table ? "[" + table + "]" : "the top table"));
    let value: TomlValue;
    let after: string;
    if (rest.startsWith('"')) {
      if (rest.startsWith('"""')) fail("a multi-line string");
      [value, after] = basicString(rest, fail);
    } else if (rest.startsWith("'")) {
      return fail("a literal string");
    } else {
      const bare = /^([^\s#]*)\s*(#.*)?$/.exec(rest);
      const word = bare ? bare[1]! : "";
      after = "";
      if (word === "true") value = true;
      else if (word === "false") value = false;
      else if (/^[+-]?(0|[1-9][0-9]*)$/.test(word)) value = Number(word);
      else if (/^[[{]/.test(word) || /^[[{]/.test(rest)) return fail(rest.startsWith("[") ? "an array" : "an inline table");
      else return fail(word ? "the value " + word + ", which is not a string, integer or boolean" : "a missing value");
    }
    if (after.trim() && !after.trim().startsWith("#")) fail("text after the value");
    entries[key] = value;
  }
  return tables;
}

/** The home: `$CENTURION_HOME` when set and not empty, else `~/.centurion`. */
export function centurionHome(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  return env.CENTURION_HOME || join(home, ".centurion");
}

/** Reads `<home>/config.toml`; a missing file is an empty one. */
export function readConfig(home: string): Toml {
  const file = join(home, "config.toml");
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return {};
    throw error;
  }
  return parseConfig(text, file);
}

/**
 * The database `centurion` uses without `--database` (Centurion ADR-0114): `$CENTURION_DATABASE` when set and not empty, else
 * `[daemon] database` from `<home>/config.toml` (a relative path is relative to the home), else `<home>/data/centurion.db`.
 * Absolute, and the file is never created.
 */
export function defaultDatabase(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  if (env.CENTURION_DATABASE) return resolve(env.CENTURION_DATABASE);
  const dir = centurionHome(env, home);
  const configured = readConfig(dir).daemon?.database;
  if (configured !== undefined) {
    if (typeof configured !== "string" || !configured)
      throw Error(join(dir, "config.toml") + ": [daemon] database must be a non-empty string");
    return resolve(dir, configured);
  }
  return join(resolve(dir), "data", "centurion.db");
}

/** The socket Explorer reads when `EXPLORER_SOCKET` is unset: `<database>.sock`. */
export function defaultSocket(env: NodeJS.ProcessEnv, home: string = homedir()): string {
  return defaultDatabase(env, home) + ".sock";
}
