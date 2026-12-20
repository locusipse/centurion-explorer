# Explorer D3 prototype

See the [workflow parity review and acceptance checks](PARITY.md) for coverage and remaining standard viewer links.

From the repository root, run `npm ci && npm run build`, then `npm --prefix prototype ci && npm --prefix prototype run build`. The second build writes separate assets in dist. The standard viewer remains available.

Start the local server with `EXPLORER_PROTOTYPE=1 EXPLORER_SOCKET=/path/to/centurion.db.sock PORT=48188 node dist/server.js`. Open [the prototype](http://127.0.0.1:48188/prototype) or [run history](http://127.0.0.1:48188/runs). Use a trusted local daemon. The prototype pages through root and child runs in groups of 50. It can show captured prompts where full capture is enabled. Hosted mode excludes these routes.

The vendor archive pins [ui-framework](https://github.com/locusipse/ui-framework). For a shared page, load the browser bundle without the standalone attribute and call `ExplorerViewer.mountApp(host, {baseURL: "/explorer/"})`. Route the prefix to the local backend. The returned function unmounts the viewer.

## Navigation

Use the run history search to narrow the current page by workflow, version, ID or parent ID. Use Open ID to look up a run outside the results. Status and paging use the daemon. Cmd/Ctrl K searches loaded runs and stages. When a fan-out spans pages, Find children searches history by parent ID. Follow Parent to return to the originating fan-out.

Copy link includes the run ID, view, stage ID, inspector tab and selected event sequence. For example, `/prototype#ref=RUN_ID&event=8` opens the eighth event. Explicit links take precedence over the last visit. The standalone viewer saves UI state including the search query in the current browser tab. Embedded instances use independent in-memory history.

Summary, Graph, Timeline, Lua, Compare and Workspace use the prototype. The external links open existing Explorer pages, including logs, artifacts and workspace files. Run `npm --prefix prototype test` from the repository root to rebuild assets and exercise navigation.

## Activity inspector

Select an activity for its duration, latest event, captured calls and failure details. Attempts groups calls and events by the recorded attempt ID. An event can refer to an attempt with no calls. A call's recorded outcome can differ from the activity status.

The default selection prefers the last attempt with calls and its last agent call, then the last call. Use the selectors to switch records. Input and Output offer a readable projection where available and the complete captured JSON. Open a call failure from Details. Copy uses the displayed representation. Permalinks include attempt and call IDs and the chosen format.

The prototype-only activity endpoint reads call records on demand. It sends payload fields only for full capture. Retention, recording limits and metadata-only capture are reported separately. A terminal activity with no matching records shows the available events. Use activity logs for process streams, artifacts and recording playback.

## Timeline and live updates

Filter the selected run by event name, command key, attempt ID, time or exact sequence (for example `#8`). Stage limits results to the current stage. Earlier and Later page through 100 matches at a time. The arrow keys move between matching events. Next failure wraps to the first failure and Latest jumps to the newest record. A direct jump clears a filter that would hide the destination.

The event inspector opens the exact sequence using the existing history stream. Payload and Event show the recorded payload and complete record respectively. Use Inspect attempt when the event names an activity attempt. The viewer keeps payload contents out of the URL and session storage.

A selected active run listens for new sequences. Snapshot polling also checks the connection and refreshes the run list every two seconds. The viewer keeps the current event selected and counts new records. An expanded document remains readable while changes are pending. Stage walkthrough advances at a fixed 1.4 seconds per stage and groups parallel children together. The timeline shows recorded timestamps in UTC.

### Run overview and comparison

Open `#view=Overview` for status counts across all accessible runs, including children. Each run is counted once. Recent runs and failure shortcuts follow the current history page. The sidebar search narrows the list only. Status filters change the page data.

Open `#ref=<run>&view=Compare` to suggest the latest completed execution of the same workflow and version across all accessible runs. It can be newer than the selected run. Explorer scans run metadata across pages and loads details for the chosen baseline on demand. Choosing a baseline explicitly adds `&baseline=<run>` to the link. An unavailable explicit baseline stays unavailable until another is selected. Stage alignment uses kind, name and occurrence in execution order. Click either side to open that execution's graph. Full comparison opens the existing Explorer report for terminal runs.

### Workspace

Open `#ref=<run>&view=Workspace` to browse the run’s workspace. Files loads the live tree from the daemon and requests file contents only when selected. Refresh rereads the listing. Markdown, Lua and JSON use the shared reader. Binary files show their byte count.

Changes lists recorded snapshots and their diffs. Specs shows recorded spec revisions. Both use the root run returned by the scoped run lookup and the existing Centurion store readers. Configure `EXPLORER_CENTURION`, `EXPLORER_CENTURION_STORE` and the matching `EXPLORER_CENTURION_DATABASE` to enable history. Full workspace opens the existing Explorer page. Back returns to the previous selection. File previews are local to this view and their contents stay out of links and saved navigation.

Copy link remembers the selected workspace section. In Specs it includes the conductor run ID and revision number. The link opens only that revision, even if another conductor recorded the same number. Use **Open revision** below a reply to follow the answer, then **Back** to return. A revision that answers a batch also links to its original comments. File contents, draft text and filter text stay out of the link.

**Compare revisions** compares the selected revision to the previous one from the same conductor, or the next one for the oldest revision. Choose a different base or use **Swap** to reverse the comparison. The right side owns the comments and actions below the table. Narrow panels start in Unified mode. Copy link remembers both revisions and the layout. Large comparisons use the same limits as workflow comparisons. Close the comparison to read the selected source.

Specs groups comments and replies by conductor, file and recorded content. Select a revision to inspect its quoted lines, suggested edits and replies. On the latest revision, local actions with the `comment` grant allow up to 64 remarks, replacements, insertions or deletions per batch. Drafts stay in memory while switching revisions within Workspace. Leaving Workspace clears them. Send or discard drafts before reviewing readiness with the `ready` grant.

Review shows the exact quotes read from the store. Confirmation checks the revision, content and grant again. If the revision has changed, refresh and draft on the new revision. Marking a spec ready is separate from approving a gate.

### Retained documents

Open Documents on a completed activity to read its receipt from the recorded completion event. The inspector checks the selected document’s original UTF-8 bytes against its recorded SHA-256 digest. A verified input links to the run input or an earlier producer only when the recorded source, name, digest and text match. An activity source must also match the named attempt. Back returns to the consumer. Captured calls remain under Input and Output.

A document link adds `tab=Documents&doc=inputs-0` or `tab=Documents&doc=outputs-0` to a stage link. The index is zero-based within the receipt. Document contents stay out of navigation state.

To verify against real records, follow the [document handoff guide](../docs/guides/stage-documents.md) with a Centurion engine build that supports `serve --remote-contracts`. Enable the prototype on the Explorer instance reading the saved database. Select Reviewer → Documents. Both inputs should verify. Open run input should show the original spec under Run started → Documents, even after the working copy changed. Input remains available for the complete submitted value. Select plan.json and follow Open producer to the matching Planner output. Back should restore the Reviewer document and format.

### Process evidence

Open `#ref=<run>&view=Evidence` to review recorded calls, filter by activity and open an exact call in the graph or logs. The activity filter follows copied links and Back. Refresh checks for live terminal sessions, process output, terminal recordings and artifacts. Availability depends on the configured terminal socket and recording directory. Explorer verifies files before offering links and checks again when opened. The index omits captured arguments, file contents and output text. Usage shows recorded measurements only, excluding reused calls.

### Workflows

Open `#view=Workflows` to browse the installed versions visible to the daemon scope. Search filters names across the catalog and saves the query in the link. Refresh reloads the catalog. Open **Source & contract** for the installed entry script, Lua modules, JSON input contract and metadata. A run’s Summary opens its own version. The shared reader supports syntax highlighting, plain text, copy and expansion. Run history opens in the standard viewer.

**Compare versions** shows changes to the entry script, contract and modules. Pick a base and comparison version, swap them, or open a file on either available side. Side by side and Unified share the standard viewer’s comparison limits and contract key ordering. Copy link includes the workflow name, version, selected file, comparison and search query. Source text stays out of the URL.

### Decisions

Open `#ref=<run>&view=Decisions` to see pending requests, open gates and recorded settlements. Request event links use the exact interaction ID. Gate history requires the Centurion store settings described under Workspace. Related gates link to their owning runs when those runs appear in scoped history. Refresh rereads the daemon and store. The view defaults to read-only.

For a local Centurion daemon, set `EXPLORER_ACTIONS=1` to offer actions. Explorer checks the configured principal’s person actor and the operations advertised by the daemon. A pending gate offers only its recorded approve and reject choices with the applicable grant (`begin` for a spec gate, `gate.answer` otherwise). Steering requires `steer` and targets the root run. Open a related gate on its owning run to review it.

Review shows the destination and full message before sending. Edit and Cancel leave the run unchanged. Confirmation checks permissions again. If delivery is uncertain, Retry confirmation uses the same request key. Drafts stay out of links and saved navigation. Refreshing or leaving discards the draft.

### Evaluations

With a local Workbench configured through `EXPLORER_EVAL_WORKBENCH` and `EXPLORER_EVAL_STORE`, open `#view=Evaluations` to search graded runs by name, status, profile, ID or definition revision. Open a result for its stage checks, workflow status, replay details and timing thresholds where recorded. Copy link keeps the evaluation ID and search query. Refresh rereads Workbench. **Compare results** opens two reports side by side. Choose a baseline and candidate, swap sides or open either report. Explorer aligns checks within each stage and highlights status changes and missing checks. Copy link preserves the pair.

**Launch evaluation** reviews a saved revision or a registered live submission. Check the source and settings before running. Live jobs require explicit approval of the displayed budget. Changing submissions clears approval. Saved runs open their report when complete. If a launch result is uncertain, check history before trying again. **Manage evaluations** opens the existing page for editing definitions and managing jobs.

### Live evaluation jobs

Select a live job in Evaluations, or open `#view=Evaluations&job=<id>`. The detail view checks queued and running jobs every three seconds while the page is visible. Leaving the view stops polling without stopping the job. Refresh resumes updates after a failed poll. Open report links to the matching graded run when available. Full job details opens the existing Workbench controls.

For incomplete jobs with both run IDs, **Regrade retained evidence** asks Workbench to check the saved attempts and recover missing capture evidence without launching another model run. An independent spec review may still be required. **Download walkthrough** appears after the walkthrough check passes. Explorer verifies the file against the recorded digest before serving it.

### Saved evaluation revisions

Expand **Saved revisions** in Evaluations or search by name, source, kind or revision. Each revision has a shareable link at `#view=Evaluations&definition=<revision>`. Open it to review the settings, see matching runs and prepare a launch of that exact revision. Choose **New definition** or **Edit definition** to save settings inline. Colours and workflow replay need a registered source. Document handoff uses its built-in source. Workflow replay accepts a final status and optional JSON. Blank skips the result check, while `null` requires a JSON null. Changing kind clears the selected evidence source. Save opens the revision without launching it. Unchanged settings reuse the existing revision. Cancel discards the draft. **Open classic editor** opens the original form. Use **View saved revision** on a report to return to the settings that produced it.

**Compare revisions** shows saved settings side by side, highlights changes and distinguishes a skipped result check from an explicit JSON value. The link records both the current `definition` and the baseline `against`. Swap revisions to reverse the comparison.

Use **View baseline revision** or **View current revision** to inspect either side. A dash means a setting does not apply. A partial comparison keeps available settings visible and marks a missing result as unavailable. Refresh retries the lookup. JSON object key order does not affect comparisons, but array order does.

Under **Graded runs**, each selector lists only reports from its own revision, newest first. **Compare results** opens the chosen run IDs. **Compare settings** returns to the matching definition pair when both revisions are saved and distinct.

Selecting a run records both exact IDs in the link as `baselineRun` and `currentRun`. Refresh keeps the pair. Swapping revisions moves their runs with them, and replacing one revision preserves the other selection. If a linked run is missing or belongs to another revision, choose a replacement before comparing.

**Changed checks only** hides identical checks and unchanged stages in a report comparison. Thresholds, overlap, expected and observed values, and detail messages count as changes even if the verdict stays the same. Added and removed checks are relative to the baseline. Swap reverses that direction. The comparison link preserves the filter with `changes=1`.

Select a check name in a result comparison to isolate that check within its stage. **Copy link** includes both run IDs and the exact `checkStage` and `check` names. **Swap** keeps the selected check. **Back to comparison** restores the previous filter.
