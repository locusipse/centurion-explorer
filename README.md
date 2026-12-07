# Centurion Explorer

A read-only web viewer for workflow authors and operators investigating Centurion runs. The application serves a React UI from a TypeScript Node.js service. The first slice supports run browsing and detail inspection.

Product direction lives in the [Explorer product documents](https://github.com/locusipse/products/tree/main/centurion-explorer).

The [feature specification](docs/spec.md) covers run discovery, live history and per-attempt logs.

## Run locally

Use Node.js 22 or later. Start an engine daemon against the database you want to inspect, then start Explorer from this directory.

```sh
npm ci
npm run build
EXPLORER_SOCKET=/absolute/path/to/workflows.db.sock npm start
```

Open http://127.0.0.1:4317/runs. The default scope is `local`, matching the engine CLI principal. Use `EXPLORER_SCOPE` to select another scope at startup and `PORT` to choose the local port. Run `npm test` to check the build and page behavior.
