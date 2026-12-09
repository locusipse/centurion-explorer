# Centurion Explorer

Explorer is a read-only web viewer. Consult the [project-standards](https://github.com/locusipse/project-standards) for documentation and git conventions.

## Context routing table

| Question | Read first |
|---|---|
| Requirements and handoffs | [Product documents](https://github.com/locusipse/products/tree/main/centurion-explorer) and [inbox](https://github.com/locusipse/products/tree/main/centurion-explorer/inbox) |
| Features, protocol use and acceptance scenarios | [Feature specification](docs/spec.md) |
| Run the fan-out graph demo and reproduce the approval sequence | [Release rehearsal](examples/release-rehearsal/README.md) |
| Dashboard, historical runs and bundle inspection | [Local setup](docs/guides/run-locally.md) and [feature specification](docs/spec.md) |
| Local service, browser and daemon connections | [Architecture](docs/architecture.md) |
| Configure, run and compare local evals | [Local Workbench evals](docs/guides/workbench-evals.md) |
| Architecture decisions and upstream contracts | [Decision references](docs/adr/README.md) |
| How to use each feature: recordings, live terminals, artifacts, hosted review, process output, stage documents, browser tests | [Guides](docs/guides/) |
| What changed in each release | [Changelog](CHANGELOG.md) |
| Upstream read operations | [Engine protocol](https://github.com/locusipse/centurion-engine/blob/main/docs/protocol.md) |
| Branches, commits and pull requests | [Git rules](https://github.com/locusipse/project-standards/blob/main/general/git.md) |

Before reporting done, run `npm test`, `git diff --check origin/main...HEAD` and check changed protocol claims against the engine contract.

For changes to run browsing, also run the real-daemon Firefox acceptance test as described in the [browser acceptance guide](docs/guides/browser-acceptance-test.md). For live process output changes, run `npm run test:output` with the worker fixture described in the [process output guide](docs/guides/process-output.md). For session playback changes also run `npm run test:playback` against the [recorded retry fixture](docs/guides/session-recordings.md).
