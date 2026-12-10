# Centurion Explorer

A read-only web viewer for workflow authors and operators investigating Centurion runs. The application serves a React UI from a TypeScript Node.js service. The first local release includes run discovery, resumable event history, wait explanations and recorded capability logs.

Product direction lives in the [Explorer product documents](https://github.com/locusipse/products/tree/main/centurion-explorer).

The [feature specification](docs/spec.md) covers run discovery, live history, per-attempt logs, a run's recorded workspace snapshots and its pending gates.

[Watch a workflow run in Explorer (37-second video)](https://github.com/locusipse/centurion-explorer/pull/15). Follow a Lua workflow from the terminal into the run viewer, see it wait for approval, then watch its history update after the author approves it from the CLI.

## Run locally

Use Node.js 22.12 or later. To start an engine daemon for a new local database, run the following in a terminal with the engine CLI on your path.

```sh
centurion-workflow --database "$PWD/workflows.db" serve
```

Use the absolute database path plus `.sock` in a second terminal. An existing daemon can also supply its socket path. From the Explorer checkout:

```sh
npm ci
npm run build
EXPLORER_SOCKET=/absolute/path/to/workflows.db.sock npm start
```

Open http://127.0.0.1:4317/ for the dashboard. Its cards summarize the latest 50 visible runs. **Run history** lists runs from the connected database across daemon restarts, with status filters, exact-ID lookup and links to older pages.

Open **Workflow bundles** to select an installed version, read its entry script and named Lua modules, and inspect its JSON contract and metadata. Source comes from the installed definition. A daemon that advertises only `bundle.list` shows catalog metadata and contracts. Rebuild and restart the engine daemon with `bundle.get` support to view frozen source.

Choose **Compare versions** to inspect the entry script, named modules and JSON contract side by side or in a unified diff. Each version links to its runs. [Watch the release-gate comparison](https://github.com/locusipse/centurion-explorer/pull/31).

The default scope is `local`, matching the engine CLI principal. Use `EXPLORER_SCOPE` to select another scope at startup and `PORT` to choose the local port. For the recorded Colours Codex workflow, use `EXPLORER_SCOPE=centurion.session`. When history is empty, check both the database socket and the scope that owns the run. Run `npm test` to check the build and page behavior.

On a run page, open **Workflow graph** to follow recorded stages. Select a stage for its input, outcome and event evidence. Open activity calls in the panel to inspect captured inputs by attempt. The active-stage indicator respects reduced-motion settings. [Watch the graph follow an approval](https://github.com/locusipse/centurion-explorer/pull/26).

[Watch the fan-out rehearsal](https://github.com/locusipse/centurion-explorer/pull/27) to see a parent pause and resume, collect one failed check, wait for review and join two successful branches. The video shows the parent and child graph pages side by side. The [two Lua bundles](examples/release-rehearsal/) run locally and use approval prompts and timers.

On a run page, event history opens at the beginning and follows new events. Filter the current page by event type, activity, or command. Open a row for its recorded payload and use its sequence link to revisit it. Explorer displays up to 100 events at once. Older and newer pages remain available from the daemon. During a disconnection the current page stays visible while the browser retries from its last received sequence.

Open **Activity logs** from a run to inspect its recorded capability calls, grouped by activity and attempt. Expand a call to see timing, capture policy, recorded payloads and failures. Filter by activity ID or refresh to read the latest records from the daemon.

Expand a history event that records an activity ID and choose **View activity logs** to inspect that activity’s calls. **Back to event** returns to the same expanded event.

The run overview shows pending approval prompts and activity types awaiting a worker. As the run progresses, the overview refreshes alongside its history.

An open Centurion gate shows its name, run and summary, with the `centurion gate approve`, `centurion gate reject` and `centurion steer` commands that answer it, carrying the interaction id. This covers every unfinished run in the tree, and the stage panel of the workflow graph. The gate is Centurion's application data, so its name, summary and answers are read from Centurion's store with `centurion gate list <root> --json --recorded`, which reads the store alone ([Centurion ADR-0094](https://github.com/locusipse/centurion/blob/main/docs/adr/0094-gates-answers-and-steering-in-the-store.md)). The engine supplies only whether a question is pending and its id: Explorer joins the two by run id and the question's exact reference, `centurion gate <key>`, and reads nothing out of a prompt. A gate whose run has not asked its question (or whose question is gone) shows as waiting for the run, with no commands. Gates need the Centurion settings below; without them a gate's question shows as an ordinary one. With them, a store the program cannot read (the store's files belong to another operating system user, say) is an error note on the page, never an ordinary question. Explorer only shows them: answer from a terminal. Writing from Explorer is the next step ([specification](docs/spec.md)).

## Browser acceptance test

With Node.js 22.12 or later, Firefox and a built engine CLI installed, run the browser acceptance suite. Set the paths for your machine.

```sh
CENTURION_WORKFLOW=/path/to/centurion-workflow FIREFOX_BIN=/path/to/firefox npm run test:browser
```

Each test starts a daemon and Explorer on loopback with its own temporary database. Coverage includes run discovery and visibility, failed-child lineage, restart and catch-up, multi-page event history, inert payload display, and daemons with missing operations or incompatible versions. Set `EXPLORER_SCREENSHOT_DIR` to keep the screenshots captured by the suite.

To compare both viewers against one live approval workflow, set
`CENTURION_WORKFLOW` to the Centurion executable that provides `run watch`,
set `FIREFOX_BIN` as above and run `npm run test:parity`. The test checks
the wait reason, event sequence and recorded result in both clients.

The gate tests need a real Centurion: set `CENTURION_BIN` to a Centurion build that has `gate list --recorded` and `CENTURION_GATE_BUNDLE` to its `src/host/testdata/bundles/workflow-gate` directory (its sibling `workflow-gate-child` is installed too). The gate test then runs a real `wf.gate` in a root and in a child run and browses the gates it records; without these two settings it fails with a message that asks for them.

## Inspect a run's workspace

A run's page links to its workspace: the changed files and diff of the workspace snapshots that Centurion's store holds for the run tree (`wf.changes` in the Centurion workflow library records one). A snapshot is Centurion's application data, so Explorer reads it with `centurion workspace history <root> --json` ([Centurion ADR-0095](https://github.com/locusipse/centurion/blob/main/docs/adr/0095-workspace-snapshots-in-the-store.md)) and never from the effect log or from disk; the engine is asked only for the run. The snapshots are grouped by the run that took them. A call that failed or kept no payload recorded no snapshot, so it is not shown. The page needs the Centurion settings below: without them it says snapshots are not configured. To check it against a real run, set `CENTURION_BIN` to a Centurion executable that has `workspace history`, `CENTURION_FAKE_CLAUDE` to Centurion's `src/host/testdata/fake-claude`, `CENTURION_WORKSPACE_BUNDLE` to its `src/host/testdata/bundles/workflow-changes` directory and `FIREFOX_BIN` as above, then run `npm run test:workspace`. The test makes a repository, runs the bundle against the fake claude with a store, and browses the two snapshots the store then holds. No live model runs.

The page also has a Spec section when Centurion's store holds spec data for the run tree's root ([Centurion ADR-0092](https://github.com/locusipse/centurion/blob/main/docs/adr/0092-spec-annotations-and-the-revision-loop.md)): each conductor's latest version of the spec as numbered lines, and the comments sent on it with their answers. The spec record, the gates and the workspace snapshots are Centurion's application data, so Explorer reads them from Centurion's store and not from the effect log: it runs the `centurion` program (`annotate history <run> --json` for the spec, `gate list <run> --json --recorded` for gates, `workspace history <run> --json` for snapshots) and shows what it returns. Gates, snapshots and spec data are read only through the Centurion CLI. Settings turn this on, all unset by default, and hosted mode has none:

- `EXPLORER_CENTURION`: the Centurion program to run, such as `/path/to/centurion`.
- `EXPLORER_CENTURION_STORE`: the absolute path of Centurion's store, which Explorer passes to the program as `CENTURION_STORE`. It is the file the daemon's Centurion writes: `CENTURION_STORE` there, otherwise `<database stem>-store.db` beside the engine's database.
- `EXPLORER_CENTURION_DATABASE` (optional): the absolute path of the engine database the store belongs to, which Explorer passes to the program as `CENTURION_DATABASE`. The store records which engine database it belongs to; with this setting the program's check compares the right file, and without it the program compares the store with its own default database and may warn or prove nothing. A wrong store shows empty sections, not errors.

Explorer must run as the same operating system user as the daemon: the store's files are mode 0600 and the program needs the write-ahead log beside the store. Calls have a 10 second timeout and a bounded output, one call per root and command is in flight at a time, and a read is reused for 2 seconds.

With the program or the store unset the Spec and Snapshots sections say they are not configured. Explorer shows the commands `centurion annotate show <run>` and `centurion annotate send <run>`; a gate whose recorded answers include `revise` shows them on its gate card. Explorer reads and shows; it cannot create or send a comment. The same test also runs Centurion's `src/host/testdata/bundles/workflow-spec` directory (set `CENTURION_SPEC_BUNDLE` to it): it drafts and sends two comments with `centurion annotate`, lets the daemon continue the run, and browses the versions, comments and answers the store then holds, and the gate that waits for comments. `CENTURION_BIN` must be a Centurion build that has `annotate history`, `gate list --recorded` and `workspace history`.

## Play a session recording

Set `EXPLORER_RECORDINGS_DIR` to the host-owned directory of retained casts for
the configured daemon and scope. The session producer or operator places each
finalized Impulsor asciicast v3 file there as
`<run_id>.<attempt_id>.<position>.cast`. These values come from the run and
its capability call. Explorer opens files read-only.

For Centurion’s Colours Claude print profile, use the run’s host evidence
directory directly. Explorer also recognizes its three task files
(`T-001.cast` through `T-003.cast`) when the attempt file is absent and the
session receipt identifies the same profile, task, filename and digest.
The current guarded headless profile retains metadata. Opening such a cast
shows that it contains no terminal output.

Open **Activity logs**, find the attempt and choose **Play terminal recording**.
The player supports pause, seeking and replay. A recording requires full
capture and a finished session call with a SHA-256 receipt. Missing files,
digest mismatches and recordings without output are explained on the player
page. The player receives terminal output and resize events only.

To reproduce the retry in Firefox, generate the [Centurion playback fixture](https://github.com/locusipse/centurion/blob/main/docs/impulsor.md#terminal-playback-fixture).
Use the same `CENTURION_PLAYBACK_FIXTURE` directory and the engine and Firefox
paths from the browser suite, then run `npm run test:playback`.

## Watch a live terminal

Set `EXPLORER_TERMINAL_SOCKET` to the absolute path of the private Centurion
terminal feed. Use the engine daemon and scope that own the runs in that
feed. Open **Live terminals** on a run page, pick an activity attempt, and
watch the current screen. Leaving the pane leaves the session running.

Explorer shows withheld or unavailable screens as status. If the session
ends, the pane uses the recorded attempt outcome and only links to playback
when a verified recording contains terminal output. Reloading the pane
resolves that same attempt. If a private Colours runtime has closed, reopen
its run socket with [Colours inspection](https://github.com/locusipse/centurion/blob/main/README.md#watch-a-live-terminal). The browser cannot choose a socket, type into the terminal,
or answer a prompt.

## Download an attempt artifact

Open **Activity logs** and select the download under the owning attempt. Set `EXPLORER_RECORDINGS_DIR` to the producer's evidence directory. The verified Colours checkpoints publish NOTES.md or COLOURS.md with a digest-bound receipt. Removing the retained blob expires the download.

## Hosted review behind an authenticated gateway

Keep Explorer on loopback beside the HTTPS gateway. Configure the gateway to sign reviewers in with your identity provider, request an access token for Explorer, and replace the upstream Authorization header with that token on each request. Forward the public Host header and disable buffering for event streams. The provider must issue signed JWT access tokens with type `at+jwt`, subject, issuer, audience, issued-at and expiry. Explorer verifies RS256 or ES256 signatures with the public keys in its operator-managed policy.

Set `EXPLORER_HOSTED_CONFIG` to an absolute JSON file owned by the deployment operator. Each tenant has its own engine socket. A member's scope selects the runs the engine permits that principal to read. Configure terminal and recording sources separately per tenant when available.

```json
{
  "origin": "https://explorer.example.org",
  "issuer": "https://identity.example.org",
  "audience": "centurion-explorer",
  "jwks": { "keys": [] },
  "tenants": [{
    "id": "example",
    "socket": "/srv/example/engine.sock",
    "members": [{ "subject": "reviewer-id-from-issuer", "scope": "local" }]
  }]
}
```

Populate `jwks.keys` with the issuer's public signing keys before starting the service. Rotate keys and membership by replacing the file atomically. Requests reread the policy. An open history stream renews within 30 seconds and closes by token expiry. Use the ordinary run and event URLs for links from CI.

## Follow process output

On an activity log, select **Follow process output** for an attempt whose worker publishes approved lines. Configure the producer's private evidence directory through the same local or tenant setting used for recordings. The pane follows stdout and stderr, shows withheld lines and keeps the most recent 128 rows. Refresh the logs page to discover a newly opened feed. [Worker publication contract](https://github.com/locusipse/centurion/blob/main/docs/adr/0079-publish-approved-attempt-output.md)

Set `CENTURION_HOST_TESTS` to the Centurion host test binary and `FIREFOX_BIN` to Firefox. Run `npm run test:output` to watch a real process publish stdout before it exits, report an error on stderr and retry in a separate attempt.

### Inspect retained stage documents

In the workflow graph, select a completed activity that publishes a document receipt. Expand its input or output document to read the captured text and SHA-256. **View producer** opens the matching earlier activity attempt. **View run input** opens the submitted run input. Documents are available once the activity completes.

The [Workbench handoff scenario](https://github.com/locusipse/product-workbench/tree/main/scenarios/document-handoff) produces a historical run and a changed working copy. To check these together in Firefox, start Explorer on its retained database, build Explorer and run:

```sh
HANDOFF_EVIDENCE=/tmp/spec-handoff EXPLORER_ORIGIN=http://127.0.0.1:4317 \
  FIREFOX_BIN=/path/to/firefox node --test test/handoff/documents.test.mjs
```

## Run local Workbench evals

Set `EXPLORER_EVAL_WORKBENCH` to the absolute path of the Workbench
checkout and `EXPLORER_EVAL_STORE` to its absolute evidence store path.
Set `EXPLORER_EVAL_CENTURION` when the Centurion binary is outside the
server's path. Use Python 3.12 or newer. Keep the usual Centurion socket
configuration to open run history from eval results.

Open **Evals** to select registered evidence, edit settings, save a
revision, and run the grade, workflow replay, or a new document-handoff
workflow. Use **Compare eval runs**
to select a baseline and candidate. Results retain their configuration
revision and per-check evidence. This controls the local Workbench runner.
It is available in local Explorer with the explicit configuration above.
[Set up Workbench evidence](https://github.com/locusipse/product-workbench#open-evals-in-explorer)

When Workbench has a prepared live submission registered, choose it under
**Live evals**. Review the execution profile, both submission digests, the
estimate, and the budget, then confirm the launch. Workbench runs the eval
in the background. Reopen the job from **Live job history** to inspect its
state, recorded run IDs, and final checks. Finished jobs appear in run
comparisons. A walkthrough verified in the eval is available for download.
