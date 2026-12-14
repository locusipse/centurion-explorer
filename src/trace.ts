// The trace and span of a recorded call (Centurion ADR-0120 section 4, change P-126), computed as Centurion computes them, so
// a step on the run page links to its span in the local trace viewer. Ids only: nothing of a call's input or output is used.
import { createHash } from "node:crypto";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The trace id of a run tree: its root run's UUID as 32 hex digits, or the first 16 bytes of SHA-256 over another id. */
export function traceId(root: string) {
  const digits = root.replaceAll("-", "");
  return /^[0-9a-fA-F]{32}$/.test(digits) ? digits.toLowerCase() : sha256(root).slice(0, 32);
}

/** The span id of the call at @p position of an attempt (or of a run, when the attempt is empty): the first 8 bytes of
 * SHA-256 over the identity, a newline and the position plus one. */
export function spanId(attempt: string, run: string, position: number) {
  return sha256((attempt || run) + "\n" + (position + 1)).slice(0, 16);
}

/** The template of a trace link, from EXPLORER_TRACE_URL: it must name {trace_id}, and is used in local mode only. */
export function traceTemplate(env: NodeJS.ProcessEnv = process.env) {
  const template = env.EXPLORER_TRACE_URL;
  if (env.EXPLORER_HOSTED_CONFIG || !template || !template.includes("{trace_id}")) return undefined;
  return /^https?:\/\//.test(template) ? template : undefined;
}

/** The link to one call's span, or undefined without a template. */
export function traceUrl(template: string | undefined, root: string, run: string, call: { attempt_id: string; position: number }) {
  if (!template) return undefined;
  return template
    .replaceAll("{trace_id}", encodeURIComponent(traceId(root)))
    .replaceAll("{span_id}", encodeURIComponent(spanId(call.attempt_id, run, call.position)));
}
