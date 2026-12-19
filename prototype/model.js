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

      g.start = g.events[0].at;
      g.elapsed = g.events.at(-1).at - g.start;
      for (const e of g.events) {
        const stage = g.nodes.find((n) => e.seq >= n.first && e.seq <= n.last);
        e.stage =
          stage?.idx ?? g.nodes.findLast((n) => n.first < e.seq)?.idx ?? 0;
      }
    }
  }
  const base = (i) => {
    const g = sets[i],
      n = g.byId.get(g.initial);
    return {
      i,
      sel: n.idx,
      focus: n.idx,
      view: "Graph",
      tab: "Details",
      feature: g.features?.[0]?.idx ?? 0,
    };
  };
  function project(g, s) {
    const all = g.nodes.map((n) => ({ ...n, x: n.x * 1.45, y: n.y * 1.18 }));
    return { nodes: all, edges: g.edges };
  }
  return { sets, ingest, project, base };
}
