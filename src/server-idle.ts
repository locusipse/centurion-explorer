import { createServer } from "node:net";
import type { Server } from "node:http";

// Local sessions launched with on-demand Centurion have the same default
// cooldown. A manually managed server can opt in separately.
export function serverIdleMs(env: NodeJS.ProcessEnv): number {
  if (env.EXPLORER_HOSTED_CONFIG) return 0;
  const setting = env.EXPLORER_IDLE_EXIT || (env.EXPLORER_DAEMON_COMMAND ? "5m" : "0");
  if (setting === "0") return 0;
  const match = /^([1-9]\d{0,9})(ms|s|m)$/.exec(setting);
  const ms = match && Number(match[1]) * (match[2] === "m" ? 60000 : match[2] === "s" ? 1000 : 1);
  if (!ms || ms > 2147483647) throw Error("EXPLORER_IDLE_EXIT must be 0 or a duration up to 2147483647ms, such as 5m");
  return ms;
}

export function retireWhenIdle(server: Server, ms: number, stopped: () => void) {
  let active = 0;
  let due = 0;
  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    server.close(stopped);
  }
  control(server, () => {
    if (!ms) return -2;
    return active ? -1 : Math.max(0, Math.ceil(due - performance.now()));
  }, shutdown);
  if (!ms) return;
  let timer: NodeJS.Timeout | undefined;
  function arm() {
    if (active || !server.listening) return;
    due = performance.now() + ms;
    timer = setTimeout(() => {
      // No open responses remain. Drop any incomplete headers and unused
      // keep-alive sockets as well, so the process can actually exit.
      shutdown();
      server.closeAllConnections();
    }, ms);
  }
  server.once("listening", arm);
  server.once("close", () => clearTimeout(timer));
  server.prependListener("request", (_req, res) => {
    clearTimeout(timer);
    active++;
    res.once("close", () => {
      active--;
      arm();
    });
  });
}

// Only the launching user can reach this socket. Control requests never enter
// the HTTP request accounting above or acquire a daemon hold.
function control(server: Server, status: () => number, stop: () => void) {
  const path = process.env.CTRN_CONTROL;
  if (!path || process.env.EXPLORER_HOSTED_CONFIG) return;
  delete process.env.CTRN_CONTROL;
  const listener = createServer((socket) => {
    socket.setTimeout(2000, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    let line = "";
    socket.on("data", (data) => {
      line += data;
      if (line.length > 64) return void socket.destroy();
      if (!line.includes("\n")) return;
      socket.removeAllListeners("data");
      const message = JSON.stringify({
        pid: process.pid,
        uptime_ms: Math.floor(process.uptime() * 1000),
        retires_in_ms: status(),
      }) + "\n";
      if (line === "status\n") socket.end(message);
      else if (line === `stop ${process.pid}\n`) {
        socket.setTimeout(0);
        server.once("close", () => socket.end(message));
        stop();
      } else socket.destroy();
    });
  });
  server.once("close", () => listener.close());
  listener.listen(path);
}
