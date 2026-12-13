# Centurion Explorer

A read-only web viewer for workflow authors and operators investigating
Centurion runs. A TypeScript Node.js service reads runs, history and recorded
activity logs from an engine daemon and serves a React UI. Run views are
read-only: approval prompts are shown read-only, and the browser cannot type
into a terminal or answer a prompt. The local eval page can start Workbench
eval runs when configured. Product direction is in the
[Explorer product documents](https://github.com/locusipse/products/tree/main/centurion-explorer).

## Status

Status (2026-12-09): the first local release, v0.1.0 (2026-12-07), covers run
discovery, resumable event history, wait explanations and recorded capability
logs. Since then `main` adds a home dashboard, bundle inspection and version
comparison, a workflow graph, session recording playback, live terminals,
attempt artifact downloads, followed process output, retained stage
documents, hosted review behind an authenticated gateway, and local Workbench
evals ([Changelog](CHANGELOG.md)). The eval controls are available only in
local Explorer with explicit configuration.

## Getting started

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

## Documentation

| Document | What it covers |
|---|---|
| [Spec](https://github.com/locusipse/products/blob/main/centurion-explorer/specs/spec.md) | Features, protocol use and acceptance scenarios |
| [Architecture](https://github.com/locusipse/products/blob/main/centurion-explorer/architecture/architecture.md) | The local service, browser and daemon connections |
| [Decisions](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/README.md) | Decision references and upstream contracts |
| [Run locally](docs/guides/run-locally.md) | Dashboard, run history, bundles, version comparison, graph, event history, activity logs |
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
