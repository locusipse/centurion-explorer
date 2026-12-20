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
