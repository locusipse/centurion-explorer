import { scheduleRead } from "./activity-window.js";
// A running model turn under its call on the activity logs page (Centurion ADR-0123, change P-146): polls `<run>/turns`
// once a second and shows the turn's text so far (never its thinking), its tool uses with their targets and its usage.
// When the turn's row is gone the turn has ended, and the page says to refresh for the finished call.
interface Tool {
  tool: string;
  target: string | null;
  status: string;
}
interface Turn {
  caller: string;
  activity: string;
  attempt: string;
  vendor: string;
  model: string;
  outputTokens: number;
  text: string;
  tools: Tool[];
  toolsTruncated: boolean;
  inputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

const sections = [...document.querySelectorAll<HTMLElement>("section.live-turn")];
const count = (n: number) => n.toLocaleString("en-US");

function fill(section: HTMLElement, turn: Turn | undefined, ended: boolean) {
  const state = section.querySelector<HTMLElement>(".live-turn-state")!;
  const text = section.querySelector<HTMLElement>(".live-turn-text")!;
  const tools = section.querySelector<HTMLElement>(".live-turn-tools")!;
  const usage = section.querySelector<HTMLElement>(".live-turn-usage")!;
  if (!turn) {
    if (ended || section.dataset.seen) {
      state.textContent = "The turn has ended. Refresh the logs to see the finished call.";
      section.dataset.ended = "true";
    } else state.textContent = "No progress yet.";
    return;
  }
  section.dataset.seen = "true";
  state.textContent = turn.vendor + " · " + turn.model + " · running";
  text.hidden = !turn.text;
  text.textContent = turn.text;
  tools.hidden = turn.tools.length === 0;
  tools.replaceChildren(
    ...turn.tools.map((use) => {
      const li = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = use.tool + (use.target === null ? "" : " " + use.target);
      const status = document.createElement("span");
      status.className = "status";
      status.dataset.state = use.status === "ran" ? "completed" : use.status === "asked" ? "running" : "failed";
      status.textContent = use.status;
      li.append(code, " ", status);
      return li;
    }),
  );
  if (turn.toolsTruncated) {
    const li = document.createElement("li");
    li.textContent = "More tool uses were asked for than are listed.";
    tools.append(li);
  }
  const parts = [count(turn.outputTokens) + " output tokens"];
  if (turn.inputTokens !== null) parts.push(count(turn.inputTokens) + " input");
  if (turn.cacheReadTokens !== null) parts.push(count(turn.cacheReadTokens) + " cache read");
  if (turn.cacheWriteTokens !== null) parts.push(count(turn.cacheWriteTokens) + " cache write");
  usage.hidden = false;
  usage.textContent = parts.join(" · ");
}

async function follow() {
  const turnsUrl = location.pathname.replace(/\/logs$/, "") + "/turns";
  try {
    const res = await fetch(turnsUrl, { cache: "no-store" });
    if ([401, 403, 404].includes(res.status)) {
      for (const section of sections) fill(section, undefined, true);
      return;
    }
    if (!res.ok) throw Error("unavailable");
    const data = (await res.json()) as { finished: boolean; state: string; turns: Turn[] };
    let open = 0;
    for (const section of sections) {
      if (section.dataset.ended) continue;
      const turn = data.turns.find(
        (each) => each.caller === section.dataset.run && each.activity === section.dataset.activity && each.attempt === section.dataset.attempt,
      );
      fill(section, turn, data.finished);
      if (!section.dataset.ended) open++;
    }
    if (data.state === "unconfigured") {
      for (const section of sections) section.querySelector(".live-turn-state")!.textContent = "Progress is read through the Centurion program, which is not configured.";
      return;
    }
    if (data.finished || open === 0) return;
  } catch {
    for (const section of sections) if (!section.dataset.ended) section.querySelector(".live-turn-state")!.textContent = "Reconnecting…";
  }
  scheduleRead(follow, 1000);
}

if (sections.length) void follow();
export {};
