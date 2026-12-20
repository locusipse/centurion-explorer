import { active, onActivityChange } from "./activity-window.js";
import { highlighted } from "./syntax.js";
// Native EventSource keeps the last delivered sequence across network reconnects.
interface Entry {
  sequence: number;
  type: string;
  created_at: string;
  activity_id?: string;
  command_key?: string;
  causation_event_id?: string;
  payload: unknown;
}
function element<T extends HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
const rows = element("events"),
  state = element("connection"),
  filter = element<HTMLInputElement>("event-filter");
const older = element<HTMLButtonElement>("older"),
  newer = element<HTMLButtonElement>("newer"),
  latest = element<HTMLButtonElement>("latest");
const limit = 100;
let start = 0,
  last = 0,
  newest = 0,
  live = true,
  held = false,
  finished = false,
  source: EventSource | undefined;
let entries: Entry[] = [];
let refreshTimer: number | undefined;
// One line per activity, from the run's recorded calls (change P-123), read again while the run moves.
let steps: Record<string, { text: string; state: string; started_at_ms: number; trace_url?: string }> = {};
let stepsTimer: number | undefined;
// The activities with a call started and not finished, and since when; the section is on the page only while the run is not.
function showRunning() {
  const section = document.getElementById("running-now");
  const list = document.getElementById("running-now-rows");
  if (!section || !list) return;
  const running = Object.entries(steps).filter(([, step]) => step.state === "running");
  list.replaceChildren(...running.map(([activity, step]) => {
    const item = document.createElement("li");
    item.dataset.activity = activity;
    item.textContent = step.text + " · started " + new Date(step.started_at_ms).toLocaleTimeString();
    return item;
  }));
  section.hidden = running.length === 0;
}
// A link to the step's span in the trace viewer (change P-126); it opens beside the page.
function traceLink(url: string) {
  const link = document.createElement("a");
  link.className = "trace-link";
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = " trace ↗";
  return link;
}
function describeRows() {
  showRunning();
  rows.querySelectorAll<HTMLElement>("[data-activity]").forEach((row) => {
    const line = row.querySelector<HTMLElement>(".step-line");
    const step = steps[row.dataset.activity ?? ""];
    if (line && step?.text) line.textContent = "  " + step.text;
    if (line && step?.trace_url && !row.querySelector(".trace-link")) line.after(traceLink(step.trace_url));
  });
}
function refreshSteps() {
  if (stepsTimer !== undefined) return;
  stepsTimer = window.setTimeout(async () => {
    try {
      const response = await fetch(location.pathname + "/steps");
      if (response.ok) {
        steps = (await response.json()).steps ?? {};
        describeRows();
      }
    } catch {
      /* The history stays without the lines. */
    } finally {
      stepsTimer = undefined;
    }
  }, 500);
}
let revision = 0;
function refreshOverview() {
  revision++;
  if (refreshTimer !== undefined) return;
  refreshTimer = window.setTimeout(async () => {
    const requested = revision;
    try {
      const response = await fetch(location.pathname);
      if (!response.ok) return;
      const fresh = new DOMParser()
        .parseFromString(await response.text(), "text/html")
        .getElementById("overview");
      if (!fresh) return;
      const previous = element("overview");
      const opened = Array.from(previous.querySelectorAll("details")).map(
        (d) => d.open,
      );
      fresh.querySelectorAll("details").forEach((d, i) => (d.open = opened[i]));
      // Avoid disrupting edits during stream replay. Never transfer a draft
      // to another interaction or recreate a control that lost its grant.
      if (previous.isEqualNode(fresh)) return;
      let focus: HTMLTextAreaElement | undefined;
      for (const field of previous.querySelectorAll<HTMLTextAreaElement>(".gate textarea")) {
        const id = field.closest<HTMLElement>(".gate")?.dataset.interaction;
        if (!id) continue;
        const next = fresh.querySelector<HTMLTextAreaElement>(
          `.gate[data-interaction="${CSS.escape(id)}"] textarea[name="${CSS.escape(field.name)}"]`,
        );
        if (!next) continue;
        next.value = field.value;
        if (field === document.activeElement) {
          next.setSelectionRange(field.selectionStart, field.selectionEnd, field.selectionDirection);
          focus = next;
        }
      }
      previous.replaceWith(fresh);
      focus?.focus({ preventScroll: true });
    } catch {
      /* The stream reports reconnect status. */
    } finally {
      refreshTimer = undefined;
      if (requested !== revision) refreshOverview();
    }
  }, 350);
}
function matches(e: Entry) {
  return [e.type, e.activity_id, e.command_key, e.activity_id ? steps[e.activity_id]?.text : undefined].some((v) =>
    v?.toLowerCase().includes(filter.value.toLowerCase()),
  );
}
function add(e: Entry) {
  const row = document.createElement("details"),
    summary = document.createElement("summary"),
    link = document.createElement("a"),
    payload = document.createElement("pre");
  row.id = "event-" + e.sequence;
  link.href = "#" + row.id;
  link.textContent = "#" + e.sequence;
  summary.append(
    link,
    "  " +
      e.type +
      "  " +
      e.created_at +
      "  " +
      (e.activity_id || e.command_key || ""),
  );
  if (e.activity_id) {
    row.dataset.activity = e.activity_id;
    const line = document.createElement("span");
    line.className = "step-line";
    line.textContent = steps[e.activity_id] ? "  " + steps[e.activity_id].text : "";
    summary.append(line);
    const url = steps[e.activity_id]?.trace_url;
    if (url) line.after(traceLink(url));
  }
  payload.textContent = JSON.stringify(
    { causation_event_id: e.causation_event_id, payload: e.payload },
    null,
    2,
  );
  payload.className = "source-code";
  row.addEventListener("toggle", () => {
    if (!row.open || payload.dataset.highlighted) return;
    payload.dataset.highlighted = "true";
    const markup = highlighted(payload.textContent ?? "", "json");
    if (markup !== undefined) payload.innerHTML = markup;
  });
  row.append(summary);
  if (e.activity_id) {
    const logs = document.createElement("a");
    const query = new URLSearchParams({
      activity: e.activity_id,
      event: String(e.sequence),
    });
    logs.href = location.pathname + "/logs?" + query;
    logs.textContent = "View activity logs →";
    row.append(logs);
  }
  row.append(payload);
  row.hidden = !matches(e);
  rows.append(row);
  if (location.hash === "#" + row.id) {
    row.open = true;
    row.scrollIntoView();
  }
}
function buttons() {
  older.disabled = start === 0;
  newer.disabled = live || last >= newest;
  latest.disabled = live;
  latest.textContent =
    newest > last
      ? "Latest events (" + (newest - last) + " newer)"
      : "Latest events";
}
function openPage(after: number, tail: boolean) {
  source?.close();
  state.textContent = "Loading history…";
  rows.replaceChildren();
  entries = [];
  start = last = after;
  live = tail;
  buttons();
  held = finished = false;
  connect();
}
function connect() {
  if (!active() || finished) return;
  source = new EventSource(location.pathname + "/events?after=" + last);
  source.addEventListener("snapshot", ({ data }) => {
    newest = Math.max(newest, Number(data));
    const target = Number(/^#event-(\d+)$/.exec(location.hash)?.[1]);
    state.textContent =
      target > newest ? "Event unavailable on this run" : "Following run";
    buttons();
  });
  source.onerror = () => (state.textContent = "Disconnected · reconnecting");

  source.onmessage = ({ data }) => {
    const e: Entry = JSON.parse(data);
    if (e.sequence <= last) return;
    newest = Math.max(newest, e.sequence);
    refreshOverview();
    refreshSteps();
    const reading =
      !!rows.querySelector("details[open]") ||
      rows.contains(document.activeElement) ||
      rows.scrollTop + rows.clientHeight < rows.scrollHeight - 4;
    if (live && reading) {
      live = false;
      held = true;
    }
    if (held || (!live && entries.length >= limit)) {
      buttons();
      return;
    }
    if (entries.length === limit) {
      start = entries.shift()!.sequence;
      rows.firstElementChild?.remove();
    }
    entries.push(e);
    last = e.sequence;
    add(e);
    buttons();
    if (live && !location.hash && !reading) rows.scrollTop = rows.scrollHeight;
  };
  source.addEventListener("complete", () => {
    finished = true;
    source?.close();
    refreshSteps();
    state.textContent =
      location.hash.startsWith("#event-") &&
      !document.getElementById(location.hash.slice(1))
        ? "Event unavailable on this page"
        : "History complete";
    refreshOverview();
  });
  source.addEventListener("unavailable", (event) => {
    finished = true;
    source?.close();
    state.textContent =
      event.data === '"not_found"'
        ? "Run unavailable"
        : "History unavailable for this daemon";
  });
}
function browse(after: number) {
  history.replaceState(null, "", location.pathname + location.search);
  openPage(after, false);
}
older.onclick = () => browse(Math.max(0, start - limit));
newer.onclick = () => browse(last);
latest.onclick = () => {
  history.replaceState(null, "", location.pathname + location.search);
  openPage(Math.max(0, newest - limit), true);
};
filter.oninput = () =>
  entries.forEach(
    (e, i) => ((rows.children[i] as HTMLElement).hidden = !matches(e)),
  );
function navigate() {
  const n = Number(/^#event-(\d+)$/.exec(location.hash)?.[1]);
  openPage(
    Number.isSafeInteger(n) && n > 0 ? Math.floor((n - 1) / limit) * limit : 0,
    !n,
  );
}
window.addEventListener("hashchange", navigate);
refreshSteps();
// Reading an older page must preserve its rows, expanded details and cursor.
onActivityChange((ready) => {
  if (ready) {
    refreshOverview();
    refreshSteps();
    connect();
  } else {
    source?.close();
    if (!finished) state.textContent = "Paused · interact to resume";
  }
});
window.setInterval(() => {
  if (!active()) return;
  if (document.getElementById("running-now")) refreshSteps();
  else if (finished) refreshOverview();
}, 5000);
navigate();
