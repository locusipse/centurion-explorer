# Explorer architecture

A Node.js process binds to IPv4 loopback and serves React-rendered pages. A browser module subscribes to Server-Sent Events on the same origin. For local browsing the operator selects the engine Unix socket and principal scope. In hosted mode a trusted HTTPS gateway supplies a signed access token. Explorer verifies it and uses the configured subject mapping to select a tenant socket and read scope. The HTTP handler checks the request host and origin before dispatch and permits GET requests.

## Run reads

The [HTTP service](../src/server.ts) maps list, overview and logs routes to the engine's `run.list`, `run.get` and `run.effects` operations. Each read opens a socket, negotiates protocol 1, checks the advertised operations and uses length-prefixed JSON. The daemon checks run ownership. React renders captured JSON as text, including the upstream capture reason when available. The daemon owns the only durable copy of the records.

The home dashboard reads the newest page from `run.list`. Optional catalog entries provide names for known definitions. The bundle browser reads one selected version from `bundle.get` and one frozen source per request. Both reads use the authenticated socket and scope. Lua and JSON are highlighted locally and large documents fall back to escaped plain text.

## Following history

The [stream handler](../src/stream.ts) reads a run snapshot and follows its history. Each SSE event carries the committed sequence as its ID. Following a live run continues through waits. After a terminal workflow event, the next connection checks the final snapshot and drains remaining events. A lagging or interrupted connection reconnects with the last delivered sequence. Closing an HTTP stream cancels its socket read.

The [browser module](../src/history.ts) holds at most 100 event rows and fetches older windows by cursor. While someone inspects a row, incoming sequences update the newer-event count. Summary refreshes coalesce during bursts. Run and event links resolve through the same ownership check as direct navigation.

## Session playback

For local session playback the authorized capability receipt identifies the
digest. Explorer derives a flat filename from the run, attempt and call
position in its configured evidence directory. Recognized v1 receipts come
from `session.run` or the Centurion Impulsor fixture. They carry
`recording_sha256` or the fixture's `recording` and `sha256` pair. Explorer
also recognizes the fixed task filenames from the [Colours producer](https://github.com/locusipse/centurion/blob/main/src/host/colours_live.cpp) if the attempt file is absent. It selects those names from a fixed list after matching the producer and task receipt. It verifies at most 4 MiB per cast, bounds
terminal dimensions and event count, and passes only output and resizes to
the bundled asciinema player on the same origin.

## Live terminals

The operator can configure one private Centurion Unix socket alongside the
engine connection. On each browser request Explorer checks run access with
`run.get`, then reads the feed's authorized entries for that run. A screen
request must match both its session ID and attempt. The browser cannot
name the upstream socket or scope. Explorer polls rendered snapshots
while the pane is open. It retains no copy and uses the playback route
only for recordings identified by an authorized receipt.
[Centurion feed contract](https://github.com/locusipse/centurion/blob/main/docs/adr/0074-shared-live-terminal-views.md)

## Workflow graph

The graph page replays the authorized event stream from sequence zero, keeps the first and latest event per stage, and resumes by sequence on reconnect. Stages are scoped to one run. The graph lays out overlapping command intervals in separate lanes and uses the recorded order to connect settled stages. Selecting an activity reads its capability calls under the same principal and capture policy as the logs page. The build bundles [React Flow](https://github.com/xyflow/xyflow) locally.

## Verification

The [browser suite](../test/acceptance/) starts an isolated daemon, database, Explorer process and Firefox instance. Its compatibility case replays real records through a test peer with optional operations disabled. The [feature specification](spec.md) gives the acceptance scenarios. [Decision references](adr/README.md) identify the owners of the upstream contracts.
