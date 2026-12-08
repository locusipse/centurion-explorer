import { Code } from "./code.js";
import { Usage } from "./usage.js";
import { layout } from "./pages.js";
import type { Run } from "./engine.js";
import type { Effect } from "./logs.js";

export function comparison(runs: Run[], effects: (Effect[] | null)[]) {
  return layout(
    "Compare runs",
    <>
      <a href="/runs">← Runs</a>
      <h1>Compare runs</h1>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Measure</th>
              {runs.map((run, i) => (
                <th key={i}>
                  <a href={"/runs/" + encodeURIComponent(run.id)}>
                    {run.definition_id}
                    <small>{run.id}</small>
                  </a>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th>Outcome</th>
              {runs.map((r, i) => (
                <td key={i}>{r.status}</td>
              ))}
            </tr>
            <tr>
              <th>Elapsed</th>
              {runs.map((r, i) => (
                <td key={i}>
                  {Date.parse(r.updated_at) - Date.parse(r.created_at)} ms
                </td>
              ))}
            </tr>
            <tr>
              <th>Result or error</th>
              {runs.map((r, i) => (
                <td key={i}>
                  <Code source={JSON.stringify(r.error ?? r.result, null, 2) ?? ""} language="json" />
                </td>
              ))}
            </tr>
            {effects.some((calls) =>
              calls?.some((call) => call.capability === "session.run"),
            ) && (
              <tr>
                <th>Model usage and cost</th>
                {effects.map((calls, i) => (
                  <td key={i}>
                    {calls?.some(
                      (call) =>
                        ["docker-codex-exec", "docker-claude-print"].includes(
                          call.implementation,
                        ) && call.reuses == null,
                    ) ? (
                      <Usage calls={calls} />
                    ) : (
                      "Unavailable"
                    )}
                  </td>
                ))}
              </tr>
            )}
            <tr>
              <th>Recorded calls</th>
              {runs.map((r, i) => (
                <td key={i}>
                  {effects[i] === null ? (
                    "Unavailable"
                  ) : effects[i]?.length ? (
                    <ul>
                      {effects[i]?.map((call) => (
                        <li key={call.id}>
                          <a
                            href={
                              "/runs/" +
                              encodeURIComponent(r.id) +
                              "/logs?activity=" +
                              encodeURIComponent(call.activity_id) +
                              "#call-" +
                              call.id
                            }
                          >
                            {call.capability}
                          </a>{" "}
                          · {call.state}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    "No recorded calls"
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </>,
  );
}
