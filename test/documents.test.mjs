import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { originStage, receipt, verified } from "../dist/documents.js";

test("document links require matching bytes from the named earlier activity attempt", async () => {
  const text = "threshold ≥ 80\r\n";
  const doc = {
    name: "plan.txt",
    text,
    sha256: createHash("sha256").update(text).digest("hex"),
  };
  const producer = {
    activity: "p",
    last: {
      type: "activity.completed",
      sequence: 3,
      payload: {
        attempt_id: "a2",
        result: { document_receipt_v1: { outputs: [doc] } },
      },
    },
  };
  const consumer = { first: { sequence: 4 } };
  const input = { ...doc, source: { activity_id: "p", attempt_id: "a2" } };
  assert.equal(await verified(input), true);
  assert.equal(await verified({ ...input, text: text.trim() }), false);
  assert.equal(originStage(input, consumer, [producer], {}), producer);
  for (const overrides of [
    { source: { activity_id: "p", attempt_id: "a1" } },
    { name: "other" },
    { text: "new" },
    { sha256: "0".repeat(64) },
  ])
    assert.equal(
      originStage({ ...input, ...overrides }, consumer, [producer], {}),
      undefined,
    );
  assert.equal(
    originStage(input, { first: { sequence: 2 } }, [producer], {}),
    undefined,
  );
  assert.equal(
    receipt({
      ...producer,
      last: { ...producer.last, type: "activity.failed" },
    }),
    undefined,
  );
  const start = { first: { type: "workflow.started", sequence: 1 } };
  assert.equal(
    originStage({ ...doc, source: "run-input" }, consumer, [start], {
      documents_v1: [doc],
    }),
    start,
  );
  assert.equal(
    originStage({ ...doc, source: "run-input" }, consumer, [start], {
      documents_v1: [],
    }),
    undefined,
  );
});
