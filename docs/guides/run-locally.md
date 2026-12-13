# Run Explorer locally

[Watch a workflow run in Explorer (37-second video)](https://github.com/locusipse/centurion-explorer/pull/15). Follow a Lua workflow from the terminal into the run viewer, see it wait for approval, then watch its history update after the author approves it from the CLI.

Use Node.js 22.12 or later. To start an engine daemon for a new local database, run the following in a terminal with the engine CLI on your path.

```sh
centurion-workflow --database "$PWD/workflows.db" serve
```

Use the absolute database path plus `.sock` in a second terminal. An existing daemon can also supply its socket path. `EXPLORER_SOCKET` is optional: without it, Explorer reads the socket of the Centurion home's database, `~/.centurion/data/centurion.db.sock` by default (see below). From the Explorer checkout:

```sh
npm ci
npm run build
EXPLORER_SOCKET=/absolute/path/to/workflows.db.sock npm start
```

With neither `EXPLORER_SOCKET` nor `EXPLORER_HOSTED_CONFIG` set, Explorer finds the database as `centurion` does without a flag ([Centurion ADR-0114](https://github.com/locusipse/products/blob/main/centurion/adrs/0114-centurions-home-and-config-toml.md)) and reads `<database>.sock`. The database is `$CENTURION_DATABASE` when it is set and not empty, else `[daemon] database` from `<home>/config.toml` (a relative path is relative to the home), else `<home>/data/centurion.db`. The home is `$CENTURION_HOME` when set and not empty, else `~/.centurion`. A missing `config.toml` is the same as an empty one. Explorer reads only the subset the installer writes: `[table]` headers and `key = value` lines with a string, integer or boolean value, comments and blank lines; any other construct stops Explorer at start with the file and line. Other tables and keys are ignored. Setting `EXPLORER_SOCKET` skips all of this, and so does `EXPLORER_HOSTED_CONFIG`.

To have Explorer start the daemon itself, set `EXPLORER_DAEMON_COMMAND` to the absolute path of `centuriond` and `EXPLORER_CENTURION_DATABASE` to the absolute path of the database ([Explorer ADR 0002](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/0002-explorer-starts-and-holds-centuriond.md)). `EXPLORER_SOCKET` may then be left out; if set, it must be the database path plus `.sock`. When a request finds no daemon on that socket, Explorer runs `centuriond --database <database> --idle-exit 5m` detached, with its output appended to `<database>.serve.log`, and waits up to 10 seconds for it to answer; past that the page says the daemon did not start and names the log. While a page is loading or holds an event stream open, Explorer holds the daemon with `daemon.hold`, so it does not retire; when the last one closes, Explorer releases the hold and the daemon's cooldown starts. A retiring daemon is waited for and replaced by a new one on the next request. Explorer never takes the daemon lock or touches the socket file, and in hosted mode it never starts or holds a daemon. `EXPLORER_DAEMON_IDLE_EXIT` (default `5m`) and `EXPLORER_DAEMON_WAIT` (default `10s`) change the cooldown and the wait, for tests.

Open http://127.0.0.1:4317/ for the dashboard. Its cards summarize the latest 50 visible runs. **Run history** lists runs from the connected database across daemon restarts, with status filters, exact-ID lookup and links to older pages.

Open **Workflow bundles** to select an installed version, read its entry script and named Lua modules, and inspect its JSON contract and metadata. Source comes from the installed definition. A daemon that advertises only `bundle.list` shows catalog metadata and contracts. Rebuild and restart the engine daemon with `bundle.get` support to view frozen source.

Choose **Compare versions** to inspect the entry script, named modules and JSON contract side by side or in a unified diff. Each version links to its runs. [Watch the release-gate comparison](https://github.com/locusipse/centurion-explorer/pull/31).

The default scope is `local`, matching the engine CLI principal. Use `EXPLORER_SCOPE` to select another scope at startup and `PORT` to choose the local port. For the recorded Colours Codex workflow, use `EXPLORER_SCOPE=centurion.session`. When history is empty, check both the database socket and the scope that owns the run. Run `npm test` to check the build and page behavior. To send the service's own metrics, traces and logs to a local collector, set `OTEL_EXPORTER_OTLP_ENDPOINT` as the [telemetry guide](telemetry.md) says; without it nothing is sent.

On a run page, open **Workflow graph** to follow recorded stages. Select a stage for its input, outcome and event evidence. Open activity calls in the panel to inspect captured inputs by attempt. The active-stage indicator respects reduced-motion settings. [Watch the graph follow an approval](https://github.com/locusipse/centurion-explorer/pull/26).

[Watch the fan-out rehearsal](https://github.com/locusipse/centurion-explorer/pull/27) to see a parent pause and resume, collect one failed check, wait for review and join two successful branches. The video shows the parent and child graph pages side by side. The [two Lua bundles](../../examples/release-rehearsal/) run locally and use approval prompts and timers.

On a run page, event history opens at the beginning and follows new events. Filter the current page by event type, activity, or command. Open a row for its recorded payload and use its sequence link to revisit it. Explorer displays up to 100 events at once. Older and newer pages remain available from the daemon. During a disconnection the current page stays visible while the browser retries from its last received sequence.

Open **Activity logs** from a run to inspect its recorded capability calls, grouped by activity and attempt. Expand a call to see timing, capture policy, recorded payloads and failures. Filter by activity ID or refresh to read the latest records from the daemon.

Expand a history event that records an activity ID and choose **View activity logs** to inspect that activity’s calls. **Back to event** returns to the same expanded event.

The run overview shows pending approval prompts and activity types awaiting a worker. As the run progresses, the overview refreshes alongside its history.

An open Centurion gate shows its name, run and summary, with the `centurion gate approve`, `centurion gate reject` and `centurion steer` commands that answer it, carrying the interaction id. This covers every unfinished run in the tree, and the stage panel of the workflow graph. The gate is Centurion's application data, so its name, summary and answers are read from Centurion's store with `centurion gate list <root> --json --recorded`, which reads the store alone ([Centurion ADR-0094](https://github.com/locusipse/products/blob/main/centurion/adrs/centurion-0094-gates-answers-and-steering-in-the-store.md)). The engine supplies only whether a question is pending and its id: Explorer joins the two by run id and the question's exact reference, `centurion gate <key>`, and reads nothing out of a prompt. A gate whose run has not asked its question (or whose question is gone) shows as waiting for the run, with no commands. Gates need the Centurion settings below; without them a gate's question shows as an ordinary one. With them, a store the program cannot read (the store's files belong to another operating system user, say) is an error note on the page, never an ordinary question. By default Explorer only shows them: answer from a terminal.

With `EXPLORER_ACTIONS=1` (local only, never with `EXPLORER_HOSTED_CONFIG`) and `centuriond` serving the socket, a gate card also offers forms: **Approve…** and **Reject…** with an optional reason, and a steering note to the root run. Each form is offered only when Explorer's actor (the person actor `centuriond` maps from `EXPLORER_SCOPE`, read with `centurion.actor.list`) holds the grant: `begin` for the spec gate, `gate.answer` for any other, `steer` for the note ([Centurion ADR-0101](https://github.com/locusipse/products/blob/main/centurion/adrs/0101-actors-and-action-grants.md)). A form opens the review page at `/runs/<id>/actions`, which names the gate, interaction, run and decision, or the root run and note, and sends nothing until you press its button, which names what it sends (for example **Send approve for gate spec**). `centuriond` then records the action with its actor and grant and answers or signals the run ([Centurion ADR-0102](https://github.com/locusipse/products/blob/main/centurion/adrs/0102-centurion-write-operations.md)). The copyable commands stay beside the forms ([specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md), Acting on a run). On a run's workspace page the Spec section drafts comments in the tab, sends them as one batch (grant `comment`) and marks the latest version ready (grant `ready`), each through the same review page; the [workspace guide](workspace.md) has the details.
