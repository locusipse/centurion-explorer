import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { buildViewer } from "@locusipse/ui-framework/build";
import { writeNotices } from "./notices.js";

await buildViewer({
  entry: "app.js",
  out: "../dist",
  globalName: "ExplorerViewer",
  script: "prototype.js.bundle",
  asset: "/prototype.js",
});

// Use the same shadow DOM stylesheet for server-rendered tools. Fonts are
// installed at document scope for both the slotted content and the shell.
const css = readFileSync(
  new URL("style.css", import.meta.resolve("@locusipse/ui-framework/build")),
  "utf8",
);
copyFileSync("../src/style.css", "../dist/style.css");
const html = readFileSync("../dist/prototype.html", "utf8");
writeFileSync("../dist/workspace-shell.css", css.slice(css.indexOf("*{")));
writeFileSync(
  "../dist/workspace-fonts.css",
  html.match(/<style>(@font-face[^<]+?)body\{margin:0\}/)[1],
);
await writeNotices("../dist");
