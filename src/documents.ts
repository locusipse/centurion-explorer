import type { Stage } from "./stages.js";

type Source = "run-input" | { activity_id: string; attempt_id: string };
export interface RetainedDocument {
  name: string;
  text: string;
  sha256: string;
  source?: Source;
}
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
export function documents(value: unknown): RetainedDocument[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (d): d is RetainedDocument =>
      object(d) &&
      typeof d.name === "string" &&
      typeof d.text === "string" &&
      typeof d.sha256 === "string" &&
      /^[0-9a-f]{64}$/.test(d.sha256),
  );
}
export function receipt(stage: Stage) {
  if (stage.last.type !== "activity.completed" || !stage.activity) return;
  const attempt = stage.last.payload?.attempt_id;
  const result = stage.last.payload?.result;
  if (
    typeof attempt !== "string" ||
    !object(result) ||
    !object(result.document_receipt_v1)
  )
    return;
  const retained = result.document_receipt_v1;
  return {
    attempt,
    inputs: documents(retained.inputs),
    outputs: documents(retained.outputs),
  };
}
function same(a: RetainedDocument, b: RetainedDocument) {
  return a.name === b.name && a.sha256 === b.sha256 && a.text === b.text;
}
export async function verified(doc: RetainedDocument) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(doc.text),
  );
  return (
    Array.from(new Uint8Array(bytes), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("") === doc.sha256
  );
}
// Resolve only within this run and only against an earlier, explicitly identified source.
export function originStage(
  doc: RetainedDocument,
  consumer: Stage,
  stages: Stage[],
  input: unknown,
) {
  const source = doc.source;
  if (
    source === "run-input" &&
    object(input) &&
    documents(input.documents_v1).some((d) => same(doc, d))
  )
    return stages.find(
      (s) =>
        s.first.type === "workflow.started" &&
        s.first.sequence < consumer.first.sequence,
    );
  if (!object(source)) return;
  return stages.find((stage) => {
    if (
      stage.activity !== source.activity_id ||
      stage.last.sequence >= consumer.first.sequence
    )
      return false;
    const produced = receipt(stage);
    return (
      produced &&
      produced.attempt === source.attempt_id &&
      produced.outputs.some((d) => same(doc, d))
    );
  });
}
