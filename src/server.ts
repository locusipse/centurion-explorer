import { loadRecording, sessionCall } from "./recording.js";
import { activityLogs, recordingPage, type Effect } from "./logs.js";
import { streamHistory } from "./stream.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { query, EngineError, type Detail, type RunPage } from "./engine.js";
import { layout, listing, detail, statuses } from "./pages.js";

const socket = process.env.EXPLORER_SOCKET;
if (!socket) throw new Error("Set EXPLORER_SOCKET to the engine Unix socket");
const scope = process.env.EXPLORER_SCOPE ?? "local";
const port = Number(process.env.PORT ?? 4317);
const host = "127.0.0.1:" + port;
const origin = "http://" + host;
const css = readFileSync(new URL("../src/style.css", import.meta.url));
const playerAssets = new Map([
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
]);
createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  );
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== origin) ||
    req.headers["sec-fetch-site"] === "cross-site"
  ) {
    res.writeHead(403).end();
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, { Allow: "GET" }).end();
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  try {
    const url = new URL(req.url ?? "/", origin);
    if (url.pathname === "/history.js") {
      res
        .writeHead(200, { "Content-Type": "text/javascript" })
        .end(readFileSync(new URL("./history.js", import.meta.url)));
      return;
    }
    const asset = playerAssets.get(url.pathname);
    if (asset) {
      res.writeHead(200, { "Content-Type": asset.type }).end(asset.bytes);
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
        process.env.EXPLORER_RECORDINGS_DIR,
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
        res.end(activityLogs(runId, activity, result.calls, event));
      } catch (error) {
        if (!(error instanceof EngineError && error.code === "unsupported"))
          throw error;
        // An older daemon rejects the operation before it can check the run.
        await query<Detail>(socket, scope, "run.get", { run_id: runId });
        res.end(activityLogs(runId, activity, null, event));
      }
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
    if (url.pathname === "/" || url.pathname === "/runs") {
      const id = url.searchParams.get("id")?.trim();
      if (id) {
        res
          .writeHead(303, { Location: "/runs/" + encodeURIComponent(id) })
          .end();
        return;
      }
      const status = url.searchParams.get("status") ?? "all";
      if (!statuses.includes(status))
        throw new EngineError("invalid", "Invalid status");
      const after = url.searchParams.get("after");
      const page = await query<RunPage>(socket, scope, "run.list", {
        status,
        limit: 50,
        ...(after ? { after } : {}),
      });
      res.end(listing(page, status));
      return;
    }
    const match = /^\/runs\/([^/]+)$/.exec(url.pathname);
    if (!match) throw new EngineError("not_found", "Unknown page");
    res.end(
      detail(
        await query<Detail>(socket, scope, "run.get", {
          run_id: decodeURIComponent(match[1]),
        }),
      ),
    );
  } catch (error) {
    const code = error instanceof EngineError ? error.code : "unavailable";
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
}).listen(port, "127.0.0.1", () =>
  console.log("Centurion Explorer at " + origin + "/runs"),
);
