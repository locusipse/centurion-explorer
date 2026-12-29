import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
// A Centurion that reads the manifest form of the examples, which 0.4.0 does not.
const centurion = process.env.EXPLORER_TEST_CENTURION_MANIFEST;

const folder = (name) => new URL("../examples/release-rehearsal/" + name + "/", import.meta.url);
const read = async (name, file) => JSON.parse(await readFile(new URL(file, folder(name)), "utf8"));

test("the example bundles have every field of the manifest and name their children's versions", async () => {
  const manifests = await Promise.all(["check", "review"].map((name) => read(name, "bundle.json")));
  for (const manifest of manifests) {
    assert.equal(manifest.schema_version, 2, manifest.name);
    for (const field of ["purpose", "requires", "output_contract", "needs", "pools", "options", "steps", "gates", "children",
      "effects", "slots"])
      assert.ok(manifest[field] !== undefined && manifest[field] !== "TODO", manifest.name + " " + field);
    for (const child of manifest.children)
      assert.ok(manifests.some((m) => m.name + "@" + m.version === child), child);
    assert.ok((await read(manifest.name, "rehearsal.json")).cases.length, manifest.name);
  }
});

test("the example bundles rehearse with every case passing", async (t) => {
  if (!centurion) return t.skip("set EXPLORER_TEST_CENTURION_MANIFEST to a centurion with `workflow rehearse`; 0.4.0 has none");
  const home = await mkdtemp(join(tmpdir(), "explorer-rehearse-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, CENTURION_HOME: join(home, ".centurion") };
  const run = (args) => execute(centurion, args, { env, cwd: home });
  // An earlier centurion answers `workflow rehearse --help` with success too, so its list of commands is read.
  if (!/^ +rehearse /m.test((await run(["workflow", "--help"])).stdout))
    return t.skip("this centurion has no `workflow rehearse`");
  for (const name of ["check", "review"])
    await run(["workflow", "rehearse", fileURLToPath(folder(name))]);
});
