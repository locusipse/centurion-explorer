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

test("Colours task casts require a matching Claude print receipt", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "colours-recording-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from(
    '{"version":3,"term":{"cols":80,"rows":24}}\n[1,"x","0"]\n',
  );
  const receipt = {
    vendor: "claude",
    mode: "headless",
    profile: "claude-print",
    fixture: "colours-v1",
    implementation: "docker-claude-print",
    task: "T-001",
    recording: "T-001.cast",
    recording_sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const call = {
    ...session,
    implementation: receipt.implementation,
    output: receipt,
  };
  for (const task of ["T-001", "T-002", "T-003"]) {
    await writeFile(join(dir, task + ".cast"), bytes);
    assert.match(
      (
        await loadRecording(dir, "run", {
          ...call,
          output: { ...receipt, task, recording: task + ".cast" },
        })
      ).reason,
      /contains no terminal output/,
    );
  }
  for (const [profile, mode] of [["codex-exec", "headless"], ["codex-interactive", "interactive"]]) {
    const implementation = "docker-" + profile;
    const codex = { ...call, implementation, output: { ...receipt, implementation, vendor:"codex", profile, mode }};
    assert.match((await loadRecording(dir,"run",codex)).reason, /contains no terminal output/);
    assert.match((await loadRecording(dir,"run",{...codex, output:{...codex.output,vendor:"claude"}})).reason, /file is unavailable/);
  }
  await writeFile(join(dir, "T-004.cast"), bytes);
  const green = { ...receipt, task: "T-004", recording: "T-004.cast" };
  const interactive = {
    ...call,
    implementation: "docker-codex-interactive",
    output: { ...green, vendor: "codex", mode: "interactive", profile: "codex-interactive", implementation: "docker-codex-interactive" },
  };
  assert.match((await loadRecording(dir, "run", interactive)).reason, /contains no terminal output/);
  assert.match((await loadRecording(dir, "run", { ...call, output: green })).reason, /file is unavailable/);
  const workbench = {
    ...interactive,
    output: { ...interactive.output, fixture: "colours-workbench-v1" },
  };
  assert.match((await loadRecording(dir, "run", workbench)).reason, /contains no terminal output/);
  const headless = {
    ...workbench,
    implementation: "docker-codex-exec",
    output: { ...workbench.output, implementation: "docker-codex-exec", profile: "codex-exec", mode: "headless" },
  };
  assert.match((await loadRecording(dir, "run", headless)).reason, /contains no terminal output/);
  assert.match((await loadRecording(dir, "run", {
    ...headless, output: { ...headless.output, fixture: "colours-v1" },
  })).reason, /file is unavailable/);
  assert.match((await loadRecording(dir, "run", {
    ...call,
    output: { ...receipt, fixture: "colours-workbench-v1" },
  })).reason, /file is unavailable/);
  for (const change of [
    { task: "T-002" },
    { recording: "other.cast" },
    { profile: "other" },
  ]) {
    assert.match(
      (
        await loadRecording(dir, "run", {
          ...call,
          output: { ...receipt, ...change },
        })
      ).reason,
      /file is unavailable/,
    );
  }
  assert.match(
    (await loadRecording(dir, "run", { ...call, implementation: "other" }))
      .reason,
    /file is unavailable/,
  );
  await writeFile(join(dir, "T-001.cast"), "changed");
  assert.match(
    (await loadRecording(dir, "run", call)).reason,
    /does not match/,
  );
  await writeFile(join(dir, "run.first.0.cast"), bytes);
  assert.match(
    (await loadRecording(dir, "run", call)).reason,
    /contains no terminal output/,
  );
  await writeFile(join(dir, "T-001.cast"), bytes);
  await writeFile(join(dir, "run.first.0.cast"), "changed");
  assert.match(
    (await loadRecording(dir, "run", call)).reason,
    /does not match/,
  );
});
