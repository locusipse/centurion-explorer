import { esc } from "@locusipse/ui-framework";

export function launchPanel(host, data, api, open, session, refresh) {
  const choices = [
    ...(data.definitions ?? []).map((d) => ({
      d,
      label: d.id + " · " + d.source + " · " + d.revision.slice(0, 12),
    })),
    ...(data.live ?? []).map((d) => ({
      d,
      live: true,
      label: "Live · " + d.label + " · " + d.profile,
    })),
  ];
  function render() {
    if (!host.isConnected) return;
    host.replaceChildren();
    refresh.disabled = !!session.pending;
    if (session.pending) {
      host.innerHTML = '<p role="status">Launching evaluation…</p>';
      session.pending.then(render);
      return;
    }
    if (session.message) {
      host.innerHTML = `<p role="status">${esc(session.message)} ${session.job ? '<button class="border" data-job>View live job</button>' : ""}</p>`;
    }
    if (session.job)
      host.querySelector("[data-job]").onclick = () =>
        open(null, null, session.job);
    if (!choices.length) return;
    const controls = document.createElement("div");
    host.append(controls);
    controls.innerHTML =
      '<button class="border" data-launch>Launch evaluation…</button>';
    controls.querySelector("button").onclick = () => {
      controls.innerHTML = `<div class="launch"><h3>Review launch</h3><label>Saved revision or reviewed submission<select>${choices.map((c, i) => `<option value="${i}">${esc(c.label)}</option>`).join("")}</select></label><div class="facts"></div><div class="actions"><button class="border" data-confirm></button><button class="border" data-cancel>Cancel</button></div></div>`;
      const select = controls.querySelector("select"),
        confirm = controls.querySelector("[data-confirm]"),
        facts = controls.querySelector(".facts");
      controls.querySelector("[data-cancel]").onclick = render;
      function review() {
        const { d, live } = choices[select.selectedIndex];
        const fields = live
          ? {
              op: "live_start",
              source: d.id,
              profile: d.profile,
              revision: d.revision,
              approved_cost_cents: String(d.approved_cost_cents),
            }
          : { op: "run", revision: d.revision };
        const rows = live
          ? [
              ["Submission", d.label],
              ["Profile", d.profile],
              ["Ordered SHA-256", d.case_sha256.ordered],
              ["Parallel SHA-256", d.case_sha256.parallel],
              ["Estimated cost", d.estimated_cost_cents + " US cents"],
              ["Approved budget", d.approved_cost_cents + " US cents"],
            ]
          : [
              ["Kind", d.kind],
              ["Source", d.source],
              ["Expected status", d.expected_status],
              [
                "Result check",
                d.checks_result ? "Match the saved result" : undefined,
              ],
            ];
        rows.push(["Revision", d.revision]);
        if (d.minimum_overlap_ms != null)
          rows.push(["Minimum overlap", d.minimum_overlap_ms + " ms"]);
        facts.innerHTML = `<dl>${rows
          .filter(([, v]) => v != null)
          .map(([k, v]) => `<dt>${k}</dt><dd>${esc(String(v))}</dd>`)
          .join(
            "",
          )}</dl>${live ? '<label><input type="checkbox"> I approve this live run and its budget.</label>' : d.kind === "document-handoff" ? "<p>This starts a new document-handoff workflow.</p>" : ""}`;
        confirm.textContent = live
          ? "Launch live evaluation"
          : "Run evaluation";
        confirm.disabled = !!live;
        const approval = facts.querySelector("input");
        if (approval)
          approval.onchange = () => (confirm.disabled = !approval.checked);
        confirm.onclick = () => {
          if (!confirm.isConnected || session.pending || confirm.disabled)
            return;
          if (live) {
            if (!approval.checked) return;
            fields.confirmed = "yes";
          }
          session.message = session.job = null;
          session.pending = submit(fields, live);
          render();
        };
      }
      select.onchange = review;
      review();
    };
  }
  async function submit(fields, live) {
    try {
      const response = await fetch(api + "evals", {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: { "X-Explorer-Evaluation": "launch" },
        body: new URLSearchParams(fields),
        signal: AbortSignal.timeout(70000),
      });
      if (!response.ok) {
        if (response.status === 403) {
          session.message = "Launch denied. Check the server origin.";
          return;
        }
        throw Error();
      }
      const { id } = await response.json();
      if (typeof id !== "string" || !id) throw Error();
      if (live) {
        session.job = id;
        session.message = "Live evaluation submitted.";
        if (host.isConnected) open(null, null, id);
      } else if (host.isConnected) open(id);
      else session.message = "Evaluation finished. Refresh to see the result.";
    } catch {
      session.message =
        "Launch could not be verified. Check evaluation history and live jobs before trying again.";
    } finally {
      session.pending = null;
    }
  }
  render();
}
