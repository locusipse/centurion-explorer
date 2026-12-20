import { esc } from "@locusipse/ui-framework";

export function revisionList(host, definitions, runs, term, open) {
  const matches = definitions.filter((d) =>
    [d.id, d.kind, d.source, d.revision].join(" ").toLowerCase().includes(term),
  );
  if (!matches.length) return host.replaceChildren();
  const counts = new Map();
  for (const run of runs)
    counts.set(run.revision, (counts.get(run.revision) ?? 0) + 1);
  const expanded = term || host.querySelector("details")?.open;
  host.innerHTML = `<details ${expanded ? "open" : ""}><summary>Saved revisions · ${matches.length}</summary>${matches
    .map((d) => {
      const count = counts.get(d.revision) ?? 0;
      return `<div class="entry"><button class="openrun"><b>${esc(d.id)}</b><small>${esc(d.source)} · ${esc(d.revision.slice(0, 12))}</small></button><span>${count} run${count === 1 ? "" : "s"}</span></div>`;
    })
    .join("")}</details>`;
  host
    .querySelectorAll("button")
    .forEach(
      (button, i) =>
        (button.onclick = () => open(null, null, null, matches[i].revision)),
    );
}

export function revisionDetails(host, d, destination) {
  const settings = [
    ["Revision", d.revision],
    ["Kind", d.kind],
    ["Evidence source", d.source],
  ];
  if (d.kind === "workflow")
    settings.push(
      ["Expected status", d.expected_status],
      ["Result check", d.checks_result ? "Enabled" : "Disabled"],
    );
  if (d.kind === "colours")
    settings.push(["Minimum overlap", d.minimum_overlap_ms + " ms"]);
  host.innerHTML = `<h2>${esc(d.id)}</h2><table aria-label="Saved evaluation revision"><tbody>${settings.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${esc(String(v))}</td></tr>`).join("")}</tbody></table>${destination("evals?edit=" + encodeURIComponent(d.revision), "Open classic editor")}`;
}
