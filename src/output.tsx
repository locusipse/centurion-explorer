import { constants } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { join } from "node:path";
import { layout } from "./pages.js";
import type { Effect } from "./logs.js";

function pathFor(dir: string, run: string, call: Effect) {
  if (
    call.capture !== "full" ||
    call.reuses != null ||
    ![run, call.attempt_id, call.activity_id].every((id) =>
      /^[A-Za-z0-9_-]{1,128}$/.test(id),
    ) ||
    !Number.isSafeInteger(call.position) ||
    call.position < 0
  )
    return;
  return join(
    dir,
    run + "." + call.attempt_id + "." + call.position + ".output.json",
  );
}
export async function availableOutputs(
  dir: string | undefined,
  run: string,
  calls: Effect[],
) {
  const ids = new Set<number>();
  if (dir)
    for (const call of calls) {
      const path = pathFor(dir, run, call);
      if (
        path &&
        (await lstat(path).then(
          (s) => s.isFile(),
          () => false,
        ))
      )
        ids.add(call.id);
    }
  return ids;
}
interface Row {
  sequence: number;
  source: "stdout" | "stderr";
  text?: string;
}
export async function readOutput(
  dir: string,
  run: string,
  call: Effect,
  after: number,
) {
  const path = pathFor(dir, run, call);
  if (!path) return;
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > 4 * 1024 * 1024) return;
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
    if (offset !== stat.size) return;
    const data = JSON.parse(bytes.toString("utf8", 0, offset));
    if (
      data.version !== 1 ||
      data.run !== run ||
      data.activity !== call.activity_id ||
      data.attempt !== call.attempt_id ||
      data.position !== call.position ||
      typeof data.closed !== "boolean" ||
      !Array.isArray(data.rows) ||
      data.rows.length > 128
    )
      return;
    const rows: Row[] = [];
    let last = 0;
    for (const row of data.rows) {
      if (
        !row ||
        !Number.isSafeInteger(row.sequence) ||
        row.sequence < 1 ||
        (last > 0 && row.sequence !== last + 1) ||
        !["stdout", "stderr"].includes(row.source) ||
        ("text" in row &&
          (typeof row.text !== "string" || Buffer.byteLength(row.text) > 4096))
      )
        return;
      last = row.sequence;
      if (last > after)
        rows.push({
          sequence: last,
          source: row.source,
          ...("text" in row ? { text: row.text } : {}),
        });
    }
    return {
      rows,
      gap: Boolean(rows.length && rows[0].sequence > after + 1),
      closed:
        data.closed || ["finished", "failed", "memoized"].includes(call.state),
    };
  } finally {
    await file.close();
  }
}
export function outputPage(run: string, call: Effect) {
  const logs = "/runs/" + encodeURIComponent(run) + "/logs";
  return layout(
    "Process output",
    <>
      <a href={logs + "?activity=" + encodeURIComponent(call.activity_id)}>
        ← Activity logs
      </a>
      <h1>Process output</h1>
      <p>
        Activity {call.activity_id} · Attempt {call.attempt_id}
      </p>
      <p id="output-state" role="status">
        Connecting…
      </p>
      <pre id="output-lines" aria-label="Published stdout and stderr"></pre>
      <script type="module" src="/process-output.js" />
    </>,
  );
}
