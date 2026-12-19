# Explorer D3 prototype

From the repository root, run `npm ci && npm run build`, then `npm --prefix prototype ci && npm --prefix prototype run build`. The second build writes separate assets in dist. The standard viewer remains available.

Start the local server with `EXPLORER_PROTOTYPE=1 EXPLORER_SOCKET=/path/to/centurion.db.sock PORT=48187 node dist/server.js`. Open [the prototype](http://127.0.0.1:48187/prototype) or [run history](http://127.0.0.1:48187/runs). Use a trusted local daemon. The prototype pages through root and child runs in groups of 50. It can show captured prompts where full capture is enabled. Hosted mode excludes these routes.

The vendor archive pins [ui-framework](https://github.com/locusipse/ui-framework). For a shared page, load the browser bundle without the standalone attribute and call `ExplorerViewer.mountApp(host, {baseURL: "/explorer/"})`. Route the prefix to the local backend. The returned function unmounts the viewer.

## Navigation

Use the run history search to narrow the current page by workflow, version, ID or parent ID. Use Open ID to look up a run outside the results. Status and paging use the daemon. Cmd/Ctrl K searches loaded runs and stages. When a fan-out spans pages, Find children searches history by parent ID. Follow Parent to return to the originating fan-out.

Copy link includes the run ID, view, stage ID, inspector tab and selected event sequence. For example, `/prototype#ref=RUN_ID&event=8` opens the eighth event. Explicit links take precedence over the last visit. The standalone viewer saves UI state including the search query in the current browser tab. Embedded instances use independent in-memory history.

Summary, Graph, Timeline and Lua use the prototype. The external links open existing Explorer pages, including logs, artifacts and workspace files. Run `npm --prefix prototype test` from the repository root to rebuild assets and exercise navigation.
