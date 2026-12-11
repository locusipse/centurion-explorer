import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { isIPv4 } from "node:net";
import { monitorEventLoopDelay, performance, type IntervalHistogram } from "node:perf_hooks";

/**
 * Explorer's service telemetry (EX22, Explorer ADR 0004): hand-written OTLP JSON posted with `fetch` to `/v1/traces`,
 * `/v1/metrics` and `/v1/logs` below `OTEL_EXPORTER_OTLP_ENDPOINT`, batched every second, as service `centurion-explorer`.
 * The rules for when and where it is sent are engine ADR-0104's: on only when the endpoint is set (and `OTEL_SDK_DISABLED` is
 * not `true`); an `https` or non-loopback endpoint is refused, logged once, unless `CENTURION_OTLP_ALLOW_REMOTE=1`; at most
 * once, a failed post dropped. No OpenTelemetry npm package is used. Until `start` is called with an endpoint, every call here
 * does nothing and nothing is sent.
 */

export type Level = "trace" | "debug" | "info" | "warn" | "error" | "critical";
export type Value = string | number | boolean;
export type Fields = Record<string, Value>;

/** What the environment asks for: export off, on to a checked endpoint, or refused with the reason. */
export type ExportSettings =
  | { state: "off" }
  | { state: "on"; endpoint: string; service: string }
  | { state: "refused"; reason: string };

const loopbackNames = new Set(["localhost", "[::1]"]);

/** Whether a URL's host is loopback: `localhost`, `127.0.0.0/8` or `::1` (ADR-0104 section 3). */
function loopback(hostname: string) {
  return loopbackNames.has(hostname.toLowerCase()) || (isIPv4(hostname) && hostname.startsWith("127."));
}

/** Reads the export settings from the environment (ADR-0104 section 3, Explorer ADR 0004 section 1). */
export function exportSettings(env: NodeJS.ProcessEnv): ExportSettings {
  const raw = env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!raw || env.OTEL_SDK_DISABLED?.toLowerCase() === "true") return { state: "off" };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { state: "refused", reason: "the endpoint is not a URL" };
  }
  if (url.protocol === "https:") return { state: "refused", reason: "https is not supported (no TLS)" };
  if (url.protocol !== "http:") return { state: "refused", reason: "the endpoint is not http" };
  if (!loopback(url.hostname) && env.CENTURION_OTLP_ALLOW_REMOTE !== "1")
    return { state: "refused", reason: "the endpoint is not loopback; set CENTURION_OTLP_ALLOW_REMOTE=1 to send to it" };
  const endpoint = (url.origin + url.pathname).replace(/\/+$/, "");
  return { state: "on", endpoint, service: env.OTEL_SERVICE_NAME || "centurion-explorer" };
}

/** OTLP's span kinds. */
export const SpanKind = { internal: 1, server: 2, client: 3 } as const;

/** Upper bounds of the histogram buckets, in milliseconds: the engine exporter's. */
export const bucketBounds = [0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 60000];

const severity: Record<Level, [number, string]> = {
  trace: [1, "TRACE"], debug: [5, "DEBUG"], info: [9, "INFO"], warn: [13, "WARN"], error: [17, "ERROR"], critical: [21, "FATAL"],
};

const nowNs = () => BigInt(Math.round((performance.timeOrigin + performance.now()) * 1e6));
const hex = (bytes: number) => randomBytes(bytes).toString("hex");

function attributes(fields: Fields) {
  return Object.entries(fields).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? { stringValue: value }
      : typeof value === "boolean" ? { boolValue: value }
      : Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value },
  }));
}

/** One span. `end` is idempotent; a span that ended is queued for export when export is on. */
export class Span {
  readonly start = nowNs();
  private ended = false;
  error = false;

  constructor(
    private readonly sink: Telemetry,
    readonly name: string,
    readonly kind: number,
    readonly traceId: string,
    readonly spanId: string,
    readonly parentSpanId: string | undefined,
    readonly attributes: Fields,
  ) {}

  /** Ends the span with more attributes; `failed` sets its status to error. */
  end(more: Fields = {}, failed = false) {
    if (this.ended) return;
    this.ended = true;
    Object.assign(this.attributes, more);
    this.error ||= failed;
    this.sink.finished(this, nowNs());
  }
}

interface Histogram { name: string; unit: string; fields: Fields; count: number; sum: number; min: number; max: number; buckets: number[] }
interface Sum { name: string; unit: string; fields: Fields; value: number }
interface LogRecord { time: bigint; level: Level; component: string; message: string; fields: Fields; traceId?: string; spanId?: string }
interface FinishedSpan { span: Span; end: bigint }

/** How a batch leaves the process: `fetch` by default; tests replace it. Resolves to the HTTP status. */
export type Send = (url: string, body: string) => Promise<number>;

const defaultSend: Send = async (url, body) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(2000),
  });
  await response.arrayBuffer().catch(() => undefined);
  return response.status;
};

export interface StartOptions {
  /** How often a batch goes, default 1 s (Explorer ADR 0004 section 1). */
  intervalMs?: number;
  send?: Send;
  /** Where the refusal and export failures are reported, default stderr. */
  report?: (line: string) => void;
}

/** Each signal's queue holds at most this many items; when it is full the oldest is dropped (as the engine's). */
const queueLimit = 2048;

function key(name: string, fields: Fields) {
  return name + "\0" + JSON.stringify(Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * The service's instruments, spans and log records, and the exporter that posts them. One instance serves the process
 * (`telemetry` below); the server starts it from the environment.
 */
export class Telemetry {
  private settings?: { endpoint: string; service: string };
  private send: Send = defaultSend;
  private report: (line: string) => void = (line) => process.stderr.write(line + "\n");
  private timer?: NodeJS.Timeout;
  private loop?: IntervalHistogram;
  private readonly context = new AsyncLocalStorage<Span>();
  private readonly histograms = new Map<string, Histogram>();
  private readonly sums = new Map<string, Sum>();
  private readonly startNs = nowNs();
  private spans: FinishedSpan[] = [];
  private logs: LogRecord[] = [];
  private lastFailure = 0;
  private sending?: Promise<void>;

  /** Whether export is on. */
  get on() {
    return this.settings !== undefined;
  }

  /**
   * Starts export as the settings say: off does nothing, refused is reported once and does nothing, on samples the process
   * every interval and posts what was recorded.
   */
  start(settings: ExportSettings, options: StartOptions = {}) {
    if (options.report) this.report = options.report;
    if (settings.state === "refused") {
      this.report("centurion-explorer: telemetry export refused: " + settings.reason + "; nothing is sent");
      return;
    }
    if (settings.state !== "on" || this.settings) return;
    this.settings = { endpoint: settings.endpoint, service: settings.service };
    if (options.send) this.send = options.send;
    this.loop = monitorEventLoopDelay({ resolution: 10 });
    this.loop.enable();
    this.timer = setInterval(() => void this.flush(), options.intervalMs ?? 1000);
    this.timer.unref();
  }

  /** Stops the timer and sends what is left. */
  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.flush();
    this.loop?.disable();
    this.settings = undefined;
  }

  /** Records one value of a histogram, such as a duration in milliseconds. */
  record(name: string, unit: string, value: number, fields: Fields = {}) {
    if (!this.on) return;
    const id = key(name, fields);
    let h = this.histograms.get(id);
    if (!h) {
      h = { name, unit, fields: { ...fields }, count: 0, sum: 0, min: Infinity, max: -Infinity, buckets: new Array(bucketBounds.length + 1).fill(0) };
      this.histograms.set(id, h);
    }
    h.count++;
    h.sum += value;
    h.min = Math.min(h.min, value);
    h.max = Math.max(h.max, value);
    const bucket = bucketBounds.findIndex((bound) => value <= bound);
    h.buckets[bucket === -1 ? bucketBounds.length : bucket]++;
  }

  /** Adds to an up-down counter, such as the open event streams. */
  add(name: string, unit: string, delta: number, fields: Fields = {}) {
    if (!this.on) return;
    const id = key(name, fields);
    const sum = this.sums.get(id) ?? { name, unit, fields: { ...fields }, value: 0 };
    sum.value += delta;
    this.sums.set(id, sum);
  }

  /** The span the caller runs in, if any. */
  current(): Span | undefined {
    return this.context.getStore();
  }

  /** Starts a span, a child of the current one when there is one. */
  startSpan(name: string, kind: number, fields: Fields = {}): Span {
    const parent = this.current();
    return new Span(this, name, kind, parent?.traceId ?? hex(16), hex(8), parent?.spanId, { ...fields });
  }

  /** Runs `body` with `span` as the current span, so daemon operations and log records it makes belong to it. */
  within<T>(span: Span, body: () => T): T {
    return this.context.run(span, body);
  }

  /** Writes one log record in the project standards' record shape; inside a span it carries the span's trace and span ids. */
  log(level: Level, component: string, message: string, fields: Fields = {}) {
    if (!this.on) return;
    const span = this.current();
    this.push(this.logs, { time: nowNs(), level, component, message, fields: { ...fields }, traceId: span?.traceId, spanId: span?.spanId });
  }

  /** Called by `Span.end`. */
  finished(span: Span, end: bigint) {
    if (this.on) this.push(this.spans, { span, end });
  }

  private push<T>(queue: T[], item: T) {
    if (queue.length >= queueLimit) queue.shift();
    queue.push(item);
  }

  private sample(now: bigint) {
    const memory = process.memoryUsage();
    const loop = this.loop;
    const lag = loop && loop.count > 0 ? loop.max / 1e6 : 0;
    loop?.reset();
    return [
      { name: "explorer.eventloop.lag", unit: "ms", value: lag, double: true },
      { name: "process.memory.heap", unit: "By", value: memory.heapUsed, double: false },
      { name: "process.memory.rss", unit: "By", value: memory.rss, double: false },
    ].map(({ name, unit, value, double }) => ({
      name, unit,
      gauge: { dataPoints: [{ timeUnixNano: String(now), ...(double ? { asDouble: value } : { asInt: String(Math.round(value)) }) }] },
    }));
  }

  /** Builds and posts one batch of each signal. At most once: a post that fails is dropped and reported at most once a minute. */
  flush(): Promise<void> {
    if (!this.settings) return Promise.resolve();
    // One batch at a time; a flush asked for while one is in flight waits for it and sends the next.
    const previous = this.sending ?? Promise.resolve();
    const next = previous.then(() => this.post()).finally(() => {
      if (this.sending === next) this.sending = undefined;
    });
    this.sending = next;
    return next;
  }

  private async post() {
    const settings = this.settings;
    if (!settings) return;
    const now = nowNs();
    const resource = { attributes: attributes({ "service.name": settings.service }) };
    const scope = { name: "centurion-explorer" };
    const bodies: [string, unknown][] = [];

    const spans = this.spans;
    this.spans = [];
    if (spans.length)
      bodies.push(["/v1/traces", { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: spans.map(({ span, end }) => ({
        traceId: span.traceId, spanId: span.spanId, ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
        name: span.name, kind: span.kind, startTimeUnixNano: String(span.start), endTimeUnixNano: String(end),
        attributes: attributes(span.attributes), status: { code: span.error ? 2 : 1 },
      })) }] }] }]);

    const start = String(this.startNs);
    const time = String(now);
    const metrics: unknown[] = [];
    const byName = <T extends { name: string; unit: string }>(items: Iterable<T>) => {
      const groups = new Map<string, T[]>();
      for (const item of items) groups.set(item.name, [...(groups.get(item.name) ?? []), item]);
      return groups;
    };
    for (const [name, series] of byName(this.histograms.values()))
      metrics.push({ name, unit: series[0].unit, histogram: { aggregationTemporality: 2, dataPoints: series.map((h) => ({
        attributes: attributes(h.fields), startTimeUnixNano: start, timeUnixNano: time, count: String(h.count), sum: h.sum,
        min: h.min, max: h.max, bucketCounts: h.buckets.map(String), explicitBounds: bucketBounds,
      })) } });
    for (const [name, series] of byName(this.sums.values()))
      metrics.push({ name, unit: series[0].unit, sum: { aggregationTemporality: 2, isMonotonic: false, dataPoints: series.map((s) => ({
        attributes: attributes(s.fields), startTimeUnixNano: start, timeUnixNano: time, asInt: String(s.value),
      })) } });
    metrics.push(...this.sample(now));
    bodies.push(["/v1/metrics", { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics }] }] }]);

    const logs = this.logs;
    this.logs = [];
    if (logs.length)
      bodies.push(["/v1/logs", { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: logs.map((record) => ({
        timeUnixNano: String(record.time), observedTimeUnixNano: String(record.time),
        severityNumber: severity[record.level][0], severityText: severity[record.level][1],
        body: { stringValue: record.message },
        attributes: attributes({ component: record.component, ...record.fields }),
        ...(record.traceId ? { traceId: record.traceId, spanId: record.spanId } : {}),
      })) }] }] }]);

    await Promise.all(bodies.map(async ([path, body]) => {
      try {
        const status = await this.send(settings.endpoint + path, JSON.stringify(body));
        if (status < 200 || status >= 300) throw Error("HTTP " + status);
      } catch (error) {
        if (Date.now() - this.lastFailure < 60000) return;
        this.lastFailure = Date.now();
        this.report("centurion-explorer: telemetry export to " + settings.endpoint + path + " failed: " +
          (error instanceof Error ? error.message : String(error)) + "; the batch is dropped");
      }
    }));
  }
}

/** The process's telemetry. Off until the server starts it. */
export const telemetry = new Telemetry();

/** Counts one open server-sent event stream in `explorer.sse.open` until its response closes. */
export function streamOpened(res: { once(event: "close", listener: () => void): unknown }) {
  telemetry.add("explorer.sse.open", "{stream}", 1);
  res.once("close", () => telemetry.add("explorer.sse.open", "{stream}", -1));
}
