import { retireWhenIdle, serverIdleMs } from "./server-idle.js";
import { localPort, reply } from "./cli.js";
import { connect } from "node:net";
import { bundleComparison, comparisonData } from "./bundle-diff.js";
import { configuredEvalRunner, evaluationHistory, serveEvals } from "./evals.js";
import { bundleFile, bundleList, bundlePage, bundleRunHistory, bundleUrl, catalog, definitionNames } from "./bundles.js";
import { availableOutputs, outputPage, readOutput } from "./output.js";
import { artifacts, retainedBytes } from "./artifact.js";
import { captureReasons, loadRecording, receiptDigest, sessionCall } from "./recording.js";
import { activityLogs, recordingPage, type Effect } from "./logs.js";
import { streamHistory } from "./stream.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { actionsEnabled, offeredGrants, serveActions, specOffer } from "./actions.js";
import { DaemonKeeper, DaemonStartError, daemonSettings } from "./daemon.js";
import { defaultSocket } from "./home.js";
import { query, EngineError, failedOperation, type Detail, type RunPage } from "./engine.js";
import { performance } from "node:perf_hooks";
import { exportSettings, SpanKind, streamOpened, telemetry } from "./telemetry.js";
import { measurementsPage } from "./measurements.js";
import { layout, listing, detail, statuses, isFinal } from "./pages.js";
import { listTerminals, readTerminal, terminalId } from "./terminal.js";
import { endedTerminalPage, terminalList, terminalPage } from "./terminal-view.js";

import { comparison } from "./compare.js";
import { collect } from "./workspace-data.js";
import { readTurns } from "./turn-progress-data.js";
import { describe, type Step } from "./steps.js";
import { traceTemplate, traceUrl } from "./trace.js";
import { runGates, treeGates } from "./gates-data.js";
import type { GatesView } from "./gates.js";
import { select, workspaceFilePage, workspacePage, type LivePart } from "./workspace.js";
import { liveServed, parseAt, pathShape, readWorkspaceFile, readTree, servedOps, streamWorkspace } from "./workspace-live.js";

import { loadPolicy, type Source } from "./hosted.js";

async function settledTerminal(
  source: Source, run: string, attempt: string,
) {
  const { calls } = await query<{ calls: Effect[] }>(source.socket, source.scope, "run.effects", { run_id: run });
  const call = calls.find((entry) =>
    entry.attempt_id === attempt && sessionCall(entry) && entry.finished_at_ms !== undefined,
  );
  if (!call) return;
  const receipt = call.output;
  const outcome = receipt && typeof receipt === "object" && "outcome" in receipt &&
    typeof receipt.outcome === "string" && /^[a-z_]{1,40}$/.test(receipt.outcome)
      ? receipt.outcome.replaceAll("_", " ")
      : call.state;
  const track = receiptDigest(call) ? await loadRecording(source.recordings, run, call) : undefined;
  return {
    activity: call.activity_id,
    outcome,
    ...(!track
      ? { reason: captureReasons[call.capture] ?? "No terminal recording was retained for this attempt." }
      : "cast" in track
        ? { replay: `/runs/${encodeURIComponent(run)}/logs/recordings/${call.id}` }
        : { reason: track.reason }),
  };
}

/**
 * The program and files Explorer reads Centurion's store through (spec data and gates). With the program or the store unset
 * nothing is read and each section says so. The engine database is optional: it is the file the store belongs to, and without
 * it the program's identity check compares the store with its own default database.
 */
function centurionSettings(program: string | undefined, store: string | undefined, database: string | undefined) {
  if (!program || !store) return undefined;
  if (!isAbsolute(store)) throw Error("EXPLORER_CENTURION_STORE must be an absolute path");
  if (database && !isAbsolute(database)) throw Error("EXPLORER_CENTURION_DATABASE must be an absolute path");
  return { program, store, ...(database ? { database } : {}) };
}

// Run as the program, the service starts; imported (by a test reading the route table), it does nothing.
const main = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
// Arguments are answered before any setting is read and before a port is opened.
const answer = main ? reply(process.argv.slice(2), process.env) : undefined;
if (answer) {
  // Exit only when all of it is written. A reader that closed early is no error of this program.
  const stream = answer.status ? process.stderr : process.stdout;
  await new Promise<void>((written) => {
    stream.once("error", () => written());
    stream.write(answer.text, () => written());
  });
  process.exit(answer.status);
}
const policyPath = process.env.EXPLORER_HOSTED_CONFIG;
const evalRunner = configuredEvalRunner();
// With EXPLORER_DAEMON_COMMAND, in local mode only, Explorer starts the daemon when none answers and holds
// it while a browser connection is open. Read only when run as the program, so a test importing the route table is unaffected.
const daemon = (() => {
  try {
    const settings = daemonSettings(process.env);
    return settings && new DaemonKeeper(settings);
  } catch (error) {
    if (main) throw error;
    return undefined;
  }
})();
// With no socket named and no hosted policy, Explorer finds the database as `centurion` does without a flag:
// $CENTURION_DATABASE, else config.toml in the home, else <home>/data/centurion.db, and reads <database>.sock. Like the daemon
// settings, read as the program only, so a test importing the route table never reads the real home.
const socket = (() => {
  const named = process.env.EXPLORER_SOCKET || daemon?.settings.socket;
  if (named || policyPath || !main) return named || "";
  return defaultSocket(process.env);
})();
const local: Source = {
  socket,
  scope: process.env.EXPLORER_SCOPE ?? "local",
  terminalSocket: process.env.EXPLORER_TERMINAL_SOCKET,
  recordings: process.env.EXPLORER_RECORDINGS_DIR,
  centurion: centurionSettings(process.env.EXPLORER_CENTURION, process.env.EXPLORER_CENTURION_STORE, process.env.EXPLORER_CENTURION_DATABASE),
};
const actions = actionsEnabled(process.env);
/**
 * The grants a gate card offers a form for: none unless the action route is on (local only, never hosted) and a pending gate is
 * shown. A read that fails offers nothing, and the page still shows the gates and their commands.
 */
const gateOffers = (wanted: boolean): Promise<ReadonlySet<string>> =>
  actions && wanted ? offeredGrants(local).catch(() => new Set<string>()) : Promise.resolve(new Set<string>());
async function specOffers(view: Awaited<ReturnType<typeof collect>>) {
  const versioned = view.spec?.state === "ok" && view.spec.history.conductors.some((each) => each.versions.length > 0);
  return actions && versioned ? await offeredGrants(local, specOffer).catch(() => new Set<string>()) : new Set<string>();
}
const port = Number(localPort(process.env));
const origin = policyPath ? loadPolicy(policyPath).origin : "http://127.0.0.1:" + port;
const host = new URL(origin).host;
const css = readFileSync(new URL("./style.css", import.meta.url));
const playerAssets = new Map([
  ["/activity-window.js", {type:"text/javascript", bytes:readFileSync(new URL("./activity-window.js",import.meta.url))}],
  ["/workspace-fonts.css", {type:"text/css", bytes:readFileSync(new URL("./workspace-fonts.css",import.meta.url))}],
  ["/workspace-shell.css", {type:"text/css", bytes:readFileSync(new URL("./workspace-shell.css",import.meta.url))}],
  ["/workspace-shell.js", {type:"text/javascript", bytes:readFileSync(new URL("./workspace-shell.js",import.meta.url))}],
  ["/process-output.js", {type:"text/javascript", bytes:readFileSync(new URL("./process-output.js",import.meta.url))}],
  // The run page's streaming model turns. Served always; it acts only on a page with the section.
  ["/turn-progress.js", {type:"text/javascript", bytes:readFileSync(new URL("./turn-progress.js",import.meta.url))}],
  // A running turn's progress under its call on the activity logs page. Served always; it acts only on a
  // page with a running turn.
  ["/turn-live.js", {type:"text/javascript", bytes:readFileSync(new URL("./turn-live.js",import.meta.url))}],
  // Comment drafts in the tab's sessionStorage. Served always; it acts only on a page with drafts.
  ["/spec-drafts.js", {type:"text/javascript", bytes:readFileSync(new URL("./spec-drafts.js",import.meta.url))}],
  // The live file tree's updates from the watch. Served always; it acts only on a page with a live tree.
  ["/workspace-watch.js", {type:"text/javascript", bytes:readFileSync(new URL("./workspace-watch.js",import.meta.url))}],
  [
    "/player.js",
    {
      type: "text/javascript",
      bytes: readFileSync(
        new URL(
          import.meta.resolve(
            "asciinema-player/dist/bundle/asciinema-player.min.js",
          ),
        ),
      ),
    },
  ],
  [
    "/player.css",
    {
      type: "text/css",
      bytes: readFileSync(
        new URL(
          import.meta.resolve(
            "asciinema-player/dist/bundle/asciinema-player.css",
          ),
        ),
      ),
    },
  ],
  [
    "/playback.js",
    {
      type: "text/javascript",
      bytes: readFileSync(new URL("./playback.js", import.meta.url)),
    },
  ],
  [
    "/live-terminal.js",
    {
      type: "text/javascript",
      bytes: readFileSync(new URL("./live-terminal.js", import.meta.url)),
    },
  ],
]);
/**
 * Every route Explorer serves. Each answers GET only, and 405 to any other method, except the two write routes, which also
 * take a POST when they are switched on: the eval launch (with an eval runner configured) and the action route (with
 * `EXPLORER_ACTIONS=1`, never hosted). `example` is a path the route matches, for the test that walks
 * the table. A path that matches no route is GET only as well. `template` is the route's name in telemetry:
 * a request is measured by its template, never by its path.
 */
export const routes: readonly { name: string; template: string; pattern: RegExp; example: string; write?: "evals" | "actions" }[] = [
  { name: "evals", template: "/evals", pattern: /^\/evals$/, example: "/evals", write: "evals" },
  { name: "eval job script", template: "/eval-job.js", pattern: /^\/eval-job\.js$/, example: "/eval-job.js" },
  { name: "actions", template: "/runs/:id/actions", pattern: /^\/runs\/[^/]+\/actions$/, example: "/runs/r1/actions", write: "actions" },
  { name: "history script", template: "/history.js", pattern: /^\/history\.js$/, example: "/history.js" },
  ...[...playerAssets.keys()].map((path) => ({ name: "asset " + path, template: path, pattern: new RegExp("^" + path.replaceAll(".", "\\.") + "$"), example: path })),
  { name: "terminals", template: "/runs/:id/terminals", pattern: /^\/runs\/[^/]+\/terminals(?:\/[^/]+(?:\/screen)?)?$/, example: "/runs/r1/terminals" },
  { name: "process output", template: "/runs/:id/logs/output/:call", pattern: /^\/runs\/[^/]+\/logs\/output\/[1-9]\d*(?:\/rows)?$/, example: "/runs/r1/logs/output/1" },
  { name: "artifact", template: "/runs/:id/logs/artifacts/:call/:digest/:name", pattern: /^\/runs\/[^/]+\/logs\/artifacts\/[1-9]\d*\/[0-9a-f]{64}\/[A-Za-z0-9_.-]+$/, example: "/runs/r1/logs/artifacts/1/" + "0".repeat(64) + "/a.txt" },
  { name: "recording", template: "/runs/:id/logs/recordings/:call", pattern: /^\/runs\/[^/]+\/logs\/recordings\/[1-9]\d*$/, example: "/runs/r1/logs/recordings/1" },
  { name: "logs", template: "/runs/:id/logs", pattern: /^\/runs\/[^/]+\/logs$/, example: "/runs/r1/logs" },
  { name: "streaming turns", template: "/runs/:id/turns", pattern: /^\/runs\/[^/]+\/turns$/, example: "/runs/r1/turns" },
  { name: "steps", template: "/runs/:id/steps", pattern: /^\/runs\/[^/]+\/steps$/, example: "/runs/r1/steps" },
  { name: "workspace", template: "/runs/:id/workspace", pattern: /^\/runs\/[^/]+\/workspace$/, example: "/runs/r1/workspace" },
  { name: "workspace file", template: "/runs/:id/workspace/file", pattern: /^\/runs\/[^/]+\/workspace\/file$/, example: "/runs/r1/workspace/file" },
  { name: "workspace events", template: "/runs/:id/workspace/events", pattern: /^\/runs\/[^/]+\/workspace\/events$/, example: "/runs/r1/workspace/events" },
  { name: "stage interactions", template: "/runs/:id/flow/interactions", pattern: /^\/runs\/[^/]+\/flow\/interactions$/, example: "/runs/r1/flow/interactions" },
  { name: "stage calls", template: "/runs/:id/flow/calls", pattern: /^\/runs\/[^/]+\/flow\/calls$/, example: "/runs/r1/flow/calls" },
  { name: "flow", template: "/runs/:id/flow", pattern: /^\/runs\/[^/]+\/flow$/, example: "/runs/r1/flow" },
  { name: "events", template: "/runs/:id/events", pattern: /^\/runs\/[^/]+\/events$/, example: "/runs/r1/events" },
  { name: "style", template: "/style.css", pattern: /^\/style\.css$/, example: "/style.css" },
  { name: "bundles", template: "/bundles", pattern: /^\/bundles$/, example: "/bundles" },
  { name: "bundle comparison", template: "/bundles/:name/:version/compare", pattern: /^\/bundles\/[^/]+\/[1-9]\d*\/compare$/, example: "/bundles/b/1/compare" },
  { name: "bundle", template: "/bundles/:name/:version", pattern: /^\/bundles\/[^/]+\/[1-9]\d*$/, example: "/bundles/b/1" },
  { name: "bundle runs", template: "/bundles/:name/:version/runs", pattern: /^\/bundles\/[^/]+\/[1-9]\d*\/runs$/, example: "/bundles/b/1/runs" },
  ...["prototype", "prototype.js", ...["data", "activity", "workspace", "decisions", "evidence", "workflows", "workflow", "evaluations"].map(name => "prototype/" + name)].map(name => ({
    name, template: "/" + name, pattern: new RegExp("^/" + name.replace(".", "\\.") + "$"), example: "/" + name,
  })),
  { name: "overview", template: "/", pattern: /^\/$/, example: "/" },
  { name: "runs", template: "/runs", pattern: /^\/runs$/, example: "/runs" },
  { name: "compare", template: "/compare", pattern: /^\/compare$/, example: "/compare" },
  { name: "measurements", template: "/telemetry", pattern: /^\/telemetry$/, example: "/telemetry" },
  { name: "run", template: "/runs/:id", pattern: /^\/runs\/[^/]+$/, example: "/runs/r1" },
];

/** The methods a path takes: GET, and POST on a write route that is switched on. */
function methods(path: string) {
  const write = routes.find((route) => route.pattern.test(path))?.write;
  return (write === "evals" && evalRunner) || (write === "actions" && actions) ? ["GET", "POST"] : ["GET"];
}

/** The route template a path is measured by: its route's template, or `unmatched`, never the path itself. */
export function routeTemplate(path: string) {
  return routes.find((route) => route.pattern.test(path))?.template ?? "unmatched";
}

const measuredMethods = new Set(["GET", "POST", "HEAD"]);

/**
 * Measures one request: a server span named by method and route template, the run id it
 * reads on the span only, and one `http.server.duration` value by route template, method and status when the response
 * closes. An event stream is measured until it closes.
 */
function serve(req: IncomingMessage, res: ServerResponse) {
  const path = (req.url ?? "/").split("?")[0];
  const route = routeTemplate(path);
  const method = measuredMethods.has(req.method ?? "") ? req.method! : "other";
  const runParam = /^\/runs\/([^/]+)/.exec(path)?.[1];
  let run: string | undefined;
  try {
    run = runParam && decodeURIComponent(runParam);
  } catch {}
  const span = telemetry.startSpan(method + " " + route, SpanKind.server, {
    "http.request.method": method, "http.route": route, ...(run ? { run_id: run } : {}),
  });
  const started = performance.now();
  res.once("close", () => {
    const status = res.statusCode;
    telemetry.record("http.server.duration", "ms", performance.now() - started, {
      "http.route": route, "http.request.method": method, "http.response.status_code": status,
    });
    span.end({ "http.response.status_code": status }, status >= 500);
  });
  return telemetry.within(span, () => handle(req, res, route));
}

async function handle(req: IncomingMessage, res: ServerResponse, route: string) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'self'; font-src data:; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== origin) ||
    (req.headers["sec-fetch-site"] === "cross-site" && !(policyPath && req.headers["sec-fetch-mode"] === "navigate"))
  ) {
    res.writeHead(403).end();
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  // Every request in flight and every open event stream is a browser connection that holds the daemon.
  const held = daemon && !policyPath;
  if (held) res.once("close", () => daemon.leave());
  try {
    if (held) await daemon.enter();
    const url = new URL(req.url ?? "/", origin);
    const allowed = methods(url.pathname);
    if (!allowed.includes(req.method ?? "")) {
      res.writeHead(405, { Allow: allowed.join(", ") }).end();
      return;
    }
    if (evalRunner && url.pathname === "/evals") {
      await serveEvals(req, res, url, origin, evalRunner);
      return;
    }
    if (evalRunner && req.method === "GET" && url.pathname === "/eval-job.js") {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" })
        .end(readFileSync(new URL("./eval-job.js", import.meta.url)));
      return;
    }
    const action = /^\/runs\/([^/]+)\/actions$/.exec(url.pathname);
    if (actions && action) {
      await serveActions(req, res, url, origin, local, decodeURIComponent(action[1]));
      return;
    }
    // The measurements page (proposed): local mode only; hosted, it does not exist.
    if (url.pathname === "/telemetry") {
      if (policyPath) throw new EngineError("not_found", "Unknown page");
      res.end(measurementsPage(telemetry.measurements(), telemetry.on));
      return;
    }
    let source = local;
    if (policyPath) {
      const policy = loadPolicy(policyPath);
      const grant = policy.origin === origin && await policy.authorize(req.headers.authorization);
      if (!grant) {
        res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
        return;
      }
      source = grant.source;
      // Renew long reads through the gateway. Closing the response also cancels the daemon follow.
      const remaining = Math.min(30000, grant.expires - Date.now());
      if (remaining <= 0) { res.writeHead(401).end(); return; }
      const lease = setTimeout(() => res.destroy(), remaining);
      res.once("close", () => clearTimeout(lease));
    }
    if (req.method === "GET") {
      if (url.pathname === "/prototype/evaluations") {
        if (!evalRunner) {
          res.writeHead(404).end();
          return;
        }
        try {
          const history = await evaluationHistory(evalRunner, url.searchParams.get("edit"));
          if (!history) { res.writeHead(404).end(); return; }
          res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(history));
        } catch {
          res.writeHead(503).end();
        }
        return;
      }
      if (url.pathname === "/prototype/workflow") {
        const p = url.searchParams;
        const name = p.get("name");
        const version = Number(p.get("version"));
        if (!name || !Number.isSafeInteger(version) || version < 1) {
          res.writeHead(400).end();
          return;
        }
        const file = p.get("file") ?? "entry";
        const data = p.has("left")
          ? await comparisonData(source.socket, source.scope, name, version, p)
          : await bundleFile(source.socket, source.scope, name, version,
              file.startsWith("module:") ? "module" : file,
              file.startsWith("module:") ? file.slice(7) : null);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify(data));
        return;
      }
      if (url.pathname === "/prototype/workflows") {
        const bundles = await catalog(source.socket, source.scope);
        const versions = bundles?.map(({ name, version, published, definition_id }) => ({
          name, version, published, history: Boolean(definition_id),
        })) ?? null;
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ versions }));
        return;
      }
      if (url.pathname === "/prototype/decisions") {
        const run = url.searchParams.get("run");
        if (!run) {
          res.writeHead(400).end();
          return;
        }
        const { decisions } = await import("./prototype-decisions.js");
        const data = await decisions(source, run, gateOffers);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify(data));
        return;
      }
      if (url.pathname === "/prototype/evidence") {
        const run = url.searchParams.get("run");
        if (!run) {
          res.writeHead(400).end();
          return;
        }
        const { processEvidence } = await import("./prototype-evidence.js");
        const evidence = await processEvidence(source, run);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(evidence));
        return;
      }
      if (url.pathname === "/prototype/workspace") {
        const id = url.searchParams.get("run");
        const path = url.searchParams.get("path");
        if (!id || (path !== null && !pathShape(path))) {
          res.writeHead(400).end();
          return;
        }
        const { run } = await query<Detail>(source.socket, source.scope, "run.get", { run_id: id });
        const live = liveServed(await servedOps(source));
        res.setHeader("Content-Type", "application/json");
        if (path !== null) {
          if (!live) {
            res.writeHead(404).end();
            return;
          }
          const result = await readWorkspaceFile(source, run.id, path);
          res.end(JSON.stringify(result));
          return;
        }
        const [view, files] = await Promise.all([
          collect(source, run),
          live ? readTree(source, run.id) : undefined,
        ]);
        res.end(JSON.stringify({ ...view, files, offers: [...await specOffers(view)] }));
        return;
      }
      if (url.pathname === "/prototype/activity") {
        const run = url.searchParams.get("run");
        const activity = url.searchParams.get("activity");
        if (!run || !activity) {
          res.writeHead(400).end();
          return;
        }
        const { activityCalls } = await import("./prototype.js");
        const calls = await activityCalls(source, run, activity);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
          .end(JSON.stringify(calls));
        return;
      }
      if (url.pathname === "/prototype/data") {
        const {liveRuns} = await import("./prototype.js");
        const status = url.searchParams.get("status") || "all";
        if (!statuses.includes(status)) {
          res.writeHead(400).end();
          return;
        }
        const result = await liveRuns(source, url.searchParams, status);
        res.setHeader("Cache-Control", "no-store");
        res.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({...result, evals: !!evalRunner, statuses}));
        return;
      }
      const graph = /^\/runs\/([^/]+)\/flow$/.exec(url.pathname);
      if (graph) {
        await query<Detail>(source.socket, source.scope, "run.get", { run_id: decodeURIComponent(graph[1]) });
      }
      if (graph || (url.pathname === "/" && !url.search) || url.pathname === "/prototype" || url.pathname === "/prototype.js") {
        const js = url.pathname.endsWith(".js");
        const bytes = readFileSync(new URL(js ? "./prototype.js.bundle" : "./prototype.html", import.meta.url));
        res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; font-src data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
        res.writeHead(200, {"Content-Type": js ? "text/javascript" : "text/html; charset=utf-8"}).end(bytes);
        return;
      }
    }
    const { socket, scope, terminalSocket } = source;
    if (url.pathname === "/history.js") {
      res
        .writeHead(200, { "Content-Type": "text/javascript" })
        .end(readFileSync(new URL("./history-ui.js", import.meta.url)));
      return;
    }
    const asset = playerAssets.get(url.pathname);
    if (asset) {
      res.writeHead(200, { "Content-Type": asset.type }).end(asset.bytes);
      return;
    }
    const live = /^\/runs\/([^/]+)\/terminals(?:\/([^/]+)(\/screen)?)?$/.exec(
      url.pathname,
    );
    if (live) {
      const run = decodeURIComponent(live[1]);
      const id = live[2] && decodeURIComponent(live[2]);
      if (!terminalSocket || !terminalId(run) || (id && !terminalId(id))) {
        throw new EngineError("not_found", "Terminal view unavailable");
      }
      const runDetail = await query<Detail>(socket, scope, "run.get", { run_id: run });
      const finished = isFinal(runDetail.run.status);
      const terminals = await listTerminals(terminalSocket, run).catch(() => null);
      if (!id) {
        res.end(terminalList(run, terminals));
        return;
      }
      const selected = terminals?.find((terminal) => terminal.session_id === id);
      const attempt = url.searchParams.get("attempt");
      if (!live[3]) {
        if (selected) {
          if (attempt !== null && attempt !== selected.attempt_id) {
            throw new EngineError("not_found", "Terminal unavailable");
          }
          res.end(terminalPage(selected));
          return;
        }
        const settled = terminalId(attempt) ? await settledTerminal(source, run, attempt) : undefined;
        if (!settled || !attempt) throw new EngineError("not_found", "Terminal unavailable");
        res.end(endedTerminalPage(run, attempt, settled));
        return;
      }
      const cursor = url.searchParams.get("after") ?? "0";
      if (!terminalId(attempt) || !/^\d+$/.test(cursor) ||
          !Number.isSafeInteger(Number(cursor)) ||
          (selected && selected.attempt_id !== attempt)) {
        throw new EngineError("invalid", "Invalid terminal request");
      }
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (selected) {
        try {
          const snapshot = await readTerminal(terminalSocket, id, Number(cursor));
          if (snapshot.state !== "unavailable") {
            res.end(JSON.stringify(snapshot));
            return;
          }
        } catch {
          res.writeHead(503).end();
          return;
        }
      } else if (terminals === null) {
        // A private runtime closes its feed at shutdown. Check durable evidence
        // before deciding whether the viewer should keep trying to reconnect.
        if (!finished) {
          res.writeHead(503).end();
          return;
        }
      }
      const settled = await settledTerminal(source, run, attempt);
      res.end(JSON.stringify({
        state: "unavailable",
        ...settled,
        ...(!settled && !finished ? { pending: true } : {}),
      }));
      return;
    }
    const channel = /^\/runs\/([^/]+)\/logs\/output\/([1-9]\d*)(\/rows)?$/.exec(url.pathname);
    if (channel) {
      const run=decodeURIComponent(channel[1]);
      const {calls}=await query<{calls:Effect[]}>(socket,scope,"run.effects",{run_id:run});
      const call=calls.find(call=>String(call.id)===channel[2]);
      if(!call || call.capture!=="full" || !source.recordings)throw new EngineError("not_found","Output unavailable");
      const raw=url.searchParams.get("after")??"0";
      if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new EngineError("invalid","Invalid output cursor");
      const feed=await readOutput(source.recordings,run,call,Number(raw)).catch(()=>undefined);
      if(!feed){res.writeHead(410).end(layout("Process output","Retained output is unavailable."));return}
      if(channel[3])res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(feed));
      else res.end(outputPage(run,call));
      return;
    }
    const artifactPath = /^\/runs\/([^/]+)\/logs\/artifacts\/([1-9]\d*)\/([0-9a-f]{64})\/([A-Za-z0-9_.-]+)$/.exec(url.pathname);
    if (artifactPath) {
      const [, run, id, digest, name] = artifactPath;
      const result = await query<{calls: Effect[]}>(socket, scope, "run.effects", {run_id:decodeURIComponent(run)});
      const call = result.calls.find(call => String(call.id) === id);
      const selected = call && artifacts(call).find(item => item.sha256 === digest && item.name === name);
      if (!selected) throw new EngineError("not_found", "Artifact unavailable");
      const directory = source.recordings;
      if (!directory) {
        res.writeHead(503).end(layout("Artifact", "The artifact directory is not configured."));
        return;
      }
      const bytes = await retainedBytes(directory,selected).catch(() => undefined);
      if (!bytes) {
        res.writeHead(410).end(layout("Artifact", "This artifact is no longer available or no longer matches its receipt."));
        return;
      }
      res.writeHead(200, {"Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="'+selected.name+'"',"Content-Length":bytes.length}).end(bytes);
      return;
    }
    const recording = /^\/runs\/([^/]+)\/logs\/recordings\/([1-9]\d*)$/.exec(
      url.pathname,
    );
    if (recording) {
      const run = decodeURIComponent(recording[1]);
      const { calls } = await query<{ calls: Effect[] }>(
        socket,
        scope,
        "run.effects",
        { run_id: run },
      );
      const call = calls.find(
        (item) => String(item.id) === recording[2] && sessionCall(item),
      );
      if (!call) throw new EngineError("not_found", "Missing recording");
      const playback = await loadRecording(
        source.recordings,
        run,
        call,
      );
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      const attempts = [
        ...new Set(
          calls
            .filter((item) => item.activity_id === call.activity_id)
            .map((item) => item.attempt_id),
        ),
      ];
      res.end(
        recordingPage(
          run,
          call,
          attempts.indexOf(call.attempt_id) + 1,
          playback,
        ),
      );
      return;
    }
    const logs = /^\/runs\/([^/]+)\/logs$/.exec(url.pathname);
    if (logs) {
      const runId = decodeURIComponent(logs[1]);
      const activity = url.searchParams.get("activity") ?? "";
      const sequence = Number(url.searchParams.get("event"));
      const event =
        Number.isSafeInteger(sequence) && sequence > 0 ? sequence : undefined;
      try {
        const result = await query<{ calls: Effect[] }>(
          socket,
          scope,
          "run.effects",
          {
            run_id: runId,
            ...(activity ? { activity_id: activity } : {}),
          },
        );
        const active = terminalSocket && terminalId(runId)
          ? await listTerminals(terminalSocket, runId).catch(() => [])
          : [];
        // Each call links to its span when a trace URL is configured (local mode); the root comes from run.get.
        const template = traceTemplate();
        const root = template ? (await query<Detail>(socket, scope, "run.get", { run_id: runId })).run.root_run_id : "";
        res.end(activityLogs(runId, activity, result.calls, event,
          active.filter((terminal) => !activity || terminal.activity_id === activity), await availableOutputs(source.recordings,runId,result.calls),
          template ? (call) => traceUrl(template, root, runId, call) : undefined));
      } catch (error) {
        if (!(error instanceof EngineError && error.code === "unsupported"))
          throw error;
        // An older daemon rejects the operation before it can check the run.
        await query<Detail>(socket, scope, "run.get", { run_id: runId });
        res.end(activityLogs(runId, activity, null, event));
      }
      return;
    }
    // The live workspace: the file and the watch go to `centuriond` with the run id as given, and the path
    // only as an argument after a shape check. The daemon confines it; Explorer reads no disk and runs no git.
    const liveFile = /^\/runs\/([^/]+)\/workspace\/file$/.exec(url.pathname);
    if (liveFile) {
      const runParam = decodeURIComponent(liveFile[1]);
      const path = url.searchParams.get("path");
      const rawAt = url.searchParams.get("at");
      const at = parseAt(rawAt);
      if (!liveServed(await servedOps(source))) {
        res.writeHead(404).end(workspaceFilePage(runParam, path ?? "", undefined, { state: "refused", code: "unsupported", message: "unsupported" }));
        return;
      }
      if (!pathShape(path) || (rawAt !== null && !at)) {
        const reason = pathShape(path) ? "at" : "path_refused";
        res.writeHead(400).end(workspaceFilePage(runParam, path ?? "", undefined, { state: "refused", code: "invalid", reason, message: "invalid" }));
        return;
      }
      const read = await readWorkspaceFile(source, runParam, path, at);
      const status = read.state === "ok" ? 200 : read.code === "not_found" ? 404 : read.code === "invalid" ? 400 : 502;
      res.writeHead(status).end(workspaceFilePage(runParam, path, at, read));
      return;
    }
    const liveEvents = /^\/runs\/([^/]+)\/workspace\/events$/.exec(url.pathname);
    if (liveEvents) {
      // Both stream functions answer 200 with an event stream at once; it counts as open until the response closes.
      streamOpened(res);
      await streamWorkspace(res, source, decodeURIComponent(liveEvents[1]));
      return;
    }
    const workspace = /^\/runs\/([^/]+)\/workspace$/.exec(url.pathname);
    if (workspace) {
      const { run } = await query<Detail>(socket, scope, "run.get", { run_id: decodeURIComponent(workspace[1]) });
      // Everything on the page is read through the Centurion program from its store, for the root of the run `run.get` returned.
      // The live part is read from `centuriond` when its welcome lists the workspace operations.
      const [view, ops] = await Promise.all([collect(source, run), servedOps(source)]);
      const at = parseAt(url.searchParams.get("at"));
      const live: LivePart | undefined = liveServed(ops) ? { tree: await readTree(source, run.id, at), at } : undefined;
      const chosen = view.snapshots.state === "ok" ? select(view.snapshots.value, url.searchParams.get("run"), url.searchParams.get("key")) : undefined;
      // With the action route on, a recorded version offers drafting and sending a batch, and marking it ready, per grant.
      const offers = await specOffers(view);
      res.end(workspacePage(view, chosen, offers, live));
      return;
    }
    const streaming = /^\/runs\/([^/]+)\/turns$/.exec(url.pathname);
    if (streaming) {
      // The run tree's streaming model turns, read through the Centurion program from its store for the root of the run
      // `run.get` returned. The page polls this while the run is not finished.
      // A finished run is the page's last poll: no program is run, and no turn read up to 2 seconds earlier is shown with it.
      const { run } = await query<Detail>(socket, scope, "run.get", { run_id: decodeURIComponent(streaming[1]) });
      const finished = isFinal(run.status);
      const read = finished ? undefined : await readTurns(source.centurion, run.root_run_id);
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify({
        finished,
        state: read?.state ?? "ok",
        turns: read?.state === "ok" ? read.value : [],
      }));
      return;
    }
    const stageInteractions = /^\/runs\/([^/]+)\/flow\/interactions$/.exec(url.pathname);
    if (stageInteractions) {
      const {run, interactions} = await query<Detail>(socket, scope, "run.get", {run_id: decodeURIComponent(stageInteractions[1])});
      // A question that waits on a gate the store records carries that gate; the stage panel renders it with the gate card.
      const gates = await runGates(source, run, interactions).catch(() => new Map());
      // With the action route on, a gated question also carries the grants its card offers a form for.
      const offers = await gateOffers(gates.size > 0);
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(interactions.map(item => ({
        ...item, gate: gates.get(item.id), ...(gates.has(item.id) && offers.size ? { offers: [...offers] } : {}),
      }))));
      return;
    }
    // The steps of @p run from `run.effects`, or undefined when the daemon cannot give them.
    const readSteps = async (run: string): Promise<Record<string, Step> | undefined> => {
      try {
        const { calls } = await query<{ calls: Effect[] }>(socket, scope, "run.effects", { run_id: run });
        // A trace link needs the run's root, read only when a trace URL is configured (local mode).
        const template = traceTemplate();
        const root = template ? (await query<Detail>(socket, scope, "run.get", { run_id: run })).run.root_run_id : "";
        return describe(calls, template ? (call) => traceUrl(template, root, run, call) : undefined);
      } catch (error) {
        if (error instanceof EngineError && (error.code === "unsupported" || error.code === "not_found")) return undefined;
        throw error;
      }
    };
    const stepsRoute = /^\/runs\/([^/]+)\/steps$/.exec(url.pathname);
    if (stepsRoute) {
      // One line per activity, from the run's recorded calls; the history shows it beside each activity's events.
      // A daemon without run.effects gives no lines, and the history stays as it is.
      const read = await readSteps(decodeURIComponent(stepsRoute[1]));
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(
        read === undefined ? { state: "unavailable", steps: {} } : { state: "ok", steps: read }));
      return;
    }
    const stageCalls = /^\/runs\/([^/]+)\/flow\/calls$/.exec(url.pathname);
    if (stageCalls) {
      const activity = url.searchParams.get("activity");
      if (!activity) throw new EngineError("invalid", "Activity required");
      const result = await query<{ calls: Effect[] }>(socket, scope, "run.effects", {
        run_id: decodeURIComponent(stageCalls[1]), activity_id: activity,
      });
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(
        result.calls.map(({ capability, attempt_id, capture, input, output, failure }) => ({
          capability, attempt_id, capture, ...(capture === "full" ? { input, output, failure } : {}),
        }))
      ));
      return;
    }
    const history = /^\/runs\/([^/]+)\/events$/.exec(url.pathname);
    if (history) {
      const raw =
        req.headers["last-event-id"] ?? url.searchParams.get("after") ?? "0";
      if (
        typeof raw !== "string" ||
        !/^\d+$/.test(raw) ||
        !Number.isSafeInteger(Number(raw))
      )
        throw new EngineError("invalid", "Invalid event cursor");
      streamOpened(res);
      await streamHistory(
        res,
        socket,
        scope,
        decodeURIComponent(history[1]),
        Number(raw),
      );
      return;
    }
    if (url.pathname === "/style.css") {
      res.writeHead(200, { "Content-Type": "text/css" }).end(css);
      return;
    }
    if (url.pathname === "/bundles") {
      res.end(bundleList(await catalog(socket, scope)));
      return;
    }
    const compareBundle = /^\/bundles\/([^/]+)\/([1-9]\d*)\/compare$/.exec(url.pathname);
    if (compareBundle) {
      res.end(await bundleComparison(socket, scope, decodeURIComponent(compareBundle[1]), Number(compareBundle[2]), url.searchParams));
      return;
    }
    const bundle = /^\/bundles\/([^/]+)\/([1-9]\d*)$/.exec(url.pathname);
    if (bundle && Number.isSafeInteger(Number(bundle[2]))) {
      res.end(await bundlePage(socket, scope, decodeURIComponent(bundle[1]),Number(bundle[2]),url.searchParams.get("file") ?? "entry", url.searchParams.get("module")));
      return;
    }
    const bundleRuns = /^\/bundles\/([^/]+)\/([1-9]\d*)\/runs$/.exec(url.pathname);
    if (url.pathname === "/" || url.pathname === "/runs" || bundleRuns) {
      const id = url.searchParams.get("id")?.trim();
      if (id && !bundleRuns) {
        res
          .writeHead(303, { Location: "/runs/" + encodeURIComponent(id) })
          .end();
        return;
      }
      const status = url.searchParams.get("status") ?? "all";
      if (!statuses.includes(status))
        throw new EngineError("invalid", "Invalid status");
      const after = url.searchParams.get("after");
      if (bundleRuns) {
        res.end(await bundleRunHistory(
          socket, scope, decodeURIComponent(bundleRuns[1]), Number(bundleRuns[2]), status, after,
        ));
        return;
      }
      const page = await query<RunPage>(socket, scope, "run.list", {
        status,
        limit: 50,
        ...(after ? { after } : {}),
      });
      res.end(listing(page, status, await definitionNames(socket,scope)));
      return;
    }
    if (url.pathname === "/compare") {
      const ids = ["left", "right"].map(key => url.searchParams.get(key)?.trim());
      if (!ids[0] || !ids[1]) {
        res.writeHead(400).end(layout("Compare runs", "Enter both run IDs."));
        return;
      }
      const engineSocket = socket;
      const details = await Promise.all(ids.map(run_id =>
        query<Detail>(engineSocket, scope, "run.get", { run_id })));
      const runs = details.map(detail => detail.run);
      if (!runs.every(run => isFinal(run.status))) {
        res.writeHead(409).end(layout("Compare runs", "Both runs must have finished."));
        return;
      }
      const effects = await Promise.all(runs.map(async run => {
        try {
          return (await query<{ calls: Effect[] }>(engineSocket, scope, "run.effects", { run_id: run.id })).calls;
        } catch (error) {
          if (error instanceof EngineError && error.code === "unsupported") return null;
          throw error;
        }
      }));
      res.end(comparison(runs, effects));
      return;
    }
    const match = /^\/runs\/([^/]+)$/.exec(url.pathname);
    if (!match) throw new EngineError("not_found", "Unknown page");
    const data = await query<Detail>(socket, scope, "run.get", {
      run_id: decodeURIComponent(match[1]),
    });
    const bundles = await catalog(socket, scope).catch(() => null);
    const runBundle = bundles?.find(b => b.definition_id === data.run.definition_id);
    // Gates are read from Centurion's store and may wait in another run of the tree; a read that fails must not hide this run.
    const gates = await treeGates(source, data.run, data.interactions).catch((): GatesView => ({ state: "error", message: "The gates of this run's tree could not be read." }));
    const offers = await gateOffers(gates.state === "ok" && gates.views.some(view => view.interaction));
    res.end(detail(data, Boolean(terminalSocket), runBundle && {
      label: runBundle.name + " @" + runBundle.version,
      href: bundleUrl(runBundle),
    }, gates, offers));
  } catch (error) {
    if (held) daemon.noticed(error);
    if (error instanceof DaemonStartError) {
      telemetry.log("error", "explorer.daemon", "daemon did not start", { route });
      res.writeHead(503).end(layout("Explorer", error.message));
      return;
    }
    const code = error instanceof EngineError ? error.code : "unavailable";
    const operation = failedOperation(error);
    if (operation) telemetry.log("warn", "explorer.http", "request failed upstream", { route, operation, code });
    const [status, message] =
      code === "not_found"
        ? ([404, "Run or page unavailable."] as const)
        : code === "invalid"
          ? ([400, "Invalid run filter or cursor."] as const)
          : code === "unsupported_protocol"
            ? ([
                502,
                "Explorer and this daemon have no compatible protocol version.",
              ] as const)
            : code === "unsupported"
              ? ([502, "The daemon does not support this request."] as const)
              : ([
                  503,
                  "Cannot read from the daemon. Check the connection and refresh.",
                ] as const);
    res.writeHead(status).end(layout("Explorer", message));
  }
}

if (main) {
  // Export only with OTEL_EXPORTER_OTLP_ENDPOINT, loopback unless CENTURION_OTLP_ALLOW_REMOTE=1.
  telemetry.start(exportSettings(process.env));
  // Local mode keeps the last five minutes of the same instruments for `GET /telemetry`, whether or not export is on.
  if (!policyPath) telemetry.measure();
  if (telemetry.on)
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      process.once(signal, () => {
        // Send what is left, for at most a second, then stop as the signal asks.
        void Promise.race([telemetry.stop(), new Promise((resolve) => setTimeout(resolve, 1000))]).finally(() => process.exit(0));
      });
}
if (main) {
  // A batch's review page is a GET whose query carries the drafted comments, up to 192 KiB.
  const server = createServer({ maxHeaderSize: 256 * 1024 }, serve);
  retireWhenIdle(server, serverIdleMs(process.env), () => {
    console.log("Centurion Explorer stopped.");
    void Promise.allSettled([daemon?.close(), telemetry.stop()]);
  });
  // The default port, 4317, is also the one a trace collector listens on by default: say what to change, not a stack trace.
  const taken = () => {
    console.error("Port " + port + " on 127.0.0.1 is already in use. Set PORT to another port.");
    process.exitCode = 1;
    // Closing also removes the control socket; what else is still open must not keep the process.
    server.close();
    void Promise.race([Promise.allSettled([daemon?.close(), telemetry.stop()]), new Promise((resolve) => setTimeout(resolve, 1000))])
      .finally(() => process.exit());
  };
  server.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EADDRINUSE") throw error;
    taken();
  });
  // macOS lets a server bind 127.0.0.1 beside one that listens on all addresses, and then takes its connections: ask first.
  const probe = connect({ host: "127.0.0.1", port });
  probe.once("connect", () => {
    probe.destroy();
    taken();
  });
  probe.once("error", () => server.listen(port, "127.0.0.1", () => console.log("Centurion Explorer at " + origin + "/")));
}
