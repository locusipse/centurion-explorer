// Comment drafts on a spec, kept in the tab's sessionStorage until the person sends one batch (Explorer ADR 0001 section 7).
// A draft keeps the version it was made on: the conductor run, the revision and the blob. Nothing here talks to a server: the
// batch leaves the browser only as the query of the review page, which the person opens and then confirms. A draft whose
// version is no longer the one shown is flagged stale and can only be discarded; a batch is never moved to another version.
// Every text a person wrote is put on the page with textContent, never as markup.

interface Stored {
  id: string;
  conductor: string;
  revision: number;
  blob: string;
  kind: string;
  start: number;
  end: number;
  text: string;
  replacement?: string;
  /** The text of the lines when drafted, for the person to see; the server reads the quote from the version itself. */
  quote: string;
}

const maxComments = 64;
const kinds = ["delete", "insert", "replace", "remark"];
const kindNames: Record<string, string> = { delete: "Delete", insert: "Insert", replace: "Replace", remark: "Remark" };
const bytes = (text: string) => new TextEncoder().encode(text).length;
const keyOf = (root: string) => "centurion-explorer.spec-drafts." + root;

function valid(value: unknown): value is Stored {
  if (typeof value !== "object" || value === null) return false;
  const d = value as Record<string, unknown>;
  return typeof d.id === "string" && typeof d.conductor === "string" && typeof d.blob === "string" &&
    Number.isInteger(d.revision) && typeof d.kind === "string" && kinds.includes(d.kind) &&
    Number.isInteger(d.start) && Number.isInteger(d.end) && typeof d.text === "string" && typeof d.quote === "string" &&
    (d.replacement === undefined || typeof d.replacement === "string");
}

function load(root: string): Stored[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(keyOf(root)) ?? "[]");
    return Array.isArray(value) ? value.filter(valid) : [];
  } catch {
    return [];
  }
}

function save(root: string, drafts: Stored[]) {
  if (drafts.length) sessionStorage.setItem(keyOf(root), JSON.stringify(drafts));
  else sessionStorage.removeItem(keyOf(root));
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const made = document.createElement(tag);
  if (text !== undefined) made.textContent = text;
  if (className) made.className = className;
  return made;
}

const range = (d: Pick<Stored, "start" | "end">) => (d.start === d.end ? "line " + d.start : "lines " + d.start + " to " + d.end);

function setup(section: HTMLElement) {
  const { root = "", conductor = "", blob = "" } = section.dataset;
  const revision = Number(section.dataset.revision);
  const lineCount = Number(section.dataset.lines);
  const form = section.querySelector<HTMLFormElement>("form.spec-draft");
  const list = section.querySelector<HTMLOListElement>("ol.spec-draft-list");
  const send = section.querySelector<HTMLFormElement>("form.spec-send");
  const status = section.querySelector<HTMLElement>(".spec-draft-status");
  if (!root || !conductor || !blob || !form || !list || !send) return;
  const lines = section.parentElement?.closest(".spec-conductor");
  const lineText = (n: number) => lines?.querySelector(`tr[id="spec-line-${n}"] td.spec-line`)?.textContent ?? "";
  section.querySelector(".spec-drafts-noscript")?.remove();
  form.hidden = false;

  const render = () => {
    const mine = load(root).filter((d) => d.conductor === conductor);
    const current = mine.filter((d) => d.blob === blob);
    list.replaceChildren(...mine.map((d) => {
      const stale = d.blob !== blob;
      const item = element("li", undefined, "spec-draft-item");
      item.dataset.draft = d.id;
      item.dataset.kind = d.kind;
      if (stale) item.dataset.stale = "";
      const head = element("p");
      head.append(element("strong", kindNames[d.kind]), " on " + range(d) + ", revision " + d.revision);
      item.append(head, Object.assign(element("pre", d.quote, "spec-text spec-quote"), { ariaLabel: "Quote" }));
      if (d.text) item.append(element("p", d.text, "spec-text"));
      if (d.replacement !== undefined) item.append(Object.assign(element("pre", d.replacement, "spec-text spec-replacement"), { ariaLabel: "Replacement" }));
      if (stale) {
        const note = element("p", "Stale pin: drafted on revision " + d.revision + ", an earlier version than the one shown. " +
          "It cannot be sent: discard it and draft again on the latest version.", "workspace-note");
        note.setAttribute("role", "note");
        item.append(note);
      }
      const discard = element("button", "Discard");
      discard.type = "button";
      discard.addEventListener("click", () => {
        save(root, load(root).filter((other) => other.id !== d.id));
        render();
      });
      item.append(discard);
      return item;
    }));
    const field = send.querySelector<HTMLInputElement>('input[name="comments"]');
    if (field) field.value = JSON.stringify(current.map(({ kind, start, end, text, replacement }) =>
      replacement === undefined ? { kind, start, end, text } : { kind, start, end, text, replacement }));
    send.hidden = current.length === 0;
    const button = send.querySelector("button");
    if (button) button.textContent = "Review and send the batch of " + current.length + (current.length === 1 ? " comment…" : " comments…");
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const kind = String(data.get("kind") ?? "");
    const start = Number(data.get("start"));
    const end = data.get("end") ? Number(data.get("end")) : start;
    const text = String(data.get("text") ?? "");
    const replaces = kind === "insert" || kind === "replace";
    const replacement = replaces ? String(data.get("replacement") ?? "") : undefined;
    const refuse = (message: string) => {
      if (status) status.textContent = message;
    };
    if (!kinds.includes(kind)) return refuse("Choose a kind.");
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start || end > lineCount)
      return refuse("Name lines from 1 to " + lineCount + ", the first no later than the last.");
    if (kind !== "delete" && !text.trim()) return refuse("Write the comment.");
    if (bytes(text) > 2048) return refuse("A comment holds at most 2 KiB.");
    if (replaces && (!replacement?.trim() || bytes(replacement) > 4096)) return refuse("Write a replacement of at most 4 KiB.");
    const all = load(root);
    if (all.filter((d) => d.conductor === conductor && d.blob === blob).length >= maxComments)
      return refuse("A batch holds at most " + maxComments + " comments: send these first.");
    const quote = Array.from({ length: end - start + 1 }, (_, i) => lineText(start + i)).join("\n");
    const id = crypto.randomUUID();
    all.push({ id, conductor, revision, blob, kind, start, end, text, quote, ...(replacement === undefined ? {} : { replacement }) });
    save(root, all);
    form.reset();
    refuse("Draft added on " + range({ start, end }) + ". It stays in this tab until you send the batch.");
    render();
  });
  render();
}

// The page that shows a batch sent: its version's drafts are gone from the tab.
for (const sent of document.querySelectorAll<HTMLElement>("[data-drafts-sent]")) {
  const { root = "", conductor, blob } = sent.dataset;
  if (root) save(root, load(root).filter((d) => !(d.conductor === conductor && d.blob === blob)));
}
for (const section of document.querySelectorAll<HTMLElement>("[data-drafts]")) setup(section);

export {};
