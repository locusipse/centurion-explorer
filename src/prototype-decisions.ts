import { query, type Detail } from "./engine.js";
import { readGates, treeRuns, unreadableNotice } from "./gates-data.js";
import { gateCommands, gateDecisions, gateGrant, joinGates } from "./gates.js";
import type { Source } from "./hosted.js";

export async function decisions(
  source: Source,
  runId: string,
  offers: (wanted: boolean) => Promise<ReadonlySet<string>> = async () =>
    new Set<string>(),
) {
  const { run, interactions } = await query<Detail>(
    source.socket,
    source.scope,
    "run.get",
    { run_id: runId },
  );
  // Only the scoped lookup can supply the root for the store read.
  const read = await readGates(
    source.centurion,
    run.root_run_id,
    undefined,
    run,
  );
  const gates = read.state === "ok" ? read.value.gates : [];
  const own = gates.filter((g) => g.run_id === run.id);
  const open = joinGates(
    own.filter((g) => g.status === "open"),
    interactions.map((item) => ({ run: run.id, item })),
  );
  const grants = await offers(open.some((v) => !!v.interaction));
  const matched = new Set(open.map((v) => v.interaction?.id));
  const question = ({
    id,
    type,
    prompt,
    expires_at,
  }: Detail["interactions"][number]) => ({ id, type, prompt, expires_at });
  // The root store can include siblings outside the viewer's run list.
  // Only link to visible owners. Fetch their prompts when opened.
  let incomplete = false;
  const related = [];
  if (gates.length > own.length) {
    try {
      const tree = await treeRuns(source, run);
      incomplete = tree.incomplete;
      for (const gate of gates) {
        if (gate.run_id !== run.id && tree.statuses.has(gate.run_id))
          related.push({
            run: gate.run_id,
            name: gate.name,
            status: gate.status,
          });
      }
    } catch {
      incomplete = true;
    }
  }
  return {
    run: run.id,
    root: run.root_run_id,
    store: read.state,
    ...(read.state === "ok" ? unreadableNotice(read.value, run.root_run_id) : {}),
    incomplete,
    related,
    pending: interactions.filter((item) => !matched.has(item.id)).map(question),
    open: open.map(({ gate, interaction }) => ({
      gate,
      interaction: interaction && question(interaction),
      commands: interaction && gateCommands(interaction.id, run.root_run_id, gate),
      decisions:
        interaction && grants.has(gateGrant(gate)) ? gateDecisions(gate) : [],
      steer: !!interaction && grants.has("steer"),
    })),
    settled: own
      .filter((g) => g.status === "settled")
      .sort(
        (a, b) => b.settlement!.settled_at_ms - a.settlement!.settled_at_ms,
      ),
  };
}
