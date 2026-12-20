import { scheduleRead } from "./activity-window.js";
const state = document.querySelector<HTMLElement>("#output-state")!;
const content = document.querySelector<HTMLElement>("#output-lines")!;
let cursor = 0,
  missed = false;
const lines: string[] = [];
async function follow() {
  try {
    const res = await fetch(location.pathname + "/rows?after=" + cursor);
    if ([401, 403, 404, 410].includes(res.status)) {
      content.replaceChildren();
      state.textContent = "Access or retained output is no longer available.";
      return;
    }
    if (!res.ok) throw Error("unavailable");
    const data = await res.json();
    if (data.gap) {
      missed = true;
      lines.length = 0;
    }
    for (const row of data.rows) {
      if (row.sequence <= cursor) continue;
      cursor = row.sequence;
      lines.push(
        row.sequence + "  " + row.source + "  " + (row.text ?? "[withheld]"),
      );
    }
    if (lines.length > 128) {
      lines.splice(0, lines.length - 128);
      missed = true;
    }
    content.textContent = lines.join("\n");
    state.textContent =
      (data.closed ? "Output complete" : "Following output") +
      (missed ? " · Earlier lines are outside the retained window." : "");
    if (data.closed) return;
  } catch {
    state.textContent = "Reconnecting to the output source…";
  }
  scheduleRead(follow, 600);
}
void follow();
export {};
