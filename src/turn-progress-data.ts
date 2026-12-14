// The model turns of a run tree that are running now (Centurion ADR-0116 section 10, change P-110; ADR-0123, change
// P-146). While a turn runs, Centurion writes one progress row for it to its store at most once a second and deletes it
// when the turn ends. Explorer reads the rows only through `centurion turn progress <root> --json`: never the effect log,
// the store file or the engine. `centurion.turn_progress.v2` adds what the turn shows so far: its vendor, the last 4 KiB
// of its text, its tool uses with their targets and its usage. A Centurion from before P-146 prints v1, whose rows are
// `anthropic` turns with no content.
import { exactly, integer, isRecord, oneLine, readCli, refuse, runId, type CliConfig, type CliRead } from "./centurion-cli.js";

/** One streaming turn. */
export interface Turn {
  /** The run that made the call, in the root's tree. */
  caller: string;
  activity: string;
  attempt: string;
  model: string;
  /** Output tokens so far: an estimate while the reply streams, the reported count once final. */
  outputTokens: number;
  /** The block being written (`text`, `thinking`, `redacted_thinking`, `tool_use`), or empty between blocks. */
  block: string;
  /** Milliseconds since the Unix epoch. */
  startedAt: number;
  lastEventAt: number;
  /** `anthropic`, `claude` or `codex`. */
  vendor: string;
  /** The last 4 KiB of the text the model has written; never its thinking. Empty in v1. */
  text: string;
  /** The tool uses asked for, in order, at most 64. */
  tools: TurnTool[];
  /** Whether more tool uses were asked for than are listed. */
  toolsTruncated: boolean;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

/** One tool use of a running turn. */
export interface TurnTool {
  tool: string;
  /** A path, a pattern or a command's program; never content or arguments. */
  target: string | null;
  /** `asked`, `ran`, `failed` or `denied`. */
  status: string;
}

const blocks = ["", "text", "thinking", "redacted_thinking", "tool_use"];
const vendors = ["anthropic", "claude", "codex"];
const toolStates = ["asked", "ran", "failed", "denied"];
const formats = ["centurion.turn_progress.v1", "centurion.turn_progress.v2"];
const v1Keys = ["caller_run_id", "activity_id", "attempt_id", "model", "output_tokens", "block_type", "started_at_ms", "last_event_at_ms"];
const v2Keys = [...v1Keys, "vendor", "text", "tools", "tools_truncated", "input_tokens", "cache_read_tokens", "cache_write_tokens"];
const maxText = 4096;
const maxTools = 64;
const maxTarget = 512;
const maxTurns = 256;
const maxBuffer = 1024 * 1024;
const maxTime = 8_640_000_000_000_000;

const count = (value: unknown) => value === null || integer(value, 0, Number.MAX_SAFE_INTEGER);

function parseTool(value: unknown): TurnTool {
  if (!isRecord(value) || !exactly(value, ["tool", "target", "status"])) return refuse("a tool use has the wrong members");
  const { tool, target, status } = value;
  if (!oneLine(tool, 64)) return refuse("a tool use's tool is not a name");
  if (target !== null && (typeof target !== "string" || Buffer.byteLength(target) > maxTarget)) return refuse("a tool use's target is not a target");
  if (typeof status !== "string" || !toolStates.includes(status)) return refuse("a tool use's status is not one Centurion writes");
  return { tool, target, status };
}

function parseTurn(value: unknown, v2: boolean): Turn {
  if (!isRecord(value) || !exactly(value, v2 ? v2Keys : v1Keys)) return refuse("a turn has the wrong members");
  const { caller_run_id, activity_id, attempt_id, model, output_tokens, block_type, started_at_ms, last_event_at_ms } = value;
  if (typeof caller_run_id !== "string" || !runId.test(caller_run_id)) return refuse("a turn's calling run is not a run id");
  if (!oneLine(activity_id, 256) || !oneLine(attempt_id, 256)) return refuse("a turn's activity or attempt is not an id");
  if (!oneLine(model, 128)) return refuse("a turn's model is not a name");
  if (!integer(output_tokens, 0, Number.MAX_SAFE_INTEGER)) return refuse("a turn's output tokens are not a count");
  if (typeof block_type !== "string" || !blocks.includes(block_type)) return refuse("a turn's block type is not one Centurion writes");
  if (!integer(started_at_ms, 0, maxTime) || !integer(last_event_at_ms, 0, maxTime)) return refuse("a turn's times are not times");
  let content: Pick<Turn, "vendor" | "text" | "tools" | "toolsTruncated" | "inputTokens" | "cacheReadTokens" | "cacheWriteTokens"> = {
    vendor: "anthropic", text: "", tools: [], toolsTruncated: false, inputTokens: null, cacheReadTokens: null, cacheWriteTokens: null,
  };
  if (v2) {
    const { vendor, text, tools, tools_truncated, input_tokens, cache_read_tokens, cache_write_tokens } = value;
    if (typeof vendor !== "string" || !vendors.includes(vendor)) return refuse("a turn's vendor is not one Centurion writes");
    if (typeof text !== "string" || Buffer.byteLength(text) > maxText) return refuse("a turn's text is over 4096 bytes");
    if (!Array.isArray(tools) || tools.length > maxTools) return refuse("a turn has more than " + maxTools + " tool uses");
    if (typeof tools_truncated !== "boolean") return refuse("a turn's tools_truncated is not a boolean");
    if (!count(input_tokens) || !count(cache_read_tokens) || !count(cache_write_tokens)) return refuse("a turn's token counts are not counts");
    content = {
      vendor, text, tools: tools.map(parseTool), toolsTruncated: tools_truncated, inputTokens: input_tokens as number | null,
      cacheReadTokens: cache_read_tokens as number | null, cacheWriteTokens: cache_write_tokens as number | null,
    };
  }
  return {
    caller: caller_run_id,
    activity: activity_id,
    attempt: attempt_id,
    model,
    outputTokens: output_tokens,
    block: block_type,
    startedAt: started_at_ms,
    lastEventAt: last_event_at_ms,
    ...content,
  };
}

/** Parses `centurion.turn_progress.v2`, or v1, for @p root, oldest first; throws `Refused` for anything else. */
export function parseTurns(stdout: string, root: string): Turn[] {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return refuse("the output is not JSON");
  }
  if (!isRecord(value) || !exactly(value, ["format", "root_run_id", "turns"])) return refuse("the output has the wrong members");
  if (typeof value.format !== "string" || !formats.includes(value.format)) return refuse("the format is not centurion.turn_progress.v1 or v2");
  const v2 = value.format === "centurion.turn_progress.v2";
  if (value.root_run_id !== root) return refuse("the output is about another run");
  if (!Array.isArray(value.turns) || value.turns.length > maxTurns) return refuse("more than " + maxTurns + " turns");
  return value.turns.map((turn) => parseTurn(turn, v2)).sort((a, b) => a.startedAt - b.startedAt || a.activity.localeCompare(b.activity));
}

/**
 * Reads the streaming turns of a root run's tree. `root` must come from a scoped `run.get` of the same request. No turn
 * streaming is an empty list; anything but `ok` carries no turns.
 */
export function readTurns(config: CliConfig | undefined, root: string, now?: () => number): Promise<CliRead<Turn[]>> {
  return readCli(
    config,
    {
      command: ["turn", "progress"],
      subject: root,
      flags: ["--json"],
      format: "centurion.turn_progress.v2",
      maxBuffer,
      parse: (stdout) => parseTurns(stdout, root),
    },
    now,
  );
}
