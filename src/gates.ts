/** A pending interaction as `run.get` reports it, with the run that holds it. */
export interface Pending {
  id: string;
  type: string;
  prompt: string;
  expires_at: string | null;
}

/**
 * A gate as Centurion's store records it (`centurion gate list <root> --json --recorded`, contract `centurion.gates.v1`).
 * The store is the record: the name, the summary and the answers come from it, never from the engine's interaction.
 */
export interface Gate {
  /** The run that opened the gate. */
  run_id: string;
  /** The workflow's key for the gate, such as `phase-0.gate-1`. */
  key: string;
  name: string;
  /** It may quote agent output: untrusted. */
  summary: string;
  answers: string[];
  /** A question gate asks for information, and its answers after the first are the choices. Absent from older Centurions. */
  kind?: "approval" | "question";
  /** The gate takes a `revise` answer, which `centurion annotate send` gives. */
  revise: boolean;
}

/** An open gate, and the engine's question that waits on it. With no question the gate waits for the run to ask it. */
export interface GateView {
  gate: Gate;
  /** The pending question of the gate's run, matched by run id and exact reference. */
  interaction?: Pending;
}

/** What the page shows of a tree's gates: the joined gates, or why there are none to show. */
export type GatesView =
  | { state: "ok"; views: GateView[]; unreadable?: string }
  | { state: "unconfigured" }
  | { state: "error"; message: string };

/** The action grant that answers a gate: `begin` for the spec gate, `gate.answer` for every other. */
export const gateGrant = (gate: Pick<Gate, "name">) => (gate.name === "spec" ? "begin" : "gate.answer");

/** The decisions a gate card offers a form for: those of approve and reject the gate's recorded answers include. */
export const gateDecisions = (gate: Pick<Gate, "answers">) => ["approve", "reject"].filter((decision) => gate.answers.includes(decision));

/** The fixed prompt of the engine's question for a gate: the reference, not the gate's text. */
export const gateReference = (key: string) => "centurion gate " + key;

/** A pending interaction and the run that holds it. */
export interface Held {
  run: string;
  item: Pending;
}

/**
 * Joins the open gates the store holds with the engine's pending questions. The only join is an exact one: the question's run is
 * the gate's run and its prompt is `centurion gate <key>`. Nothing is read out of a prompt. A gate with no such question is not
 * pending in the engine (yet, or any more); it is listed when `live` says its run still runs, as waiting for the run.
 */
export function joinGates(gates: Gate[], held: Held[], live: (run: string) => boolean = () => true): GateView[] {
  const views: GateView[] = [];
  for (const gate of gates) {
    const found = held.find(
      ({ run, item }) => run === gate.run_id && item.type === "question" && item.prompt === gateReference(gate.key),
    );
    if (found) views.push({ gate, interaction: found.item });
    else if (live(gate.run_id)) views.push({ gate });
  }
  return views;
}

/** POSIX single-quote a word so a shell reads it back as one literal argument. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(word) && !word.startsWith("-")) return word;
  return "'" + word.replaceAll("'", "'\\''") + "'";
}

/** The choices of a question gate: its recorded answers after the first, which marks the kind. None asks for text. */
export const gateChoices = (gate: Pick<Gate, "answers">) => gate.answers.slice(1);

/**
 * The commands that answer a gate from a terminal. Explorer never runs them; with the action route on it offers forms beside them.
 * `...` stands for text the person writes.
 */
export function gateCommands(interaction: string, root: string, gate?: Pick<Gate, "kind" | "answers">): { label: string; command: string }[] {
  const answer = "centurion gate answer " + shellQuote(interaction) + " ";
  const choices = gate?.kind === "question" ? gateChoices(gate) : [];
  return [
    ...(gate?.kind !== "question"
      ? [
          { label: "Approve", command: "centurion gate approve " + shellQuote(interaction) },
          { label: "Reject with a reason", command: "centurion gate reject " + shellQuote(interaction) + " --reason '...'" },
        ]
      : choices.length
        ? choices.map((choice) => ({ label: "Answer " + choice, command: answer + shellQuote(choice) }))
        : [{ label: "Answer with text", command: answer + "'...'" }]),
    { label: "Send a steering note to the run", command: "centurion steer " + shellQuote(root) + " '...'" },
  ];
}

/**
 * The commands that show a run's recorded spec and send a batch of comments from a terminal.
 * Explorer never runs them. Comments are drafted on the person's machine with `centurion annotate add`.
 */
export function annotateCommands(root: string): { label: string; command: string }[] {
  return [
    { label: "Show the recorded spec", command: "centurion annotate show " + shellQuote(root) },
    { label: "Send the drafted comments", command: "centurion annotate send " + shellQuote(root) },
  ];
}
