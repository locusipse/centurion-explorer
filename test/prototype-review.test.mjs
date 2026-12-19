import { test } from "node:test";
import assert from "node:assert/strict";
import { runIndex } from "../dist/prototype.js";
test("history index follows cursors, deduplicates and excludes payloads", async () => {
  const run = {
    id: "a",
    status: "completed",
    definition_id: "def",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:01Z",
    input: "private",
    result: "private",
    error: "private",
  };
  const entries = await runIndex(
    async (after) =>
      after
        ? { runs: [run, { ...run, id: "b", parent_run_id: "a" }], next: null }
        : { runs: [run], next: "more" },
    [{ definition_id: "def", name: "Example", version: 4 }],
  );
  assert.deepEqual(
    entries.map((x) => x.ref),
    ["a", "b"],
  );
  assert.equal(entries[1].parent, "a");
  assert.equal(entries[1].version, 4);
  assert.equal(entries[0].elapsed, 1000);
  assert(!JSON.stringify(entries).includes("private"));
});
test("a looping cursor cannot yield incomplete counts", async () => {
  await assert.rejects(
    runIndex(async () => ({ runs: [], next: "same" }), null),
    /Repeated/,
  );
});
