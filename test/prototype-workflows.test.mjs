import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { test } from "node:test";
import { bundleFile, bundlePage } from "../dist/bundles.js";
import { comparisonData, bundleComparison } from "../dist/bundle-diff.js";
import { fakeDaemon } from "./fake-daemon.mjs";

const bundles = [1, 3].map((version) => ({
  name: "gate",
  version,
  published: version === 3,
  input_contract: version === 1 ? { a: 1, b: 2 } : { b: 2, a: 1 },
}));
async function serve(t, source = true) {
  const dir = await mkdtemp("/tmp/ex-wf-");
  const socket = dir + "/daemon.sock";
  const daemon = await fakeDaemon(socket, {
    ops: source ? ["bundle.list", "bundle.get"] : ["bundle.list"],
    bundles,
    bundle({ name, version, module }) {
      const item = bundles.find(
        (b) => b.name === name && b.version === version,
      );
      if (!item) return;
      const modules = version === 1 ? ["old"] : ["new"];
      if (module && !modules.includes(module)) return;
      return {
        ...item,
        modules,
        source: module ? "return true\n" : "return " + version + "\n",
        sha256: String(version),
      };
    },
  });
  t.after(async () => {
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  });
  return [socket, "local", "gate", 3];
}
test("workflow files keep module identity and contract-only daemon fallback", async (t) => {
  const args = await serve(t);
  const file = await bundleFile(...args, "module", "new");
  assert.equal(file.source, "return true\n");
  assert.equal(file.selected.module, "new");
  await assert.rejects(bundleFile(...args, "module", "old"), {
    code: "not_found",
  });
  assert.match(await bundlePage(...args, "entry", null), /Entry script/);
  const legacy = await serve(t, false);
  assert.equal((await bundleFile(...legacy, "entry", null)).available, false);
  assert.deepEqual(
    JSON.parse((await bundleFile(...legacy, "contract", null)).source),
    { a: 1, b: 2 },
  );
});
test("workflow comparisons respect visibility, contract ordering and one-sided modules", async (t) => {
  const args = await serve(t);
  const compare = (params) =>
    comparisonData(...args, new URLSearchParams(params));
  const result = await compare("file=module:new&view=unified");
  assert.equal(result.left, 1);
  assert.equal(result.right, 3);
  assert.equal(result.rows[0].right.sign, "+");
  assert.equal(result.rows[0].left, undefined);
  assert.deepEqual(
    result.files.map((f) => f.status),
    ["Changed", "Unchanged", "Added", "Removed"],
  );
  await assert.rejects(compare("left=2"), { code: "not_found" });
  await assert.rejects(compare("file=module:hidden"), { code: "not_found" });
  assert.match(
    await bundleComparison(...args, new URLSearchParams()),
    /Compare versions/,
  );
});

const limits = { capability: "clock" };
const manifests = {
  // The same members in another order, and one option changed.
  1: { schema_version: 2, needs: [limits], options: { times: { default: 1, min: 1, max: 3 } } },
  3: { options: { times: { max: 3, min: 1, default: 2 } }, needs: [limits], schema_version: 2 },
};
async function withManifests(t, of) {
  const dir = await mkdtemp("/tmp/ex-mf-");
  const socket = dir + "/daemon.sock";
  const daemon = await fakeDaemon(socket, {
    ops: ["bundle.list", "bundle.get"],
    bundles,
    bundle({ version }) {
      const item = bundles.find((b) => b.version === version);
      return { ...item, modules: [], source: "return 1\n", sha256: "1", ...(of[version] === undefined ? {} : { manifest: of[version] }) };
    },
  });
  t.after(async () => {
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  });
  return [socket, "local", "gate", 3];
}
test("bundle-source shows the manifest", async (t) => {
  const args = await withManifests(t, manifests);
  const file = await bundleFile(...args, "manifest", null);
  assert.equal(file.selected.id, "manifest");
  assert.equal(file.selected.label, "Manifest");
  assert.deepEqual(JSON.parse(file.source), manifests[3]);
  assert.deepEqual(file.files.map((f) => f.id), ["entry", "contract", "manifest", "metadata"]);
  assert.match(await bundlePage(...args, "manifest", null), /<h2>Manifest<\/h2>/);
  assert.match(await bundlePage(...args, "entry", null), /file=manifest/);
});
test("bundle-source falls back to the input contract", async (t) => {
  // A daemon that answers no manifest, and a bundle of the earlier form, whose manifest is null.
  for (const of of [{}, { 1: null, 3: null }]) {
    const args = await withManifests(t, of);
    const file = await bundleFile(...args, "manifest", null);
    assert.equal(file.selected.id, "contract");
    assert.deepEqual(JSON.parse(file.source), { a: 1, b: 2 });
    assert.deepEqual(file.files.map((f) => f.id), ["entry", "contract", "metadata"]);
    assert.doesNotMatch(await bundlePage(...args, "entry", null), /Manifest/);
    const compared = await comparisonData(...args, new URLSearchParams("file=manifest"));
    assert.equal(compared.selected, "contract");
    assert.deepEqual(compared.files.map((f) => f.id), ["entry", "contract"]);
  }
});
test("comparisons compare manifests with their keys in a fixed order", async (t) => {
  const args = await withManifests(t, manifests);
  const result = await comparisonData(...args, new URLSearchParams("file=manifest&view=unified"));
  assert.equal(result.files.find((f) => f.id === "manifest").status, "Changed");
  assert.equal(result.language, "json");
  assert.deepEqual(result.rows.filter((r) => r.left?.sign || r.right?.sign).map((r) => (r.left ?? r.right).text.trim()),
    ['"default": 1,', '"default": 2,']);
  assert.match(await bundleComparison(...args, new URLSearchParams("file=manifest")), /file=manifest/);
  // Only the order of the keys differs.
  const same = await withManifests(t, { 1: { a: 1, b: 2 }, 3: { b: 2, a: 1 } });
  assert.equal((await comparisonData(...same, new URLSearchParams())).files.find((f) => f.id === "manifest").status, "Unchanged");
  // One side of the earlier form.
  const added = await withManifests(t, { 1: null, 3: manifests[3] });
  const one = await comparisonData(...added, new URLSearchParams("file=manifest&view=unified"));
  assert.equal(one.file.status, "Added");
  assert.ok(one.rows.every((r) => !r.left));
  assert.equal((await comparisonData(...added, new URLSearchParams("left=3&right=1"))).files.find((f) => f.id === "manifest").status, "Removed");
});
