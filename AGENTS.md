# Centurion Explorer

Explorer is a web viewer that reads runs. It has two write routes, both off by default: the eval launch (`/evals`) and the action route (`/runs/:id/actions`, `EXPLORER_ACTIONS=1`, local only, never hosted; Explorer ADR 0001, change P-80). Every other route answers 405 to anything but GET, and `routes` in `src/server.ts` lists them. Only `src/actions.tsx` sends a mutation; the read client in `src/engine.ts` refuses one. Consult the [project-standards](https://github.com/locusipse/project-standards) for documentation and git conventions.

Centurion Explorer's [spec](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md), [architecture](https://github.com/locusipse/products/blob/main/centurion-explorer/architecture/architecture.md)
and [ADRs](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/README.md) moved to products in change P-53
(2026-12-10); this repository keeps none of its own. A change to how
Centurion Explorer behaves or is built updates them there, as its own pull request with
the same change ID; a lasting decision gets an ADR there.

## Context routing table

| Question | Read first |
|---|---|
| Requirements and handoffs | [Product documents](https://github.com/locusipse/products/tree/main/centurion-explorer) and [inbox](https://github.com/locusipse/products/tree/main/centurion-explorer/inbox) |
| Features, protocol use and acceptance scenarios | [Feature specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) |
| Run the fan-out graph demo and reproduce the approval sequence | [Release rehearsal](examples/release-rehearsal/README.md) |
| A run's recorded workspace snapshots (EX19): read from Centurion's store through `workspace history --json`, never the effect log | [Feature specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) and [architecture](https://github.com/locusipse/products/blob/main/centurion-explorer/architecture/architecture.md#run-workspace) |
| A run's spec versions, comments and answers (EX20 read side): read from Centurion's store through `annotate history --json`, never the effect log | [Feature specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) and [architecture](https://github.com/locusipse/products/blob/main/centurion-explorer/architecture/architecture.md#spec-annotations) |
| Open gates and the commands that answer them (EX21 read side): read from Centurion's store through `gate list --json --recorded`, joined with the engine's pending question by run and exact reference | [Feature specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) and [architecture](https://github.com/locusipse/products/blob/main/centurion-explorer/architecture/architecture.md#pending-gates) |
| Dashboard, historical runs and bundle inspection | [Local setup](docs/guides/run-locally.md) and [feature specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) |
| Local service, browser and daemon connections | [Architecture](https://github.com/locusipse/products/blob/main/centurion-explorer/architecture/architecture.md) |
| Configure, run and compare local evals | [Local Workbench evals](docs/guides/workbench-evals.md) |
| Architecture decisions and upstream contracts | [Decision references](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/README.md) |
| How to use each feature: recordings, live terminals, artifacts, hosted review, process output, stage documents, browser tests | [Guides](docs/guides/) |
| What changed in each release | [Changelog](CHANGELOG.md) |
| The action route: its opt-in, protections, review page, request key and grants; the gate card's answer and steering forms | [Feature specification](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) (Acting on a run), `src/actions.tsx`, `src/gate-card.tsx`, `test/actions.test.mjs` against `test/fake-daemon.mjs`, `test/gates.test.mjs` |
| Comment drafts, batch send and mark ready (EX20 write side): drafts in the tab's `sessionStorage` until one batch is sent, the review page that reads quotes from the version, the stale-pin flag | [Workspace guide](docs/guides/workspace.md), `src/spec-drafts.ts`, `src/workspace.tsx`, `src/actions.tsx`, `test/actions.test.mjs`, `test/workspace-live/workspace.test.mjs` (`npm run test:workspace` with `CENTURIOND_BIN`) |
| Starting and holding the daemon (`EXPLORER_DAEMON_COMMAND`, local only): start on demand, `daemon.hold` while a browser connection is open, retiring | [Explorer ADR 0002](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/0002-explorer-starts-and-holds-centuriond.md), [local setup](docs/guides/run-locally.md), `src/daemon.ts`, `test/daemon.test.mjs` against `test/fake-centuriond.mjs`; it never takes the daemon lock or touches the socket file |
| Upstream read operations | [Engine protocol](https://github.com/locusipse/centurion-engine/blob/main/docs/protocol.md) |
| Branches, commits and pull requests | [Git rules](https://github.com/locusipse/project-standards/blob/main/general/git.md) |

Before reporting done, run `npm test`, `git diff --check origin/main...HEAD` and check changed protocol claims against the engine contract.

For changes to run browsing, also run the real-daemon Firefox acceptance test as described in the [browser acceptance guide](docs/guides/browser-acceptance-test.md). For changes to the workspace view, also run `npm run test:workspace` as described in the [workspace guide](docs/guides/workspace.md) (set `CENTURION_SPEC_BUNDLE` for the spec section; it needs a Centurion build with `annotate history`, `workspace history` and `gate list --recorded`). Gates, snapshots and spec data are read only through the Centurion CLI (`src/centurion-cli.ts`): never add a `run.effects` read for them. For changes to starting or holding the daemon, also run `test/acceptance/daemon.test.mjs` with `CENTURIOND_BIN`, `CENTURION_BIN` and `FIREFOX_BIN`. For changes to gates, run `test/acceptance/gates.test.mjs` with `CENTURION_BIN`, `CENTURIOND_BIN`, `CENTURION_GATE_BUNDLE` and `FIREFOX_BIN` as the [browser acceptance guide](docs/guides/browser-acceptance-test.md) says. For live process output changes, run `npm run test:output` with the worker fixture described in the [process output guide](docs/guides/process-output.md). For session playback changes also run `npm run test:playback` against the [recorded retry fixture](docs/guides/session-recordings.md).
