import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { Effect } from "./logs.js";

interface Artifact {
  name: string;
  sha256: string;
  size_bytes: number;
}
const max = 4 * 1024 * 1024;

export function artifacts(call: Effect): Artifact[] {
  if (
    call.capability !== "session.run" ||
    call.capability_version !== 1 ||
    !["docker-codex-interactive", "docker-codex-exec", "docker-claude-print"].includes(
      call.implementation,
    ) ||
    call.capture !== "full" ||
    call.state !== "finished"
  )
    return [];
  const receipt = call.output;
  if (
    !receipt ||
    typeof receipt !== "object" ||
    !("artifacts_v1" in receipt) ||
    !("implementation" in receipt) ||
    receipt.implementation !== call.implementation ||
    !("outcome" in receipt) ||
    receipt.outcome !== "completed" ||
    !Array.isArray(receipt.artifacts_v1)
  )
    return [];
  return receipt.artifacts_v1.filter(
    (item): item is Artifact =>
      item &&
      typeof item.name === "string" &&
      /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(item.name) &&
      typeof item.sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(item.sha256) &&
      Number.isSafeInteger(item.size_bytes) &&
      item.size_bytes >= 0 &&
      item.size_bytes <= max,
  );
}

export async function retainedBytes(directory: string, artifact: Artifact) {
  const file = await open(
    join(directory, "artifact-" + artifact.sha256),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size !== artifact.size_bytes) return;
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const data = bytes.subarray(0, offset);
    if (
      offset === artifact.size_bytes &&
      createHash("sha256").update(data).digest("hex") === artifact.sha256
    )
      return data;
  } finally {
    await file.close();
  }
}
