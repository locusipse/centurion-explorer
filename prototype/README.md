# Explorer D3 prototype

From the repository root, run `npm ci && npm run build`, then `npm --prefix prototype ci && npm --prefix prototype run build`. The second build writes separate assets in dist. The standard viewer remains available.

Start the local server with `EXPLORER_PROTOTYPE=1 EXPLORER_SOCKET=/path/to/centurion.db.sock PORT=48183 node dist/server.js`. Open [the prototype](http://127.0.0.1:48183/prototype) or [run history](http://127.0.0.1:48183/runs). Use a trusted local daemon. The prototype shows the latest 50 records filtered to root runs, including captured prompts where full capture is enabled. Hosted mode excludes these routes.

The vendor archive pins [ui-framework](https://github.com/locusipse/ui-framework). For a shared page, load the browser bundle without the standalone attribute and call `ExplorerViewer.mountApp(host, {baseURL: "/explorer/"})`. Route the prefix to the local backend. The returned function unmounts the viewer.
