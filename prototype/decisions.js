import { gateControls } from "./gate-controls.js";
import { esc, space } from "@locusipse/ui-framework";

export function decisionsView(panel, api, run, open, destination, signal) {
  const requests = new Map(
    run.events.filter((e) => e.interaction).map((e) => [e.interaction, e]),
  );
  const date = (ms) => new Date(ms).toLocaleString();
  // A question's first recorded answer only marks its kind: with no other, it asks for text.
  function answersLine({ kind, answers }) {
    const offered = kind === "question" ? answers.slice(1) : answers;
    return offered.length ? "Recorded answers · " + offered.map(esc).join(" · ") : "Asks for text";
  }
  function card(gate, item, commands) {
    const event = requests.get(item?.id),
      settled = gate?.settlement;
    return `<section class="tile"><header><strong>${gate ? "Gate · " + esc(gate.name) : esc(item.type)}</strong>${space}<small>${settled ? esc(settled.decision) : item ? "Pending" : "Waiting for request"}</small></header>
   <div class="prompt">${esc(gate?.summary ?? item.prompt)}</div>
   ${gate ? `<small>${esc(gate.key)} · Opened ${date(gate.opened_at_ms)}</small>` : ""}
   ${item?.expires_at ? `<small>Expires ${esc(item.expires_at)}</small>` : ""}
   ${item && gate ? `<small>${answersLine(gate)}</small>` : ""}
   ${settled ? `<small>Decided ${date(settled.settled_at_ms)}${settled.by ? " · " + esc(settled.by) : ""}</small>${settled.reason ? `<div class="prompt">${esc(settled.reason)}</div>` : ""}` : ""}
   ${commands?.length ? `<details class="gate-commands"><summary>Terminal commands</summary>${commands.map((c) => `<p>${esc(c.label)}</p><pre><code>${esc(c.command)}</code></pre>`).join("")}</details>` : ""}
   ${gate && item ? '<div class="gate-controls"></div>' : ""}
   ${event ? `<div class="actions"><button class="border" data-request="${event.seq}">Request event #${event.seq}</button></div>` : ""}</section>`;
  }
  function render({
    root,
    pending,
    open: gates,
    settled,
    related,
    store,
    incomplete,
    unreadable,
  }) {
    const ready = gates.filter((v) => v.interaction),
      waiting = gates.filter((v) => !v.interaction);
    panel.innerHTML = `<div class="controls"><button class="border" data-refresh>Refresh</button>${space}${destination("runs/" + encodeURIComponent(run.ref), "Full run details")}</div>
   <h2>Pending requests · ${pending.length + ready.length}</h2>
   ${ready.map((v) => card(v.gate, v.interaction, v.commands)).join("")}${pending.map((item) => card(null, item)).join("")}
   ${unreadable ? `<p role="status">${esc(unreadable)}</p>` : ""}
   ${!pending.length && !ready.length ? "<p>No pending requests for this run.</p>" : ""}
   ${waiting.length ? "<h2>Open gates without a pending request</h2>" + waiting.map((v) => card(v.gate)).join("") : ""}
   ${store === "ok" ? "<h2>Recorded decisions · " + settled.length + "</h2>" + settled.map((g) => card(g)).join("") : `<p role="status">${store === "unconfigured" ? "Connect the Centurion store to see gate history." : "Gate history unavailable. Refresh to try again."}</p>`}
   ${related.length ? "<h2>Gates in related runs</h2>" + related.map((g, i) => `<button class="tile" data-owner="${i}">${esc(g.name)} · ${esc(g.status)}<small>Open run ${esc(g.run)}</small></button>`).join("") : ""}
   ${incomplete ? "<p>Some related runs could not be checked.</p>" : ""}`;
    panel
      .querySelectorAll(".gate-controls")
      .forEach((host, i) =>
        gateControls(host, ready[i], root, api, signal, load),
      );
    panel.querySelector("[data-refresh]").onclick = load;
    for (const b of panel.querySelectorAll("[data-request]"))
      b.onclick = () =>
        open(run.ref, {
          view: "Timeline",
          tab: "Events",
          event: Number(b.dataset.request),
        });
    for (const b of panel.querySelectorAll("[data-owner]"))
      b.onclick = () =>
        open(related[b.dataset.owner].run, { view: "Decisions" });
  }
  async function load() {
    panel.innerHTML = "<p role=status>Loading requests and decisions…</p>";
    try {
      const response = await fetch(
        api + "prototype/decisions?" + new URLSearchParams({ run: run.ref }),
        {
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        },
      );
      if (!response.ok) throw Error("Unavailable");
      const result = await response.json();
      if (result.run !== run.ref) throw Error("Wrong run");
      if (panel.isConnected) render(result);
    } catch {
      if (!panel.isConnected) return;
      panel.innerHTML =
        '<p role="status">Requests and decisions unavailable.</p><button class="border">Retry</button>';
      panel.querySelector("button").onclick = load;
    }
  }
  return load();
}
