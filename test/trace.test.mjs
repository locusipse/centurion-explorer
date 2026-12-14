import assert from "node:assert/strict";
import test from "node:test";
import { spanId, traceId, traceTemplate, traceUrl } from "../dist/trace.js";
import { describe } from "../dist/steps.js";
import { activityLogs } from "../dist/logs.js";

// A step links to its span (Centurion ADR-0120 section 4, change P-126): the ids are computed as Centurion computes them.

test("trace and span ids are the ones Centurion emits", () => {
  // The root of Centurion's own telemetry test, and the trace id its span carries.
  assert.equal(traceId("01980000-0000-7000-8000-0000000000ab"), "019800000000700080000000000000ab");
  assert.equal(traceId("not-a-uuid"), "2184a32a3bae6ad756d745ec8678ad6a");
  // SHA-256 of "attempt-1\n3": the call at position 2 of attempt-1.
  assert.equal(spanId("attempt-1", "run", 2), "2c6b8c6a94b6c77e");
  assert.equal(spanId("", "attempt-1", 2), "2c6b8c6a94b6c77e");
});

test("a trace link needs an http template naming {trace_id}, and is never made in hosted mode", () => {
  const url = "http://127.0.0.1:3000/explore?trace={trace_id}&span={span_id}";
  assert.equal(traceTemplate({ EXPLORER_TRACE_URL: url }), url);
  assert.equal(traceTemplate({}), undefined);
  assert.equal(traceTemplate({ EXPLORER_TRACE_URL: "http://x/{span_id}" }), undefined);
  assert.equal(traceTemplate({ EXPLORER_TRACE_URL: "javascript:{trace_id}" }), undefined);
  assert.equal(traceTemplate({ EXPLORER_TRACE_URL: url, EXPLORER_HOSTED_CONFIG: "/p.json" }), undefined);
  assert.equal(traceUrl(url, "01980000-0000-7000-8000-0000000000ab", "run", { attempt_id: "attempt-1", position: 2 }),
    "http://127.0.0.1:3000/explore?trace=019800000000700080000000000000ab&span=2c6b8c6a94b6c77e");
  assert.equal(traceUrl(undefined, "r", "r", { attempt_id: "a", position: 0 }), undefined);
});

const call = (id, activity, capability, input, output, over = {}) => ({
  id, activity_id: activity, attempt_id: "attempt-" + activity, position: id, capability, capability_version: 1,
  implementation: "x", rule: "r", state: "finished", capture: "full", started_at_ms: 1_000, finished_at_ms: 1_500,
  input_digest: "d", input, output, ...over,
});

test("a step links to the span of the call its line describes", () => {
  const calls = [
    call(0, "c", "process.exec", { argv: ["git", "ls-files"] }, { exit_status: 0 }),
    call(1, "c", "process.exec", { argv: ["make", "test"] }, { exit_status: 0 }),
    call(2, "a", "agent.run", { prompt: "[stage:build] x" }, { outcome: "completed" }),
  ];
  const steps = describe(calls, (each) => "http://t/" + each.attempt_id + "/" + each.position);
  assert.equal(steps.c.trace_url, "http://t/attempt-c/1");
  assert.equal(steps.a.trace_url, "http://t/attempt-a/2");
  assert.equal(describe(calls).c.trace_url, undefined);
});

test("the activity logs page lists an agent call's tool uses and links each call to its span", () => {
  const agent = call(4, "a", "agent.run", { prompt: "x" }, {
    outcome: "blocked",
    tools: [
      { tool: "Read", target: "a.txt", status: "ran" },
      { tool: "Write", target: "/tmp/<x>.txt", status: "denied" },
      { tool: "Grep", target: "TODO in src", status: "failed" },
    ],
    tools_truncated: true,
  });
  const page = activityLogs("r", "a", [agent], undefined, [], new Set(), () => "http://t/span");
  assert.match(page, /<h4>Tool uses<\/h4>/);
  assert.match(page, /<code>Read a\.txt<\/code><span class="status" data-state="completed">ran<\/span>/);
  assert.match(page, /<code>Write \/tmp\/&lt;x&gt;\.txt<\/code><span class="status" data-state="failed">denied<\/span>/);
  assert.match(page, /More tools were used than were recorded/);
  assert.match(page, /<a class="trace-link" href="http:\/\/t\/span" target="_blank" rel="noopener noreferrer">trace ↗<\/a>/);
  const plain = activityLogs("r", "a", [call(5, "a", "agent.run", { prompt: "x" }, { outcome: "completed" })]);
  assert.doesNotMatch(plain, /Tool uses|trace-link/);
});
