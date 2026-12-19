import { buildViewer } from "@locusipse/ui-framework/build";
await buildViewer({
  entry: "app.js",
  out: "../dist",
  globalName: "ExplorerViewer",
  script: "prototype.js.bundle",
});
