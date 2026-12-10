# Browser acceptance tests

With Node.js 22.12 or later, Firefox and a built engine CLI installed, run the browser acceptance suite. Set the paths for your machine.

```sh
CENTURION_WORKFLOW=/path/to/centurion-workflow FIREFOX_BIN=/path/to/firefox npm run test:browser
```

Each test starts a daemon and Explorer on loopback with its own temporary database. Coverage includes run discovery and visibility, failed-child lineage, restart and catch-up, multi-page event history, inert payload display, and daemons with missing operations or incompatible versions. Set `EXPLORER_SCREENSHOT_DIR` to keep the screenshots captured by the suite.

To compare both viewers against one live approval workflow, set
`CENTURION_WORKFLOW` to the Centurion executable that provides `run watch`,
set `FIREFOX_BIN` as above and run `npm run test:parity`. The test checks
the wait reason, event sequence and recorded result in both clients.

The gate tests need a real Centurion: set `CENTURION_BIN` to a Centurion build that has `gate list --recorded` and `CENTURION_GATE_BUNDLE` to its `src/host/testdata/bundles/workflow-gate` directory (its sibling `workflow-gate-child` is installed too). The gate test then runs a real `wf.gate` in a root and in a child run and browses the gates it records; without these two settings it fails with a message that asks for them.
