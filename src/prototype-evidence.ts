import { artifacts, retainedBytes } from "./artifact.js";
import { query, EngineError, type Detail } from "./engine.js";
import type { Source } from "./hosted.js";
import type { Effect } from "./logs.js";
import { readOutput, availableOutputs } from "./output.js";
import { loadRecording, receiptDigest } from "./recording.js";
import { listTerminals, terminalId } from "./terminal.js";
import { isFinal } from "./pages.js";
import { callUsage } from "./usage.js";

// Reuse the readers behind the scoped log routes. Keep file bytes and captured arguments
// out of the index. The destination checks the receipt again when the user follows it.
export async function evidenceRows(
  directory: string | undefined,
  run: string,
  calls: Effect[],
) {
  const outputs = await availableOutputs(directory, run, calls);
  const rows = [];
  for (const call of calls) {
    const files = [];
    let recording = false,
      output = false;
    if (directory && call.capture === "full") {
      if (outputs.has(call.id))
        output = !!(await readOutput(directory, run, call, 0).catch(
          () => undefined,
        ));
      if (receiptDigest(call))
        recording = "cast" in (await loadRecording(directory, run, call));
      for (const file of artifacts(call)) {
        if (await retainedBytes(directory, file).catch(() => undefined))
          files.push(file);
      }
    }
    rows.push({
      id: call.id,
      position: call.position,
      activity: call.activity_id,
      attempt: call.attempt_id,
      capability: call.capability,
      state: call.state,
      capture: call.capture,
      reuses: call.reuses,
      files,
      recording,
      output,
      usage: callUsage(call),
    });
  }
  return rows;
}
export async function processEvidence(source: Source, id: string) {
  const { socket, scope } = source;
  const { run } = await query<Detail>(socket, scope, "run.get", { run_id: id });
  let calls: Effect[] | undefined;
  try {
    ({ calls } = await query<{ calls: Effect[] }>(
      socket,
      scope,
      "run.effects",
      { run_id: run.id },
    ));
  } catch (error) {
    if (!(error instanceof EngineError && error.code === "unsupported"))
      throw error;
  }
  const terminals =
    !isFinal(run.status) && source.terminalSocket && terminalId(run.id)
      ? await listTerminals(source.terminalSocket, run.id).catch(() => null)
      : [];
  return {
    run: run.id,
    terminals,
    calls: calls ? await evidenceRows(source.recordings, run.id, calls) : null,
  };
}
