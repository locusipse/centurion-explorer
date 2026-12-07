import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { outputTrack, loadRecording } from "../dist/recording.js";

const cast = Buffer.from(
  [
    '{"version":3,"term":{"cols":60,"rows":12},"env":{"private":"omit"}}',
    '[1,"i","private input"]',
    '[0.2,"p","private marker"]',
    '[0.3,"r","80x24"]',
    '[0.5,"o","original output"]',
  ].join("\n"),
);
const digest = createHash("sha256").update(cast).digest("hex");
const session = {
  attempt_id: "first",
  position: 0,
  capability: "session.run",
  capability_version: 1,
  capture: "full",
  state: "finished",
  output: { recording_sha256: digest },
};

test("output-only replay preserves elapsed time and valid resizes", () => {
  assert.deepEqual(
    outputTrack(cast)
      .cast.trim()
      .split("\n")
      .map((s) => JSON.parse(s)),
    [
      { version: 2, width: 60, height: 12 },
      [1.5, "r", "80x24"],
      [2, "o", "original output"],
    ],
  );
  for (const data of ['[0,"r","80000x1200"]', '[0,"x","0"]', '[-1,"o","bad"]'])
    assert.ok(
      outputTrack(
        Buffer.from('{"version":3,"term":{"cols":60,"rows":12}}\n' + data),
      ).reason,
    );
});

test("playback requires the scoped attempt file, full capture and matching digest", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "explorer-recording-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "run.first.0.cast");
  await writeFile(file, cast);
  assert.ok((await loadRecording(dir, "run", session)).cast);
  for (const capture of ["metadata", "pruned", "ceiling"])
    assert.ok(
      (await loadRecording(dir, "run", { ...session, capture })).reason,
    );
  assert.ok(
    (await loadRecording(dir, "run", { ...session, attempt_id: "second" }))
      .reason,
  );
  assert.ok(
    (await loadRecording(dir, "run", { ...session, capability: "other" }))
      .reason,
  );
  await writeFile(file, "changed");
  assert.match(
    (await loadRecording(dir, "run", session)).reason,
    /does not match/,
  );
  await writeFile(join(dir, "outside.cast"), cast);
  await rm(file);
  await symlink(join(dir, "outside.cast"), file);
  assert.ok((await loadRecording(dir, "run", session)).reason);
});
