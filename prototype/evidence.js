import { btn, esc, space } from "@locusipse/ui-framework";

export const evidenceStyles = `
.evidence .controls,.evidence .actions,.evidence header{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
.evidence .controls{margin-bottom:16px}
.evidence select{max-width:100%;padding:7px;border:1px solid var(--line);background:white;border-radius:7px}
.evidence .tile{margin-bottom:12px}
.evidence .actions{margin-top:12px}
.evidence .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(115px,1fr));gap:10px;padding:12px;background:var(--muted);border-radius:8px}
.evidence .metrics b{font-size:16px;font-variant-numeric:tabular-nums;margin:2px 0}
.evidence .destination{font-size:12px}
`;

export function evidenceView(
  panel,
  api,
  run,
  open,
  destination,
  signal,
  filter,
  saveFilter,
) {
  const path = "runs/" + encodeURIComponent(run.ref);
  const logs = path + "/logs";
  const stages = new Map(
    run.nodes.filter((n) => n.activity).map((n) => [n.activity, n]),
  );

  async function load() {
    panel.innerHTML = "<p role=status>Checking process evidence…</p>";
    try {
      const response = await fetch(
        api + "prototype/evidence?" + new URLSearchParams({ run: run.ref }),
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        },
      );
      if (!response.ok) throw Error("Unavailable");
      const data = await response.json();
      if (!panel.isConnected) return;
      if (data.run !== run.ref) throw Error("Wrong run");
      render(data);
    } catch {
      if (!panel.isConnected) return;
      panel.innerHTML =
        "<p>Process evidence unavailable.</p><div class=actions><button class=border>Retry</button>" +
        destination(logs, "Activity logs") +
        "</div>";
      panel.querySelector("button").onclick = load;
    }
  }
  function render({ calls, terminals }) {
    const all = calls ?? [],
      live = terminals ?? [];
    const ids = new Set([
      ...all.map((c) => c.activity),
      ...live.map((t) => t.activity_id),
    ]);
    if (filter) ids.add(filter);
    const name = (id) => esc(stages.get(id)?.name || id);
    panel.innerHTML = `<div class=controls><select aria-label="Filter by activity"><option value="">All activities</option>${Array.from(ids, (id) => `<option value="${esc(id)}" ${filter === id ? "selected" : ""}>${name(id)}</option>`).join("")}</select><button class=border>Refresh</button>${space}${destination(logs, "All activity logs")}</div><div class=records></div>`;
    panel.querySelector(".controls button").onclick = load;
    panel.querySelector("select").onchange = (e) => {
      filter = e.target.value;
      saveFilter(filter);
      draw();
    };
    const records = panel.querySelector(".records");
    function draw() {
      const matches = all.filter((c) => !filter || filter === c.activity);
      const active = live.filter((t) => !filter || filter === t.activity_id);
      records.innerHTML =
        (terminals === null
          ? "<p>Live terminal service unavailable.</p>"
          : "") +
        active
          .map(
            (t) =>
              `<div class=tile>${name(t.activity_id)} · ${destination(path + "/terminals/" + encodeURIComponent(t.session_id) + "?attempt=" + encodeURIComponent(t.attempt_id), "Watch live terminal")}<small>Attempt ${esc(t.attempt_id)}</small></div>`,
          )
          .join("") +
        (calls === null
          ? "<p>This daemon does not provide recorded calls.</p>"
          : !matches.length
            ? "<p>No recorded calls for this selection.</p>"
            : `<p>${matches.length} recorded call${matches.length === 1 ? "" : "s"}</p>`) +
        matches
          .map((c, i) => {
            const stage = stages.get(c.activity);
            const links = [
              destination(
                logs +
                  "?" +
                  new URLSearchParams({ activity: c.activity }) +
                  "#call-" +
                  c.id,
                "Call in logs",
              ),
            ];
            if (c.output)
              links.push(
                destination(logs + "/output/" + c.id, "Follow output"),
              );
            if (c.recording)
              links.push(
                destination(logs + "/recordings/" + c.id, "Play recording"),
              );
            for (const file of c.files)
              links.push(
                destination(
                  logs +
                    "/artifacts/" +
                    c.id +
                    "/" +
                    file.sha256 +
                    "/" +
                    encodeURIComponent(file.name),
                  "Download " + file.name + " · " + file.size_bytes + " bytes",
                ),
              );
            const usage = c.usage;
            return `<section class=tile><header><strong style="font-size:14px;margin:0">${name(c.activity)}</strong>${space}Call #${esc(c.position)} · ${esc(c.capability)} · ${esc(c.state)}</header><small>Attempt ${esc(c.attempt)} · Record ID ${esc(c.id)} · Capture ${esc(c.capture)}${c.reuses != null ? " · Reuses #" + c.reuses : ""}</small>
          ${usage ? `<p>${esc(usage.vendor)}${usage.model ? " · " + esc(usage.model) : ""}</p><div class=metrics>${usage.metrics.map((m) => `<div><small>${esc(m.label)}</small><b>${m.value.toLocaleString("en-US", { maximumSignificantDigits: 15 })}</b></div>`).join("")}</div>` : ""}
          <div class=actions>${stage ? `<button class=border data-inspect="${i}">Inspect call</button>` : ""}${links.join("")}</div></section>`;
          })
          .join("");
      for (const b of records.querySelectorAll("[data-inspect]"))
        b.onclick = () => {
          const c = matches[b.dataset.inspect];
          open(run.ref, {
            view: "Graph",
            tab: "Details",
            sel: stages.get(c.activity).id,
            attempt: c.attempt,
            call: c.id,
          });
        };
    }
    draw();
  }
  return load();
}
