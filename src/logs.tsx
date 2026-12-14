import { Code } from "./code.js";
import { artifacts } from "./artifact.js";
import { Usage, agentVendor, isModelCall, isVendorCall, vendorName } from "./usage.js";
import {
  receiptDigest,
  sessionCall,
  exitLabel,
  captureReasons as reasons,
} from "./recording.js";
import { layout } from "./pages.js";
import type { Terminal } from "./terminal.js";

export interface Effect {
  id: number;
  activity_id: string;
  attempt_id: string;
  position: number;
  capability: string;
  capability_version: number;
  implementation: string;
  rule: string;
  state: string;
  capture: string;
  started_at_ms: number;
  finished_at_ms?: number;
  reuses?: number;
  input?: unknown;
  input_digest: string;
  output?: unknown;
  failure?: unknown;
}
function grouped(calls: Effect[], key: "activity_id" | "attempt_id") {
  const groups = new Map<string, Effect[]>();
  for (const call of calls) {
    const group = groups.get(call[key]);
    if (group) group.push(call);
    else groups.set(call[key], [call]);
  }
  return groups;
}
interface RecordedCommand {
  command: string;
  exit_code: number | null;
  status: string;
}
// The commands an agent call recorded (ADR-0107 section 6): each one's text, status and exit code.
function recordedCommands(call: Effect) {
  const output = call.output as Record<string, unknown> | null | undefined;
  if (call.capability !== "agent.run" || !output || typeof output !== "object")
    return;
  const list = output.commands;
  if (!Array.isArray(list)) return;
  return {
    truncated: output.commands_truncated === true,
    commands: list.filter(
      (item): item is RecordedCommand =>
        item !== null &&
        typeof item === "object" &&
        typeof item.command === "string" &&
        typeof item.status === "string",
    ),
  };
}
function Commands({ call }: { call: Effect }) {
  const recorded = recordedCommands(call);
  if (!recorded) return null;
  return (
    <section className="commands">
      <h4>Commands</h4>
      {recorded.commands.length ? (
        <ul>
          {recorded.commands.map((item, i) => (
            <li key={i}>
              <code>{item.command}</code>
              <span
                className="status"
                data-state={
                  item.status === "ran" && item.exit_code === 0
                    ? "completed"
                    : "failed"
                }
              >
                {item.status}
                {typeof item.exit_code === "number" &&
                  " · exit " + item.exit_code}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>No commands recorded.</p>
      )}
      {recorded.truncated && (
        <p>More commands ran than were recorded.</p>
      )}
    </section>
  );
}
interface RecordedTool {
  tool: string;
  target?: string;
  status: string;
}
// The tool uses an agent call recorded other than Bash (Centurion ADR-0120 section 2): each one's tool, target and status.
function Tools({ call }: { call: Effect }) {
  const output = call.output as Record<string, unknown> | null | undefined;
  if (call.capability !== "agent.run" || !output || typeof output !== "object" || !Array.isArray(output.tools)) return null;
  const tools = output.tools.filter(
    (item): item is RecordedTool =>
      item !== null && typeof item === "object" && typeof item.tool === "string" && typeof item.status === "string",
  );
  return (
    <section className="commands tools">
      <h4>Tool uses</h4>
      {tools.length ? (
        <ul>
          {tools.map((item, i) => (
            <li key={i}>
              <code>{item.tool}{typeof item.target === "string" ? " " + item.target : ""}</code>
              <span className="status" data-state={item.status === "ran" ? "completed" : "failed"}>
                {item.status}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>No tool uses recorded.</p>
      )}
      {output.tools_truncated === true && <p>More tools were used than were recorded.</p>}
    </section>
  );
}
/** True for a model turn whose call has not ended: its progress is shown under it while it runs (Centurion ADR-0123). */
export function isRunningTurn(call: Effect) {
  return isModelCall(call) && call.finished_at_ms === undefined;
}
// A running turn's text, tool uses and usage, which /turn-live.js fills from `<run>/turns` once a second (change P-146).
function LiveTurn({ run, call }: { run: string; call: Effect }) {
  if (!isRunningTurn(call)) return null;
  return (
    <section className="live-turn" data-run={run} data-activity={call.activity_id} data-attempt={call.attempt_id}>
      <h4>While it runs</h4>
      <p className="live-turn-state" role="status">
        Reading…
      </p>
      <pre className="live-turn-text" hidden />
      <ul className="live-turn-tools" hidden />
      <p className="live-turn-usage" hidden />
    </section>
  );
}
function Call({ run, call, trace }: { run: string; call: Effect; trace?: (call: Effect) => string | undefined }) {
  const start = new Date(call.started_at_ms).toISOString();
  const traceHref = trace?.(call);
  return (
    <details className="effect" id={"call-" + call.id} open={isRunningTurn(call)}>
      <summary>
        <span className="mono">#{call.position}</span>{" "}
        <strong>{call.capability}</strong>{" "}
        <span className="status" data-state={call.state}>
          {call.state}
        </span>
        <small>
          {call.finished_at_ms === undefined
            ? "In progress"
            : call.finished_at_ms - call.started_at_ms + " ms"}
        </small>
        {traceHref && <> <a className="trace-link" href={traceHref} target="_blank" rel="noopener noreferrer">trace ↗</a></>}
      </summary>
      <dl>
        <dt>Started</dt>
        <dd>{start}</dd>
        {call.finished_at_ms !== undefined && (
          <>
            <dt>Finished</dt>
            <dd>{new Date(call.finished_at_ms).toISOString()}</dd>
          </>
        )}
        <dt>Capture</dt>
        <dd>{reasons[call.capture] ?? call.capture}</dd>
        <dt>Implementation</dt>
        <dd>
          {call.implementation} · version {call.capability_version}
        </dd>
        {isVendorCall(call) && (
          <>
            <dt>Vendor</dt>
            <dd>{vendorName(agentVendor(call))}</dd>
            <dt>Kind</dt>
            <dd>{isModelCall(call) ? "model" : "agent"}</dd>
          </>
        )}
        <dt>Rule</dt>
        <dd>{call.rule}</dd>
        <dt>Input digest</dt>
        <dd>{call.input_digest}</dd>
        {call.reuses !== undefined && (
          <>
            <dt>Reuses call</dt>
            <dd>
              <a href={"#call-" + call.reuses}>#{call.reuses}</a>
            </dd>
          </>
        )}
      </dl>
      <LiveTurn run={run} call={call} />
      <Usage calls={[call]} />
      <Commands call={call} />
      <Tools call={call} />
      {(["input", "output", "failure"] as const)
        .filter((key) => Object.hasOwn(call, key))
        .map((key) => (
          <section key={key}>
            <h4>{key}</h4>
            <Code source={JSON.stringify(call[key], null, 2) ?? ""} language="json" />
          </section>
        ))}
    </details>
  );
}
export function recordingPage(
  run: string,
  call: Effect,
  attempt: number,
  playback: { cast: string } | { reason: string },
) {
  const back =
    "/runs/" +
    encodeURIComponent(run) +
    "/logs?activity=" +
    encodeURIComponent(call.activity_id) +
    "#call-" +
    call.id;
  return layout(
    "Terminal recording",
    <>
      <a href={back}>← Activity logs</a>
      <h1>Terminal recording</h1>
      <h2>
        Attempt {attempt} · {call.capability}
        {exitLabel(call) && " · " + exitLabel(call)}
      </h2>
      <p className="mono">
        Activity {call.activity_id} · Call #{call.position}
      </p>
      {"reason" in playback ? (
        <p>{playback.reason}</p>
      ) : (
        <>
          <link rel="stylesheet" href="/player.css" />
          <div id="terminal-player" aria-label="Recorded terminal" />
          <div hidden id="terminal-output">
            {playback.cast}
          </div>
          <script defer src="/player.js"></script>
          <script type="module" src="/playback.js"></script>
        </>
      )}
    </>,
  );
}

export function activityLogs(
  runId: string,
  activity: string,
  calls: Effect[] | null,
  event?: number,
  live: Terminal[] = [],
  outputs = new Set<number>(),
  trace?: (call: Effect) => string | undefined,
) {
  const run = "/runs/" + encodeURIComponent(runId),
    logs = run + "/logs";
  const query = new URLSearchParams();
  if (event) query.set("event", String(event));
  const clearUrl = logs + (query.size ? "?" + query : "");
  if (activity) query.set("activity", activity);
  return layout(
    "Activity logs",
    <>
      {event ? (
        <a href={run + "#event-" + event}>← Back to event #{event}</a>
      ) : (
        <a href={run}>← Run overview</a>
      )}
      <h1>Activity logs</h1>
      <p className="mono">{runId}</p>
      {live.length > 0 && (
        <section>
          <h2>Live terminals</h2>
          <ul>
            {live.map((terminal) => (
              <li key={terminal.session_id}>
                <a href={run + "/terminals/" + terminal.session_id}>
                  Watch attempt {terminal.attempt_id}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {calls === null ? (
        <p>This daemon does not provide recorded capability calls.</p>
      ) : (
        <>
          <div className="tools">
            <form action={logs}>
              {event && <input type="hidden" name="event" value={event} />}
              <label>
                Activity ID
                <input name="activity" defaultValue={activity} />
              </label>
              <button>Filter</button>
              {activity && <a href={clearUrl}>Clear</a>}
            </form>
            <a href={logs + (query.size ? "?" + query : "")}>Refresh logs</a>
          </div>
          <Usage calls={calls} />
          {!calls.length && (
            <p>
              {activity
                ? "No recorded calls for this activity."
                : "No recorded calls for this run."}
            </p>
          )}
          {calls.some(isRunningTurn) && <script type="module" src="/turn-live.js" />}
          {Array.from(grouped(calls, "activity_id"), ([id, items]) => (
            <section key={id}>
              <h2>
                Activity <small>{id}</small>
              </h2>
              {Array.from(
                grouped(items, "attempt_id"),
                ([attempt, records], i) => (
                  <section key={attempt} className="attempt" id={"attempt-" + attempt}>
                    <h3>
                      <a href={logs + (query.size ? "?" + query : "") + "#attempt-" + encodeURIComponent(attempt)}>Attempt {i + 1}</a> <small>{attempt}</small>
                    </h3>
                    {records.map((call) => (
                      <div key={call.id}>
                        {sessionCall(call) && (
                          <p>
                            {receiptDigest(call) ? (
                              <a href={logs + "/recordings/" + call.id}>
                                Play terminal recording · call #{call.position}
                                {exitLabel(call) && " · " + exitLabel(call)}
                              </a>
                            ) : (
                              "Playback unavailable · " +
                              (reasons[call.capture] ??
                                "No retained recording receipt for this call")
                            )}
                          </p>
                        )}
                        {outputs.has(call.id) && <p><a href={logs+"/output/"+call.id}>Follow process output</a></p>}
                        {artifacts(call).map(file => <p key={file.name + file.sha256}>
                          <a href={logs + "/artifacts/" + call.id + "/" + file.sha256 + "/" + file.name}>
                            Download {file.name}</a> · {file.size_bytes} bytes
                        </p>)}
                        <Call run={runId} call={call} trace={trace} />
                      </div>
                    ))}
                  </section>
                ),
              )}
            </section>
          ))}
        </>
      )}
    </>,
  );
}
