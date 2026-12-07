import assert from "node:assert/strict";
import test from "node:test";
import { activityLogs } from "../dist/logs.js";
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
  assert.match(html, /<pre>null<\/pre>/);
  assert.doesNotMatch(html, /<h4>output|<script>hidden/);
});
test("distinguishes missing daemon support from an empty filtered result", () => {
  assert.match(activityLogs("r", "", null), /does not provide/);
  assert.match(
    activityLogs("r", "a", []),
    /No recorded calls for this activity/,
  );
});
