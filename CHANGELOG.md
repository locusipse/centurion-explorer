# Changelog

What changed in each tagged release of Centurion Explorer, newest first.

## Unreleased

- `centurion-explorer --help`, `-h` and `--version` print the usage or the
  version and exit, where they used to start the server. Any other argument
  prints the usage and exits with status 2.
- An empty `PORT` counts as not set: the server takes 4317, where it took any
  free port.
- A bundle's page and the comparison of two versions show its manifest, as the
  daemon stored it. A bundle of the earlier manifest form, or a daemon that
  gives no manifest, shows the input contract as before.
- The example bundles of `examples/release-rehearsal` use manifest
  `"schema_version": 2`, so an engine from before that form refuses them.

## v0.3.3 (2026-12-29)

- With Centurion 0.4.0 no gate was shown: its gate list names each gate's kind
  and each answer's actor, which Explorer refused. A question gate now shows the `centurion gate answer`
  commands for its choices, and one that asks for text says so in **Decisions**.
- A gate that shows a publication, with a summary of up to 32 KiB, and an answer
  or a reason of only a no-break or an ideographic space are read, as Centurion
  accepts them. Either hid every gate of its run's tree before.
- One gate that Explorer cannot read no longer hides the others: they show, and
  the page says how many could not be read, of which run and why, that they may
  be waiting for an answer, and the command that lists them.
- A port that is already in use now ends the server with one line that names
  the port and the `PORT` setting, instead of a stack trace. On macOS this
  includes a port that another program holds on all addresses, where Explorer
  started before and took that program's connections.
- On a machine where the folder of the database did not exist yet, every page
  answered 503. Explorer now makes the folder, private to the user, before it
  starts the daemon.

## v0.3.2 (2026-12-28)

- The build writes `dist/THIRD-PARTY-NOTICES.txt`, the licences of the
  third-party code and fonts in its bundles.
- The workspace page of a run with no snapshot says that files a workflow writes
  appear there as changed files.

## v0.3.1 (2026-12-23)

- Released under the MIT licence, with a contribution guide and public
  installation notes. Two messages on the pages no longer cite internal
  decision numbers. Explorer's `package.json` now carries the released version.

## v0.3.0 (2026-12-21)

- Explorer opens in the D3 workspace. History, bundles, recordings and other
  tools share its navigation. Existing graph and `/prototype` links still work.
  The separate dashboard, React Flow renderer and UI toggle have been removed.

- A running model turn is shown under its call. The activity logs page opens a running `turn.call` and shows its text so
  far, its tool uses with their targets and status, and its usage, polled
  once a second. When the turn ends, the page says to refresh for the
  finished call. Explorer reads `centurion.turn_progress.v2`, and still
  reads v1. The run page's turn table names each turn's vendor and links to
  its call.
- The activity logs page lists an agent call's tool uses: tool, target and
  `ran`, `failed` or `denied` (the `tools` of the agent's result). With
  `EXPLORER_TRACE_URL` set (local only), each step line and each call links
  to its span, the ids computed as Centurion computes them.
- A run page's step line names each refused tool use with its target when
  the agent result has one, such as `blocked (denied: Write /tmp/x)`.
- A run page says what ran. Each history row of an activity
  carries one line from the run's recorded calls: an agent call's stage,
  vendor, model, effort, outcome and cost; a check's command and exit
  status; a commit's subject; and how long it took. While the run is not
  finished, a "Running now" section lists the activities with a call started
  and not finished. The collapsed input names its keys and size. The lines
  come from `GET /runs/:id/steps`, which reads `run.effects`; a daemon
  without it gives none, and the page stays as it was.
- Ready on a version that is not the latest reads `Record version <revision>
  ready`, since its verdict reaches no run. The review page and the gate card
  no longer ask you to confirm; they name the button that sends.
- The review page's submit button names what it sends instead of reading
  "Confirm": `Send approve for gate <name>`, `Send reject for gate <name>`,
  `Send the steering note`, `Send N comments` (`Send 1 comment`), or `Mark
  version <revision> ready`.
- The usage view names Centurion's `anthropic` vendor (the Messages API
  itself) "Anthropic API". Its turns' cache read and cache write tokens are
  counted, and their cost shows as "Cost (USD, list price)". A turn on a
  model Centurion's price table lacks (`api_unpriced`) shows its cost as
  unpriced, not unreported.
- A run page whose run has not finished shows the run tree's streaming
  model turns: for each one the calling run, activity, model, output tokens
  so far, the block being written and how long ago its last event came. The
  page polls `GET /runs/:id/turns` once a second. That route reads
  `centurion turn progress <root> --json` (`centurion.turn_progress.v1`)
  through the configured Centurion program, for the root of a scoped
  `run.get`.

## v0.2.0 (2026-12-13)

- With neither `EXPLORER_SOCKET` nor `EXPLORER_HOSTED_CONFIG` set, the
  service no longer stops with "Set EXPLORER_SOCKET": it finds the database
  as `centurion` does without a flag and reads `<database>.sock`. The
  database is `$CENTURION_DATABASE`, else `[daemon] database` from
  `<home>/config.toml` (relative to the home), else `<home>/data/centurion.db`,
  with the home from `$CENTURION_HOME`, else `~/.centurion`. A
  `config.toml` it cannot read stops the service with the file and line.
- The usage view counts Centurion's model turns, the `turn.call` calls of
  `centurion.turn@1`, apart from agent calls: grouped by vendor and model
  as "Model calls", read from each result's `model_calls` entry of kind
  `model`; a Codex turn's cost shows as not reported. A call's log entry
  names its vendor and its kind, `agent` or `model`.
- The usage view also counts the agent activity's `agent.run` calls,
  grouped by vendor and model, with the number of calls in each group; a
  Codex call's cost shows as not reported, never as zero. An agent call's
  log entry names its vendor and lists the commands it recorded, each with
  its status and exit code.
- `GET /telemetry`, in local mode only, shows the service's own measurements
  over the last five minutes: p95 latency per route, open event streams,
  heap, resident memory and event-loop lag, the in-process aggregates of the
  instruments it exports, with or without export. The selection and the
  budgets beside it are proposed, pending the owner.
- With `OTEL_EXPORTER_OTLP_ENDPOINT` set (loopback only unless
  `CENTURION_OTLP_ALLOW_REMOTE=1`), the service sends its request and daemon
  operation durations, open event streams, event-loop lag, memory, spans and
  structured log records as OTLP JSON; off by default, with no OpenTelemetry
  package.
- The workspace page shows the run's live worktree when `centuriond` serves
  Centurion's workspace operations: a file tree that follows the agents'
  writes without a reload (`/runs/:id/workspace/events`), each file at
  `/runs/:id/workspace/file`, and a version picker that opens the workspace
  as it stood at a spec version, each file marked `exact`, `diff_only`,
  `not_recorded` or `no_snapshot`.
- With the action route on, the workspace page's Spec section drafts comments
  of the four kinds in the tab (`sessionStorage`), sends them as one batch
  through the review page and `centurion.spec.send`, flags drafts on an
  earlier version stale, and marks the latest version ready
  (`centurion.spec.ready`), each per grant.
- With the action route on, a gate card offers the forms Explorer's actor
  holds the grants for: answer a gate (approve or reject) and steer the root
  run, each through the review page and `centuriond`.
- Explorer starts `centuriond` when no daemon answers and holds it while a
  browser connection is open (`EXPLORER_DAEMON_COMMAND`, local only).
- Local Workbench evals: configure, run and compare evals (#35), and launch
  approved live evals (#36).
- Workflow bundles: a home dashboard and installed bundle browsing (#28), the
  executed bundle version from a historical run (#29), runs for an exact
  bundle version (#30), and version comparison side by side or inline (#31).
- Workflow graph: live workflow stages with React Flow (#26), a fan-out,
  pause, failure and recovery demo (#27), and retained stage documents with
  their producing attempts (#33).
- Session recordings: play a retained terminal recording from its activity
  attempt (#13), recognize verified Colours task casts (#14) and reviewed
  Workbench Colours casts (#32), and verify ended recordings before offering
  playback (#23).
- Live terminals: open the exact retry from a live terminal (#24) and keep
  the exact attempt available on reload (#25).
- Activity attempts: download retained attempt artifacts (#21) and follow
  authorized stdout and stderr (#22).
- Runs: compare two final workflow runs (#18), and display measured usage
  and cost per call and run (#19).
- Hosted reads authorized by tenant and principal (#20).
- The browser and terminal checked against one live approval run (#12); a
  workflow shown from authoring through approval (#15).
- Pull request template: verification evidence and embedded media (#16,
  #34). Agent guide: git rules and default branch name (#38, #39).

## v0.1.0 (2026-12-07)

The first local release.

- Browse and inspect local workflow runs (#2).
- Follow and resume workflow event history (#3).
- Inspect recorded capability calls by activity and attempt (#5), and open
  activity logs from a workflow event (#6).
- Explain approval and activity waits (#7).
- Firefox acceptance tests: multi-page run discovery (#8) and a failed child
  traced to its parent and root (#9).
- Inspected events kept across reconnects (#10); run visibility resolved on
  daemons without effect logs (#11).
- Feature specification (#1); screenshots or video required for visual
  changes in pull requests (#4).
