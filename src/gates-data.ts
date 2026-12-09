import { query, EngineError, type Detail, type Run } from "./engine.js";
import { treeRuns } from "./workspace-data.js";
import type { TreeInteraction } from "./pages.js";
import type { Source } from "./hosted.js";

const final = new Set(["completed", "failed", "cancelled", "nondeterministic"]);

/**
 * The pending interactions of the other runs in an opened run's tree, root first. A gate in a child run is as
 * pending as one in the root, so a person looking at either sees it. The daemon has no tree filter, so this
 * shares the workspace view's paging of `run.list`. Finished members hold nothing pending and are not read.
 * A member that cannot be read, or a tree too long to search, leaves its gates out rather than hide the page.
 */
export async function treeInteractions(source: Source, run: Run): Promise<TreeInteraction[]> {
  if (final.has(run.status) && run.root_run_id === run.id) return [];
  const { ids, statuses } = await treeRuns(source, run);
  const reads = await Promise.all(
    ids
      .filter((id) => id !== run.id && !final.has(statuses.get(id) ?? ""))
      .map(async (id): Promise<TreeInteraction[]> => {
        try {
          const { interactions } = await query<Detail>(source.socket, source.scope, "run.get", { run_id: id });
          return interactions.map((item) => ({ run: id, item }));
        } catch (error) {
          if (error instanceof EngineError) return [];
          throw error;
        }
      }),
  );
  return reads.flat();
}
