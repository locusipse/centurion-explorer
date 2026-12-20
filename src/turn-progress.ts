import { scheduleRead } from "./activity-window.js";
// The run page's running model turns (Centurion ADR-0116 section 10, ADR-0123): polls `<run>/turns` once a second while the
// run is not finished and shows each running turn of the run's tree: its vendor and model, counts and times. Its text and
// tool uses are shown under its call on the activity logs page (/turn-live.js).
const section = document.querySelector<HTMLElement>("#turns");
const state = document.querySelector<HTMLElement>("#turns-state");
const body = document.querySelector<HTMLElement>("#turns-rows");

interface Turn {
  caller: string;
  activity: string;
  attempt: string;
  vendor: string;
  model: string;
  outputTokens: number;
  block: string;
  startedAt: number;
  lastEventAt: number;
}

const seconds = (ms: number) => Math.max(0, Math.round(ms / 1000)) + " s";

function cell(text: string, href?: string) {
  const td = document.createElement("td");
  if (href) {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    td.append(a);
  } else td.textContent = text;
  return td;
}

function show(turns: Turn[]) {
  const now = Date.now();
  body!.replaceChildren(
    ...turns.map((turn) => {
      const tr = document.createElement("tr");
      tr.append(
        cell(turn.caller, "/runs/" + encodeURIComponent(turn.caller)),
        cell(turn.activity + " · attempt " + turn.attempt),
        cell(turn.vendor + " · " + turn.model, "/runs/" + encodeURIComponent(turn.caller) + "/logs?activity=" + encodeURIComponent(turn.activity)),
        cell(turn.outputTokens.toLocaleString("en-US")),
        cell(turn.block || "between blocks"),
        cell(seconds(now - turn.startedAt)),
        cell(seconds(now - turn.lastEventAt) + " ago"),
      );
      return tr;
    }),
  );
  section!.dataset.count = String(turns.length);
}

async function follow() {
  try {
    const res = await fetch(location.pathname + "/turns", { cache: "no-store" });
    if ([401, 403, 404].includes(res.status)) {
      show([]);
      state!.textContent = "The run is no longer available.";
      return;
    }
    if (!res.ok) throw Error("unavailable");
    const data = (await res.json()) as { finished: boolean; state: string; turns: Turn[] };
    show(data.turns);
    if (data.state === "unconfigured") {
      state!.textContent = "Streaming turns are read through the Centurion program, which is not configured.";
      return;
    }
    if (data.finished) {
      state!.textContent = "The run has finished.";
      return;
    }
    state!.textContent =
      data.state === "ok"
        ? data.turns.length
          ? data.turns.length + (data.turns.length === 1 ? " turn streaming" : " turns streaming")
          : "No model turn is streaming."
        : "The streaming turns could not be read; retrying…";
  } catch {
    state!.textContent = "Reconnecting…";
  }
  scheduleRead(follow, 1000);
}

if (section && state && body) void follow();
export {};
