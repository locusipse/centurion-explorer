export const paramsOf = (hash) => new URLSearchParams(hash.replace(/^#/, ""));
export function route(ref, options = {}) {
  return "#" + new URLSearchParams({ ref, ...options });
}
export function resolve(hash, sets, base) {
  const p = paramsOf(hash);
  if (p.get("view") === "Evaluations")
    return {
      view: "Evaluations",
      job: p.get("job"),
      definition: p.get("definition"),
      against: p.get("against"),
      changesOnly: p.get("changes") === "1",
      checkStage: p.get("checkStage"),
      checkName: p.get("check"),
      baselineRun: p.get("baselineRun"),
      currentRun: p.get("currentRun"),
      evaluation: p.get("evaluation"),
      baseline: p.get("baseline"),
      query: p.get("q") || "",
    };
  if (p.get("view") === "Workflows")
    return {
      view: "Workflows",
      query: p.get("q") || "",
      name: p.get("name"),
      version: p.get("version"),
      file: p.get("file"),
      left: p.get("left"),
      mode: p.get("mode"),
    };
  if (p.get("view") === "Overview") return { view: "Overview" };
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
  if (p.get("view") === "Compare")
    return { ...state, view: "Compare", baseline: p.get("baseline") };
  if (p.has("sel")) {
    const node = d.byId.get(p.get("sel"));
    if (!node) return { ref, error: "Stage unavailable" };
    state.sel = node.idx;
  }
  if (p.has("event")) {
    const event = d.events.find((e) => String(e.seq) === p.get("event"));
    if (
      !event ||
      (p.has("sel") && event.stage >= 0 && event.stage !== state.sel)
    )
      return { ref, error: "Event unavailable" };
    state.event = event.seq;
    if (event.attempt) state.attempt = event.attempt;
    state.sel = event.stage;
    state.view = "Timeline";
    state.tab = "Events";
  }
  if (
    p.get("view") === "Workspace" &&
    ["Files", "Changes", "Specs"].includes(p.get("section"))
  ) {
    const section = p.get("section");
    state.workspace = { section };
    if (section === "Specs" && (p.has("conductor") || p.has("revision"))) {
      state.workspace.conductor = p.get("conductor") || "";
      state.workspace.revision = p.get("revision") || "";
      if (p.has("base")) {
        state.workspace.base = p.get("base");
        state.workspace.mode =
          p.get("mode") === "unified" ? "unified" : "split";
      }
    }
  }
  if (p.get("view") === "Evidence") state.evidenceActivity = p.get("activity");
  const view = p.get("view"),
    tab = p.get("tab");
  if (
    [
      "Summary",
      "Graph",
      "Timeline",
      "Lua",
      "Workspace",
      "Evidence",
      "Decisions",
    ].includes(view)
  )
    state.view = view;
  if (
    [
      "Details",
      "Attempts",
      "Input",
      "Output",
      "Documents",
      "Failure",
      "Events",
    ].includes(tab)
  )
    state.tab = tab;
  if (
    state.event &&
    state.tab === "Events" &&
    ["Payload", "Event"].includes(p.get("format"))
  )
    state.format = p.get("format");
  if (d.nodes[state.sel]?.activity || tab === "Documents") {
    if (tab === "Documents") state.documentId = p.get("doc");
    if (p.has("attempt")) state.attempt = p.get("attempt");
    if (p.has("call")) state.call = p.get("call");
    if (
      ["Markdown", "Text", "Preview", "JSON", "Lua"].includes(p.get("format"))
    )
      state.format = p.get("format");
  }
  return state;
}
