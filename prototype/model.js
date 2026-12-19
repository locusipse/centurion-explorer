import { branchRows } from "@locusipse/ui-framework";
export function createModel() {
  const sets = [];
  function ingest(data) {
    sets.splice(0, sets.length, ...data);
    for (const [i, g] of sets.entries()) {
      g.idx = i;
      g.ref ??= g.source;
      g.name = g.title.split(" · ")[0];
      g.byId = new Map();
      g.nodes.forEach((n, idx) => {
        if (!/^[a-zA-Z0-9_-]+$/.test(n.kind)) n.kind = "other";
        if (n.status && !/^[a-zA-Z _-]+$/.test(n.status)) n.status = "Unknown";
        if (n.kind === "children") {
          n.kindLabel = "Fan-out";
          if (n.group) n.annotation = n.group.count + " runs · ";
        }
        n.idx = idx;
        g.byId.set(n.id, n);
      });

      if (g.unavailable) continue;
      g.start = g.events[0].at;
      g.elapsed = g.events.at(-1).at - g.start;
      for (const e of g.events) {
        const stage =
          g.byId.get(e.stageId) ??
          g.nodes.find((n) => e.seq >= n.first && e.seq <= n.last);
        e.stage =
          stage?.idx ?? g.nodes.findLast((n) => n.first < e.seq)?.idx ?? 0;
      }
    }
    for (const d of sets) {
      d.children = sets
        .filter((c) => c.parent === d.ref)
        .sort((a, b) =>
          String(a.itemKey ?? a.ref).localeCompare(
            String(b.itemKey ?? b.ref),
            "en",
            { numeric: true },
          ),
        );
      for (const node of d.nodes)
        if (node.kind === "children")
          node.children = d.children.filter((c) => c.parentKey === node.name);
    }
  }
  const base = (i) => {
    const g = sets[i],
      n = g.byId.get(g.initial);
    return {
      i,
      sel: n?.idx,

      view: "Graph",
      tab: "Details",
    };
  };
  function project(g) {
    const all = g.nodes.map((n) => ({ ...n, x: n.x * 1.45, y: n.y * 1.18 }));
    const branches = new Map();
    let idx = all.length;
    for (const stage of all) {
      if (!stage.children?.length) continue;
      branches.set(
        stage.id,
        stage.children.map((child) => ({
          id: JSON.stringify(["run", child.ref]),
          idx: idx++,
          childRef: child.ref,
          owner: stage.idx,
          name: child.name + " · " + child.ref,
          label: String(child.itemKey ?? child.ref.slice(-8)),
          kind: "child",
          kindLabel: "Child run",
          width: 132,
          status: child.status,
          time: child.elapsed,
        })),
      );
    }
    return branches.size
      ? branchRows(all, g.edges, branches)
      : { nodes: all, edges: g.edges };
  }
  return { sets, ingest, project, base };
}
