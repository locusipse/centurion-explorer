// One line per activity of a run, from its recorded calls (change P-123): what an activity ran, how it ended, how long it took
// and what it cost. The run page shows the line beside the activity's events, so a person sees what ran without opening the
// activity logs. A line is plain text: the page renders it as text, never as markup.
import type { Effect } from "./logs.js";

/** What the run page shows for one activity. */
export interface Step {
  /** The line: what ran and how it ended, at most 240 characters. */
  text: string;
  /** `running` while a call has started and not finished. */
  state: "running" | "finished";
  /** When its first call started, in milliseconds since the epoch. */
  started_at_ms: number;
  /** When its last call finished, when every call has. */
  finished_at_ms?: number;
  /** The link to the span of the call the line describes, when a trace URL is configured (change P-126). */
  trace_url?: string;
}

/** Makes the trace link of the call a line describes, or nothing. */
export type TraceLink = (call: Effect) => string | undefined;

const maxLine = 240;
const maxCommand = 120;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** @p value cut to @p max characters, with an ellipsis when it was cut. */
function cut(value: string, max: number) {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max - 1).join("") + "…";
}

/** A duration for a person: `850 ms`, `38 s`, `4 min 5 s`. */
export function duration(ms: number) {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + " ms";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return seconds + " s";
  return Math.floor(seconds / 60) + " min " + (seconds % 60) + " s";
}

const usd = (value: number) => "$" + (value < 0.01 ? value.toFixed(4) : value.toFixed(2));

/** The stage tag a delivery prompt starts with, such as `build` from `[stage:build]`. */
function stage(prompt: string | undefined) {
  const match = prompt === undefined ? null : /^\[stage:([a-z][a-z0-9-]{0,31})\]/.exec(prompt);
  return match?.[1];
}

function agentLine(call: Effect) {
  const input = record(call.input), output = record(call.output);
  const tag = stage(text(input.prompt));
  const parts = [(tag ? tag + " agent" : "agent") + ":", text(output.vendor) ?? text(input.vendor) ?? "",
    text(output.model) ?? text(input.model) ?? "", text(input.effort) ?? ""].filter(Boolean);
  const outcome = text(output.outcome);
  const cost = number(output.cost_usd);
  // The tool uses the vendor refused, which is why a call ends blocked, each with its target when the result names one
  // (Centurion ADR-0119): "Write /tmp/x".
  const denied = Array.isArray(output.permission_denials)
    ? [...new Set(output.permission_denials.map((item) => {
      const tool = text(record(item).tool_name), target = text(record(item).target);
      return tool && target ? tool + " " + cut(target, maxCommand) : tool;
    }).filter(Boolean))] : [];
  return parts.join(" ") + (outcome ? ", " + outcome : "") + (denied.length ? " (denied: " + denied.join(", ") + ")" : "") +
    (cost !== undefined ? ", " + usd(cost) : "");
}

function turnLine(call: Effect) {
  const input = record(call.input), output = record(call.output);
  const calls = Array.isArray(output.model_calls) ? output.model_calls.map(record) : [];
  const cost = calls.reduce((sum, item) => sum + (number(item.cost_usd) ?? 0), 0);
  const parts = ["model turn:", text(input.vendor) ?? "", text(input.model) ?? "", text(input.effort) ?? ""].filter(Boolean);
  const outcome = text(output.outcome);
  return parts.join(" ") + (outcome ? ", " + outcome : "") + (calls.length ? ", " + usd(cost) : "");
}

const isGit = (argv: string[]) => argv.length > 0 && /(^|\/)git$/.test(argv[0]);

/** The git subcommand of @p argv, past its `-c name=value` options. */
function gitCommand(argv: string[]) {
  for (let index = 1; index < argv.length; index++) {
    if (argv[index] === "-c" || argv[index] === "-C") {
      index++;
      continue;
    }
    if (!argv[index].startsWith("-")) return argv[index];
  }
  return "";
}

/** The process calls of one activity: a check's command (git around it is its cleanup) or a commit. */
function processLine(calls: Effect[]) {
  const argvs = calls.map((call) => {
    const argv = record(call.input).argv;
    return Array.isArray(argv) ? argv.filter((word): word is string => typeof word === "string") : [];
  });
  const commandIndex = argvs.findIndex((argv) => argv.length > 0 && !isGit(argv));
  if (commandIndex >= 0) {
    const call = calls[commandIndex], output = record(call.output);
    const status = number(output.exit_status);
    const ended = call.state === "finished" || call.finished_at_ms !== undefined;
    const end = output.timed_out === true ? "timed out" : status !== undefined ? "exit " + status : ended ? "no exit status" : "";
    return "command: " + cut(argvs[commandIndex].join(" "), maxCommand) + (end ? ", " + end : "");
  }
  const commitIndex = argvs.findIndex((argv) => gitCommand(argv) === "commit");
  if (commitIndex >= 0) {
    const stdin = text(record(calls[commitIndex].input).stdin);
    const subject = stdin?.split("\n")[0];
    return "commit" + (subject ? ": " + cut(subject, maxCommand) : "");
  }
  const names = [...new Set(argvs.map(gitCommand).filter(Boolean))];
  return "git " + names.join(", ");
}

/** The line of one activity's calls, in the order they were made, and the call it is mostly about. */
function line(calls: Effect[]): { text: string; call: Effect } {
  const names = () => [...new Set(calls.map((call) => call.capability))].join(", ");
  const agent = calls.find((call) => call.capability === "agent.run");
  const turn = calls.find((call) => call.capability === "turn.call");
  const main = agent ?? turn ?? calls.find((call) => call.capability === "process.exec" && !isGit(argvOf(call))) ?? calls[0];
  if (calls.some((call) => call.capture !== "full")) return { text: names(), call: main };
  if (agent) return { text: agentLine(agent), call: agent };
  if (turn) return { text: turnLine(turn), call: turn };
  const processes = calls.filter((call) => call.capability === "process.exec");
  if (processes.length) return { text: processLine(processes), call: main };
  return { text: names(), call: main };
}

function argvOf(call: Effect) {
  const argv = record(call.input).argv;
  return Array.isArray(argv) ? argv.filter((word): word is string => typeof word === "string") : [];
}

/** One step per activity of @p calls, keyed by activity id. */
export function describe(calls: Effect[], link?: TraceLink): Record<string, Step> {
  const byActivity = new Map<string, Effect[]>();
  for (const call of calls) {
    const group = byActivity.get(call.activity_id);
    if (group) group.push(call);
    else byActivity.set(call.activity_id, [call]);
  }
  const steps: Record<string, Step> = {};
  for (const [activity, group] of byActivity) {
    group.sort((a, b) => a.position - b.position || a.started_at_ms - b.started_at_ms);
    const running = group.some((call) => call.finished_at_ms === undefined && call.state !== "finished" && call.state !== "failed");
    const started = Math.min(...group.map((call) => call.started_at_ms));
    const finished = running ? undefined : Math.max(...group.map((call) => call.finished_at_ms ?? call.started_at_ms));
    const described = line(group);
    let body = described.text;
    if (finished !== undefined) body += ", " + duration(finished - started);
    const url = link?.(described.call);
    steps[activity] = {
      text: cut(body, maxLine),
      ...(url ? { trace_url: url } : {}),
      state: running ? "running" : "finished",
      started_at_ms: started,
      ...(finished !== undefined ? { finished_at_ms: finished } : {}),
    };
  }
  return steps;
}
