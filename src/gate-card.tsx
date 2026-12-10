import { annotateCommands, gateCommands, type Gate, type Pending } from "./gates.js";

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);

/**
 * One open gate, read only. The name and the summary come from Centurion's store and render as text, never markup; the commands
 * carry the interaction id so an answer settles this gate and no other. A gate whose run has not asked the question (or whose
 * question is gone) shows no commands: there is nothing to answer yet.
 */
export function GateCard({ gate, interaction, root }: {
  gate: Gate;
  /** The engine's pending question for this gate. */
  interaction?: Pending;
  root: string;
}) {
  const run = gate.run_id;
  return (
    <div className="gate" data-gate={gate.name}>
      <h2>Gate {gate.name}</h2>
      <p>
        Run <a href={runUrl(run)}>{run}</a>
        {run !== root && " (child run)"}
      </p>
      <p className="gate-summary">{gate.summary}</p>
      {interaction?.expires_at && <small>Expires {interaction.expires_at}</small>}
      {!interaction && <p className="gate-waiting">Waiting for the run: no question is pending for this gate, so there is nothing to answer.</p>}
      {interaction && <>
      <p>Explorer cannot answer a gate. Run one of these where Centurion runs:</p>
      <ul className="gate-commands">
        {gateCommands(interaction.id, root).map(({ label, command }) => (
          <li key={label}>
            {label}
            <pre><code>{command}</code></pre>
          </li>
        ))}
      </ul>
      </>}
      {interaction && gate.revise && (
        <>
          <p>This gate takes comments on the spec. Draft them with <code>centurion annotate add</code>, then:</p>
          <ul className="annotate-commands">
            {annotateCommands(root).map(({ label, command }) => (
              <li key={label}>
                {label}
                <pre><code>{command}</code></pre>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
