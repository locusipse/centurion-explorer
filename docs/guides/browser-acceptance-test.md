# Browser acceptance tests

With Node.js 22.12 or later, Firefox and a built engine CLI installed, run the browser acceptance suite. Set the paths for your machine.

```sh
CENTURION_WORKFLOW=/path/to/centurion-workflow FIREFOX_BIN=/path/to/firefox npm run test:browser
```

Each test starts a daemon and Explorer on loopback with its own temporary database. Set `EXPLORER_SCREENSHOT_DIR` to keep the screenshots captured by the suite. The suite runs every `test/acceptance/*.test.mjs` file. The list names each file and what its cases check.

- `run-browser.test.mjs`: run discovery and visibility. An operator pages back to an older failure, filters by status, opens a run by exact ID, and gets a 404 for another principal's run.
- `dashboard.test.mjs`: historical runs and bundles. The dashboard, the run list with its status filter and the run's link to its bundle version; the installed entry script, modules and input contract after the source directory is removed (with highlighting); a bundle's run list with its status filter and paging past a full page of newer runs from another version; a 404 for a bundle the principal may not read or a missing module; a 390 pixel wide viewport without horizontal scrolling.
- `bundle-diff.test.mjs`: version comparison. An author follows a failed run to its bundle version and the comparison with the previous version: the file tree marks entry script, input contract and file changes (changed, added, removed, unchanged); side-by-side and unified line diffs; version selection; the link to the older version's runs and the passing run; a 404 for an unreadable version or a missing file.
- `compare.test.mjs`: run comparison. Two final runs side by side, with state, error code and duration, and a 404 that does not echo the run when the peer is missing.
- `lineage.test.mjs`: failed-child lineage. A reviewer opens a failed child run, reads its error, and follows the Parent and Root links through a root, report and check chain.
- `flow.test.mjs`: the workflow graph, run twice, with and without reduced motion. A waiting stage is marked as pending, and animated only without reduced motion; its inspector shows the pending approval. After the approval is answered the graph reads Finished, the stage shows as answered, and a reload shows all four stages.
- `history.test.mjs`: two cases. Restart and catch-up: the viewer keeps its events while the daemon is down, reads "reconnecting" while the service answers 503, catches up without duplicate events once the daemon returns and the approval is answered, and opens a shared `#event-N` link. Multi-page event history: a 60-timer run shows the latest 100 events, pages backward to the first, filters them, and opens an event outside the first window by its link or reports one that is unavailable.
- `compatibility.test.mjs`: local access, inert payload display and daemon compatibility. HTML in a payload shows as text. Another principal's run answers like a missing run, and a request with a foreign `Host` or `Origin` gets a 403. A protocol-1 peer without `run.effects` still replays a run's history and says logs are not provided, and a peer that rejects the version handshake gets a 502 that names the missing common protocol version.
- `hosted.test.mjs`: hosted review. Signed reviewers are bound to their own daemon on every request: a missing, unknown, wrong-audience or expired token gets a 401, a run of another tenant gets a 404 on its page, logs and comparison and a not-found reply on its events, and removing a member from the policy file ends that member's access.
- `live-terminal.test.mjs`: live terminals. Explorer opens only the terminal of a run the principal owns, shows the screen as text, marks withheld and no longer live terminals and clears their frames, and sends the feed only `terminal.list` and `terminal.snapshot`. Set `CENTURION_TERMINAL_CLI` to a Centurion executable to also attach the terminal client to the same feed.
- `live-evals.test.mjs`: live evals, against a fixture workbench. The review of an exact budget, a refusal without confirmation (400) or from another origin (403), the queued, running and finished states of a background job reopened from the list, retained evidence downloaded only while it matches its digest (a changed file or a link in its place gets a 404), the comparison with a baseline, and an interrupted job shown as incomplete.
- `daemon.test.mjs`: Explorer starts and holds `centuriond` ([Explorer ADR 0002](https://github.com/locusipse/products/blob/main/centurion-explorer/adrs/0002-explorer-starts-and-holds-centuriond.md)). With no daemon serving the database, Explorer starts `CENTURIOND_BIN` with a 2-second cooldown; the daemon stays up past the cooldown, held for the run page's event stream, and retires after the page closes. It needs `CENTURIOND_BIN` and `CENTURION_BIN` (the `centurion` CLI of the same build, which prepares the run in-process); without them it fails with a message that asks for them.
- `gates.test.mjs`: open gates, against a real Centurion (below). An open gate shows its recorded name, summary and the commands that answer it, on the run page and in the stage panel; a child run's gate shows on the root, marked as the child's. Explorer offers no way to answer (a POST gets 405); after the gate is answered from the CLI the next gate takes its place.


To compare both viewers against one live approval workflow, set
`CENTURION_WORKFLOW` to the Centurion executable that provides `run watch`,
set `FIREFOX_BIN` as above and run `npm run test:parity`. The test checks
the wait reason, event sequence and recorded result in both clients.

The gate tests need a real Centurion: set `CENTURION_BIN` to a Centurion build that has `gate list --recorded` and `CENTURION_GATE_BUNDLE` to its `src/host/testdata/bundles/workflow-gate` directory (its sibling `workflow-gate-child` is installed too). The gate test then runs a real `wf.gate` in a root and in a child run and browses the gates it records; without these two settings it fails with a message that asks for them.
