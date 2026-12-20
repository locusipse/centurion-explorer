import { diffArrays } from "diff";

export type Mode = "split" | "unified";
export type Line = { number: number; text: string; sign: "" | "+" | "−" };
type Row = { left?: Line; right?: Line };

// Keep line terminators in the comparison so a missing final newline remains visible.
function lines(source: string) {
  return source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
export function rowsFor(before: string, after: string, mode: Mode): Row[] | undefined {
  if (before.length + after.length > 512 * 1024) return;
  const a = lines(before),
    b = lines(after);
  if (a.length + b.length > 8000) return;
  const changes = diffArrays(a, b, { timeout: 100, maxEditLength: 1500 });
  if (!changes) return;
  const rows: Row[] = [];
  let left = 0,
    right = 0;
  let deletes: Line[] = [],
    adds: Line[] = [];
  function flush() {
    if (mode === "unified") {
      for (const line of deletes) rows.push({ left: line });
      for (const line of adds) rows.push({ right: line });
    } else {
      for (let i = 0; i < Math.max(deletes.length, adds.length); i++)
        rows.push({ left: deletes[i], right: adds[i] });
    }
    deletes = [];
    adds = [];
  }
  for (const change of changes) {
    if (!change.added && !change.removed) flush();
    for (const text of change.value) {
      if (change.added) adds.push({ number: ++right, sign: "+", text });
      else if (change.removed)
        deletes.push({ number: ++left, sign: "−", text });
      else
        rows.push({
          left: { number: ++left, text, sign: "" },
          right: { number: ++right, text, sign: "" },
        });
    }
  }
  flush();
  return rows;
}
