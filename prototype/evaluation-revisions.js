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

export async function expectedResult(selected, api, signal) {
  const response = await fetch(
    api + "prototype/evaluations?edit=" + encodeURIComponent(selected.revision),
    {
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    },
  );
  if (!response.ok) throw Error();
  const data = await response.json();
  if (
    data.revision !== selected.revision ||
    !Object.hasOwn(data, "expected_result")
  )
    throw Error();
  // Object order has no meaning for result checks. Array order does.
  return JSON.stringify(
    data.expected_result,
    (_, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    2,
  );
}

export async function revisionCompare(
  host,
  definitions,
  current,
  against,
  show,
  api,
  signal,
) {
  const base = definitions.find((d) => d.revision === against);
  host.innerHTML =
    '<h2>Compare revisions</h2><div class="controls"><button class="border" data-current>View current revision</button></div>';
  host.querySelector("[data-current]").onclick = () => show(current.revision);
  if (!base || base.revision === current.revision) {
    host.insertAdjacentHTML(
      "beforeend",
      '<p role="alert">The baseline is missing or identical. Open the current revision to choose another comparison.</p>',
    );
    return;
  }
  const labels = definitions.map((d) => d.id + " · " + d.revision.slice(0, 12));
  const unique = new Set(labels).size === labels.length;
  const choices = (selected, other) =>
    definitions
      .filter((d) => d.revision !== other.revision)
      .map(
        (d) =>
          `<option value="${esc(d.revision)}" ${d === selected ? "selected" : ""}>${esc(d.id)} · ${esc(unique ? d.revision.slice(0, 12) : d.revision)}</option>`,
      )
      .join("");
  host
    .querySelector(".controls")
    .insertAdjacentHTML(
      "beforeend",
      '<button class="border" data-base>View baseline revision</button><button class="border" data-swap>Swap revisions</button>',
    );
  host.querySelector("[data-base]").onclick = () => show(base.revision);
  host.querySelector("[data-swap]").onclick = () =>
    show(base.revision, current.revision);
  host.insertAdjacentHTML(
    "beforeend",
    `<div class="pair"><label>Baseline<select>${choices(base, current)}</select></label><label>Current<select>${choices(current, base)}</select></label></div><div role="status">Loading settings…</div>`,
  );
  const [left, right] = host.querySelectorAll("select");
  left.onchange = right.onchange = () => show(right.value, left.value);
  const status = host.querySelector("[role=status]");
  const unavailable = Symbol();
  async function result(d) {
    if (d.kind !== "workflow") return undefined;
    if (!d.checks_result) return "No check";
    try {
      return await expectedResult(d, api, signal);
    } catch {
      return unavailable;
    }
  }
  const [before, after] = await Promise.all([result(base), result(current)]);
  if (signal.aborted || !status.isConnected) return;
  const overlap = (d) =>
    d.kind === "colours" ? d.minimum_overlap_ms + " ms" : undefined;
  const rows = [
    ["Name", base.id, current.id],
    ["Kind", base.kind, current.kind],
    ["Evidence source", base.source, current.source],
    ["Minimum overlap", overlap(base), overlap(current)],
    ["Expected status", base.expected_status, current.expected_status],
    ["Expected result", before, after],
  ].filter(([, a, b]) => a !== undefined || b !== undefined);
  const changed = (a, b) => a !== unavailable && b !== unavailable && a !== b;
  const changes = rows.filter(([, a, b]) => changed(a, b)).length;
  status.textContent =
    before === unavailable || after === unavailable
      ? "Partial comparison. A saved result is unavailable. Refresh to retry."
      : changes + " changed " + (changes === 1 ? "setting" : "settings");
  const cell = (value) =>
    `<td>${value === unavailable ? "Unavailable" : esc(value ?? "—")}</td>`;
  const row = ([key, a, b]) => {
    const diff = changed(a, b);
    return `<tr class="${diff ? "changed" : ""}"><th scope="row">${key}${diff ? "<small>Changed</small>" : ""}</th>${cell(a)}${cell(b)}</tr>`;
  };
  host.insertAdjacentHTML(
    "beforeend",
    `<table class="revision-diff" aria-label="Revision settings"><thead><tr><th scope="col">Setting</th><th scope="col">Baseline</th><th scope="col">Current</th></tr></thead><tbody>${rows.map(row).join("")}<tr><th scope="row">Revision</th>${cell(base.revision)}${cell(current.revision)}</tr></tbody></table>`,
  );
}
