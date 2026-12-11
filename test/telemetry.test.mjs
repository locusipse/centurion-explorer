import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { routes, routeTemplate } from "../dist/server.js";
import { bucketBounds, exportSettings, percentile95, SpanKind, Telemetry, windowMs } from "../dist/telemetry.js";
import { measurementsPage, proposedBudgets } from "../dist/measurements.js";
import { generateKeyPair, exportJWK } from "jose";
import { request } from "node:http";
import { fakeDaemon } from "./fake-daemon.mjs";

// Explorer's service telemetry (EX22, Explorer ADR 0004, change P-82): hand-written OTLP JSON over fetch, on only with
// OTEL_EXPORTER_OTLP_ENDPOINT, loopback only unless CENTURION_OTLP_ALLOW_REMOTE=1 (engine ADR-0104). A fake collector
// receives what the service posts; each instrument, span and log record is checked by name and attributes.

const fakeCenturiond = new URL("./fake-centuriond.mjs", import.meta.url).pathname;

/** An OTLP/HTTP collector on loopback that keeps every body it receives and counts every connection. */
async function collector() {
  const received = [];
  let connections = 0;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    received.push({ path: req.url, type: req.headers["content-type"], body: JSON.parse(body) });
    res.writeHead(200, { "Content-Type": "application/json" }).end("{}");
  });
  server.on("connection", () => connections++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = "http://127.0.0.1:" + server.address().port;
  const bodies = (path) => received.filter((r) => r.path === path).map((r) => r.body);
  return {
    endpoint, received,
    get connections() { return connections; },
    spans: () => bodies("/v1/traces").flatMap((b) => b.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans))),
    logs: () => bodies("/v1/logs").flatMap((b) => b.resourceLogs.flatMap((r) => r.scopeLogs.flatMap((s) => s.logRecords))),
    /** The last batch's metrics, by name. */
    metrics: () => {
      const last = bodies("/v1/metrics").at(-1);
      return new Map((last?.resourceMetrics[0].scopeMetrics[0].metrics ?? []).map((m) => [m.name, m]));
    },
    resources: () => received.map((r) => Object.values(r.body)[0][0].resource),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const attrs = (list) => Object.fromEntries((list ?? []).map(({ key, value }) => [key, Object.values(value)[0]]));
const points = (metric) => (metric?.histogram ?? metric?.sum ?? metric?.gauge)?.dataPoints ?? [];

async function until(check, what) {
  for (let i = 0; i < 200; i++) {
    const found = await check();
    if (found) return found;
    await sleep(25);
  }
  assert.fail("timed out waiting for " + what);
}

async function service(env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  let stderr = "";
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SCOPE: "local", EXPLORER_HOSTED_CONFIG: "", EXPLORER_CENTURION: "",
      EXPLORER_CENTURION_STORE: "", OTEL_EXPORTER_OTLP_ENDPOINT: "", OTEL_SDK_DISABLED: "", OTEL_SERVICE_NAME: "",
      CENTURION_OTLP_ALLOW_REMOTE: "", ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  web.stderr.on("data", (chunk) => (stderr += chunk));
  for (let i = 0; i < 100; i++) {
    if (web.exitCode !== null) throw Error("the service exited: " + stderr);
    try {
      await fetch(origin + "/style.css");
      break;
    } catch {
      await sleep(50);
    }
  }
  return {
    origin,
    get stderr() { return stderr; },
    get: async (path) => {
      const res = await fetch(origin + path);
      await res.text();
      return res.status;
    },
    close: async () => {
      web.kill();
      await once(web, "exit");
    },
  };
}

const record = (id) => ({
  id, definition_id: "wf", status: "waiting_user", parent_run_id: null, root_run_id: id,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});

test("the settings: off without an endpoint or when disabled; https and remote refused unless opted in", () => {
  assert.deepEqual(exportSettings({}), { state: "off" });
  assert.deepEqual(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "" }), { state: "off" });
  assert.deepEqual(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318", OTEL_SDK_DISABLED: "true" }), { state: "off" });
  for (const endpoint of ["http://localhost:4318", "http://127.0.0.1:4318/", "http://127.9.8.7:4318", "http://[::1]:4318"])
    assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint }).state, "on", endpoint);
  assert.deepEqual(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318/" }),
    { state: "on", endpoint: "http://localhost:4318", service: "centurion-explorer" });
  assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318", OTEL_SERVICE_NAME: "x" }).service, "x");
  assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://localhost:4318" }).state, "refused");
  assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "https://localhost:4318", CENTURION_OTLP_ALLOW_REMOTE: "1" }).state, "refused");
  assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: "not a url" }).state, "refused");
  for (const endpoint of ["http://collector.example:4318", "http://10.0.0.5:4318", "http://128.0.0.1:4318", "http://localhost.example:4318"]) {
    assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint }).state, "refused", endpoint);
    assert.equal(exportSettings({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, CENTURION_OTLP_ALLOW_REMOTE: "1" }).state, "on", endpoint);
  }
});

test("off or refused, nothing is recorded or sent; refused is reported once", async () => {
  for (const settings of [{ state: "off" }, { state: "refused", reason: "the endpoint is not loopback" }]) {
    const sent = [];
    const reports = [];
    const t = new Telemetry();
    t.start(settings, { send: async (url, body) => (sent.push(url, body), 200), report: (line) => reports.push(line), intervalMs: 10 });
    assert.equal(t.on, false);
    t.record("http.server.duration", "ms", 5);
    t.add("explorer.sse.open", "{stream}", 1);
    t.log("info", "explorer.daemon", "daemon connected");
    t.startSpan("GET /runs", SpanKind.server).end();
    await t.flush();
    await sleep(50);
    await t.stop();
    assert.deepEqual(sent, []);
    assert.equal(reports.length, settings.state === "refused" ? 1 : 0);
    if (reports.length) assert.match(reports[0], /refused: the endpoint is not loopback; nothing is sent/);
  }
});

test("a failed post is dropped, reported at most once a minute, and not retried", async () => {
  let posts = 0;
  const reports = [];
  const t = new Telemetry();
  t.start({ state: "on", endpoint: "http://127.0.0.1:1", service: "centurion-explorer" },
    { send: async () => (posts++, 503), report: (line) => reports.push(line), intervalMs: 60000 });
  t.log("warn", "explorer.http", "request failed upstream", { code: "unavailable" });
  await t.flush();
  const first = posts;
  assert.equal(first, 2, "metrics and logs, once each");
  await t.flush();
  assert.equal(posts, first + 1, "the dropped log batch is not sent again; only the metrics go");
  assert.equal(reports.length, 1);
  assert.match(reports[0], /failed: HTTP 503; the batch is dropped/);
  await t.stop();
});

test("a log record carries the trace and span ids of the span it was written in; a full queue drops the oldest", async () => {
  const bodies = [];
  const t = new Telemetry();
  t.start({ state: "on", endpoint: "http://127.0.0.1:1", service: "centurion-explorer" },
    { send: async (url, body) => (bodies.push([url, JSON.parse(body)]), 200), intervalMs: 60000 });
  const span = t.startSpan("GET /runs/:id", SpanKind.server, { run_id: "r1" });
  t.within(span, () => t.log("info", "explorer.daemon", "daemon connected", { connections: 1 }));
  for (let i = 0; i < 2050; i++) t.log("debug", "explorer.test", "filler", { i });
  span.end({ "http.response.status_code": 200 });
  await t.flush();
  const logs = bodies.find(([url]) => url.endsWith("/v1/logs"))[1].resourceLogs[0].scopeLogs[0].logRecords;
  assert.equal(logs.length, 2048);
  assert.equal(attrs(logs[0].attributes).i, "2", "the three oldest records were dropped");
  await t.stop();

  const t2 = new Telemetry();
  const sent = [];
  t2.start({ state: "on", endpoint: "http://127.0.0.1:1", service: "centurion-explorer" },
    { send: async (url, body) => (sent.push([url, JSON.parse(body)]), 200), intervalMs: 60000 });
  const outer = t2.startSpan("GET /runs/:id", SpanKind.server);
  t2.within(outer, () => t2.log("info", "explorer.daemon", "daemon connected", { connections: 1 }));
  outer.end();
  await t2.flush();
  const [record] = sent.find(([url]) => url.endsWith("/v1/logs"))[1].resourceLogs[0].scopeLogs[0].logRecords;
  assert.equal(record.traceId, outer.traceId);
  assert.equal(record.spanId, outer.spanId);
  assert.equal(record.severityNumber, 9);
  assert.equal(record.severityText, "INFO");
  assert.deepEqual(record.body, { stringValue: "daemon connected" });
  assert.deepEqual(attrs(record.attributes), { component: "explorer.daemon", connections: "1" });
  await t2.stop();
});

test("every route has a template its example is measured by, and no template is a path", () => {
  for (const route of routes) {
    assert.equal(routeTemplate(route.example), route.template, route.name);
    assert.doesNotMatch(route.template, /r1|\/b\/1|0{64}/, route.name);
  }
  assert.equal(routeTemplate("/runs/some-run/flow"), "/runs/:id/flow");
  assert.equal(routeTemplate("/no/such/page"), "unmatched");
});

test("no OpenTelemetry npm package is a dependency", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const lock = await readFile(new URL("../package-lock.json", import.meta.url), "utf8");
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) assert.doesNotMatch(name, /opentelemetry/i);
  assert.doesNotMatch(lock, /@opentelemetry\//);
});

test("with no endpoint the service sends nothing", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-otel-");
  const socket = join(dir, "d.sock");
  const daemon = await fakeDaemon(socket, { runs: [record("r1")] });
  const sink = await collector();
  const web = await service({ EXPLORER_SOCKET: socket });
  try {
    assert.equal(await web.get("/runs"), 200);
    assert.equal(await web.get("/runs/nope"), 404);
    await sleep(1500);
    assert.equal(sink.connections, 0);
    assert.deepEqual(sink.received, []);
    assert.equal(web.stderr, "");
  } finally {
    await web.close();
    daemon.close();
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a remote endpoint is refused once on stderr and nothing is sent", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-otel-");
  const socket = join(dir, "d.sock");
  const daemon = await fakeDaemon(socket, { runs: [record("r1")] });
  const web = await service({ EXPLORER_SOCKET: socket, OTEL_EXPORTER_OTLP_ENDPOINT: "http://192.0.2.1:4318" });
  try {
    assert.equal(await web.get("/runs"), 200);
    await sleep(1200);
    assert.equal(web.stderr.match(/telemetry export refused/g)?.length, 1, web.stderr);
    assert.doesNotMatch(web.stderr, /export to .* failed/);
  } finally {
    await web.close();
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("with a loopback endpoint the instruments, spans and logs arrive with their names and attributes", { timeout: 60000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-otel-");
  const socket = join(dir, "d.sock");
  const state = { daemon: true, runs: [record("r1")] };
  let daemon = await fakeDaemon(socket, state);
  const sink = await collector();
  const web = await service({ EXPLORER_SOCKET: socket, OTEL_EXPORTER_OTLP_ENDPOINT: sink.endpoint + "/" });
  try {
    assert.equal(await web.get("/runs"), 200);
    assert.equal(await web.get("/runs/r1"), 200);
    assert.equal(await web.get("/runs/nope"), 404);

    // An open event stream counts in explorer.sse.open until it closes.
    const stream = new AbortController();
    const events = await fetch(web.origin + "/runs/r1/events", { signal: stream.signal });
    assert.equal(events.headers.get("content-type"), "text/event-stream");
    const open = () => points(sink.metrics().get("explorer.sse.open"))[0]?.asInt;
    await until(() => open() === "1", "one open stream");
    stream.abort();
    await until(() => open() === "0", "the stream closed");

    // The daemon goes and comes back.
    daemon.close();
    assert.equal(await web.get("/runs"), 503);
    daemon = await fakeDaemon(socket, state);
    assert.equal(await web.get("/runs"), 200);

    const logs = await until(() => {
      const all = sink.logs();
      return all.some((l) => l.body.stringValue === "daemon back") && all;
    }, "the daemon's logs");
    const metrics = await until(() => {
      const m = sink.metrics();
      return points(m.get("http.server.duration")).some((p) => attrs(p.attributes)["http.response.status_code"] === "503") && m;
    }, "the 503's duration");

    // The resource is the service.
    for (const resource of sink.resources()) assert.deepEqual(attrs(resource.attributes), { "service.name": "centurion-explorer" });
    assert.ok(sink.received.every((r) => r.type === "application/json"));

    // http.server.duration: by route template, method and status, never the path or the run.
    const http = metrics.get("http.server.duration");
    assert.equal(http.unit, "ms");
    assert.equal(http.histogram.aggregationTemporality, 2);
    const series = points(http).map((p) => attrs(p.attributes));
    for (const want of [
      { "http.route": "/runs", "http.request.method": "GET", "http.response.status_code": "200" },
      { "http.route": "/runs/:id", "http.request.method": "GET", "http.response.status_code": "200" },
      { "http.route": "/runs/:id", "http.request.method": "GET", "http.response.status_code": "404" },
      { "http.route": "/runs/:id/events", "http.request.method": "GET", "http.response.status_code": "200" },
      { "http.route": "/runs", "http.request.method": "GET", "http.response.status_code": "503" },
    ]) assert.ok(series.some((s) => JSON.stringify(s) === JSON.stringify(want)), JSON.stringify(want));
    const point = points(http).find((p) => attrs(p.attributes)["http.route"] === "/runs/:id" && attrs(p.attributes)["http.response.status_code"] === "200");
    assert.equal(point.count, "1");
    assert.equal(point.bucketCounts.length, point.explicitBounds.length + 1);
    assert.equal(point.bucketCounts.reduce((a, b) => a + Number(b), 0), 1);

    // explorer.socket.duration: by daemon operation and outcome.
    const socketSeries = points(metrics.get("explorer.socket.duration")).map((p) => attrs(p.attributes));
    for (const want of [
      { operation: "run.list", outcome: "ok" }, { operation: "run.get", outcome: "ok" }, { operation: "run.get", outcome: "not_found" },
      { operation: "run.follow", outcome: "cancelled" },
    ]) assert.ok(socketSeries.some((s) => s.operation === want.operation && s.outcome === want.outcome), JSON.stringify(want));
    assert.ok(socketSeries.some((s) => s.outcome === "failed"), "a read the lost daemon could not answer");
    assert.equal(metrics.get("explorer.socket.duration").unit, "ms");

    // Metric attributes never carry a run id or a path.
    const metricText = JSON.stringify([...metrics.values()]);
    assert.doesNotMatch(metricText, /"r1"|nope|\/runs\/r1/);

    // The process gauges.
    assert.equal(metrics.get("explorer.sse.open").sum.isMonotonic, false);
    assert.equal(metrics.get("explorer.eventloop.lag").unit, "ms");
    assert.ok(typeof points(metrics.get("explorer.eventloop.lag"))[0].asDouble === "number");
    for (const name of ["process.memory.heap", "process.memory.rss"]) {
      assert.equal(metrics.get(name).unit, "By");
      assert.ok(Number(points(metrics.get(name))[0].asInt) > 0, name);
    }

    // One server span per request, with a child span per daemon operation in its trace.
    const spans = sink.spans();
    const server = spans.find((s) => s.name === "GET /runs/:id" && attrs(s.attributes)["http.response.status_code"] === "200");
    assert.equal(server.kind, 2);
    assert.equal(attrs(server.attributes).run_id, "r1");
    assert.equal(attrs(server.attributes)["http.route"], "/runs/:id");
    assert.match(server.traceId, /^[0-9a-f]{32}$/);
    assert.match(server.spanId, /^[0-9a-f]{16}$/);
    const children = spans.filter((s) => s.parentSpanId === server.spanId);
    assert.ok(children.some((s) => s.name === "run.get" && s.kind === 3 && s.traceId === server.traceId &&
      attrs(s.attributes)["explorer.daemon.outcome"] === "ok"), JSON.stringify(children));
    const missing = spans.find((s) => s.name === "GET /runs/:id" && attrs(s.attributes)["http.response.status_code"] === "404");
    assert.ok(spans.some((s) => s.parentSpanId === missing.spanId && s.name === "run.get" && s.status.code === 2));

    // Logs: connected, the failed request with its operation and code inside its span, lost and back, in that order.
    const messages = logs.map((l) => l.body.stringValue);
    assert.deepEqual(messages.filter((m) => m.startsWith("daemon ")), ["daemon connected", "daemon lost", "daemon back"]);
    const failed = logs.find((l) => l.body.stringValue === "request failed upstream" && attrs(l.attributes).code === "not_found");
    assert.deepEqual(attrs(failed.attributes), { component: "explorer.http", route: "/runs/:id", operation: "run.get", code: "not_found" });
    assert.equal(failed.severityText, "WARN");
    assert.equal(failed.traceId, missing.traceId);
    assert.equal(failed.spanId, missing.spanId);
    const lost = logs.find((l) => l.body.stringValue === "daemon lost");
    assert.equal(attrs(lost.attributes).component, "explorer.daemon");
    assert.ok(["run.list", "bundle.list"].includes(attrs(lost.attributes).operation));
    assert.equal(attrs(lost.attributes).code, "failed");
  } finally {
    await web.close();
    daemon.close();
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("starting and holding centuriond is logged, and the hold is measured", { timeout: 60000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-otel-");
  const database = join(dir, "runs.db");
  const command = join(dir, "centuriond");
  await writeFile(command, "#!/bin/sh\nexec \"" + process.execPath + "\" \"" + fakeCenturiond + "\" \"$@\"\n");
  await chmod(command, 0o755);
  const sink = await collector();
  const web = await service({ EXPLORER_SOCKET: "", EXPLORER_DAEMON_COMMAND: command, EXPLORER_CENTURION_DATABASE: database,
    OTEL_EXPORTER_OTLP_ENDPOINT: sink.endpoint });
  try {
    assert.equal(await web.get("/runs"), 200);
    const logs = await until(() => {
      const all = sink.logs();
      return all.some((l) => l.body.stringValue === "daemon held") && all;
    }, "the hold's log");
    const started = logs.find((l) => l.body.stringValue === "daemon started");
    assert.equal(attrs(started.attributes).component, "explorer.daemon");
    assert.equal(attrs(started.attributes).idle_exit, "5m");
    const held = logs.find((l) => l.body.stringValue === "daemon held");
    assert.equal(attrs(held.attributes).hold_id, "hold-1");
    assert.equal(attrs(held.attributes).connections, "1");
    await until(() => points(sink.metrics().get("explorer.socket.duration"))
      .some((p) => attrs(p.attributes).operation === "daemon.hold" && attrs(p.attributes).outcome === "ok"), "the hold's duration");
  } finally {
    await web.close();
    const pids = (await readFile(database + ".events", "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l).pid);
    for (const pid of new Set(pids)) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    await sleep(100);
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

// The measurements page (EX24, Explorer ADR 0004 decision 5, proposed): GET /telemetry, local mode only, the service's own
// aggregates over the last five minutes of the instruments it exports, whether or not export is on.

/** The values a measurements page shows: `{ streams, heap-latest, ..., routes: { template: { count, p95 } }, time, export }`. */
function readPage(html) {
  const cells = (text) => Object.fromEntries([...text.matchAll(/data-measure="([^"]+)" data-value="([^"]+)"/g)].map(([, k, v]) => [k, v]));
  const routes = Object.fromEntries([...html.matchAll(/<tr data-route="([^"]+)">(.*?)<\/tr>/g)].map(([, route, row]) => [route, cells(row)]));
  const process = cells(html.split("<h2>Route latency</h2>")[0]);
  return { ...process, routes, time: /data-sample-time="(\d+)"/.exec(html)?.[1], export: /data-export="(on|off)"/.exec(html)?.[1] };
}

/** The test's own 95th percentile of a histogram in the exported buckets: the bound that holds rank ceil(0.95 n), capped at max. */
function p95(buckets, bounds, count, max) {
  const rank = Math.ceil(0.95 * count);
  let seen = 0;
  for (let i = 0; i < bounds.length; i++) {
    seen += buckets[i];
    if (seen >= rank) return Math.min(bounds[i], max);
  }
  return max;
}

test("percentile95 is the bucket bound that holds the 95th percentile, never above the largest value", () => {
  const buckets = (values) => {
    const counts = new Array(bucketBounds.length + 1).fill(0);
    for (const v of values) {
      const i = bucketBounds.findIndex((b) => v <= b);
      counts[i === -1 ? bucketBounds.length : i]++;
    }
    return counts;
  };
  const values = [...Array(19).fill(3), 40];
  assert.equal(percentile95(buckets(values), 20, 40), 5, "19 of 20 are at most 5 ms");
  const tail = [...Array(18).fill(3), 40, 41];
  assert.equal(percentile95(buckets(tail), 20, 41), 41, "rank 19 falls in the 50 ms bucket, capped at the largest value");
  assert.equal(percentile95(buckets([70000]), 1, 70000), 70000, "past the last bound it is the largest value");
  assert.equal(percentile95(buckets([0.4]), 1, 0.4), 0.4);
});

test("measuring keeps five minutes of route durations, streams and samples, with export off", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000_000 });
  const tel = new Telemetry();
  tel.record("http.server.duration", "ms", 4, { "http.route": "/runs" });
  assert.deepEqual(tel.measurements(), { streams: 0, routes: [] }, "nothing is kept before measure");
  tel.measure({ intervalMs: 60000 });
  assert.equal(tel.on, false);
  for (let i = 0; i < 19; i++) tel.record("http.server.duration", "ms", 3, { "http.route": "/runs", "http.request.method": "GET" });
  tel.record("http.server.duration", "ms", 40, { "http.route": "/runs", "http.request.method": "GET", "http.response.status_code": 503 });
  tel.record("http.server.duration", "ms", 12, { "http.route": "/runs/:id" });
  tel.record("explorer.socket.duration", "ms", 99, { operation: "run.get" });
  tel.add("explorer.sse.open", "{stream}", 1);
  tel.add("explorer.sse.open", "{stream}", 1);
  tel.add("explorer.sse.open", "{stream}", -1);
  await tel.flush();
  let view = tel.measurements();
  assert.deepEqual(view.routes, [{ route: "/runs", count: 20, p95: 5 }, { route: "/runs/:id", count: 1, p95: 12 }]);
  assert.equal(view.streams, 1);
  assert.equal(view.latest, undefined, "flush with export off takes no sample");

  // Four minutes later a new request lands in a new slot; six minutes after the first ones, they have left the window.
  t.mock.timers.tick(4 * 60_000);
  tel.record("http.server.duration", "ms", 700, { "http.route": "/runs" });
  assert.deepEqual(tel.measurements().routes[0], { route: "/runs", count: 21, p95: 50 }, "rank 20 of 21 is in the 50 ms bucket");
  t.mock.timers.tick(2 * 60_000);
  view = tel.measurements();
  assert.deepEqual(view.routes, [{ route: "/runs", count: 1, p95: 700 }]);
  assert.equal(windowMs, 300000);
  await tel.stop();
});

test("the page shows each value with its proposed budget, and says when nothing was sampled yet", () => {
  const empty = measurementsPage({ streams: 0, routes: [] }, false);
  assert.match(empty, /No sample yet/);
  assert.match(empty, /No request in the last five minutes/);
  assert.match(empty, /Proposed, pending the owner/);
  assert.equal(readPage(empty).export, "off");
  const html = measurementsPage({
    streams: 2,
    routes: [{ route: "/runs", count: 3, p95: 85.8 }, { route: "/runs/:id/events", count: 1, p95: 300 }],
    latest: { time: 1765480000000000000n, heap: 10 * 1024 * 1024, rss: 100 * 1024 * 1024, lag: 12.5 },
    peak: { heap: 20 * 1024 * 1024, rss: 300 * 1024 * 1024, lag: 27.75 },
  }, true);
  const page = readPage(html);
  assert.equal(page.export, "on");
  assert.equal(page.time, "1765480000000000000");
  assert.deepEqual({ streams: page.streams, rss: page["rss-peak"], lag: page["lag-peak"] }, { streams: "2", rss: String(300 * 1024 * 1024), lag: "27.75" });
  assert.deepEqual(page.routes["/runs"], { count: "3", p95: "85.8" });
  assert.match(html, /data-measure="p95" data-value="85.8">85.8 ms<\/td><td data-budget="250">≤ 250.0 ms \(within\)/);
  assert.match(html, /data-value="300">300.0 ms<\/td><td data-budget="250">≤ 250.0 ms \(over\)/);
  assert.match(html, /data-measure="rss-peak" data-value="314572800">300.0 MiB<\/td><td data-budget="268435456">≤ 256.0 MiB \(over\)/);
  assert.match(html, /data-measure="lag-peak" data-value="27.75">27.8 ms<\/td><td data-budget="100">≤ 100.0 ms \(within\)/);
  assert.deepEqual(proposedBudgets, { routeP95Ms: 250, rssPeakBytes: 268435456, lagPeakMs: 100 });
});

test("GET /telemetry shows the values the collector recorded, value by value", { timeout: 60000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-otel-");
  const socket = join(dir, "d.sock");
  // With the daemon's operations the event stream follows the run and stays open until the test closes it.
  const daemon = await fakeDaemon(socket, { daemon: true, runs: [record("r1"), record("r2")] });
  const sink = await collector();
  const web = await service({ EXPLORER_SOCKET: socket, OTEL_EXPORTER_OTLP_ENDPOINT: sink.endpoint });
  const stream = new AbortController();
  try {
    const wanted = { "/runs": 0, "/runs/:id": 0, "/runs/:id/flow": 0, "/style.css": 1 };
    for (let i = 0; i < 6; i++) {
      assert.equal(await web.get("/runs"), 200);
      assert.equal(await web.get(i % 2 ? "/runs/r1" : "/runs/r2"), 200);
      wanted["/runs"]++;
      wanted["/runs/:id"]++;
    }
    assert.equal(await web.get("/runs/nope"), 404);
    wanted["/runs/:id"]++;
    assert.equal(await web.get("/runs/r1/flow"), 200);
    wanted["/runs/:id/flow"]++;
    const events = await fetch(web.origin + "/runs/r1/events", { signal: stream.signal });
    assert.equal(events.status, 200);

    // Every request so far has reached the collector, and the open stream with it.
    const byRoute = (metrics) => {
      const merged = {};
      for (const point of points(metrics.get("http.server.duration"))) {
        const route = attrs(point.attributes)["http.route"];
        const m = (merged[route] ??= { count: 0, max: -Infinity, buckets: new Array(point.bucketCounts.length).fill(0), bounds: point.explicitBounds });
        m.count += Number(point.count);
        m.max = Math.max(m.max, point.max);
        point.bucketCounts.forEach((n, i) => (m.buckets[i] += Number(n)));
      }
      return merged;
    };
    const exported = await until(() => {
      const metrics = sink.metrics();
      const routes = byRoute(metrics);
      const done = Object.entries(wanted).every(([route, n]) => routes[route]?.count === n) &&
        points(metrics.get("explorer.sse.open"))[0]?.asInt === "1";
      return done && routes;
    }, "every request at the collector");

    const res = await fetch(web.origin + "/telemetry");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /text\/html/);
    const page = readPage(await res.text());
    assert.equal(page.export, "on");

    // Route latency: the same count and p95 as the collector's histograms, merged by route template.
    assert.deepEqual(Object.keys(page.routes).sort(), Object.keys(wanted).sort());
    for (const [route, m] of Object.entries(exported)) {
      assert.equal(page.routes[route].count, String(m.count), route);
      assert.equal(page.routes[route].p95, String(p95(m.buckets, m.bounds, m.count, m.max)), route);
    }

    // Open streams, and the last sample of heap, RSS and lag: the batch at the collector that carries that sample.
    assert.equal(page.streams, "1");
    const gaugesAt = (batch) => Object.fromEntries(batch.resourceMetrics[0].scopeMetrics[0].metrics.filter((m) => m.gauge)
      .map((m) => [m.name, m.gauge.dataPoints[0]]));
    const batches = () => sink.received.filter((r) => r.path === "/v1/metrics").map((r) => gaugesAt(r.body));
    const same = await until(() => batches().find((g) => g["process.memory.rss"]?.timeUnixNano === page.time), "the page's sample at the collector");
    assert.equal(page["heap-latest"], same["process.memory.heap"].asInt);
    assert.equal(page["rss-latest"], same["process.memory.rss"].asInt);
    assert.equal(page["lag-latest"], String(same["explorer.eventloop.lag"].asDouble));

    // The peaks: the largest of every sample the collector received up to that one.
    const upTo = batches().filter((g) => g["process.memory.rss"] && BigInt(g["process.memory.rss"].timeUnixNano) <= BigInt(page.time));
    assert.ok(upTo.length >= 1);
    const peak = (name, field) => Math.max(...upTo.map((g) => Number(g[name][field])));
    assert.equal(page["heap-peak"], String(peak("process.memory.heap", "asInt")));
    assert.equal(page["rss-peak"], String(peak("process.memory.rss", "asInt")));
    assert.equal(page["lag-peak"], String(peak("explorer.eventloop.lag", "asDouble")));
  } finally {
    stream.abort();
    await web.close();
    daemon.close();
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("with export off GET /telemetry still shows the measurements, and nothing is sent", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-otel-");
  const socket = join(dir, "d.sock");
  const daemon = await fakeDaemon(socket, { runs: [record("r1")] });
  const sink = await collector();
  const web = await service({ EXPLORER_SOCKET: socket });
  try {
    assert.equal(await web.get("/runs"), 200);
    assert.equal(await web.get("/runs/r1"), 200);
    await sleep(1200);
    const page = readPage(await (await fetch(web.origin + "/telemetry")).text());
    assert.equal(page.export, "off");
    assert.equal(page.routes["/runs"].count, "1");
    assert.equal(page.routes["/runs/:id"].count, "1");
    assert.equal(page.streams, "0");
    assert.ok(Number(page["rss-latest"]) > 0 && Number(page["heap-peak"]) > 0);
    assert.match(page.time, /^\d+$/);
    assert.equal(sink.connections, 0);
    assert.equal(web.stderr, "");
  } finally {
    await web.close();
    daemon.close();
    await sink.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("hosted, GET /telemetry does not exist", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-hosted-");
  const { publicKey } = await generateKeyPair("ES256");
  const policy = join(dir, "policy.json");
  await writeFile(policy, JSON.stringify({
    origin: "https://explorer.example", issuer: "https://id.example", audience: "explorer",
    jwks: { keys: [{ ...(await exportJWK(publicKey)), kid: "k", alg: "ES256" }] },
    tenants: [{ id: "t", socket: join(dir, "d.sock"), members: [{ subject: "s", scope: "local" }] }],
  }));
  const web = await service({ EXPLORER_HOSTED_CONFIG: policy, EXPLORER_SOCKET: "" });
  const status = (path) => new Promise((resolve, reject) => {
    const url = new URL(web.origin + path);
    request({ host: url.hostname, port: url.port, path, headers: { Host: "explorer.example" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on("error", reject).end();
  });
  try {
    assert.equal(await status("/telemetry"), 404);
    assert.equal(await status("/runs"), 401, "any other page asks for a token");
  } finally {
    await web.close();
    await rm(dir, { recursive: true, force: true });
  }
});
