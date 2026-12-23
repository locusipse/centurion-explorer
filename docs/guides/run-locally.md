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

With neither `EXPLORER_SOCKET` nor `EXPLORER_HOSTED_CONFIG` set, Explorer finds the database as `centurion` does without a flag and reads `<database>.sock`. The database is `$CENTURION_DATABASE` when it is set and not empty, else `[daemon] database` from `<home>/config.toml` (a relative path is relative to the home), else `<home>/data/centurion.db`. The home is `$CENTURION_HOME` when set and not empty, else `~/.centurion`. A missing `config.toml` is the same as an empty one. Explorer reads only the subset the installer writes: `[table]` headers and `key = value` lines with a string, integer or boolean value, comments and blank lines; any other construct stops Explorer at start with the file and line. Other tables and keys are ignored. Setting `EXPLORER_SOCKET` skips all of this, and so does `EXPLORER_HOSTED_CONFIG`.

To have Explorer start the daemon itself, set `EXPLORER_DAEMON_COMMAND` to the absolute path of `centuriond` and `EXPLORER_CENTURION_DATABASE` to the absolute path of the database. `EXPLORER_SOCKET` may then be left out; if set, it must be the database path plus `.sock`. When a request finds no daemon on that socket, Explorer runs `centuriond --database <database> --idle-exit 5m` detached, with its output appended to `<database>.serve.log`, and waits up to 10 seconds for it to answer; past that the page says the daemon did not start and names the log. While a page is loading or holds an event stream open, Explorer holds the daemon with `daemon.hold`, so it does not retire; when the last one closes, Explorer releases the hold and the daemon's cooldown starts. A retiring daemon is waited for and replaced by a new one on the next request. Explorer never takes the daemon lock or touches the socket file, and in hosted mode it never starts or holds a daemon. `EXPLORER_DAEMON_IDLE_EXIT` (default `5m`) and `EXPLORER_DAEMON_WAIT` (default `10s`) change the cooldown and the wait, for tests.

When you set `EXPLORER_DAEMON_COMMAND`, the local Explorer web server also exits after five minutes without requests. Its timer starts when it begins listening and restarts when the last response or event stream closes. Open requests prevent shutdown. Idle HTTP keep-alive sockets do not. The server and daemon count down independently, so an active workflow can continue after the web server exits.

Run the launcher or start Explorer again to reopen it. A bookmark alone cannot start a stopped web server. To change the local web server timeout, set `EXPLORER_IDLE_EXIT` to a duration such as `30s` or `5m`. Use `0` to keep the server available. Local servers without `EXPLORER_DAEMON_COMMAND` default to `0`. Hosted servers ignore this option.

Explorer polls while you browse, including when you move through completed runs. Hiding the tab or leaving it untouched for five seconds pauses automatic reads and closes live streams. Returning to the tab or using the keyboard, mouse or touchscreen resumes updates in place. The daemon’s five-minute idle timer starts when the last request or stream releases its hold. Other clients and active work can keep it running.

Open http://127.0.0.1:4317/ for **Overview**. Counts span all pages of visible runs. **Run history** lists runs from the connected database across daemon restarts, with status filters, exact-ID lookup and links to older pages.

Open **Workflow bundles** to select an installed version, read its entry script and named Lua modules, and inspect its JSON contract and metadata. Source comes from the installed definition. A daemon that advertises only `bundle.list` shows catalog metadata and contracts. Rebuild and restart the engine daemon with `bundle.get` support to view frozen source.

Choose **Compare versions** to inspect the entry script, named modules and JSON contract side by side or in a unified diff. Each version links to its runs. [Watch the release-gate comparison](https://github.com/locusipse/centurion-explorer/pull/31).

The default scope is `local`, matching the engine CLI principal. Use `EXPLORER_SCOPE` to select another scope at startup and `PORT` to choose the local port. For the recorded Colours Codex workflow, use `EXPLORER_SCOPE=centurion.session`. When history is empty, check both the database socket and the scope that owns the run. Run `npm test` to check the build and page behavior. To send the service's own metrics, traces and logs to a local collector, set `OTEL_EXPORTER_OTLP_ENDPOINT` as the [telemetry guide](telemetry.md) says; without it nothing is sent.

On a run page, open **Workflow graph** to follow recorded stages. Select a stage for its input, outcome and event evidence. Open activity calls in the panel to inspect captured inputs by attempt. The active-stage indicator respects reduced-motion settings. [Watch the graph follow an approval](https://github.com/locusipse/centurion-explorer/pull/26).

[Watch the fan-out rehearsal](https://github.com/locusipse/centurion-explorer/pull/27) to see a parent pause and resume, collect one failed check, wait for review and join two successful branches. The video shows the parent and child graph pages side by side. The [two Lua bundles](../../examples/release-rehearsal/) run locally and use approval prompts and timers.

On a run page, event history opens at the beginning and follows new events. Filter the current page by event type, activity, or command. Open a row for its recorded payload and use its sequence link to revisit it. A row of an activity also says what it ran, from the run's recorded calls: an agent call's stage, vendor, model, effort, outcome and cost, a check's command and exit status, or a commit's subject, and how long it took; the filter matches that line too. While the run is not finished, **Running now** lists the activities with a call started and not finished, and since when. Explorer displays up to 100 events at once. Older and newer pages remain available from the daemon. During a disconnection the current page stays visible while the browser retries from its last received sequence.

Open **Activity logs** from a run to inspect its recorded capability calls, grouped by activity and attempt. Expand a call to see timing, capture policy, recorded payloads and failures. An agent call lists its **Tool uses**: each tool other than Bash, its target (a path or a pattern) and whether it ran, failed or was denied; Bash calls are under **Commands**.

To link each step and call to its span in a trace viewer, set `EXPLORER_TRACE_URL` to a URL template that names `{trace_id}` and may name `{span_id}`, such as Grafana's explore view on the local stack (`http://127.0.0.1:3000/explore?...{trace_id}...`). Explorer computes both ids as Centurion does: the trace from the root run, the span from the call's attempt and position. The template must be `http` or `https`, and it is ignored in hosted mode. A **trace ↗** link then follows each step line in the event history and each call on the activity logs page. Filter by activity ID or refresh to read the latest records from the daemon.

Expand a history event that records an activity ID and choose **View activity logs** to inspect that activity’s calls. **Back to event** returns to the same expanded event.

The run overview shows pending approval prompts and activity types awaiting a worker. As the run progresses, the overview refreshes alongside its history.

An open Centurion gate shows its name, run and summary, with the `centurion gate approve`, `centurion gate reject` and `centurion steer` commands that answer it, carrying the interaction id. This covers every unfinished run in the tree, and the **Decisions** view. The gate is Centurion's application data, so its name, summary and answers are read from Centurion's store with `centurion gate list <root> --json --recorded`, which reads the store alone. The engine supplies only whether a question is pending and its id: Explorer joins the two by run id and the question's exact reference, `centurion gate <key>`, and reads nothing out of a prompt. A gate whose run has not asked its question (or whose question is gone) shows as waiting for the run, with no commands. Gates need the Centurion settings below; without them a gate's question shows as an ordinary one. With them, a store the program cannot read (the store's files belong to another operating system user, say) is an error note on the page, never an ordinary question. By default Explorer only shows them: answer from a terminal.

With `EXPLORER_ACTIONS=1` (local only, never with `EXPLORER_HOSTED_CONFIG`) and `centuriond` serving the socket, a gate card also offers forms: **Approve…** and **Reject…** with an optional reason, and a steering note to the root run. Each form is offered only when Explorer's actor (the person actor `centuriond` maps from `EXPLORER_SCOPE`, read with `centurion.actor.list`) holds the grant: `begin` for the spec gate, `gate.answer` for any other, `steer` for the note. A form opens the review page at `/runs/<id>/actions`, which names the gate, interaction, run and decision, or the root run and note, and sends nothing until you press its button, which names what it sends (for example **Send approve for gate spec**). `centuriond` then records the action with its actor and grant and answers or signals the run. The copyable commands stay beside the forms. On a run's workspace page the Spec section drafts comments in the tab, sends them as one batch (grant `comment`) and marks the latest version ready (grant `ready`), each through the same review page; the [workspace guide](workspace.md) has the details.
