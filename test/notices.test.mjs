import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { bundledPackages, fontPackages, notices } from "../prototype/notices.js";

test("the build has a notice for every package and font its bundles hold", async () => {
  const text = readFileSync(
    new URL("../dist/THIRD-PARTY-NOTICES.txt", import.meta.url),
    "utf8",
  );
  const directories = [...(await bundledPackages()), ...fontPackages()];
  for (const name of ["highlight.js", "d3-selection", "dompurify", "inter"])
    assert.ok(directories.some((dir) => basename(dir) === name), name);
  for (const dir of directories) {
    const { name, version } = JSON.parse(
      readFileSync(join(dir, "package.json"), "utf8"),
    );
    assert.ok(text.includes(`\n${name} ${version}, `), name);
  }
  assert.match(text, /SIL OPEN FONT LICENSE/);
  assert.doesNotMatch(text, /Mozilla Public License Version/);
});

test("a package with no licence file is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "notices-"));
  try {
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "unlicensed", version: "1.0.0", license: "MIT" }),
    );
    assert.throws(() => notices([dir]), /no licence file in unlicensed 1\.0\.0/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
