/** A pending interaction as `run.get` reports it, with the run that holds it. */
export interface Pending {
  id: string;
  type: string;
  prompt: string;
  expires_at: string | null;
}

/** A pending gate: a `question` whose prompt is `[gate <name>] <summary>` (Centurion ADR-0089 section 1). */
export interface Gate {
  name: string;
  /** Text after the prefix. It may quote agent output: untrusted. */
  summary: string;
}

// The exact prefix and nothing looser: a near miss is an ordinary question.
const prefix = /^\[gate ([a-z0-9._-]{1,64})\] /;

/** Reads a gate from a pending interaction. Only a `question` with the exact prefix is one. */
export function parseGate(item: Pick<Pending, "type" | "prompt">): Gate | undefined {
  if (item.type !== "question" || typeof item.prompt !== "string") return;
  const match = prefix.exec(item.prompt);
  return match ? { name: match[1], summary: item.prompt.slice(match[0].length) } : undefined;
}

/** POSIX single-quote a word so a shell reads it back as one literal argument. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(word) && !word.startsWith("-")) return word;
  return "'" + word.replaceAll("'", "'\\''") + "'";
}

/**
 * The commands that answer a gate from a terminal. Explorer never runs them: it has no write path for gates.
 * `...` stands for text the person writes.
 */
export function gateCommands(interaction: string, root: string): { label: string; command: string }[] {
  return [
    { label: "Approve", command: "centurion gate approve " + shellQuote(interaction) },
    { label: "Reject with a reason", command: "centurion gate reject " + shellQuote(interaction) + " --reason '...'" },
    { label: "Send a steering note to the run", command: "centurion steer " + shellQuote(root) + " '...'" },
  ];
}
