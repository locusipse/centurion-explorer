# Centurion Explorer feature specification

**First local release (0.1.0).** Explorer packages a TypeScript Node.js service and a React UI as one local process. Node serves the app on loopback and connects to one configured engine Unix socket with a server-configured scope. Browser requests select a run, never a socket, upstream address or principal. Validate the HTTP host and origin for local access. Expose only the read operations below. The daemon remains the source of record. See the [engine wire contract](https://github.com/locusipse/centurion-engine/blob/master/docs/protocol.md).

| Surface | Observable behavior |
|---|---|
| Home dashboard and navigation (EX14) | The home page summarizes the latest 50 runs for this scope and links to recent runs. Dashboard, Run history and Workflow bundles are reachable from every page. |
| Bundle inspection (EX15) | List visible versions via `bundle.list`. Fetch the installed Lua entry or a named module via `bundle.get`. Show the input contract and persisted version metadata as JSON. Run detail links to the visible catalog version with the same definition ID. From the bundle, View runs browses scoped history for that definition ID, preserving the version and status filter on older pages. Each request reads up to five daemon pages. If there is no match or the catalog is unavailable, the run remains readable by definition ID. Older daemons can serve catalog data independently of source inspection. |
| Bundle comparison (EX16) | Compare two visible versions of one bundle by entry, module name and JSON input contract. Side-by-side and unified views show numbered lines, additions and deletions. Both versions link to their runs. |
| Runs (`/runs`, EX1) | Newest first. Show run ID, definition ID, status, creation and update times. Offer all, live and exact-status filters. Page using the daemon’s opaque next cursor and reset it when the filter changes. Refresh the first page on demand. Exact-ID lookup opens a detail URL independently of the loaded page. |
| Overview (`/runs/:id`, EX3) | Show recorded status, timestamps, structured input and result or error. Link to the parent and root when distinct. Explain waits using pending interactions and activity groups from `run.get`. Show worker availability only where the group supplies it. Keep approval prompts read-only. |
| History (EX2, EX5) | Show sequence, timestamp, event type and activity or command key. Expand a row for its recorded payload and causation reference. Filter loaded history by event type or activity. Link to a specific sequence with a URL fragment. Loading a deep link reads history through its target or reports that the sequence is unavailable. |
| Logs and attempts (EX4) | Discover `run.effects` from the handshake. Fetch on opening Logs, support refresh and filter by activity ID upstream. Group calls by activity and attempt. Each recorded attempt has a shareable heading. A live terminal links to its attempt in the activity log as soon as calls for that attempt appear. Show capability, state, start and finish, failure, and expandable captured input and output. Present capture status even when a payload is absent. Preserve source labels for stdout and stderr only when explicitly supplied. |
| Workflow graph (EX13) | From a run, open a read-only React Flow graph. Group lifecycle events for each recorded command, and show overlapping intervals in separate lanes. Selection opens a side panel with available input, result and event evidence. Live stages pulse while connected, with static status labels under reduced motion. |
| Run workspace (EX19) | From a run, open `/runs/:id/workspace`. It shows the snapshots that `workspace.changes` calls recorded anywhere in the run's tree (a root and its child runs): the latest one first, with its run, call, base and head commits, a table of changed files with status and line counts, and the diff as escaped text. Earlier snapshots are listed by label and open on their own link. A truncated snapshot says so. A run with no snapshot, a call that kept no payload, a call that was not finished, a recorded `git_failed` or `no_worktree`, and an output that does not match the contract each have their own explanation. Specs and the plan appear as changed files once the delivery conductor writes them. |
| Pending gates (EX21, read side) | A run waiting on a Centurion gate (a `question` interaction whose prompt is exactly `[gate <name>] <summary>`, name 1 to 64 of `a-z0-9._-`) shows Gate `<name>`, the run that holds it (marked as a child run when it is one), the summary as escaped text, and three copyable commands: `centurion gate approve <interaction-id>`, `centurion gate reject <interaction-id> --reason '...'` and `centurion steer <root-run> '...'`. The run overview shows the gates of every unfinished run in its tree, and the workflow graph's stage panel shows the gate of the selected waiting stage. Any other interaction renders as before. Explorer cannot answer: the write path is the next step, recorded below. |
| Retained stage documents (EX17) | A completed activity may opt into retaining UTF-8 inputs and outputs in its workflow result. The stage panel verifies each SHA-256 and links an input to the matching earlier producing attempt in this run or the submitted run input. |
| Connection state (EX1–EX4) | Distinguish an empty result, a daemon that is offline, an incompatible protocol, and a daemon lacking an optional operation. Keep visible history during reconnect and mark it stale. An inaccessible or unknown run gets the same missing-run page. |

**Live delivery.** Node bridges `run.follow` to Server-Sent Events. An initial visit reads from sequence zero. Send each sequence as its SSE ID. Resume after the last delivered sequence and deduplicate by run and sequence. Use follow mode that continues across waits. Refresh the run summary as events arrive and close the subscription on a confirmed final run state or when the browser leaves. A lagging or restarting daemon triggers bounded backoff and cursor-based catch-up. Reading a previous event holds the scroll position while a count offers a return to live updates. Keep filtering and rendering bounded for long histories, including keyboard access to older rows.

**Logs and disclosure.** Render payloads as inert text, escaped and collapsed by default. Honor upstream redaction and retention. Do not reconstruct omitted payloads, persist a second log archive or copy payloads into access logs. A recorded capability failure and a workflow event can refer to the same activity and carry different timestamps. Link them by activity ID and preserve event sequence as the authority for history. A process transcript, artifact download or live progress feed requires a source that explicitly publishes it.

**Run workspace (EX19).** Built for recorded snapshots only. Explorer reads each snapshot from the `output` of a `workspace.changes` call in `run.effects` (contract `centurion.workspace@1`, [Centurion ADR-0089](https://github.com/locusipse/centurion/blob/main/docs/adr/0089-gates-steering-and-the-workspace-snapshot.md)), never from a disk path, so it works for a client on another machine. The daemon has no tree filter, so Explorer pages `run.list` up to the root run, keeps the runs whose `root_run_id` matches and reads `run.effects` for each; if the list is too long to search it says snapshots from some child runs may be missing. Explorer checks every snapshot against the capability's bounds (256 files, 64 KiB, known statuses, 40 to 64 hex commits) and shows nothing from an output that fails them. Paths, labels and diffs come from an agent's files and render as inert text. A snapshot describes the whole shared worktree, so the writes of parallel children are mixed. Browsing the live worktree waits on the daemon serving a run's workspace (R77, `centuriond`). The page adds no write route.

**Pending gates (EX21).** The read side is built; the write path is not, and is the next step. A gate is a pending interaction of type `question`. Explorer matches only that type and the exact prefix `[gate <name>] ` (Centurion [ADR-0089](https://github.com/locusipse/centurion/blob/main/docs/adr/0089-gates-steering-and-the-workspace-snapshot.md) section 1); a near miss is an ordinary question. The summary may quote agent output, so it is untrusted and renders as inert text. Each command is built from the interaction id, which names one gate, so an answer cannot land on the next gate if this one was settled; ids and run ids are shell-quoted and the reason and note are placeholders the person fills in. The daemon has no tree filter, so Explorer pages `run.list` as the workspace view does and reads `run.get` for each unfinished member; a member that cannot be read is left out rather than hiding the page, and a tree too long to search can hide gates in some child runs. Specs and the plan are not part of this view.

Answering from the browser needs, in order: (1) a write operation. `interaction.answer` exists in the engine daemon and settles an interaction by id, but steering needs `run.signal`, which does not exist and needs an engine ADR first (the owner's call; ADR-0089 steers in-process until then). (2) An actor. Centurion's R75 action grants are unmet and `by` is a copy, not an authority, until `centuriond` stamps actors; how a person's identity in Explorer (the daemon's principals locally, the gateway's identities when hosted) maps to an actor and its grants is an open question for Centurion. (3) The protections of the eval launch form, reused and not reinvented: the host and origin checks on every request, an exact `Origin` match for a POST, the content security policy's `form-action 'self'`, an opt-in that exists only in local mode (not hosted), one POST route while every other route stays GET-only (405), and a form that names exactly what is being confirmed, here the interaction id and its run. The daemon's `interaction.answer` takes a request key, so a repeat of the same answer is idempotent, and it refuses an interaction of a run the principal does not own. Until then Explorer adds no write route for gates; the eval launch stays its only write.

**Local terminal playback.** Each session call opens its own recording. Explorer repeats the scoped `run.effects` read on a direct link, checks the full-capture receipt and verifies the selected file against its digest. An ended terminal offers playback after Explorer verifies the recording bytes and finds terminal output. The local player exposes output and resizes. Metadata-only, pruned, unavailable and mismatched recordings have an explanatory state. The [local setup](../README.md#play-a-session-recording) describes how producers publish finalized casts.

**Local live terminals (EX6).** Open an active terminal from its run or
activity logs if a local feed is configured. Each read checks the owning
run and binds the session to its attempt. The pane follows screen revisions
and renders the text at its native dimensions without forwarding input.
When a screen is withheld or access is lost, Explorer clears the displayed
frame. The pane preserves the attempt in its URL. When the terminal ends,
the pane and its reloaded page show the outcome from that attempt's scoped
receipt. Playback requires a verified cast that contains terminal output.
[Local setup](../README.md#watch-a-live-terminal)

**Acceptance scenarios.**

1. Against the engine daemon, list more runs than a page holds, change status filter, and open an older run by ID. Compare the results with `run.list` for that principal.
2. Open a live run, inspect an old event while new ones arrive, interrupt the connection and resume. Compare the final sequence list with a fresh follow from zero. Open a copied event link in a fresh browser.
3. Inspect a run awaiting a person and a run awaiting an unserved activity. After the first resumes, its open page follows it to completion. A failed child exposes its error and a working parent link.
4. Inspect an activity with a retry and an omitted capture. Keep the attempts distinguishable and show the recorded reason for missing data when available. A daemon lacking the effects operation still serves history.
5. Exercise empty, offline, unauthorized and unknown-run cases. An HTML-looking payload renders as text. An arbitrary socket or scope in a browser request cannot change what the service reads.

Completed-run comparisons check access to both runs. In hosted mode, Explorer verifies the gateway identity and resolves its tenant and scope for each request and stream connection, including reconnects. A deployment URL identifies the Explorer instance that can resolve a run link.

Requirement IDs refer to the [Explorer PRD](https://github.com/locusipse/products/blob/main/centurion-explorer/prd.md).

**Completed-run comparison (EX7).** From a final run, enter a second run ID to compare both recorded outcomes and elapsed times. Both reads use the configured scope. Show the recorded calls on each side with links to their activities. Activity and attempt IDs are local to their run. An older engine without effect records still supports outcome comparison.

**Hosted reads (EX11).** A gateway authenticates the reviewer and forwards an access token intended for Explorer on every GET, including assets and reconnects. Explorer validates the token and uses the operator's subject-to-tenant and engine-scope mapping for every route. A CI link contains only the deployment URL and run or event identity. Each tenant has a separate engine socket. Hosted follow streams renew at least every 30 seconds or at token expiry, whichever comes first.

**Measured model usage (EX10).** Headless session receipts can supply token counts and cost in USD. The call and activity logs display recorded values and group run totals by vendor. A filtered log totals the selected activity. Comparing two final runs displays the same measurements side by side. Partial coverage states how many calls supplied a measurement. Reused calls contribute no additional usage.

**Retained artifacts (EX9).** A full, completed session receipt can publish artifact names, sizes and SHA-256 digests. The attempt log links each file to a download. Every download repeats the scoped effect read and verifies the file under the configured evidence directory. Expired or changed bytes get an unavailable page.

**Live process output (EX8).** Attempt logs link to a producer-published feed for each eligible call. Poll its bounded snapshot by sequence, rechecking scoped effects and full capture on every read. Show stdout and stderr in publication order, identify withheld lines and gaps, and stop on completion. Each retry opens its own feed. Older producers can continue publishing only casts or capability receipts.

### Recorded document handoffs

The worker returns `document_receipt_v1` with `inputs` and `outputs` arrays as part of its activity result. A document has `name`, exact UTF-8 `text` and its lowercase hex `sha256`. An input's `source` is either `"run-input"` (the run input carries a `documents_v1` array), or an object with the producing `activity_id` and `attempt_id`. Explorer checks the producer's native completion event and the document's name, digest and contents. Missing or mismatched evidence leaves the source unlinked. These texts are explicitly retained in workflow history for its lifetime. This first slice supports completed activities within one run. See the [Workbench scenario](https://github.com/locusipse/product-workbench/tree/main/scenarios/document-handoff).

## Local eval dashboard

A locally configured Workbench runner adds an Evals workspace. A user
selects registered evidence, edits typed eval settings, and saves a
configuration revision. A run evaluates that revision offline or replays
a retained Centurion workflow definition. The registered document-handoff
scenario launches and grades a fresh deterministic Centurion workflow.
Run history preserves revision,
grader version, and verdicts with source evidence. A comparison lists
both configurations and each side's verdict for the same check. The
workflow result links to historical inspection when the connected daemon
has the run.

Explorer delegates eval storage and commands to Workbench. The opt-in
local route requires a same-origin form submission to write a revision
or run. Hosted operation and the ordinary Centurion browsing routes
retain their existing transport. [Local setup](../README.md#run-local-workbench-evals)

The same local workspace can review and start a registered live eval.
Review shows the selected profile, both submission digests, the cost
estimate and the budget. The form confirms the registered revision,
profile and budget with Workbench. Workbench owns the job and gives
Explorer a stable ID. Reloading or leaving the page does not change the
job. Explorer reads the saved status, shows retained run IDs and checks,
and compares finished reports. A completed job can expose its one
walkthrough if the graded digest still matches the retained bytes.
