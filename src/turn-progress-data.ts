// The model turns of a run tree that are streaming now (Centurion ADR-0116 section 10, change P-110). While an `anthropic`
// turn streams, Centurion writes one progress row for it to its store at most once a second and deletes it when the turn
// ends. Explorer reads the rows only through `centurion turn progress <root> --json` (`centurion.turn_progress.v1`): never
// the effect log, the store file or the engine. A row holds ids, the model, a count and two times, no content.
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
}

const blocks = ["", "text", "thinking", "redacted_thinking", "tool_use"];
const maxTurns = 256;
const maxBuffer = 1024 * 1024;
const maxTime = 8_640_000_000_000_000;

function parseTurn(value: unknown): Turn {
  const keys = ["caller_run_id", "activity_id", "attempt_id", "model", "output_tokens", "block_type", "started_at_ms", "last_event_at_ms"];
  if (!isRecord(value) || !exactly(value, keys)) return refuse("a turn has the wrong members");
  const { caller_run_id, activity_id, attempt_id, model, output_tokens, block_type, started_at_ms, last_event_at_ms } = value;
  if (typeof caller_run_id !== "string" || !runId.test(caller_run_id)) return refuse("a turn's calling run is not a run id");
  if (!oneLine(activity_id, 256) || !oneLine(attempt_id, 256)) return refuse("a turn's activity or attempt is not an id");
  if (!oneLine(model, 128)) return refuse("a turn's model is not a name");
  if (!integer(output_tokens, 0, Number.MAX_SAFE_INTEGER)) return refuse("a turn's output tokens are not a count");
  if (typeof block_type !== "string" || !blocks.includes(block_type)) return refuse("a turn's block type is not one Centurion writes");
  if (!integer(started_at_ms, 0, maxTime) || !integer(last_event_at_ms, 0, maxTime)) return refuse("a turn's times are not times");
  return {
    caller: caller_run_id,
    activity: activity_id,
    attempt: attempt_id,
    model,
    outputTokens: output_tokens,
    block: block_type,
    startedAt: started_at_ms,
    lastEventAt: last_event_at_ms,
  };
}

/** Parses `centurion.turn_progress.v1` for @p root, oldest first; throws `Refused` for anything else. */
export function parseTurns(stdout: string, root: string): Turn[] {
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return refuse("the output is not JSON");
  }
  if (!isRecord(value) || !exactly(value, ["format", "root_run_id", "turns"])) return refuse("the output has the wrong members");
  if (value.format !== "centurion.turn_progress.v1") return refuse("the format is not centurion.turn_progress.v1");
  if (value.root_run_id !== root) return refuse("the output is about another run");
  if (!Array.isArray(value.turns) || value.turns.length > maxTurns) return refuse("more than " + maxTurns + " turns");
  return value.turns.map(parseTurn).sort((a, b) => a.startedAt - b.startedAt || a.activity.localeCompare(b.activity));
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
      format: "centurion.turn_progress.v1",
      maxBuffer,
      parse: (stdout) => parseTurns(stdout, root),
    },
    now,
  );
}
