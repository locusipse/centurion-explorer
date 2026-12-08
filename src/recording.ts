import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Effect } from "./logs.js";

export const captureReasons: Record<string, string> = {
  metadata: "Metadata only by capture policy",
  ceiling: "Payload omitted at the recording limit",
  pruned: "Payload removed by retention policy",
};

export function exitLabel(call: Effect) {
  const receipt = call.output;
  if (
    receipt &&
    typeof receipt === "object" &&
    "exit_code" in receipt &&
    Number.isSafeInteger(receipt.exit_code)
  )
    return "Exit " + receipt.exit_code;
}

export function sessionCall(call: Effect) {
  return (
    call.capability_version === 1 &&
    (call.capability === "session.run" ||
      (call.capability === "test.session_fixture" &&
        call.implementation === "fixture-impulsor"))
  );
}

export function receiptDigest(call: Effect): string | undefined {
  if (
    !sessionCall(call) ||
    call.capture !== "full" ||
    call.state !== "finished"
  )
    return;
  const receipt = call.output;
  if (!receipt || typeof receipt !== "object") return;
  const digest =
    "recording_sha256" in receipt
      ? receipt.recording_sha256
      : "recording" in receipt &&
          typeof receipt.recording === "string" &&
          "sha256" in receipt
        ? receipt.sha256
        : undefined;
  if (typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest))
    return digest;
}

type Playback = { cast: string } | { reason: string };
const limit = 4 * 1024 * 1024;

function dimension(n: unknown, maximum: number) {
  return (
    typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= maximum
  );
}

// Impulsor writes v3 deltas. Keep only output and resizes for playback, converting
// to absolute v2 timestamps so discarded input and metadata retain their timing.
export function outputTrack(bytes: Buffer): Playback {
  const invalid = {
    reason:
      "This recording has an unsupported format or exceeds the playback limits.",
  };
  try {
    const lines = new TextDecoder("utf-8", { fatal: true })
      .decode(bytes)
      .trimEnd()
      .split("\n");
    if (lines.length > 65536) return invalid;
    const header = JSON.parse(lines[0]);
    if (
      header.version !== 3 ||
      !dimension(header.term?.cols, 500) ||
      !dimension(header.term?.rows, 200)
    )
      return invalid;
    const frames = [
      JSON.stringify({
        version: 2,
        width: header.term.cols,
        height: header.term.rows,
      }),
    ];
    let elapsed = 0,
      hasOutput = false;
    for (const line of lines.slice(1)) {
      if (line.startsWith("#")) continue;
      const event = JSON.parse(line);
      if (!Array.isArray(event) || event.length !== 3) return invalid;
      const [delay, kind, data] = event;
      if (
        !Number.isFinite(delay) ||
        delay < 0 ||
        typeof kind !== "string" ||
        typeof data !== "string"
      )
        return invalid;
      elapsed += delay;
      if (!Number.isFinite(elapsed)) return invalid;
      if (kind !== "r" && kind !== "o") continue;
      if (kind === "r") {
        const size = /^(\d{1,3})x(\d{1,3})$/.exec(data);
        if (
          !size ||
          !dimension(Number(size[1]), 500) ||
          !dimension(Number(size[2]), 200)
        )
          return invalid;
      }
      hasOutput ||= kind === "o" && data.length > 0;
      frames.push(JSON.stringify([elapsed, kind, data]));
    }
    return hasOutput
      ? { cast: frames.join("\n") + "\n" }
      : { reason: "This recording contains no terminal output." };
  } catch {
    return invalid;
  }
}

// Only native Colours profiles publish task-named casts in a private run directory.
const coloursProfiles = new Map([
  ["docker-claude-print", ["claude", "headless", "claude-print"]],
  ["docker-codex-exec", ["codex", "headless", "codex-exec"]],
  ["docker-codex-interactive", ["codex", "interactive", "codex-interactive"]],
]);
function coloursCast(call: Effect) {
  const receipt = call.output;
  const profile = coloursProfiles.get(call.implementation);
  if (
    call.capability !== "session.run" ||
    !profile ||
    !receipt ||
    typeof receipt !== "object"
  )
    return;
  const fields = receipt as Record<string, unknown>;
  const workbench = fields.fixture === "colours-workbench-v1" &&
    (call.implementation === "docker-codex-interactive" || call.implementation === "docker-codex-exec");
  const knownFixture = fields.fixture === "colours-v1" || workbench;
  if (
    fields.implementation !== call.implementation ||
    fields.profile !== profile[2] ||
    fields.vendor !== profile[0] ||
    fields.mode !== profile[1] ||
    !knownFixture ||
    typeof fields.recording_sha256 !== "string"
  )
    return;
  const tasks = workbench || call.implementation === "docker-codex-interactive"
    ? ["T-001", "T-002", "T-003", "T-004"]
    : ["T-001", "T-002", "T-003"];
  for (const task of tasks) {
    const filename = task + ".cast";
    if (fields.task === task && fields.recording === filename) return filename;
  }
}

export async function loadRecording(
  directory: string | undefined,
  run: string,
  call: Effect,
): Promise<Playback> {
  const digest = receiptDigest(call);
  if (!digest)
    return {
      reason:
        captureReasons[call.capture] ??
        "No retained recording receipt for this call.",
    };
  if (!directory)
    return { reason: "A local recording directory has not been configured." };
  // Derive the filename from daemon identities. Never follow a path from a receipt.
  if (
    ![run, call.attempt_id].every((id) => /^[a-zA-Z0-9_-]{1,128}$/.test(id)) ||
    !Number.isSafeInteger(call.position) ||
    call.position < 0
  )
    return { reason: "Invalid recording identity." };
  const path = join(
    directory,
    run + "." + call.attempt_id + "." + call.position + ".cast",
  );
  try {
    const flags =
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const file = await open(path, flags).catch(
      (error: NodeJS.ErrnoException) => {
        const filename = error.code === "ENOENT" && coloursCast(call);
        if (!filename) throw error;
        return open(join(directory, filename), flags);
      },
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > limit)
        return { reason: "The recording exceeds the local playback limits." };
      const buffer = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await file.read(
          buffer,
          length,
          buffer.length - length,
        );
        if (!bytesRead) break;
        length += bytesRead;
      }
      const bytes = buffer.subarray(0, length);
      if (
        length !== stat.size ||
        createHash("sha256").update(bytes).digest("hex") !== digest
      )
        return {
          reason: "The local recording does not match the recorded receipt.",
        };
      return outputTrack(bytes);
    } finally {
      await file.close();
    }
  } catch {
    return {
      reason:
        "The recording file is unavailable in the local recording directory.",
    };
  }
}
