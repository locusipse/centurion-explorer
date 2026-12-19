export interface StageEvent {
  sequence: number;
  type: string;
  command_key?: string;
  activity_id?: string;
  payload: Record<string, unknown> | null;
}

export interface Stage {
  id: string;
  name: string;
  kind: string;
  status: string;
  pending: boolean;
  first: StageEvent;
  last: StageEvent;
  input?: unknown;
  result?: unknown;
  activity?: string;
}

const statuses: Record<string, string> = {
  scheduled: "Scheduled",
  requested: "Waiting",
  retry_scheduled: "Waiting for retry",
  reconciliation_required: "Needs reconciliation",
  answered: "Answered",
  received: "Received",
  resolved: "Resolved",
  fired: "Fired",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Expired",
  timed_out: "Timed out",
  nondeterministic: "Nondeterministic",
};
const pending = new Set([
  "scheduled",
  "requested",
  "retry_scheduled",
  "reconciliation_required",
]);
export const finalEvents = new Set([
  "workflow.completed",
  "workflow.failed",
  "workflow.cancelled",
  "workflow.nondeterministic",
]);

export function recordStage(stages: Map<string, Stage>, event: StageEvent) {
  const [kind, action] = event.type.split(".");
  const start = event.type === "workflow.started";
  const end = finalEvents.has(event.type);
  const payload = event.payload ?? {};
  if (kind === "workflow" && !start && !end) return;
  const key = event.command_key || event.activity_id;
  if (!start && !end && !key) return;
  const id =
    start || end
      ? event.type
      : JSON.stringify([kind, event.activity_id || key]);
  const previous = stages.get(id);
  const stage = previous ?? {
    id,
    kind,
    name: start ? "Run started" : end ? "Run " + action : key!,
    first: event,
    last: event,
    status: "",
    pending: false,
  };
  stage.last = event;
  stage.status = start
    ? "Started"
    : (statuses[action] ?? action.replaceAll("_", " "));
  stage.pending = pending.has(action);
  if ("input" in payload) stage.input = payload.input;
  if (kind === "timer" && action === "scheduled") {
    const { duration_ms, fire_at } = payload;
    stage.input = { duration_ms, fire_at };
  }
  if ("result" in payload) stage.result = payload.result;
  if (event.activity_id) stage.activity = event.activity_id;
  stages.set(id, stage);
  return id;
}

// Connect each stage to the most recent completed stages on its execution paths.
// Concurrent intervals share a row and never imply an ordering between siblings.
export function layoutStages(stages: Stage[]) {
  const finished = stages
    .filter((s) => !s.pending)
    .sort((a, b) => a.last.sequence - b.last.sequence);
  const rows = new Map<string, number>();
  const widths: number[] = [];
  let frontier: Stage[] = [];
  let cursor = 0;
  return stages.map((stage) => {
    while (
      cursor < finished.length &&
      finished[cursor].last.sequence < stage.first.sequence
    ) {
      const settled = finished[cursor++];
      frontier = frontier.filter(
        (prev) => prev.last.sequence >= settled.first.sequence,
      );
      frontier.push(settled);
    }
    const row = frontier.reduce(
      (depth, prev) => Math.max(depth, (rows.get(prev.id) ?? 0) + 1),
      0,
    );
    const lane = widths[row] ?? 0;
    widths[row] = lane + 1;
    rows.set(stage.id, row);
    return {
      stage,
      position: { x: 34 + lane * 245, y: 22 + row * 104 },
      parents: frontier.map((s) => s.id),
    };
  });
}
