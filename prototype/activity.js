import { scheduleRead } from "../src/activity-window.ts";
import {
  btn,
  cap,
  choice,
  esc,
  field,
  label,
  mono,
  payloadViews,
  pill,
  sec,
  stamp,
  tool,
} from "@locusipse/ui-framework";

export function attemptsFor(calls, events) {
  const attempts = new Map();
  function ensure(id) {
    if (!attempts.has(id)) attempts.set(id, { id, calls: [], events: [] });
    return attempts.get(id);
  }
  for (const c of calls) ensure(c.attempt_id).calls.push(c);
  for (const e of events) if (e.attempt) ensure(e.attempt).events.push(e);
  const start = (a) =>
    Math.min(
      a.calls[0]?.started_at_ms ?? Infinity,
      a.events[0]?.at ?? Infinity,
    );
  return [...attempts.values()]
    .sort((a, b) => start(a) - start(b))
    .map((a, i) => ({ ...a, number: i + 1 }));
}

export function selection(attempts, state) {
  const attempt = state.attempt
    ? attempts.find((a) => a.id === state.attempt)
    : (attempts.find((a) => a.events.some((e) => e.seq === state.event)) ??
      attempts.findLast((a) => a.calls.length) ??
      attempts.at(-1));
  const call =
    state.call != null
      ? attempt?.calls.find((c) => String(c.id) === String(state.call))
      : (attempt?.calls.findLast((c) => c.capability === "agent.run") ??
        attempt?.calls.at(-1));
  return { attempt, call };
}

export function payloadFor(call, key) {
  if (call.capture !== "full")
    return {
      message: call.reason || "Payload unavailable under this capture policy.",
    };
  if (!Object.hasOwn(call, key))
    return {
      message:
        call.finished_at_ms == null && key === "output"
          ? "Call in progress. No output yet."
          : "No " + key + " was recorded for this call.",
    };
  const value = call[key];
  const preview =
    key === "input"
      ? value?.prompt
      : key === "output"
        ? (value?.answer ?? value?.structured)
        : undefined;
  return {
    views: payloadViews(value, {
      preview,
      markdown: typeof preview === "string",
    }),
  };
}

function outcome(c) {
  return typeof c.output?.outcome === "string"
    ? c.output.outcome
    : Object.hasOwn(c, "failure")
      ? "failed"
      : c.state;
}
const duration = (c) =>
  c.finished_at_ms == null
    ? "In progress"
    : sec(c.finished_at_ms - c.started_at_ms);
const callName = (c) => "#" + c.id + " · " + c.capability + " · " + outcome(c);
const eventLink = (e) =>
  btn("event:" + e.seq, "#" + e.seq + " · " + e.kind, "", "textlink");
const note = (t) => '<p class="notice">' + esc(t) + "</p>";

export function createActivityInspector({
  api,
  workspace,
  navigate,
  current,
  destination,
  remember,
}) {
  const { signal, reader, $ } = workspace;
  let key,
    controller,
    calls,
    attempts,
    loading = false,
    error = false,
    timer,
    revision,
    restore;
  function reset() {
    timer?.();
    controller?.abort();
    key = calls = attempts = revision = restore = undefined;
    error = loading = false;
  }
  function show(saved) {
    const { g, n } = current();
    if (!n?.activity) {
      reset();
      return;
    }
    const query = new URLSearchParams({
      run: g.ref,
      activity: n.activity,
    }).toString();
    if (key !== query) {
      reset();
      key = query;
    }
    if (saved) restore = saved;
    if (!calls || revision !== g.revision) {
      revision = g.revision;
      load();
    }
    paint();
  }
  async function load() {
    if (loading || !key || signal.aborted) return;
    timer?.();
    loading = true;
    const request = (controller = new AbortController());
    try {
      const response = await fetch(api + "prototype/activity?" + key, {
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]),
      });
      if (!response.ok) throw Error("Activity unavailable");
      const records = await response.json();
      if (request.signal.aborted || signal.aborted) return;
      if (!Array.isArray(records)) throw Error("Invalid activity");
      const changed =
        error || JSON.stringify(records) !== JSON.stringify(calls);
      calls = records;
      error = false;
      loading = false;
      if (changed) paint();
    } catch {
      if (request.signal.aborted || signal.aborted) return;
      loading = false;
      error = true;
      calls = undefined;
      paint();
    } finally {
      if (!request.signal.aborted && !signal.aborted) {
        const { n } = current();
        if (
          error ||
          ![
            "Completed",
            "Failed",
            "Cancelled",
            "Expired",
            "Timed out",
          ].includes(n?.status) ||
          calls?.some((c) => c.finished_at_ms == null)
        )
          timer = scheduleRead(load, 2200);
      }
    }
  }
  function choose(a, c, tab) {
    const { s } = current();
    navigate({
      ...s,
      attempt: a?.id,
      call: c?.id,
      tab: tab ?? s.tab,
      event: undefined,
      format: undefined,
    });
  }
  function paint() {
    const { g, n, s } = current();
    if (!n?.activity || s.tab === "Events") return;
    const b = $("body");
    if (!b) return;
    const scroll = restore?.body ?? b.scrollTop,
      article = restore?.article ?? b.querySelector("article")?.scrollTop;
    const logs =
      "runs/" +
      encodeURIComponent(g.ref) +
      "/logs?activity=" +
      encodeURIComponent(n.activity);
    const events = g.events.filter((e) => e.stageId === n.id);
    b.className = "insbody";
    b.replaceChildren();
    const logLink = destination(logs, "Activity logs");
    if (!calls) {
      b.innerHTML = error
        ? note("Could not load calls. Retrying…") +
          btn("retryCalls", "Retry now", "", "border") +
          logLink
        : note("Loading activity…");
      return;
    }
    restore = undefined;
    attempts = attemptsFor(calls, events);
    const { attempt: a, call: c } = selection(attempts, s);
    if ((s.attempt && !a) || (s.call != null && !c)) {
      b.innerHTML =
        note("The linked attempt or call is unavailable.") +
        btn("resetCalls", "Show available attempts", "", "border wide") +
        logLink;
      return;
    }
    const failure = n.error
      ? "<div class=error><b>Activity failed</b><p>" +
        esc(n.error.message) +
        "</p>" +
        mono(n.error.code) +
        "</div>"
      : "";
    if (!a) {
      b.innerHTML =
        failure +
        field("Activity", pill(n.status)) +
        note("No attempts or captured calls recorded yet.") +
        events.map(eventLink).join("") +
        logLink;
      return;
    }
    if (!s.attempt || (s.call == null && c)) {
      s.attempt = a.id;
      s.call = c?.id;
      remember();
    }
    const controls = document.createElement("div");
    controls.className = "call-controls";
    if (attempts.length > 1)
      controls.append(
        choice(
          "Attempt",
          attempts.map((t) => ({
            id: t.id,
            title:
              t.number +
              " · " +
              t.id.slice(-8) +
              " · " +
              t.calls.length +
              (t.calls.length === 1 ? " call" : " calls"),
          })),
          a.id,
          (id) => choose(attempts.find((t) => t.id === id)),
        ),
      );
    if (a.calls.length > 1)
      controls.append(
        choice(
          "Call",
          a.calls.map((t) => ({ id: t.id, title: callName(t) })),
          c.id,
          (id) =>
            choose(
              a,
              a.calls.find((t) => String(t.id) === id),
            ),
        ),
      );
    if (controls.childElementCount) b.append(controls);
    const section = document.createElement("div");
    b.append(section);
    if (s.tab === "Attempts") {
      section.innerHTML =
        attempts
          .map(
            (t, i) =>
              '<section class="attempt' +
              (t === a ? " chosen" : "") +
              '"><b>Attempt ' +
              t.number +
              "</b>" +
              tool("attemptId:" + i, "Copy", "Copy attempt ID") +
              mono(t.id) +
              t.events.map(eventLink).join("") +
              (t.calls.length
                ? t.calls
                    .map(
                      (x, k) =>
                        btn(
                          "call:" + i + "," + k,
                          callName(x),
                          "ChevronRight",
                          "call-row" + (x === c ? " active" : ""),
                        ) +
                        "<small>" +
                        esc(
                          duration(x) +
                            " · " +
                            (x.reason || x.capture + " capture"),
                        ) +
                        "</small>",
                    )
                    .join("")
                : note("No calls recorded for this attempt.")) +
              "</section>",
          )
          .join("") + logLink;
    } else if (!c) {
      section.innerHTML =
        failure +
        note("No calls recorded for this attempt.") +
        a.events.map(eventLink).join("") +
        btn("tab:Attempts", "All attempts", "", "border wide") +
        logLink;
    } else if (["Input", "Output", "Failure"].includes(s.tab)) {
      const key = s.tab.toLowerCase();
      const { message, views } = payloadFor(c, key);
      if (message) section.innerHTML = note(message) + logLink;
      else {
        b.classList.add("payload");
        const format = views.find((v) => v.name === s.format) ?? views[0];
        reader(
          section,
          "#" + c.id + " · " + c.capability + " / " + key,
          c[key],
          views[0].type,
          format.name,
          views,
        );
        if (article) section.querySelector("article").scrollTop = article;
      }
    } else {
      const last = events.at(-1);
      const info = c.input;
      section.innerHTML =
        failure +
        field("Activity", pill(n.status)) +
        field("Duration", sec(n.time)) +
        (last ? field("Latest event", eventLink(last)) : "") +
        (last?.attempt && last.attempt !== a.id
          ? note(
              "The latest event belongs to attempt " +
                attempts.find((t) => t.id === last.attempt).number +
                ". Showing a different attempt’s call.",
            )
          : "") +
        "<div class=chunk>" +
        label("Attempt " + a.number + " of " + attempts.length) +
        btn("tab:Attempts", "All calls", "", "textlink") +
        "</div>" +
        field("Call", mono("#" + c.id + " " + c.capability)) +
        field("State", esc(c.state)) +
        (outcome(c) !== c.state ? field("Outcome", esc(outcome(c))) : "") +
        field("Started", mono(stamp(c.started_at_ms) + " UTC")) +
        field("Call time", esc(duration(c))) +
        (info?.model
          ? field(
              "Model",
              esc([info.vendor, info.model].filter(Boolean).join(" / ")),
            )
          : "") +
        (info?.effort ? field("Effort", esc(info.effort)) : "") +
        field("Capture", esc(c.reason || c.capture)) +
        (Object.hasOwn(c, "failure")
          ? btn(
              "tab:Failure",
              "Read call failure",
              "CircleAlert",
              "border wide",
            )
          : "") +
        ["input", "output"]
          .map((k) => {
            const { views, message } = payloadFor(c, k);
            return (
              label(cap(k)) +
              (views
                ? '<button class=snippet data-act="tab:' +
                  cap(k) +
                  '">' +
                  esc(views[0].value.slice(0, 190) || "(empty string)") +
                  (views[0].value.length > 190 ? "…" : "") +
                  "</button>"
                : note(message))
            );
          })
          .join("") +
        "<details class=receipt><summary>Call metadata</summary>" +
        field("Implementation", esc(c.implementation)) +
        field("Rule", esc(c.rule)) +
        (c.reuses != null ? field("Reuses", mono("#" + c.reuses)) : "") +
        label("Activity ID") +
        mono(n.activity) +
        label("Attempt ID") +
        mono(a.id) +
        label("Input digest") +
        mono(c.input_digest) +
        "</details>" +
        destination(logs + "#call-" + c.id, "Open call in logs");
    }
    b.scrollTop = scroll;
  }
  signal.addEventListener("abort", reset);
  return { show, reset, load, choose, attempt: (i) => attempts?.[i] };
}
