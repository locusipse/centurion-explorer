import { active, onActivityChange } from "./activity-window.js";
// The live file tree of a run's workspace (Explorer ADR 0003): the page's server sends the tree `centurion.workspace.tree`
// gave, and this script keeps it current from `/runs/:id/workspace/events`, the server's bridge of `centurion.workspace.watch`.
// The first event of each connection is the whole tree, so a reconnect (the daemon retired and came back) starts over and
// misses nothing. Every path came from an agent's files and is put on the page with textContent, never as markup.

interface Entry {
  path: string;
  path_truncated?: true;
  size: number;
  kind: string;
  tracked: boolean;
}

const kindNames: Record<string, string> = { file: "File", symlink: "Symbolic link", missing: "Deleted (tracked)" };

function start(section: HTMLElement) {
  const events = section.dataset.watch;
  const files = section.dataset.files;
  const body = section.querySelector<HTMLTableSectionElement>("tbody.live-files");
  const status = section.querySelector<HTMLElement>(".live-status");
  const empty = section.querySelector<HTMLElement>(".live-empty");
  if (!events || !files || !body || !status) return;
  const entries = new Map<string, Entry>();
  for (const row of body.querySelectorAll<HTMLTableRowElement>("tr[data-path]")) {
    const { path = "", size = "0", kind = "file", tracked } = row.dataset;
    entries.set(path, { path, size: Number(size), kind, tracked: tracked === "true", ...(row.dataset.cut ? { path_truncated: true as const } : {}) });
  }
  const say = (text: string) => {
    status.textContent = text;
  };
  const render = () => {
    const rows = [...entries.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((entry) => {
      const row = document.createElement("tr");
      row.dataset.path = entry.path;
      row.dataset.size = String(entry.size);
      row.dataset.kind = entry.kind;
      row.dataset.tracked = String(entry.tracked);
      const name = document.createElement("td");
      name.className = "mono";
      if (entry.kind === "missing" || entry.path_truncated) name.textContent = entry.path + (entry.path_truncated ? " (path cut)" : "");
      else {
        const link = document.createElement("a");
        link.href = files + "?" + new URLSearchParams({ path: entry.path });
        link.textContent = entry.path;
        name.append(link);
      }
      const kind = document.createElement("td");
      kind.textContent = kindNames[entry.kind] ?? entry.kind;
      const size = document.createElement("td");
      size.textContent = entry.kind === "missing" ? "" : String(entry.size);
      const tracked = document.createElement("td");
      tracked.textContent = entry.tracked ? "Tracked" : "Untracked";
      row.append(name, kind, size, tracked);
      return row;
    });
    body.replaceChildren(...rows);
    if (empty) empty.hidden = entries.size > 0;
  };
  let stream: EventSource | undefined;
  const unsubscribe = onActivityChange(watch);
  watch(active());
  function watch(ready: boolean) {
    stream?.close();
    if (!ready) return say("Paused · interact to resume");
    const source = stream = new EventSource(events!);
    source.onopen = () => say("Live: changes appear as agents make them.");
    source.onerror = () => say("Reconnecting to the daemon…");
    source.addEventListener("shutdown", () => say("The daemon stopped. Reconnecting when it is back…"));
    source.addEventListener("unavailable", () => {
      source.close();
      unsubscribe();
      say("The live view of this workspace is not available. Reload the page to try again.");
    });
    source.onmessage = (message) => {
      let event: { type?: string; state?: string; files?: Entry[]; path?: string } & Partial<Entry>;
      try {
        event = JSON.parse(message.data);
      } catch {
        return;
      }
      if (event.type === "tree") {
        entries.clear();
        for (const entry of event.files ?? []) entries.set(entry.path, entry);
        section.dataset.state = event.state ?? "live";
        if (event.state === "no_worktree") say("The run has no worktree yet. Waiting for an agent to make one…");
        else say("Live: changes appear as agents make them.");
      } else if ((event.type === "added" || event.type === "changed") && typeof event.path === "string") {
        entries.set(event.path, {
          path: event.path,
          size: event.size ?? 0,
          kind: event.kind ?? "file",
          tracked: Boolean(event.tracked),
          ...(event.path_truncated ? { path_truncated: true as const } : {}),
        });
      } else if (event.type === "removed" && typeof event.path === "string") entries.delete(event.path);
      else return;
      render();
    };
  }
}

for (const section of document.querySelectorAll<HTMLElement>("[data-watch]")) start(section);

export {};
