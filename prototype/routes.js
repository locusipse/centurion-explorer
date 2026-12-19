export const paramsOf = (hash) => new URLSearchParams(hash.replace(/^#/, ""));
export function route(ref, options = {}) {
  return "#" + new URLSearchParams({ ref, ...options });
}
export function resolve(hash, sets, base) {
  const p = paramsOf(hash);
  const ref = p.get("ref") ?? sets[0]?.ref;
  const d = sets.find((d) => d.ref === ref);
  if (!d || d.unavailable)
    return {
      ref,
      error: d
        ? "History unavailable · retrying"
        : ref
          ? "Run unavailable"
          : "No runs found",
    };
  const state = base(d.idx);
  state.ref = ref;
  if (p.has("sel")) {
    const node = d.byId.get(p.get("sel"));
    if (!node) return { ref, error: "Stage unavailable" };
    state.sel = node.idx;
  }
  if (p.has("event")) {
    const event = d.events.find((e) => String(e.seq) === p.get("event"));
    if (!event || (p.has("sel") && event.stage !== state.sel))
      return { ref, error: "Event unavailable" };
    state.event = event.seq;
    state.sel = event.stage;
    state.view = "Timeline";
    state.tab = "Events";
  }
  const view = p.get("view"),
    tab = p.get("tab");
  if (["Summary", "Graph", "Timeline", "Lua"].includes(view)) state.view = view;
  if (["Details", "Input", "Events"].includes(tab)) state.tab = tab;
  return state;
}
