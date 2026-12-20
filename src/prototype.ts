import type { Effect } from "./logs.js";
import { captureReasons } from "./recording.js";
import { createHash } from "node:crypto";
import {
  type Detail,
  EngineError,
  query,
  messages,
  type Run,
  type RunPage,
} from "./engine.js";
import { catalog, type BundleSource } from "./bundles.js";
import {
  recordStage,
  layoutStages,
  type Stage,
  type StageEvent,
} from "./stages.js";

type Source = { socket: string; scope: string };
// Activity evidence is fetched only for the selected stage. Never cache
// retained payloads in a completed graph or expose non-full call fields.
export function describeCall(call: Effect) {
  const {
    id,
    activity_id,
    attempt_id,
    position,
    capability,
    state,
    capture,
    started_at_ms,
    finished_at_ms,
    reuses,
    implementation,
    rule,
    input_digest,
  } = call;
  return {
    id,
    activity_id,
    attempt_id,
    position,
    capability,
    state,
    capture,
    started_at_ms,
    finished_at_ms,
    reuses,
    implementation,
    rule,
    input_digest,
    reason: captureReasons[capture],
    ...(capture === "full"
      ? { input: call.input, output: call.output, failure: call.failure }
      : {}),
  };
}
export async function activityCalls(
  { socket, scope }: Source,
  run_id: string,
  activity_id: string,
) {
  const { calls } = await query<{ calls: Effect[] }>(
    socket,
    scope,
    "run.effects",
    { run_id, activity_id },
  );
  return calls.filter((c) => c.activity_id === activity_id).map(describeCall);
}
const cache = new Map<string, Awaited<ReturnType<typeof project>>>();

async function project(
  { socket, scope }: Source,
  run: Run,
  bundle: { name: string; version: unknown } | undefined,
) {
  const stages = new Map<string, Stage>();
  const events = [];
  let parentKey, itemKey;
  let title = bundle?.name || run.definition_id;
  const signal = AbortSignal.timeout(8000);
  for await (const msg of messages(
    socket,
    scope,
    "run.follow",
    { run_id: run.id, after_sequence: 0, until_settled: true },
    signal,
  )) {
    if (msg.type === "end") break;
    if (msg.type !== "event") continue;
    const e = msg.data as StageEvent & { created_at: string };
    const wf = e.payload?.workflow as { name?: string } | undefined;
    if (e.type === "workflow.started" && wf?.name) title = wf.name;
    if (e.type === "workflow.started" && run.parent_run_id) {
      parentKey = e.payload?.command_key;
      itemKey = e.payload?.item_key;
    }
    const stageId = recordStage(stages, e);
    events.push({
      stageId,
      interaction: e.type === "interaction.requested" && typeof e.payload?.interaction_id === "string"
        ? e.payload.interaction_id : undefined,
      attempt:
        typeof e.payload?.attempt_id === "string"
          ? e.payload.attempt_id
          : undefined,
      seq: e.sequence,
      kind: e.type,
      key: e.command_key,
      at: Date.parse(e.created_at),
    });
    if (e.sequence >= run.last_event_sequence) break;
  }
  if (!stages.size || events.length !== run.last_event_sequence)
    throw Error("Incomplete history");
  const lua = bundle
    ? (
        await query<BundleSource>(socket, scope, "bundle.get", {
          name: bundle.name,
          version: bundle.version,
        })
      ).source
    : "";
  const edges = [];
  const nodes = [];
  for (const { stage: t, position, parents } of layoutStages([
    ...stages.values(),
  ])) {
    for (const from of parents) edges.push({ from, to: t.id });
    const first = t.first.sequence,
      last = t.last.sequence;
    let input;
    if (t.id === "workflow.started" && run.input != null) {
      input = {
        prompt:
          typeof run.input === "string"
            ? run.input
            : JSON.stringify(run.input, null, 2),
      };
    }
    const failure = t.last.payload?.error as
      { code?: string; message?: string } | undefined;
    const error =
      failure && typeof failure.message === "string"
        ? { code: failure.code, message: failure.message }
        : undefined;
    const group =
      t.kind === "children"
        ? {
            count: t.first.payload?.item_count,
            completed: t.last.payload?.succeeded,
            failed: t.last.payload?.failed,
          }
        : undefined;
    nodes.push({
      activity: t.activity,
      error,
      group,
      id: t.id,
      kind: t.kind,
      name: t.name,
      label: t.name,
      status: t.status,
      first,
      last,
      x: position.x,
      y: position.y,
      time: events[last - 1].at - events[first - 1].at,
      input,
    });
  }
  return {
    source: run.id,
    parent: run.parent_run_id,
    root: run.root_run_id,
    parentKey,
    itemKey,
    version: bundle?.version,
    bundle: bundle?.name,
    title,
    product: "Explorer",
    status:
      run.status[0].toUpperCase() + run.status.slice(1).replaceAll("_", " "),
    events,
    nodes,
    edges,
    lua,
    initial: (
      nodes.find((n) => n.kind === "activity" && n.status === "Failed") ??
      nodes.find((n) => n.activity) ??
      nodes[0]
    ).id,
  };
}

// Only retain fields used for discovery. Never accumulate run inputs or results.
export async function runIndex(
  page: (after?: string) => Promise<RunPage>,
  bundles: Awaited<ReturnType<typeof catalog>>,
) {
  const names = new Map(bundles?.map((b) => [b.definition_id, b]));
  const seen = new Set<string>(),
    cursors = new Set<string>();
  const records = [];
  let after: string | undefined;
  for (;;) {
    const { runs, next } = await page(after);
    for (const r of runs) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      const bundle = names.get(r.definition_id);
      const start = Date.parse(r.created_at);
      records.push({
        ref: r.id,
        name: bundle?.name || r.definition_id,
        bundle: bundle?.name,
        version: bundle?.version,
        parent: r.parent_run_id,
        status:
          r.status.charAt(0).toUpperCase() +
          r.status.slice(1).replaceAll("_", " "),
        start,
        elapsed: Date.parse(r.updated_at) - start,
        sequence: r.last_event_sequence,
      });
    }
    if (!next) return records;
    if (cursors.has(next)) throw Error("Repeated run history cursor");
    cursors.add(next);
    after = next;
  }
}

// Keep the requested run available independently of the discovery page.
export async function liveRuns(
  src: Source,
  params: URLSearchParams,
  status: string,
) {
  const { socket, scope } = src;
  const after = params.get("after"),
    ref = params.get("ref");
  const { runs, next } = await query<RunPage>(socket, scope, "run.list", {
    status,
    limit: 50,
    ...(after ? { after } : {}),
  });
  const size = runs.length;
  if (ref && !runs.some((r) => r.id === ref)) {
    try {
      const { run } = await query<Detail>(socket, scope, "run.get", {
        run_id: ref,
      });
      if (run.id === ref) runs.push(run);
    } catch (error) {
      if (!(error instanceof EngineError && error.code === "not_found"))
        throw error;
    }
  }
  const keyFor = (r: Run) =>
    [socket, scope, r.id, r.last_event_sequence, r.status, r.updated_at].join(
      "/",
    );
  const keys = runs.map(keyFor);
  const includeIndex =
    params.get("review") === "1" && (after || next || status !== "all");
  const metadata = includeIndex ? await catalog(socket, scope) : undefined;
  const index = includeIndex
    ? await runIndex(
        (cursor) =>
          query<RunPage>(socket, scope, "run.list", {
            status: "all",
            limit: 50,
            ...(cursor ? { after: cursor } : {}),
          }),
        metadata ?? null,
      )
    : undefined;
  const revision = createHash("sha256")
    .update(JSON.stringify([keys, size, next, index]))
    .digest("hex");
  if (revision === params.get("version")) return { revision };
  const bundles =
    metadata === undefined ? await catalog(socket, scope) : metadata;
  let retry = false;
  async function entry(r: Run, i: number, key: string) {
    const bundle = bundles?.find((b) => b.definition_id === r.definition_id);
    try {
      if (!r.last_event_sequence) throw Error("Pending history");
      const item = cache.get(key) ?? (await project(src, r, bundle));
      if (["completed", "failed", "cancelled"].includes(r.status))
        cache.set(key, item);
      if (cache.size > 150) cache.delete(cache.keys().next().value!);
      return {
        ...item,
        revision: key.slice(socket.length + scope.length + 2),
        pinned: i >= size,
      };
    } catch {
      retry = true;
      return {
        source: r.id,
        parent: r.parent_run_id,
        title: bundle?.name || r.definition_id,
        status:
          r.status.charAt(0).toUpperCase() +
          r.status.slice(1).replaceAll("_", " "),
        unavailable: true,
        start: Date.parse(r.created_at),
        events: [],
        nodes: [],
        pinned: i >= size,
      };
    }
  }
  const data = [];
  for (const [i, r] of runs.entries()) data.push(await entry(r, i, keys[i]));
  // Filters and cursors scope discovery only. Fetch missing direct children
  // without recursively expanding descendants or listing them as search hits.
  if (status !== "all" || after || next) {
    const missing = new Map<string, number>();
    for (const d of data) {
      const count = d.nodes.reduce(
        (sum, n) => sum + Number(n.group?.count || 0),
        0,
      );
      const remaining =
        count - runs.filter((r) => r.parent_run_id === d.source).length;
      if (remaining > 0) missing.set(d.source, remaining);
    }
    const seen = new Set(runs.map((r) => r.id));
    let cursor: string | null = null;
    while (missing.size) {
      const page: RunPage = await query<RunPage>(socket, scope, "run.list", {
        status: "all",
        limit: 50,
        ...(cursor ? { after: cursor } : {}),
      });
      for (const child of page.runs) {
        const parent = child.parent_run_id;
        if (!parent || !missing.has(parent) || seen.has(child.id)) continue;
        seen.add(child.id);
        data.push(await entry(child, size, keyFor(child)));
        if (!["completed", "failed", "cancelled"].includes(child.status))
          retry = true;
        const left = missing.get(parent)! - 1;
        if (left) missing.set(parent, left);
        else missing.delete(parent);
      }
      if (!page.next || page.next === cursor) break;
      cursor = page.next;
    }
    if (
      runs.some(
        (r) =>
          missing.has(r.id) &&
          !["completed", "failed", "cancelled"].includes(r.status),
      )
    )
      retry = true;
  }
  return { revision: retry ? null : revision, data, next, index };
}
