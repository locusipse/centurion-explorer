# Service telemetry

Explorer's service sends its own metrics, traces and logs to an
OpenTelemetry collector, such as the local Grafana stack in the
organization's infrastructure repository (EX22,
[Explorer ADR 0004](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/0004-explorers-telemetry.md),
change P-82). It follows the engine's rules for when and where telemetry is
sent ([ADR-0104](https://github.com/locusipse/products/blob/main/centurion/adrs/0104-telemetry-through-a-first-party-otlp-exporter.md)).

## Turning it on

Export is off unless `OTEL_EXPORTER_OTLP_ENDPOINT` is set:

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318 EXPLORER_SOCKET=/absolute/path/to/workflows.db.sock npm start
```

- The service posts OTLP JSON to `/v1/traces`, `/v1/metrics` and `/v1/logs`
  below the endpoint with `fetch`, once a second, as service
  `centurion-explorer` (`OTEL_SERVICE_NAME` overrides it).
- There is no TLS. An `https` endpoint is refused, and so is an `http`
  endpoint whose host is not loopback (`localhost`, `127.0.0.0/8`, `::1`)
  unless `CENTURION_OTLP_ALLOW_REMOTE=1` is set. A refused endpoint is
  reported once on stderr and nothing is sent.
- `OTEL_SDK_DISABLED=true` turns export off.
- Delivery is at most once: a post that fails or takes more than 2 seconds
  is dropped, and the failure is reported on stderr at most once a minute.
- No OpenTelemetry npm package is used; `src/telemetry.ts` writes the OTLP
  JSON itself.

## What is sent

Durations are in milliseconds, memory in bytes.

| Instrument | Kind | Attributes |
|---|---|---|
| `http.server.duration` | histogram | `http.route` (the route template, such as `/runs/:id`), `http.request.method`, `http.response.status_code` |
| `explorer.socket.duration` | histogram | `operation` (the daemon operation), `outcome` (`ok`, the daemon's error code, `failed` or `cancelled`) |
| `explorer.sse.open` | up-down sum | none: the open server-sent event streams |
| `explorer.eventloop.lag` | gauge | none: the longest event-loop delay in the last second |
| `process.memory.heap`, `process.memory.rss` | gauge | none: sampled every second |

The route template comes from `routes` in `src/server.ts`. A metric's
attributes never carry a run id, a path or an identity. An event stream's
request is measured until the stream closes.

Each HTTP request is one server span, `<method> <route template>`, with the
run id it reads (`run_id`) when there is one. Each daemon operation it makes
is a client span in the same trace, named by the operation.

Log records follow the project standards' log record shape: a fixed message,
a component and typed fields, with the trace and span ids of the request
they were written in.

| Component | Message | Fields |
|---|---|---|
| `explorer.daemon` | `daemon connected`, `daemon back` | none |
| `explorer.daemon` | `daemon lost` | `operation`, `code` |
| `explorer.daemon` | `daemon started` | `idle_exit` |
| `explorer.daemon` | `daemon held` | `hold_id`, `connections` |
| `explorer.daemon` | `daemon did not start` | `route` |
| `explorer.http` | `request failed upstream` | `route`, `operation`, `code` |

## The measurements page

`GET /telemetry` (EX24, Explorer ADR 0004 decision 5) shows the service's own
measurements over the last five minutes, in local mode only; hosted, the page
does not exist (404). It is GET only and reads nothing from the daemon or a
telemetry stack: the values are the in-process aggregates of the same
instruments the service exports, kept whether or not export is on.

**Proposed, pending the owner:** the selection below and the budgets beside
it. The PRD asks for values "read from the same telemetry"; reading them back
from the stack is the ADR's open point 1.

| Measurement | Shown | Proposed budget |
|---|---|---|
| Route latency | per route template, the requests and the p95 of `http.server.duration` | p95 at most 250 ms |
| Open event streams | `explorer.sse.open` now | none |
| Heap | `process.memory.heap`, the last sample and the peak | none |
| Resident memory | `process.memory.rss`, the last sample and the peak | peak at most 256 MiB |
| Event-loop lag | `explorer.eventloop.lag`, the last sample and the peak | peak at most 100 ms |

- The window is five minutes, kept in slots of ten seconds, so it reaches
  back between five minutes and five minutes ten seconds. The process is
  sampled once a second; with export on, each sample is the one sent in that
  second's batch.
- p95 is the upper bound of the exported histogram bucket that holds the 95th
  percentile, or the largest duration recorded when that is smaller. It is as
  coarse as the buckets (`0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, ...`).
- A request is counted when its response closes, so an open event stream is
  not in the route table until it closes, and the page's own request is not
  in it.
- The budgets come from Product Workbench's Explorer load scenario (EX23) at
  its small and medium sizes on 2026-12-11; large is opt-in and has not run.
  Medium (100 runs of 1,000 events, 10 children each, 5 viewers) gave route
  p95 85.8 ms, peak RSS 112,978,888 bytes and peak event-loop lag 27.8 ms;
  small gave 6.0 ms, 83,811,480 bytes and 15.0 ms. Each budget is about three
  times medium, rounded to a bucket bound or a power of two. The scenario
  measured neither heap nor open streams, so they have none. The page marks
  each value within or over its budget; nothing is enforced.

## Tests

`test/telemetry.test.mjs` runs in `npm test` against a fake collector: no
export without an endpoint, a refused remote endpoint, and each instrument,
span and log record by name and attributes; the five-minute window; and
`GET /telemetry` against a fake collector, value by value: each route's
request count and p95 from the collector's histograms, the open streams, and
the last sample and peaks of heap, RSS and lag from the batch that carried
them. With export off the page still shows its values, and hosted it answers
404.
