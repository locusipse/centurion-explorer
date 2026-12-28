// Writes dist/THIRD-PARTY-NOTICES.txt: the licences of the third-party code
// and fonts that the built bundles hold. The packages are the ones esbuild
// puts into a bundle, and the fonts the ones the shared build embeds. A
// package with no licence file stops the build. The packages the server loads
// from node_modules carry their own licence files there.
import { build } from "esbuild";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

// The directories of the installed packages whose code is in a bundle. The
// shared framework is this project's own, so it is left out.
export async function bundledPackages() {
  const { metafile } = await build({
    absWorkingDir: here,
    entryPoints: ["app.js", "../src/history.ts"],
    outdir: "out",
    bundle: true,
    format: "iife",
    write: false,
    metafile: true,
    logLevel: "silent",
    define: { UI_CSS: '""' },
  });
  const found = new Set();
  for (const input of Object.keys(metafile.inputs)) {
    const match = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
    if (match && !match[1].includes("node_modules/@locusipse/"))
      found.add(resolve(here, match[1]));
  }
  return [...found];
}

// The directories of the font packages the shared build reads fonts from.
export function fontPackages() {
  const builder = fileURLToPath(
    import.meta.resolve("@locusipse/ui-framework/build"),
  );
  const names = [
    ...readFileSync(builder, "utf8").matchAll(/["'](@[^/"']+\/[^/"']+)\/files\//g),
  ].map((match) => match[1]);
  return [...new Set(names)].map((name) => {
    let dir = dirname(builder);
    while (!existsSync(join(dir, "node_modules", name))) {
      if (dir === dirname(dir)) throw new Error(`${name} is not installed`);
      dir = dirname(dir);
    }
    return join(dir, "node_modules", name);
  });
}

// The notices of the packages in these directories, ordered by name.
export function notices(directories) {
  const sections = directories.map((dir) => {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const { name, version } = manifest;
    // A package offered under either of two licences is taken under Apache-2.0.
    const files = readdirSync(dir)
      .filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
      .filter((file) => !/-mpl$/i.test(file))
      .sort();
    if (!files.length) throw new Error(`no licence file in ${name} ${version}`);
    const license = manifest.license.replace(
      "(MPL-2.0 OR Apache-2.0)",
      "Apache-2.0",
    );
    const source = (manifest.repository?.url ?? manifest.repository ?? "")
      .replace(/^git\+/, "")
      .replace(/\.git$/, "");
    const texts = files.map((file) => readFileSync(join(dir, file), "utf8"));
    return {
      name,
      text: `${"-".repeat(80)}\n${name} ${version}, ${license}\n${source && `Source: ${source}\n`}\n${texts.join("\n")}`,
    };
  });
  sections.sort((a, b) => a.name.localeCompare(b.name));
  return `The bundles of this build hold code and fonts of the following projects, each under its own\nlicence.\n\n${sections.map((s) => s.text).join("\n")}`;
}

export async function writeNotices(out) {
  const fonts = fontPackages();
  const embedded = readFileSync(join(out, "prototype.html"), "utf8").match(
    /data:font\//g,
  );
  if (embedded?.length !== fonts.length)
    throw new Error(
      `the page embeds ${embedded?.length ?? 0} fonts and ${fonts.length} have notices`,
    );
  writeFileSync(
    join(out, "THIRD-PARTY-NOTICES.txt"),
    notices([...(await bundledPackages()), ...fonts]),
  );
}
