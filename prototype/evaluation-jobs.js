import { scheduleRead } from "../src/activity-window.ts";
import { esc, when } from "@locusipse/ui-framework";

function timestamp(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 19).replace("T", " ") + " UTC"
    : "Unavailable";
}
const active = (job) => ["queued", "running"].includes(job.state);

export function jobList(host, jobs, term, open) {
  const matches = jobs.filter((job) =>
    [job.source, job.id, job.profile, job.state, job.stage]
      .join(" ")
      .toLowerCase()
      .includes(term),
  );
  if (!matches.length) {
    host.replaceChildren();
    return;
  }
  host.innerHTML =
    `<h2>Live jobs · ${matches.length}</h2>` +
    matches
      .map(
        (job) =>
          `<div class="entry"><button class="openrun"><b>${esc(job.source)}</b><small>${esc(job.profile)} · ${esc(job.id.slice(-8))} · ${when(job.created_at)} UTC</small></button><strong>${esc(job.verdict && !active(job) ? job.verdict : job.state)}</strong></div>`,
      )
      .join("") +
    "<h2>Graded runs</h2>";
  host
    .querySelectorAll("button")
    .forEach(
      (button, i) => (button.onclick = () => open(null, null, matches[i].id)),
    );
}

export function liveJob(
  host,
  job,
  api,
  signal,
  destination,
  open,
  reload,
  hasReport,
) {
  const path = "evals?job=" + encodeURIComponent(job.id);
  const fields = [
    ["Job", job.id],
    ["Profile", job.profile],
    ["Revision", job.revision],
    ["Submitted", timestamp(job.created_at)],
    ["Estimated cost", job.estimated_cost_cents + " US cents"],
    ["Approved budget", job.approved_cost_cents + " US cents"],
    ["Ordered run", job.run_ids?.ordered],
    ["Parallel run", job.run_ids?.parallel],
    ["Ordered SHA-256", job.case_sha256?.ordered],
    ["Parallel SHA-256", job.case_sha256?.parallel],
  ];
  if (job.minimum_overlap_ms != null)
    fields.push(["Minimum overlap", job.minimum_overlap_ms + " ms"]);
  host.innerHTML = `<h2>${esc(job.source)}</h2><div role="status"></div><div class="controls">${hasReport ? `<button class="border" data-report>Open report · ${esc(job.verdict)}</button>` : ""}${job.walkthrough ? destination(path + "&format=walkthrough", "Download walkthrough") : ""}${destination(path, "Full job details")}</div>
 <table aria-label="Live evaluation job"><tbody>${fields
   .filter(([, v]) => v != null)
   .map(
     ([k, v]) => `<tr><th scope="row">${k}</th><td>${esc(String(v))}</td></tr>`,
   )
   .join("")}</tbody></table>`;
  if (hasReport)
    host.querySelector("[data-report]").onclick = () => open(job.id);
  const status = host.querySelector("[role=status]");
  function display(value) {
    const stage =
      active(value) && value.stage && value.stage !== value.state
        ? " · " + esc(value.stage.replaceAll("_", " "))
        : "";
    status.innerHTML = `<strong>${esc(value.state)}${stage}</strong><p>Updated ${timestamp(value.updated_at)}</p>
    ${active(value) ? "<p>Workbench keeps running if you leave this page.</p>" : ""}
    ${value.state === "interrupted" ? "<p>The worker stopped before completion. Check the retained evidence in Full job details.</p>" : ""}
    ${!active(value) && job.verdict ? `<p>Verdict · ${esc(job.verdict)}</p>` : ""}`;
  }
  display(job);
  if (!active(job)) {
    if (job.canRegrade) {
      const button = document.createElement("button");
      button.className = "border";
      button.textContent = "Regrade retained evidence";
      host.querySelector(".controls").append(button);
      status.insertAdjacentHTML(
        "beforeend",
        "<p>Regrading checks the saved attempts without starting another live run.</p>",
      );
      button.onclick = async () => {
        if (button.disabled || !button.isConnected) return;
        button.disabled = true;
        button.textContent = "Requesting regrade…";
        try {
          const response = await fetch(api + "evals", {
            method: "POST",
            redirect: "error",
            cache: "no-store",
            headers: { "X-Explorer-Evaluation": "launch" },
            body: new URLSearchParams({ op: "live_regrade", id: job.id }),
            signal: AbortSignal.timeout(70000),
          });
          if (!response.ok || (await response.json()).id !== job.id)
            throw Error();
          if (button.isConnected && !signal.aborted) reload();
        } catch {
          button.remove();
          status.insertAdjacentHTML(
            "beforeend",
            '<p role="alert">Could not confirm the regrade. Refresh to check the job.</p>',
          );
        }
      };
    }
    return;
  }
  const controller = new AbortController();
  let timer;
  const visible = () =>
    host.isConnected && !controller.signal.aborted && !signal.aborted;
  function schedule() {
    timer = scheduleRead(poll, 3000);
  }
  async function poll() {
    if (!visible()) return;
    if (document.hidden) return schedule();
    try {
      const response = await fetch(api + path + "&format=json", {
        cache: "no-store",
        signal: AbortSignal.any([
          signal,
          controller.signal,
          AbortSignal.timeout(15000),
        ]),
      });
      if (!response.ok) throw Error();
      const value = await response.json();
      if (!visible()) return;
      if (!active(value)) {
        if (!["finished", "interrupted"].includes(value.state)) throw Error();
        return reload();
      }
      display(value);
      schedule();
    } catch {
      if (visible())
        status.insertAdjacentHTML(
          "beforeend",
          "<p>Automatic updates paused. Refresh to check the job.</p>",
        );
    }
  }
  schedule();
  return () => {
    timer?.();
    controller.abort();
  };
}
