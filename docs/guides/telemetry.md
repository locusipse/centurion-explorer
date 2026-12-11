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

## Tests

`test/telemetry.test.mjs` runs in `npm test` against a fake collector: no
export without an endpoint, a refused remote endpoint, and each instrument,
span and log record by name and attributes.
