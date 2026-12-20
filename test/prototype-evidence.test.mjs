import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceRows } from "../dist/prototype-evidence.js";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
test("evidence links require retained bytes and exclude private content", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ex-proof-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cast =
    '{"version":3,"term":{"cols":60,"rows":12}}\n[0.5,"o","private output"]';
  const file = { name: "a.md", sha256: sha("private"), size_bytes: 7 };
  const implementation = "docker-codex-exec";
  const call = {
    id: 1,
    activity_id: "a",
    attempt_id: "b",
    position: 0,
    capability: "session.run",
    capability_version: 1,
    implementation,
    capture: "full",
    state: "finished",
    input: "private",
    output: {
      implementation,
      outcome: "completed",
      artifacts_v1: [file],
      recording_sha256: sha(cast),
      model_usage: { output_tokens: 2 },
    },
  };
  const rows = async () =>
    evidenceRows(dir, "run", [call, { ...call, capture: "metadata" }]);
  const path = (name) => join(dir, name);
  const missing = (row) => {
    assert.equal(row.recording, false);
    assert.equal(row.output, false);
    assert.deepEqual(row.files, []);
  };
  missing((await rows())[0]);
  await writeFile(path("run.b.0.cast"), cast);
  await writeFile(path("artifact-" + file.sha256), "private");
  await writeFile(
    path("run.b.0.output.json"),
    JSON.stringify({
      version: 1,
      run: "run",
      activity: "a",
      attempt: "b",
      position: 0,
      closed: true,
      rows: [{ sequence: 1, source: "stdout", text: "private" }],
    }),
  );
  const [full, metadata] = await rows();
  assert.equal(full.position, 0);
  assert.equal(full.recording, true);
  assert.equal(full.output, true);
  assert.deepEqual(full.files, [file]);
  assert.equal(full.usage.metrics[0].value, 2);
  assert(!JSON.stringify(full).includes("private"));
  missing(metadata);
  assert.equal(metadata.usage, undefined);
  await writeFile(path("run.b.0.cast"), "changed");
  await writeFile(path("artifact-" + file.sha256), "changed");
  await writeFile(path("run.b.0.output.json"), "{}");
  missing((await rows())[0]);
});
