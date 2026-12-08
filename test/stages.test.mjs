import assert from "node:assert/strict";
import test from "node:test";
import { recordStage, layoutStages } from "../dist/stages.js";

test("overlapping activities fork and rejoin, while retries retain one stage", () => {
  const stages = new Map();
  const events = [
    ["workflow.started"],
    ["activity.scheduled", "left"],
    ["activity.scheduled", "right"],
    ["activity.retry_scheduled", "left"],
    ["activity.completed", "right"],
    ["activity.completed", "left"],
    ["workflow.completed"],
  ];
  for (const [i, [type, id]] of events.entries()) {
    recordStage(stages, {
      type,
      sequence: i + 1,
      activity_id: id,
      command_key: id,
      payload: null,
    });
  }
  const [start, left, right, end] = layoutStages([...stages.values()]);
  assert.deepEqual(left.parents, [start.stage.id]);
  assert.deepEqual(right.parents, [start.stage.id]);
  assert.equal(left.position.y, right.position.y);
  assert.notEqual(left.position.x, right.position.x);
  assert.deepEqual(
    new Set(end.parents),
    new Set([left.stage.id, right.stage.id]),
  );
  assert.equal(left.stage.first.sequence, 2);
  assert.equal(left.stage.last.sequence, 6);
});
