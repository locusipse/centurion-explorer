# Centurion Explorer

Explorer is a read-only web viewer. Consult the [project-standards](https://github.com/locusipse/project-standards) for documentation and git conventions.

## Context routing table

| Question | Read first |
|---|---|
| Requirements and handoffs | [Product documents](https://github.com/locusipse/products/tree/main/centurion-explorer) and [inbox](https://github.com/locusipse/products/tree/main/centurion-explorer/inbox) |
| Features, protocol use and acceptance scenarios | [Feature specification](docs/spec.md) |
| Run the fan-out graph demo and reproduce the approval sequence | [Release rehearsal](examples/release-rehearsal/README.md) |
| A run's recorded workspace snapshots (EX19) | [Feature specification](docs/spec.md) and [architecture](docs/architecture.md#run-workspace) |
| Pending gates and the commands that answer them (EX21 read side) | [Feature specification](docs/spec.md) and [architecture](docs/architecture.md#pending-gates) |
| Dashboard, historical runs and bundle inspection | [Local setup](README.md#run-locally) and [feature specification](docs/spec.md) |
| Local service, browser and daemon connections | [Architecture](docs/architecture.md) |
| Configure, run and compare local evals | [Local Workbench evals](README.md#run-local-workbench-evals) |
| Architecture decisions and upstream contracts | [Decision references](docs/adr/README.md) |
| Upstream read operations | [Engine protocol](https://github.com/locusipse/centurion-engine/blob/master/docs/protocol.md) |

Before reporting done, run `npm test`, `git diff --check origin/main...HEAD` and check changed protocol claims against the engine contract.

For changes to run browsing, also run the real-daemon Firefox acceptance test as described in the [README](README.md#browser-acceptance-test). For changes to the workspace view, also run `npm run test:workspace` as described in the [README](README.md#inspect-a-runs-workspace). For live process output changes, run `npm run test:output` with the worker fixture described in the README. For session playback changes also run `npm run test:playback` against the [recorded retry fixture](README.md#play-a-session-recording).
