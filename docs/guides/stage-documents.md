# Inspect retained stage documents

In the workflow graph, select a completed activity that publishes a document receipt. Open **Documents** and select an input or output document to read the captured text and SHA-256. **Open producer** opens the matching earlier activity attempt. **Open run input** opens the submitted run input. Documents are available once the activity completes.

The [Workbench handoff scenario](https://github.com/locusipse/product-workbench/tree/main/scenarios/document-handoff) produces a historical run and a changed working copy. To check these together in Firefox, start Explorer on its retained database, build Explorer and run:

```sh
HANDOFF_EVIDENCE=/tmp/spec-handoff EXPLORER_ORIGIN=http://127.0.0.1:4317 \
  FIREFOX_BIN=/path/to/firefox node --test test/handoff/documents.test.mjs
```

