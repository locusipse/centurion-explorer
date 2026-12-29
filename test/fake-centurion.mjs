import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

// A stand-in for the centurion program: it records every call (arguments and the store it was given) and then does what
// mode.json says (one mode, or `{ by: { gate: mode, annotate: mode } }` to answer each subcommand its own way). $ROOT in its output or its error text is the run it was asked about.
export async function runner() {
  const dir = await mkdtemp("/tmp/explorer-spec-");
  const program = join(dir, "centurion");
  await writeFile(
    program,
    `#!${process.execPath}
const fs = require("node:fs");
const dir = ${JSON.stringify(dir)};
fs.appendFileSync(dir + "/calls.log", JSON.stringify({ args: process.argv.slice(2), store: process.env.CENTURION_STORE, database: process.env.CENTURION_DATABASE }) + "\\n");
const all = JSON.parse(fs.readFileSync(dir + "/mode.json", "utf8"));
// mode.json is one mode, or { by: { <first argument>: mode } } to answer each subcommand differently.
const mode = all.by ? (all.by[process.argv[2]] ?? {}) : all;
setTimeout(() => {
  process.stdout.write((mode.stdout ?? "").replaceAll("$ROOT", process.argv[4]));
  process.stderr.write((mode.stderr ?? "").replaceAll("$ROOT", process.argv[4]));
  // Not process.exit, which would cut a long output short.
  process.exitCode = mode.exit ?? 0;
}, mode.delay ?? 0);
`,
  );
  await chmod(program, 0o755);
  const mode = (value) => writeFile(join(dir, "mode.json"), JSON.stringify(value));
  const calls = async () => {
    try {
      return (await readFile(join(dir, "calls.log"), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return { dir, program, store: join(dir, "store.db"), mode, calls, close: () => rm(dir, { recursive: true, force: true }) };
}
