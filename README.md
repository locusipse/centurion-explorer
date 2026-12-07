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

On a run page, event history opens at the beginning and follows new events. Filter the current page by event type, activity, or command. Open a row for its recorded payload and use its sequence link to revisit it. Explorer displays up to 100 events at once. Older and newer pages remain available from the daemon. During a disconnection the current page stays visible while the browser retries from its last received sequence.

Open **Activity logs** from a run to inspect its recorded capability calls, grouped by activity and attempt. Expand a call to see timing, capture policy, recorded payloads and failures. Filter by activity ID or refresh to read the latest records from the daemon.

Expand a history event that records an activity ID and choose **View activity logs** to inspect that activity’s calls. **Back to event** returns to the same expanded event.

The run overview shows pending approval prompts and activity types awaiting a worker. As the run progresses, the overview refreshes alongside its history.

## Browser acceptance test

With Node.js 22.12 or later, Firefox and a built engine CLI installed, run the browser acceptance suite. Set the paths for your machine.

```sh
CENTURION_WORKFLOW=/path/to/centurion-workflow FIREFOX_BIN=/path/to/firefox npm run test:browser
```

Each test starts a daemon and Explorer on loopback with its own temporary database. One checks pagination, filtering, exact-ID lookup and run visibility. Another runs a three-level workflow and checks the failed child’s recorded error and links to its immediate parent and root. Set `EXPLORER_SCREENSHOT_DIR` to keep Firefox screenshots of the older runs page and the failed child.
