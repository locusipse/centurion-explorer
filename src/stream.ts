import type { ServerResponse } from "node:http";
import { once } from "node:events";
import { query, messages, type Detail, EngineError } from "./engine.js";

export async function streamHistory(
  res: ServerResponse,
  path: string,
  scope: string,
  id: string,
  cursor: number,
) {
  const stop = new AbortController();
  res.once("close", () => stop.abort());
  const args = { run_id: id };
  // Flush a valid SSE response even on transient daemon failure so EventSource retries.
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
  });
  res.write("retry: 2000\n\n");
  try {
    const { run } = await query<Detail>(path, scope, "run.get", args);
    res.write("event: snapshot\ndata: " + run.last_event_sequence + "\n\n");
    const final = [
      "completed",
      "cancelled",
      "failed",
      "nondeterministic",
    ].includes(run.status);
    if (final && cursor >= run.last_event_sequence) {
      res.end("event: complete\ndata: {}\n\n");
      return;
    }
    for await (const msg of messages(
      path,
      scope,
      "run.follow",
      { ...args, after_sequence: cursor, until_settled: final },
      stop.signal,
    )) {
      if (msg.type === "end") {
        if (msg.reason === "terminal" && final)
          res.write("event: complete\ndata: {}\n\n");
        break;
      }
      if (msg.type !== "event" || !Number.isSafeInteger(msg.data?.sequence))
        throw new Error("Invalid follow event");
      if (msg.data.sequence <= cursor) continue;
      cursor = msg.data.sequence;
      if (
        !res.write(
          "id: " + cursor + "\ndata: " + JSON.stringify(msg.data) + "\n\n",
        )
      )
        await once(res, "drain", { signal: stop.signal });
      // Reopen on the final cursor to confirm the run state and drain any remaining history.
      if (
        !final &&
        /^workflow\.(completed|failed|cancelled|nondeterministic)$/.test(
          msg.data.type,
        )
      )
        break;
    }
  } catch (error) {
    if (
      !stop.signal.aborted &&
      error instanceof EngineError &&
      ["not_found", "unsupported", "unsupported_protocol", "invalid"].includes(
        error.code,
      )
    ) {
      res.write(
        "event: unavailable\ndata: " + JSON.stringify(error.code) + "\n\n",
      );
    }
  } finally {
    res.end();
  }
}
