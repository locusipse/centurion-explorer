import { appendFileSync, closeSync, openSync, rmSync } from "node:fs";
import { fakeDaemon } from "./fake-daemon.mjs";

// A stand-in for `centuriond` as Explorer starts it (Explorer ADR 0002): `<program> --database <db> --idle-exit <cooldown>`.
// It takes a lock file as the engine's daemon lock does, and exits at once when another holds it; it serves the fake daemon
// on `<db>.sock`, with the daemon's own operations; SIGUSR2 makes it retire. Each step is a JSON line in `<db>.events`.
// FAKE_NEVER_LISTEN keeps it from ever listening; FAKE_DRAIN_MS is how long a retiring daemon keeps its connections.

const args = process.argv.slice(2);
const database = args[args.indexOf("--database") + 1];
const log = (entry) => appendFileSync(database + ".events", JSON.stringify({ pid: process.pid, ...entry }) + "\n");
log({ event: "start", args });
const lock = database + ".fake.lock";
try {
  closeSync(openSync(lock, "wx"));
} catch {
  log({ event: "locked" });
  process.exit(1);
}
const exit = (code) => {
  rmSync(lock, { force: true });
  log({ event: "exit" });
  process.exit(code);
};
process.on("SIGTERM", () => exit(0));
if (process.env.FAKE_NEVER_LISTEN) setInterval(() => {}, 1000);
else {
  const run = {
    id: "r1", definition_id: "wf", status: "waiting_user", parent_run_id: null, root_run_id: "r1",
    last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
  };
  const daemon = await fakeDaemon(database + ".sock", { daemon: true, runs: [run], onEvent: log });
  log({ event: "serving" });
  process.on("SIGUSR2", async () => {
    log({ event: "retiring" });
    await daemon.retire(Number(process.env.FAKE_DRAIN_MS ?? 300));
    exit(0);
  });
}
