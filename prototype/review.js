import { esc, pill, sec, when, btn } from "@locusipse/ui-framework";
import { failedEvent, terminal } from "./timeline.js";
import { createModel } from "./model.js";

export const reviewStyles = `
.review{max-width:1080px;margin:auto;padding:18px 24px 40px;overflow-wrap:anywhere}
.review h2{font-size:15px;margin:22px 0 10px}
.review small,.review p{color:var(--dim);font-size:12px;display:block;line-height:1.65}
.review .strip,.review .pair{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(145px,1fr))}
.review .pair{grid-template-columns:repeat(2,minmax(0,1fr));margin:16px 0}
.review .tile{padding:14px;border:1px solid var(--line);border-radius:10px;background:white;text-align:left;display:block;white-space:normal;height:auto;min-width:0}
.review button:hover{background:var(--pale);color:var(--accent)}
.review .tile strong{display:block;font-size:24px;margin-top:6px}
.review .entry{display:flex;flex-wrap:wrap;align-items:center;border-bottom:1px solid var(--line);padding:9px 0;gap:8px}
.review .openrun,.review .stageLink{white-space:normal;text-align:left;height:auto;display:block;padding:6px;min-width:0}
.review .openrun{flex:1 1 180px}
.review .stageLink{width:100%}
.review select{max-width:100%;font:inherit;padding:8px;border:1px solid var(--line);border-radius:7px;background:white}
.review table{border-collapse:collapse;width:100%;table-layout:fixed;text-align:left;font-size:13px}
.review th,.review td{padding:9px 5px;border-bottom:1px solid var(--line)}
.review tr.changed{background:var(--pale)}
.review .tile b{display:block;margin:8px 0}
`;
const newest = (a, b) => b.start - a.start;
export function success(run, runs) {
  return runs
    .filter(
      (x) =>
        !x.unavailable &&
        x.ref !== run.ref &&
        x.status === "Completed" &&
        x.name === run.name &&
        x.bundle === run.bundle &&
        run.version != null &&
        x.version === run.version,
    )
    .sort(newest)[0];
}
const describe = (d) =>
  esc(d.name) + (d.version != null ? " · v" + esc(String(d.version)) : "");
const meta = (d) =>
  esc(d.ref.slice(-8)) +
  " · " +
  (d.unavailable
    ? "History unavailable"
    : when(d.start) + " UTC · " + sec(d.elapsed));
export function failure(d) {
  return (
    d.events.findLast(
      (e) =>
        failedEvent(e) && e.stage >= 0 && d.nodes[e.stage]?.kind !== "workflow",
    ) || d.events.findLast(failedEvent)
  );
}
export function overview(sets, filter, page, destination, index) {
  const runs = sets.filter((x) => !x.pinned).sort(newest);
  const all = index ?? runs;
  const counts = new Map();
  for (const x of all) counts.set(x.status, (counts.get(x.status) || 0) + 1);
  const attention = runs.filter(
    (x) => !["Completed", "Cancelled"].includes(x.status),
  );
  function entry(d) {
    const fault = !d.unavailable && failure(d);
    return `<div class=entry><button class=openrun data-act="data:${d.idx}"><b>${describe(d)}</b><small>${meta(d)}${d.parent ? " · Child" : ""}</small></button>${pill(d.status)}${fault ? btn("fault:" + d.idx, "Inspect #" + fault.seq, "", "border") : ""}${d.status === "Failed" && !d.unavailable ? btn("compareRun:" + d.idx, "Compare", "", "border") : ""}</div>`;
  }
  return `<section class=review><div class=strip><div class=tile>All runs<strong>${all.length}</strong></div>${Array.from(counts, ([status, count]) => `<button class=tile data-act="filterby:${esc(status)}">${pill(status)}<strong>${count}</strong></button>`).join("")}</div>
<p>Includes ${all.filter((d) => d.parent).length} child runs · ${destination("runs", "Run history")}</p>
<h2>Failures and active runs</h2><p>Page ${page} · ${esc(filter)}</p>${attention.map(entry).join("") || "<p>None on this page.</p>"}
<h2>Recent runs on this page</h2>${runs.slice(0, 10).map(entry).join("") || "<p>No runs found.</p>"}</section>`;
}
// IDs are local to an execution. Match repeated stage names in occurrence order.
export function align(left, right) {
  const rows = new Map();
  for (const [side, nodes] of [
    ["left", left],
    ["right", right],
  ]) {
    const counts = new Map();
    for (const node of nodes) {
      const k = JSON.stringify([node.kind, node.name]);
      const occurrence = (counts.get(k) || 0) + 1;
      counts.set(k, occurrence);
      const id = k + ":" + occurrence;
      if (!rows.has(id)) rows.set(id, { name: node.name, occurrence });
      rows.get(id)[side] = node;
    }
  }
  return [...rows.values()];
}
export async function comparison(
  el,
  run,
  sets,
  baseline,
  load,
  open,
  destination,
  index,
) {
  el.innerHTML = "<section class=review>Loading comparison…</section>";
  const runs = (index ?? sets)
    .filter((x) => !x.unavailable && x.ref !== run.ref)
    .sort(newest);
  const suggested = success(run, runs);
  const target = baseline || suggested?.ref;
  let other =
    target &&
    sets.find((x) => x.ref === target && x.ref !== run.ref && !x.unavailable);
  if (target && !other && target !== run.ref) {
    try {
      const result = await load(null, target);
      if (!el.isConnected) return;
      const model = createModel();
      model.ingest(result.data);
      other = model.sets.find((x) => x.ref === target && !x.unavailable);
      if (other && !runs.some((x) => x.ref === target)) runs.push(other);
    } catch {
      other = undefined;
    }
  }
  const card = (d, title) =>
    `<div class=tile>${title}<b>${describe(d)}</b>${pill(d.status)}<p>${meta(d)}<br>${d.events.length} events</p><button class=border data-side="${d === run ? "left" : "right"}">Open graph</button></div>`;
  const cell = (node, side) =>
    node
      ? `<button class=stageLink data-side="${side}" data-index="${node.idx}">${pill(node.status || "Unknown")} <small>${node.time == null ? "" : sec(node.time)}</small></button>`
      : "—";
  const rows = other ? align(run.nodes, other.nodes) : [];
  const full =
    other && terminal(run.status) && terminal(other.status)
      ? destination(
          "compare?" + new URLSearchParams({ left: run.ref, right: other.ref }),
          "Full comparison",
        )
      : "";
  el.innerHTML = `<section class=review><label>Baseline <select aria-label="Baseline"><option value="">Choose a run</option>${runs.map((x, i) => `<option value="${i}" ${other?.ref === x.ref ? "selected" : ""}>${describe(x)} · ${esc(x.status)} · ${meta(x)}</option>`).join("")}</select></label>
<p>${target && !other ? "Baseline unavailable. Select another run." : !suggested ? "No matching success." : "Latest success for this workflow and version · " + btn("suggested", suggested.ref.slice(-8), "", "textlink")}</p>
<div class=pair>${card(run, "Selected run")}${other ? card(other, "Baseline") : ""}</div>
${other ? `<h2>Stage comparison</h2>${full}<p>Highlighted rows have different outcomes or a missing stage. Select a stage to open its graph.</p><table><thead><tr><th>Stage</th><th>Selected</th><th>Baseline</th></tr></thead><tbody>${rows.map(({ name, occurrence, left, right }) => `<tr class="${!left || !right || left.status !== right.status ? "changed" : ""}"><th>${esc(name)}${occurrence > 1 ? " #" + occurrence : ""}</th><td>${cell(left, "left")}</td><td>${cell(right, "right")}</td></tr>`).join("")}</tbody></table>` : ""}</section>`;
  const choose = (x) => open(run.ref, { view: "Compare", baseline: x.ref });
  el.querySelector("select").onchange = (e) => {
    if (e.target.value) choose(runs[e.target.value]);
    else
      e.target.selectedIndex = other
        ? runs.findIndex((x) => x.ref === other.ref) + 1
        : 0;
  };
  const latest = el.querySelector("[data-act=suggested]");
  if (latest) latest.onclick = () => choose(suggested);
  for (const b of el.querySelectorAll("[data-side]"))
    b.onclick = () => {
      const d = b.dataset.side === "left" ? run : other;
      const node = d.nodes[b.dataset.index];
      open(d.ref, { view: "Graph", ...(node ? { sel: node.id } : {}) });
    };
}
