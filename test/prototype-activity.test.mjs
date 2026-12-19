import { test } from "node:test";
import assert from "node:assert/strict";
import { describeCall } from "../dist/prototype.js";

test("activity responses enforce capture policy even when the source has values", () => {
  const values = {
    id: 0,
    attempt_id: "a",
    input: { prompt: "secret" },
    output: "private",
    failure: "sensitive",
  };
  for (const capture of ["metadata", "ceiling", "pruned", "unknown"]) {
    const record = describeCall({ ...values, capture });
    for (const key of ["input", "output", "failure"])
      assert(!Object.hasOwn(record, key));
    if (capture !== "unknown") assert.ok(record.reason);
  }
  const full = describeCall({ ...values, capture: "full", output: null });
  assert.equal(full.output, null);
  assert.deepEqual(full.input, values.input);
  assert.equal(full.failure, values.failure);
});
