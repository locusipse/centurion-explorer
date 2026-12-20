import { scheduleRead } from "./activity-window.js";
const state = document.querySelector("#live-eval-state");
const stage = document.querySelector("#live-eval-stage");
const updated = document.querySelector("#live-eval-updated");
const url = new URL(location.href);
url.searchParams.set("format", "json");

async function poll() {
  if (!document.hidden) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        const status = await response.json();
        if (status.state === "finished" || status.state === "interrupted") {
          location.reload();
          return;
        }
        if (state && typeof status.state === "string" && state.textContent !== status.state)
          state.textContent = status.state;
        if (stage && typeof status.stage === "string") {
          const label = status.stage.replaceAll("_", " ");
          if (stage.textContent !== label) stage.textContent = label;
        }
        if (updated && typeof status.updated_at === "string" && updated.textContent !== status.updated_at)
          updated.textContent = status.updated_at;
      }
    } catch {
      // Keep the last state while the local runner is unavailable.
    }
  }
  scheduleRead(poll, 1500);
}

void poll();

export {};
