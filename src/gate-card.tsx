import { annotateCommands, gateCommands, gateDecisions, gateGrant, type Gate, type Pending } from "./gates.js";

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);

/** A steering note and a gate's reason, in bytes, as the action route bounds them. */
const maxNote = 8 * 1024;

/**
 * One open gate. The name and the summary come from Centurion's store and render as text, never markup; the commands carry the
 * interaction id so an answer settles this gate and no other. A gate whose run has not asked the question (or whose question is
 * gone) shows no commands and no form: there is nothing to answer yet.
 *
 * With the action route on, `offers` holds the grants Explorer's actor holds for an operation `centuriond` lists
 * (`offeredGrants` in the action module). A form is shown only for those: the answer form for the gate's grant (`begin` for the
 * spec gate, `gate.answer` for any other) and the steering form for `steer`. Each form opens the review page with GET, which
 * names what will be sent and asks for a confirmation; nothing is sent from the card.
 */
export function GateCard({ gate, interaction, root, offers }: {
  gate: Gate;
  /** The engine's pending question for this gate. */
  interaction?: Pending;
  root: string;
  /** The grants a form is offered for; absent or empty, the card is read only. */
  offers?: ReadonlySet<string>;
}) {
  const run = gate.run_id;
  const actions = runUrl(run) + "/actions";
  const decisions = interaction && offers?.has(gateGrant(gate)) ? gateDecisions(gate) : [];
  const steer = Boolean(interaction && offers?.has("steer"));
  return (
    <div className="gate" data-gate={gate.name} data-interaction={interaction?.id}>
      <h2>Gate {gate.name}</h2>
      <p>
        Run <a href={runUrl(run)}>{run}</a>
        {run !== root && " (child run)"}
      </p>
      <p className="gate-summary">{gate.summary}</p>
      {interaction?.expires_at && <small>Expires {interaction.expires_at}</small>}
      {!interaction && <p className="gate-waiting">Waiting for the run: no question is pending for this gate, so there is nothing to answer.</p>}
      {interaction && decisions.length > 0 && (
        <form method="get" action={actions} className="gate-answer">
          <input type="hidden" name="action" value="gate.answer" />
          <input type="hidden" name="interaction" value={interaction.id} />
          <label>
            Reason (optional)
            <textarea name="reason" maxLength={maxNote} rows={2} />
          </label>
          {decisions.map((decision) => (
            <button key={decision} type="submit" name="decision" value={decision}>
              {decision === "approve" ? "Approve…" : "Reject…"}
            </button>
          ))}
        </form>
      )}
      {interaction && steer && (
        <form method="get" action={actions} className="gate-steer">
          <input type="hidden" name="action" value="steer" />
          <label>
            Steering note to the root run <code>{root}</code>
            <textarea name="note" required maxLength={maxNote} rows={2} />
          </label>
          <button type="submit">Steer…</button>
        </form>
      )}
      {interaction && <>
      <p>
        {decisions.length > 0 || steer
          ? "Each form shows what Explorer will send, and sends it only from the button that names it. Or run one of these where Centurion runs:"
          : "Explorer cannot answer a gate. Run one of these where Centurion runs:"}
      </p>
      <ul className="gate-commands">
        {gateCommands(interaction.id, root, gate).map(({ label, command }) => (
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
