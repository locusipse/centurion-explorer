import { scheduleRead } from "./activity-window.js";
const view = document.getElementById("live-terminal");
const state = document.getElementById("terminal-state");
const screen = document.getElementById("terminal-screen");
const replay = document.querySelector<HTMLAnchorElement>("#terminal-replay");
let revision = 0;

async function follow(
  url: URL,
  state: HTMLElement,
  screen: HTMLElement,
  replay: HTMLAnchorElement,
) {
  try {
    url.searchParams.set("after", String(revision));
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error();
    const frame = await response.json();
    if (frame.state === "ready") {
      revision = frame.revision;
      screen.textContent = frame.screen.text;
      screen.hidden = false;
      state.textContent = `Live · ${frame.screen.columns} × ${frame.screen.rows}`;
    } else if (frame.state !== "unchanged") {
      revision = 0;
      screen.textContent = "";
      screen.hidden = true;
      state.textContent =
        frame.state === "withheld" ? "Screen content is withheld." :
        frame.state === "waiting" ? "Waiting for the first screen…" :
        "This terminal is no longer live.";
      if (frame.state === "unavailable") {
        if (typeof frame.outcome === "string") state.textContent += " Outcome: " + frame.outcome + ".";
        if (typeof frame.reason === "string") state.textContent += " " + frame.reason;
        if (typeof frame.replay === "string" && frame.replay.startsWith("/runs/")) {
          replay.href = frame.replay;
          replay.hidden = false;
        }
        if (!frame.pending) return;
      }
    }
  } catch {
    revision = 0;
    screen.textContent = "";
    screen.hidden = true;
    state.textContent = "The terminal is unavailable. Reconnecting…";
  }
  scheduleRead(() => void follow(url, state, screen, replay), 500);
}

if (view?.dataset.frame && state && screen && replay) {
  const endpoint = new URL(view.dataset.frame, window.location.href);
  const attempt = endpoint.searchParams.get("attempt");
  if (attempt) {
    const pane = new URL(window.location.href);
    pane.searchParams.set("attempt", attempt);
    history.replaceState(history.state, "", pane);
  }
  void follow(endpoint, state, screen, replay);
}

export {};
