import { esc } from "@locusipse/ui-framework";
import { rowsFor } from "../src/line-diff.ts";
import { comparisonTable } from "./comparison.js";

export function specComparison(doc, current, versions, selection, save, swap) {
  const options = versions
    .filter(
      (v) => v.writer === current.writer && v.revision !== current.revision,
    )
    .sort((a, b) => b.revision - a.revision);
  const initial =
    options.find((v) => v.revision < current.revision) ?? options.at(-1);
  if (!initial && selection.base === undefined) return;
  const bar = document.createElement("div");
  bar.className = "spec-compare";
  doc.before(bar);
  const { base, mode, ...target } = selection;
  function draw(left, layout) {
    doc.hidden = left !== undefined;
    if (!doc.hidden) {
      bar.innerHTML = initial
        ? '<div class="tools"><button class="border" data-compare>Compare revisions</button></div>'
        : "";
      if (initial)
        bar.querySelector("button").onclick = () =>
          change(
            String(initial.revision),
            bar.clientWidth < 542 ? "unified" : "split",
            true,
          );
      return;
    }
    const prior = options.find((v) => String(v.revision) === left);
    const split = layout === "split";
    bar.innerHTML = `<div class="tools">
    <label>Base <select aria-label="Base revision">${prior ? "" : "<option disabled selected>Unavailable</option>"}${options.map((v) => `<option value="${v.revision}" ${v === prior ? "selected" : ""}>Revision ${v.revision}</option>`).join("")}</select></label>
    ${prior ? '<button class="border" data-swap>Swap</button>' : ""}
    <button class="border" aria-pressed="${split}" data-mode="split">Side by side</button>
    <button class="border" aria-pressed="${!split}" data-mode="unified">Unified</button>
    <button class="border" data-close>Close comparison</button></div>`;
    bar.querySelector("select").onchange = (e) =>
      change(e.target.value, layout);
    bar.querySelector("[data-close]").onclick = () => change();
    for (const b of bar.querySelectorAll("[data-mode]"))
      b.onclick = () => change(left, b.dataset.mode);
    if (!prior) {
      bar.insertAdjacentHTML(
        "beforeend",
        "<p>Base revision unavailable for this conductor. Choose another revision or close the comparison.</p>",
      );
      return;
    }
    bar.querySelector("[data-swap]").onclick = () => swap(left, layout);
    const rows = rowsFor(prior.text, current.text, layout);
    const label =
      prior.path === current.path
        ? current.path
        : prior.path + " → " + current.path;
    const summary =
      prior.text === current.text
        ? "No text changes"
        : rows
          ? `+${rows.filter((r) => r.right?.sign).length} added · −${rows.filter((r) => r.left?.sign).length} removed`
          : "";
    bar.insertAdjacentHTML(
      "beforeend",
      `<p>${esc(label)} · Revision ${prior.revision} → ${current.revision}${summary ? " · " + summary : ""}</p>` +
        (split && rows?.length
          ? '<small class="pan-hint">Scroll horizontally to see both revisions.</small>'
          : "") +
        comparisonTable({
          rows,
          mode: layout,
          left: prior.revision,
          right: current.revision,
          file: { label },
          prefix: "r",
        }),
    );
  }
  function change(left, layout, push = false) {
    save(
      left === undefined ? target : { ...target, base: left, mode: layout },
      push,
    );
    draw(left, layout);
  }
  draw(base, mode);
}
