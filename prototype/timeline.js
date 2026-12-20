import {
  btn,
  esc,
  icon,
  stamp,
  tool,
  space,
  active,
} from "@locusipse/ui-framework";

export const failedEvent = (e) =>
  /\.(failed|nondeterministic|timed_out|expired|reconciliation_required)$/.test(
    e.kind,
  );
export const terminal = (status) =>
  ["Completed", "Failed", "Cancelled", "Nondeterministic"].includes(status);

export function matching(events, query, stage) {
  const text = query.trim().toLowerCase();
  return events.filter(
    (e) =>
      (stage == null || e.stage === stage) &&
      (!text ||
        (/^#?\d+$/.test(text)
          ? e.seq === Number(text.replace("#", ""))
          : [e.kind, e.key, e.attempt, stamp(e.at)]
              .join(" ")
              .toLowerCase()
              .includes(text))),
  );
}

export function nextFailure(events, cursor = 0) {
  const failures = events.filter(failedEvent);
  return failures.find((e) => e.seq > cursor) ?? failures[0];
}

export function waitingMessage(g) {
  if (terminal(g.status)) return "";
  const pending = g.nodes.filter((n) =>
    [
      "Scheduled",
      "Waiting",
      "Waiting for retry",
      "Needs reconciliation",
    ].includes(n.status),
  );
  if (!pending.length)
    return g.status.startsWith("Waiting")
      ? g.status + " · Awaiting the next event"
      : "";
  return (
    pending
      .slice(0, 2)
      .map((n) => n.name + " · " + n.status.toLowerCase())
      .join("  /  ") + (pending.length > 2 ? " +" + (pending.length - 2) : "")
  );
}

// Request only the selected record. Check its sequence before rendering and
// close immediately, including for streams belonging to unfinished runs.
export function readEvent(
  url,
  event,
  receive,
  fail,
  Source = window.EventSource,
) {
  if (!Source) {
    fail();
    return () => {};
  }
  const stream = new Source(url + "?after=" + (event.seq - 1));
  let closed = false;
  const timer = setTimeout(unavailable, 10000);
  function close() {
    closed = true;
    clearTimeout(timer);
    stream.close();
  }
  function unavailable() {
    if (closed) return;
    close();
    fail();
  }
  stream.onmessage = (message) => {
    if (closed) return;
    let record;
    try {
      record = JSON.parse(message.data);
    } catch {
      return unavailable();
    }
    if (record?.sequence !== event.seq || record.type !== event.kind)
      return unavailable();
    close();
    receive(record);
  };
  stream.addEventListener("complete", unavailable);
  stream.addEventListener("unavailable", unavailable);
  stream.onerror = unavailable;
  return close;
}

export function timelineView({ workspace, current, select, save }) {
  const { $, root } = workspace;
  const pageSize = 100;
  let query = "",
    stageOnly = false,
    seen = 0,
    page;
  function snapshot() {
    return { query, stageOnly, seen, page };
  }
  function restore(value) {
    query = value?.query ?? "";
    stageOnly = value?.stageOnly ?? false;
    seen = value?.seen ?? 0;
    page = value?.page;
  }
  function list() {
    const { g, s } = current();
    return matching(g.events, query, stageOnly ? s.sel : null);
  }
  function render() {
    const { g, s } = current();
    const latest = g.events.at(-1).seq;
    if (!seen) seen = latest;
    const focus =
      root.activeElement === $("eventQuery") ? $("eventQuery") : null;
    $("content").innerHTML =
      "<div class=timeline><div class=eventbar>" +
      '<input id=eventQuery type=search autocomplete=off placeholder="Find event or #…" aria-label="Filter events by type, key, attempt, time or sequence">' +
      btn(
        "scopeEvents",
        s.sel === -1 ? "Run events" : "Stage",
        "",
        "border" + active(stageOnly),
        s.sel === -1 ? "Only run-level events" : "Only this stage",
        'aria-pressed="' + stageOnly + '"',
      ) +
      (nextFailure(g.events)
        ? btn("nextFailure", "Next failure", "CircleX", "border")
        : "") +
      btn(
        "latestEvent",
        latest > seen ? latest - seen + " new" : "Latest",
        "ArrowDown",
        "border",
      ) +
      "<div class=eventcount><span id=totalEvents aria-live=polite></span>" +
      space +
      "<span id=eventPages></span>" +
      tool("previousEvent", "ChevronLeft", "Previous event") +
      tool("nextEvent", "ChevronRight", "Next event") +
      "</div></div><div id=eventRows></div></div>";
    const input = $("eventQuery");
    input.value = query;
    input.oninput = () => {
      query = input.value;
      page = 0;
      rows();
      $("content").scrollTop = 0;
      save();
    };
    input.onkeydown = (e) => {
      if (e.key === "Enter" && list().length) select(list()[0]);
    };
    rows();
    if (focus) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(focus.selectionStart, focus.selectionEnd);
    }
  }
  function rows() {
    const { g, s } = current(),
      events = list();
    $("totalEvents").textContent =
      events.length + " of " + g.events.length + " events · UTC";
    const index = events.findIndex((e) => e.seq === s.event);
    $("content").querySelector("[data-act=previousEvent]").disabled =
      index <= 0;
    $("content").querySelector("[data-act=nextEvent]").disabled =
      index === events.length - 1;
    const lastPage = Math.max(0, Math.ceil(events.length / pageSize) - 1);
    page = Math.min(
      lastPage,
      page ?? Math.floor(Math.max(0, index) / pageSize),
    );
    $("eventPages").innerHTML = lastPage
      ? btn(
          "earlierEvents",
          "Earlier",
          "",
          "textlink",
          "Earlier events",
          page === 0 ? "disabled" : "",
        ) +
        " " +
        (page + 1) +
        "/" +
        (lastPage + 1) +
        " " +
        btn(
          "laterEvents",
          "Later",
          "",
          "textlink",
          "Later events",
          page === lastPage ? "disabled" : "",
        )
      : "";
    $("eventRows").innerHTML =
      events
        .slice(page * pageSize, (page + 1) * pageSize)
        .map(
          (e) =>
            `<button data-act="event:${e.seq}" aria-current="${e.seq === s.event}" class="event ${s.event ? (s.event === e.seq ? "exact active" : "") : active(e.stage === s.sel)}${failedEvent(e) ? " failed-event" : ""}"><code>#${String(e.seq).padStart(2, "0")}</code>${icon(failedEvent(e) ? "CircleX" : "CircleDot")}<span><strong>${esc(e.kind)}</strong><small>${esc(e.key || "Workflow")}</small></span>${space}<code title="${new Date(e.at).toISOString()}">${stamp(e.at)}</code></button>`,
        )
        .join("") || "<p class=empty-events>No matching events.</p>";
  }
  function action(a) {
    const { g, s } = current();
    if (a === "earlierEvents" || a === "laterEvents") {
      page += a === "earlierEvents" ? -1 : 1;
      rows();
      $("content").scrollTop = 0;
      save();
      return true;
    }
    if (a === "scopeEvents") {
      stageOnly = !stageOnly;
      page = undefined;
      render();
      $("content").scrollTop = 0;
      save();
      return true;
    }
    if (a === "latestEvent" || a === "nextFailure") {
      const event =
        a === "latestEvent" ? g.events.at(-1) : nextFailure(g.events, s.event);
      if (event) select(event);
      return true;
    }
    if (a !== "previousEvent" && a !== "nextEvent") return false;
    const events = list(),
      index = events.findIndex((e) => e.seq === s.event);
    const event = events[index + (a === "previousEvent" ? -1 : 1)];
    if (event) select(event);
    return true;
  }
  function reveal(event) {
    page = undefined;
    if (!list().includes(event)) {
      stageOnly = false;
      query = "";
    }
    if (event === current().g.events.at(-1)) seen = event.seq;
  }
  return { render, snapshot, restore, action, reveal };
}

// The stream invalidates the projection. The graph and sidebar still use
// the same authoritative snapshot, including after a reconnect.
export function watchRun(url, after, notify, Source = window.EventSource) {
  if (!Source) return () => {};
  const stream = new Source(url + "?after=" + after);
  let cursor = after,
    closed = false;
  function close() {
    closed = true;
    stream.close();
  }
  function advance(sequence) {
    if (closed || !Number.isSafeInteger(sequence) || sequence <= cursor) return;
    cursor = sequence;
    notify();
  }
  stream.onmessage = (e) => advance(Number(e.lastEventId));
  stream.addEventListener("snapshot", (e) => advance(Number(e.data)));
  stream.addEventListener("unavailable", close);
  stream.addEventListener("complete", () => {
    if (!closed) {
      close();
      notify();
    }
  });
  return close;
}
