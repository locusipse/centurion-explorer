import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { liveWalkthroughDigest, type LiveJob } from "./live-evals.js";

const maxWalkthroughBytes = 32 * 1024 * 1024;

export async function liveWalkthrough(job: LiveJob): Promise<Buffer | undefined> {
  const digest = liveWalkthroughDigest(job);
  const directory = job.evidence_path;
  if (!digest || !directory || !isAbsolute(directory)) return;
  const canonical = await realpath(directory);
  if (canonical !== directory) return;
  const file = await open(join(canonical, "colours-end-to-end.mp4"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > maxWalkthroughBytes) return;
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) return;
    const data = bytes.subarray(0, offset);
    if (createHash("sha256").update(data).digest("hex") === digest) return data;
  } finally {
    await file.close();
  }
}
