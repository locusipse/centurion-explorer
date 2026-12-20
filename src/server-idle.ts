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
  if (!ms) return;
  let active = 0;
  let timer: NodeJS.Timeout | undefined;
  function arm() {
    if (active || !server.listening) return;
    timer = setTimeout(() => {
      // No open responses remain. Drop any incomplete headers and unused
      // keep-alive sockets as well, so the process can actually exit.
      server.close(stopped);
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
