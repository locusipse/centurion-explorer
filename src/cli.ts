import { readFileSync } from "node:fs";

/** What the program was asked to print in place of starting, and the status to exit with. */
export interface Reply {
  text: string;
  status: 0 | 2;
}

/** The local port: `PORT`, or 4317 when it is unset or empty. */
export function localPort(env: NodeJS.ProcessEnv) {
  return env.PORT || "4317";
}

/** The short help. The address is the local one for `PORT`. */
function usage(port: string) {
  return `Usage: centurion-explorer [--help | --version]

A web viewer for Centurion workflow runs. It reads them from the engine daemon and
serves its pages at http://127.0.0.1:${port}/.

Environment:
  PORT                            the local port (default 4317)
  EXPLORER_SOCKET                 the daemon's socket (default: <database>.sock)
  CENTURION_HOME                  the Centurion home (default ~/.centurion)
  CENTURION_DATABASE              the engine database, when no socket is named
  EXPLORER_SCOPE                  the scope of the runs shown (default local)
  EXPLORER_DAEMON_COMMAND         centuriond, to start it when none answers; needs
                                  EXPLORER_CENTURION_DATABASE
  EXPLORER_DAEMON_IDLE_EXIT       that daemon's cooldown (default 5m)
  EXPLORER_DAEMON_WAIT            how long to wait for it to answer (default 10s)
  EXPLORER_IDLE_EXIT              stop this server after this long without requests
                                  (default 5m with EXPLORER_DAEMON_COMMAND,
                                  else never; 0 is never)
  EXPLORER_CENTURION              the centurion program, for gates and spec data
  EXPLORER_CENTURION_STORE        Centurion's store, read through that program
  EXPLORER_CENTURION_DATABASE     the engine database that store belongs to
  EXPLORER_ACTIONS                1 to answer gates from the pages
  EXPLORER_TERMINAL_SOCKET        the socket of the live terminal feed
  EXPLORER_RECORDINGS_DIR         the folder of retained session recordings
  EXPLORER_TRACE_URL              a trace viewer's URL template
  EXPLORER_EVAL_WORKBENCH         a Workbench checkout, for evals
  EXPLORER_EVAL_STORE             the folder of eval results
  EXPLORER_EVAL_CENTURION         the centurion program for evals
  EXPLORER_HOSTED_CONFIG          the policy file of a hosted service
  OTEL_EXPORTER_OTLP_ENDPOINT     where to send telemetry (default: nowhere)
  OTEL_SERVICE_NAME               the telemetry service name
  OTEL_SDK_DISABLED               true to send no telemetry
  CENTURION_OTLP_ALLOW_REMOTE     1 to send telemetry beyond this machine
`;
}

/** The version of the `package.json` beside the built program. */
function version() {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return manifest.version;
}

/** The reply to the command line. Undefined without arguments: the server starts. */
export function reply(args: string[], env: NodeJS.ProcessEnv): Reply | undefined {
  if (!args.length) return undefined;
  const help = usage(localPort(env));
  const unknown = args.find((arg) => !["--help", "-h", "--version"].includes(arg));
  if (unknown !== undefined) return { text: `Unknown argument: ${unknown}\n\n${help}`, status: 2 };
  if (args.some((arg) => arg !== "--version")) return { text: help, status: 0 };
  return { text: `centurion-explorer ${version()}\n`, status: 0 };
}
