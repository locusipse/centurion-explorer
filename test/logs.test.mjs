import assert from "node:assert/strict";
import test from "node:test";
import { activityLogs } from "../dist/logs.js";
import { terminalPage } from "../dist/terminal-view.js";
test("the terminal links to its own attempt within the activity logs", () => {
  const html = terminalPage({run_id: "run", session_id: "session", activity_id: "activity", attempt_id: "retry-2"});
  assert.match(html, /href="\/runs\/run\/logs\?activity=activity#attempt-retry-2"/);
});

test("shows each recorded attempt and preserves absent, null and redacted payloads", () => {
  const call = {
    id: 1,
    activity_id: "A",
    attempt_id: "first",
    position: 0,
    state: "failed",
    started_at_ms: 100,
    capture: "full",
    input: null,
    failure: "<script>hidden()</script>",
  };
  const html = activityLogs("run", "", [
    call,
    {
      ...call,
      id: 2,
      attempt_id: "second",
      state: "memoized",
      capture: "pruned",
      failure: undefined,
      reuses: 1,
    },
  ]);
  assert.match(html, /Attempt 1/);
  assert.match(html, /Attempt 2/);
  assert.match(html, /Payload removed by retention policy/);
  assert.match(html, /href="#call-1"/);
  assert.match(html.replace(/<[^>]+>/g, ""), /inputnull/);
  assert.doesNotMatch(html, /<h4>output|<script>hidden/);
});
test("distinguishes missing daemon support from an empty filtered result", () => {
  assert.match(activityLogs("r", "", null), /does not provide/);
  assert.match(
    activityLogs("r", "a", []),
    /No recorded calls for this activity/,
  );
});

test("event context survives filtering, clearing, refresh and missing daemon support", () => {
  const html = activityLogs("r", "a/b", [], 12);
  assert.match(html, /href="\/runs\/r#event-12"/);
  assert.match(html, /name="event" value="12"/);
  assert.match(html, /href="\/runs\/r\/logs\?event=12">Clear/);
  assert.match(html, /href="\/runs\/r\/logs\?event=12&amp;activity=a%2Fb"/);
  assert.match(activityLogs("r", "", null, 12), /href="\/runs\/r#event-12"/);
});

test("aggregates real measurements and preserves missing, zero and memoized costs", () => {
  const call = {
    id: 1, activity_id: "A", attempt_id: "attempt", position: 1,
    capability: "session.run", capability_version: 1, implementation: "docker-claude-print",
    state: "finished", capture: "full", started_at_ms: 1,
    output: {model_usage: {input_tokens: 17, output_tokens: 0, cost_usd: 0}},
  };
  const html = activityLogs("run", "", [
    call, {...call, id:2, reuses:1}, {...call, id:3, output:{}},
  ]);
  assert.match(html, /17 · reported for 1 of 2 calls/);
  assert.match(html, /Cost \(USD\)<\/dt><dd>0 · reported for 1 of 2 calls/);
  assert.match(html, /Cache read tokens<\/dt><dd>Unreported/);
});
