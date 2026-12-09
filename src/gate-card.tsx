import { gateCommands, type Gate } from "./gates.js";

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);

/**
 * One pending gate, read only. The summary and every id render as text, never markup; the commands carry
 * the interaction id so an answer settles this gate and no other.
 */
export function GateCard({ gate, id, run, root, expires }: {
  gate: Gate;
  /** The interaction id. */
  id: string;
  /** The run that holds the gate. */
  run: string;
  root: string;
  expires?: string | null;
}) {
  return (
    <div className="gate" data-gate={gate.name}>
      <h2>Gate {gate.name}</h2>
      <p>
        Run <a href={runUrl(run)}>{run}</a>
        {run !== root && " (child run)"}
      </p>
      <p className="gate-summary">{gate.summary}</p>
      {expires && <small>Expires {expires}</small>}
      <p>Explorer cannot answer a gate. Run one of these where Centurion runs:</p>
      <ul className="gate-commands">
        {gateCommands(id, root).map(({ label, command }) => (
          <li key={label}>
            {label}
            <pre><code>{command}</code></pre>
          </li>
        ))}
      </ul>
    </div>
  );
}
