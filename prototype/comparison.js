import { esc } from "@locusipse/ui-framework";
export function comparisonTable({
  rows,
  mode,
  left,
  right,
  file,
  prefix = "v",
}) {
  if (!rows)
    return "<p>This file exceeds the comparison limit. Open either version to read its source.</p>";
  if (!rows.length) return "<p>Empty file.</p>";
  const split = mode === "split";
  const number = (line) => `<td class="lineno">${line?.number ?? ""}</td>`;
  const cell = (line) =>
    !line
      ? "<td></td>"
      : `<td class="${line.sign === "+" ? "added" : line.sign ? "removed" : ""}"><code>${line.sign || " "} ${esc(line.text.replace(/\n$/, ""))}</code>${file.id === "contract" || file.id === "manifest" || line.text.endsWith("\n") ? "" : "<small>No final newline</small>"}</td>`;
  return `<div class="diffbox" tabindex="0"><table aria-label="${esc(file.label)} comparison"><colgroup><col class="num">${split ? "<col>" : ""}<col class="num"><col></colgroup>
 <thead><tr>${split ? `<th colspan="2">Base · ${prefix}${left}</th><th colspan="2">Compare · ${prefix}${right}</th>` : `<th>${prefix}${left}</th><th>${prefix}${right}</th><th>Unified changes</th>`}</tr></thead>
 <tbody>${rows.map((r) => `<tr>${number(r.left)}${split ? cell(r.left) : ""}${number(r.right)}${cell(split ? r.right : (r.right ?? r.left))}</tr>`).join("")}</tbody></table></div>`;
}
