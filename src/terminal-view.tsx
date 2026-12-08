import { layout } from "./pages.js";
import type { Terminal } from "./terminal.js";

function runPath(run: string) {
  return "/runs/" + encodeURIComponent(run);
}

export function terminalList(run: string, terminals: Terminal[] | null) {
  const base = runPath(run);
  return layout(
    "Live terminals",
    <>
      <p><a href={base}>← Back to run</a></p>
      <h1>Live terminals</h1>
      {terminals === null ? (
        <p>The live terminal feed is unavailable.</p>
      ) : terminals.length ? (
        <ul>
          {terminals.map((terminal) => (
            <li key={terminal.session_id}>
              <a href={`${base}/terminals/${terminal.session_id}`}>
                Activity {terminal.activity_id} · Attempt {terminal.attempt_id}
              </a>
            </li>
          ))}
        </ul>
      ) : <p>No active terminal for this run.</p>}
    </>,
  );
}

export function endedTerminalPage(
  run: string,
  attempt: string,
  result: { activity: string; outcome: string; reason?: string; replay?: string },
) {
  const base = runPath(run);
  const log = base + "/logs?activity=" + encodeURIComponent(result.activity) + "#attempt-" + encodeURIComponent(attempt);
  return layout(
    "Ended terminal",
    <>
      <p><a href={base}>← Back to run</a></p>
      <h1>Ended terminal</h1>
      <p>Activity {result.activity} · Attempt {attempt}</p>
      <p><a href={log}>Attempt logs →</a></p>
      <p id="terminal-state" role="status">
        This terminal is no longer live. Outcome: {result.outcome}. {result.reason}
      </p>
      {result.replay && <a id="terminal-replay" href={result.replay}>Play terminal recording</a>}
    </>,
  );
}

export function terminalPage(terminal: Terminal) {
  const base = runPath(terminal.run_id);
  const frame = `${base}/terminals/${terminal.session_id}/screen?attempt=${encodeURIComponent(terminal.attempt_id)}`;
  return layout(
    "Live terminal",
    <>
      <p><a href={base + "/terminals"}>← Live terminals</a></p>
      <h1>Live terminal</h1>
      <p>Activity {terminal.activity_id} · Attempt {terminal.attempt_id}</p>
      <p><a href={base + "/logs?activity=" + encodeURIComponent(terminal.activity_id) + "#attempt-" + encodeURIComponent(terminal.attempt_id)}>Attempt logs →</a></p>
      <section id="live-terminal" data-frame={frame}>
        <p id="terminal-state" role="status">Connecting to the terminal…</p>
        <pre id="terminal-screen" aria-label="Read-only terminal screen" hidden />
        <a id="terminal-replay" hidden>Play terminal recording</a>
      </section>
      <script type="module" src="/live-terminal.js" />
    </>,
  );
}
