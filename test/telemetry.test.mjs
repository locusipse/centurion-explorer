import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { routes, routeTemplate } from "../dist/server.js";
import { exportSettings, SpanKind, Telemetry } from "../dist/telemetry.js";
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
