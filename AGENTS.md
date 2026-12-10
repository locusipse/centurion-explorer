# Centurion Explorer

Explorer is a read-only web viewer. Consult the [project-standards](https://github.com/locusipse/project-standards) for documentation and git conventions.

## Context routing table

| Question | Read first |
|---|---|
| Requirements and handoffs | [Product documents](https://github.com/locusipse/products/tree/main/centurion-explorer) and [inbox](https://github.com/locusipse/products/tree/main/centurion-explorer/inbox) |
| Features, protocol use and acceptance scenarios | [Feature specification](docs/spec.md) |
| Run the fan-out graph demo and reproduce the approval sequence | [Release rehearsal](examples/release-rehearsal/README.md) |
| A run's recorded workspace snapshots (EX19): read from Centurion's store through `workspace history --json`, never the effect log | [Feature specification](docs/spec.md) and [architecture](docs/architecture.md#run-workspace) |
| A run's spec versions, comments and answers (EX20 read side): read from Centurion's store through `annotate history --json`, never the effect log | [Feature specification](docs/spec.md) and [architecture](docs/architecture.md#spec-annotations) |
| Open gates and the commands that answer them (EX21 read side): read from Centurion's store through `gate list --json --recorded`, joined with the engine's pending question by run and exact reference | [Feature specification](docs/spec.md) and [architecture](docs/architecture.md#pending-gates) |
| Dashboard, historical runs and bundle inspection | [Local setup](README.md#run-locally) and [feature specification](docs/spec.md) |
| Local service, browser and daemon connections | [Architecture](docs/architecture.md) |
| Configure, run and compare local evals | [Local Workbench evals](README.md#run-local-workbench-evals) |
| Architecture decisions and upstream contracts | [Decision references](docs/adr/README.md) |
| Upstream read operations | [Engine protocol](https://github.com/locusipse/centurion-engine/blob/master/docs/protocol.md) |

Before reporting done, run `npm test`, `git diff --check origin/main...HEAD` and check changed protocol claims against the engine contract.

For changes to run browsing, also run the real-daemon Firefox acceptance test as described in the [README](README.md#browser-acceptance-test). For changes to the workspace view, also run `npm run test:workspace` as described in the [README](README.md#inspect-a-runs-workspace) (set `CENTURION_SPEC_BUNDLE` for the spec section; it needs a Centurion build with `annotate history`, `workspace history` and `gate list --recorded`). Gates, snapshots and spec data are read only through the Centurion CLI (`src/centurion-cli.ts`): never add a `run.effects` read for them. For changes to gates, the browser suite needs `CENTURION_BIN` and `CENTURION_GATE_BUNDLE` as the README says. For live process output changes, run `npm run test:output` with the worker fixture described in the README. For session playback changes also run `npm run test:playback` against the [recorded retry fixture](README.md#play-a-session-recording).
