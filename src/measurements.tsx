import { layout } from "./pages.js";
import type { Measurements } from "./telemetry.js";

/**
 * The measurements page (EX24, Explorer ADR 0004 decision 5): the service's own aggregates over the last five minutes of the
 * instruments it exports, shown whether or not export is on. The selection and the budgets are proposed, pending the owner.
 *
 * The budgets are proposed from Product Workbench's load scenario (EX23) at its small and medium sizes on 2026-12-11 (large
 * is opt-in and was not run). Medium (100 runs of 1,000 events, 10 children each, 5 viewers) gave route p95 85.8 ms, peak
 * RSS 112,978,888 bytes and peak event-loop lag 27.8 ms; small gave 6.0 ms, 83,811,480 bytes and 15.0 ms. Each budget is
 * about three times medium, rounded to an exported bucket bound or to a power of two. They are shown, never enforced.
 * The scenario does not measure heap or open streams, so neither has a budget.
 */
export const proposedBudgets = {
  routeP95Ms: 250,
  rssPeakBytes: 256 * 1024 * 1024,
  lagPeakMs: 100,
} as const;

const ms = (value: number) => value.toFixed(1) + " ms";
const mib = (value: number) => (value / (1024 * 1024)).toFixed(1) + " MiB";

function Value({ measure, value, text }: { measure: string; value: number | bigint; text: string }) {
  return <td data-measure={measure} data-value={String(value)}>{text}</td>;
}

function Budget({ value, budget, text }: { value?: number; budget?: number; text?: string }) {
  if (budget === undefined || text === undefined) return <td>none proposed</td>;
  const state = value === undefined ? "" : value <= budget ? " (within)" : " (over)";
  return <td data-budget={String(budget)}>{"≤ " + text + state}</td>;
}

/** The page for `GET /telemetry`, local mode only. `exporting` says whether export to a collector is on. */
export function measurementsPage(view: Measurements, exporting: boolean) {
  const { latest, peak } = view;
  return layout(
    "Measurements",
    <>
      <h1>Measurements</h1>
      <p>
        This service's own measurements over the last five minutes: the aggregates, kept in the process, of the instruments
        it exports (Explorer ADR 0004). They are not read back from a telemetry stack. Export to a collector is{" "}
        <strong data-export={exporting ? "on" : "off"}>{exporting ? "on" : "off"}</strong>.
      </p>
      <p>
        <strong>Proposed, pending the owner:</strong> which measurements this page shows, and the budgets beside them. The
        budgets come from the Workbench load scenario's small and medium sizes; they are shown, not enforced.
      </p>
      <h2>Process</h2>
      <table>
        <thead>
          <tr><th>Measurement</th><th>Last sample</th><th>Peak, five minutes</th><th>Proposed budget (peak)</th></tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">Open event streams</th>
            <Value measure="streams" value={view.streams} text={String(view.streams)} />
            <td>not kept</td>
            <Budget />
          </tr>
          {latest && peak ? (
            <>
              <tr>
                <th scope="row">Heap</th>
                <Value measure="heap-latest" value={latest.heap} text={mib(latest.heap)} />
                <Value measure="heap-peak" value={peak.heap} text={mib(peak.heap)} />
                <Budget />
              </tr>
              <tr>
                <th scope="row">Resident memory</th>
                <Value measure="rss-latest" value={latest.rss} text={mib(latest.rss)} />
                <Value measure="rss-peak" value={peak.rss} text={mib(peak.rss)} />
                <Budget value={peak.rss} budget={proposedBudgets.rssPeakBytes} text={mib(proposedBudgets.rssPeakBytes)} />
              </tr>
              <tr>
                <th scope="row">Event-loop lag</th>
                <Value measure="lag-latest" value={latest.lag} text={ms(latest.lag)} />
                <Value measure="lag-peak" value={peak.lag} text={ms(peak.lag)} />
                <Budget value={peak.lag} budget={proposedBudgets.lagPeakMs} text={ms(proposedBudgets.lagPeakMs)} />
              </tr>
            </>
          ) : (
            <tr><td colSpan={4}>No sample yet: the process is sampled once a second.</td></tr>
          )}
        </tbody>
      </table>
      {latest && <p><small data-sample-time={String(latest.time)}>Last sample at {new Date(Number(latest.time / 1_000_000n)).toISOString()}</small></p>}
      <h2>Route latency</h2>
      {view.routes.length ? (
        <table>
          <thead>
            <tr><th>Route</th><th>Requests</th><th>p95</th><th>Proposed budget</th></tr>
          </thead>
          <tbody>
            {view.routes.map(({ route, count, p95 }) => (
              <tr key={route} data-route={route}>
                <th scope="row"><code>{route}</code></th>
                <Value measure="count" value={count} text={String(count)} />
                <Value measure="p95" value={p95} text={ms(p95)} />
                <Budget value={p95} budget={proposedBudgets.routeP95Ms} text={ms(proposedBudgets.routeP95Ms)} />
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>No request in the last five minutes.</p>
      )}
      <p>
        <small>
          p95 is the upper bound of the exported histogram bucket that holds the 95th percentile, or the largest duration
          recorded when that is smaller. A request is counted when its response closes, so this page's own request is not in
          it. An open event stream is counted when it closes.
        </small>
      </p>
    </>,
  );
}
