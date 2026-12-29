# Centurion Explorer

Centurion Explorer is a D3 workspace for investigating workflow runs. A
TypeScript service reads history and logs from the engine daemon. Local
operators can enable grant-based approvals, steering and Workbench launches.
Hosted sessions use the authenticated gateway for scoped review.

## Status

Status (2026-12-09): the first local release, v0.1.0 (2026-12-07), covers run
discovery, resumable event history, wait explanations and recorded capability
logs. Since then `main` adds a workspace overview, bundle inspection and version
comparison, a workflow graph, session recording playback, live terminals,
attempt artifact downloads, followed process output, retained stage
documents, hosted review behind an authenticated gateway, and local Workbench
evals ([Changelog](CHANGELOG.md)). The eval controls are available only in
local Explorer with explicit configuration.

## Getting started

The [release page](https://github.com/locusipse/centurion-explorer/releases)
has Explorer with its own Node.js runtime for macOS on arm64 and Linux on arm64
and x86-64 (`darwin-arm64`, `linux-arm64`, `linux-x86_64`). It reads the daemon
of [Centurion](https://github.com/locusipse/centurion/releases), and can start
it. On a Mac, to download both and start Explorer, run

```sh
curl -fsSLO https://github.com/locusipse/centurion/releases/download/v0.4.0/centurion-0.4.0-darwin-arm64.tar.gz
curl -fsSLO https://github.com/locusipse/centurion-explorer/releases/download/v0.3.2/centurion-explorer-0.3.2-darwin-arm64.tar.gz
mkdir -p "$HOME/centurion-0.4.0" "$HOME/centurion-explorer-0.3.2" "$HOME/.centurion/data"
tar -xzf centurion-0.4.0-darwin-arm64.tar.gz -C "$HOME/centurion-0.4.0"
tar -xzf centurion-explorer-0.3.2-darwin-arm64.tar.gz -C "$HOME/centurion-explorer-0.3.2"
EXPLORER_DAEMON_COMMAND="$HOME/centurion-0.4.0/bin/centuriond" \
EXPLORER_CENTURION="$HOME/centurion-0.4.0/bin/centurion" \
  "$HOME/centurion-explorer-0.3.2/bin/centurion-explorer"
```

Open http://127.0.0.1:4317/. Set `PORT` when that port is taken. The data is in
`~/.centurion/data`, or under the folder `CENTURION_HOME` names; the daemon does
not make that folder. On Linux, Centurion links the system's libcurl, 7.85.0 or
later with HTTPS.

### From source

Use Node.js 22.12 or later. Start an engine daemon for a new local database,
with the engine CLI on your path:

```sh
centurion-workflow --database "$PWD/workflows.db" serve
```

In a second terminal, from the Explorer checkout, pass the absolute database
path plus `.sock`. `EXPLORER_SOCKET` is optional: without it, Explorer uses the
socket of the Centurion home's database, `~/.centurion/data/centurion.db.sock`
by default, so the explicit form is for a database elsewhere:

```sh
npm ci
npm run build
EXPLORER_SOCKET=/absolute/path/to/workflows.db.sock npm start
```

Open http://127.0.0.1:4317/. The [local setup guide](docs/guides/run-locally.md)
covers scopes, ports and each page.

## Licences

`npm run build` writes `dist/THIRD-PARTY-NOTICES.txt`, the licences of the
third-party code and fonts in the bundles; it goes with `dist/` wherever that is
distributed. The build stops for a package with no licence file. The packages
the server loads from `node_modules` carry their own licence files.

## Documentation

| Document | What it covers |
|---|---|
| [Run locally](docs/guides/run-locally.md) | Overview, run history, bundles, version comparison, graph, event history, activity logs |
| [Browser acceptance tests](docs/guides/browser-acceptance-test.md) | The Firefox suite and the parity test against `run watch` |
| [Inspect a run's workspace](docs/guides/workspace.md) | Workspace snapshots, spec annotations and the Centurion settings, read from Centurion's store |
| [Play a session recording](docs/guides/session-recordings.md) | Retained casts and the playback test |
| [Watch a live terminal](docs/guides/live-terminals.md) | The Centurion terminal feed |
| [Download an attempt artifact](docs/guides/attempt-artifacts.md) | Retained attempt artifacts |
| [Hosted review](docs/guides/hosted-review.md) | Explorer behind an authenticated gateway |
| [Follow process output](docs/guides/process-output.md) | Published stdout and stderr, and the output test |
| [Inspect retained stage documents](docs/guides/stage-documents.md) | Document receipts and the Workbench handoff check |
| [Run local Workbench evals](docs/guides/workbench-evals.md) | Configuring, running and comparing evals |
| [Release rehearsal](examples/release-rehearsal/README.md) | The fan-out graph demo bundles |
| [Changelog](CHANGELOG.md) | What changed in each release |
