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
