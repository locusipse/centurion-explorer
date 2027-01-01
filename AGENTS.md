# Centurion Explorer

This repository is public. See [Contributing](CONTRIBUTING.md) and the [MIT license](LICENSE).

Explorer is a web viewer that reads runs. It has two write routes, both off by default: the eval launch (`/evals`) and the action route (`/runs/:id/actions`, `EXPLORER_ACTIONS=1`, local only, never hosted). Every other route answers 405 to anything but GET, and `routes` in `src/server.ts` lists them. Only `src/actions.tsx` sends a mutation; the read client in `src/engine.ts` refuses one. Consult the [project-standards](https://github.com/locusipse/project-standards) for documentation and git conventions.

## Context routing table

| Question | Read first |
|---|---|
| Features, protocol use and acceptance scenarios | [README](README.md), [guides](docs/guides/), [tests](test/) |
| The default interface at `/`: its pages, build and tests | [prototype/README.md](prototype/README.md), [workflow coverage](prototype/PARITY.md) |
| Run the fan-out graph demo and reproduce the approval sequence | [Release rehearsal](examples/release-rehearsal/README.md) |
| A run's recorded workspace snapshots: read from Centurion's store through `workspace history --json`, never the effect log | [Workspace guide](docs/guides/workspace.md), `src/workspace-data.ts`, `test/workspace.test.mjs` |
| A run's spec versions, comments and answers (read side): read from Centurion's store through `annotate history --json`, never the effect log | [Workspace guide](docs/guides/workspace.md), `src/spec-data.ts`, `test/workspace.test.mjs` |
| Open gates and the commands that answer them (read side): read from Centurion's store through `gate list --json --recorded`, joined with the engine's pending question by run and exact reference | `src/gates-data.ts`, `src/gates.ts`, `test/gates.test.mjs` |
| A running tree's model turns of every vendor: read from Centurion's store through `turn progress --json` (`centurion.turn_progress.v2`, or v1 from an older Centurion), polled through `GET /runs/:id/turns` by the run page and, for a running turn's text, tool uses and usage under its call, by the activity logs page; the usage view's Anthropic API turns | `src/turn-progress-data.ts`, `src/turn-progress.ts`, `src/turn-live.ts`, `src/logs.tsx`, `src/usage.tsx`, `test/turn-progress.test.mjs`, `test/agent-usage.test.mjs` |
| What each activity ran, on the run page: one line per activity from `run.effects`, served by `GET /runs/:id/steps` and shown in the history rows and in Running now; never used for gates, snapshots or spec data | `src/steps.ts`, `src/history.ts`, `test/steps.test.mjs` |
| An agent call's tool uses and its trace link: `tools` from the effect log on the activity logs page; `EXPLORER_TRACE_URL`, local only, with the trace and span ids computed as Centurion's telemetry computes them (root run; attempt and position) | `src/trace.ts`, `src/logs.tsx`, `src/steps.ts`, `test/trace.test.mjs` |
| Dashboard, historical runs and bundle inspection | [Local setup](docs/guides/run-locally.md) |
| Local service, browser and daemon connections | [Local setup](docs/guides/run-locally.md), `src/server.ts`, `src/engine.ts`, `src/daemon.ts` |
| Configure, run and compare local evals | [Local Workbench evals](docs/guides/workbench-evals.md) |
| How to use each feature: recordings, live terminals, artifacts, hosted review, process output, stage documents, browser tests | [Guides](docs/guides/) |
| What changed in each release | [Changelog](CHANGELOG.md) |
| The action route: its opt-in, protections, review page, request key and grants; the gate card's answer and steering forms | `src/actions.tsx`, `src/gate-card.tsx`, `test/actions.test.mjs` against `test/fake-daemon.mjs`, `test/gates.test.mjs` |
| Comment drafts, batch send and mark ready (write side): drafts in the tab's `sessionStorage` until one batch is sent, the review page that reads quotes from the version, the stale-pin flag | [Workspace guide](docs/guides/workspace.md), `src/spec-drafts.ts`, `src/workspace.tsx`, `src/actions.tsx`, `test/actions.test.mjs`, `test/workspace-live/workspace.test.mjs` (`npm run test:workspace` with `CENTURIOND_BIN`) |
| The live workspace: the tree, a file and the watch from `centuriond`'s `centurion.workspace.*` operations, never from disk or the engine; the version picker and its file states | [Workspace guide](docs/guides/workspace.md), `src/workspace-live.ts`, `src/workspace-watch.ts`, `src/workspace.tsx`, `test/workspace-live.test.mjs` against `test/fake-daemon.mjs`, `test/workspace-live/workspace.test.mjs` (`npm run test:workspace` with `CENTURIOND_BIN`) |
| Starting and holding the daemon (`EXPLORER_DAEMON_COMMAND`, local only): start on demand, `daemon.hold` while a browser connection is open, retiring | [Local setup](docs/guides/run-locally.md), `src/daemon.ts`, `test/daemon.test.mjs` against `test/fake-centuriond.mjs`; it never takes the daemon lock or touches the socket file |
| The default socket: with neither `EXPLORER_SOCKET` nor `EXPLORER_HOSTED_CONFIG`, the database from `$CENTURION_DATABASE`, `<home>/config.toml` or `<home>/data/centurion.db`, and `<database>.sock`; the small `config.toml` reader | [Local setup](docs/guides/run-locally.md), `src/home.ts`, `test/home.test.mjs` |
| Service telemetry: OTLP JSON over `fetch` to `OTEL_EXPORTER_OTLP_ENDPOINT`, loopback only unless `CENTURION_OTLP_ALLOW_REMOTE=1`; the instruments, spans and log records | [Telemetry guide](docs/guides/telemetry.md), `src/telemetry.ts`, `test/telemetry.test.mjs` against a fake collector |
| The measurements page (proposed): `GET /telemetry`, local only, five minutes of the exported instruments kept in the process; the proposed selection and budgets | [Telemetry guide](docs/guides/telemetry.md#the-measurements-page), `src/measurements.tsx`, `Telemetry.measure` and `measurements` in `src/telemetry.ts`, `test/telemetry.test.mjs` |
| The command line: `--help`, `--version` and the refusal of any other argument; a new environment variable goes in the usage text too | `src/cli.ts`, `test/cli.test.mjs` |
| Upstream read operations | [Engine protocol](https://github.com/locusipse/centurion-engine/blob/main/docs/protocol.md) |
| Branches, commits and pull requests | [Git rules](https://github.com/locusipse/project-standards/blob/main/general/git.md) |

Requirements, feature specification and architecture documents are not in this repository.

Telemetry adds no npm OpenTelemetry package: `src/telemetry.ts` writes OTLP JSON itself. A metric's attributes never carry a run id, a path or an identity; a request is measured by its route's `template` in `routes`. A change that adds something worth watching adds its panel to the dashboards kept outside this repository, and its instrument or log record to the [telemetry guide](docs/guides/telemetry.md).

Before reporting done, run `npm test`, `git diff --check origin/main...HEAD` and check changed protocol claims against the engine contract.

For changes to run browsing, also run the real-daemon Firefox acceptance test as described in the [browser acceptance guide](docs/guides/browser-acceptance-test.md). For changes to the workspace view, also run `npm run test:workspace` as described in the [workspace guide](docs/guides/workspace.md) (set `CENTURION_SPEC_BUNDLE` for the spec section; it needs a Centurion build with `annotate history`, `workspace history` and `gate list --recorded`). Gates, snapshots and spec data are read only through the Centurion CLI (`src/centurion-cli.ts`): never add a `run.effects` read for them. For changes to starting or holding the daemon, also run `test/acceptance/daemon.test.mjs` with `CENTURIOND_BIN`, `CENTURION_BIN` and `FIREFOX_BIN`. For changes to gates, run `test/acceptance/gates.test.mjs` with `CENTURION_BIN`, `CENTURIOND_BIN`, `CENTURION_GATE_BUNDLE` and `FIREFOX_BIN` as the [browser acceptance guide](docs/guides/browser-acceptance-test.md) says. For live process output changes, run `npm run test:output` with the worker fixture described in the [process output guide](docs/guides/process-output.md). For session playback changes also run `npm run test:playback` against the [recorded retry fixture](docs/guides/session-recordings.md).
