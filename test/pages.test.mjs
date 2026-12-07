import test from "node:test";
import assert from "node:assert/strict";
import { detail, listing } from "../dist/pages.js";

test("older pages retain the selected status and opaque cursor", () => {
  const html = listing({ runs: [], next: "a & b" }, "failed");
  assert.match(html, /status=failed&amp;after=a\+%26\+b/);
});

test("recorded payloads render as inert text and parent runs link directly", () => {
  const html = detail({
    run: {
      id: "child",
      definition_id: "example",
      status: "failed",
      parent_run_id: "parent",
      root_run_id: "root",
      error: "<script>bad()</script>",
    },
    activities: [],
    interactions: [],
  });
  assert.match(html, /href="\/runs\/parent"/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("overview explains pending work using only daemon-reported availability", () => {
  const view = (activities, interactions = []) =>
    detail({
      run: { id: "r", root_run_id: "r", status: "waiting_activity" },
      activities,
      interactions,
    });
  const approval = view(
    [],
    [
      {
        id: "review",
        type: "approval",
        prompt: "Approve <release>?",
        expires_at: null,
      },
    ],
  );
  assert.match(approval, /Awaiting approval/);
  assert.match(approval, /Approve &lt;release&gt;/);
  for (const [availability, expected] of [
    [{ served: false }, "Waiting for a worker"],
    [{ served: true, served_by: "in_process" }, "Served by the daemon"],
    [{ served: true, served_by: "worker" }, "Served by a remote worker"],
    [{}, "Pending activity"],
  ]) {
    const html = view([
      { type: "report.generate", activities: 2, ...availability },
    ]);
    assert.ok(html.includes(expected));
    assert.match(html, /2 pending/);
    if (availability.served !== false)
      assert.doesNotMatch(html, /Waiting for a worker/);
  }
  assert.doesNotMatch(view([]), /class="pending-work"/);
});
