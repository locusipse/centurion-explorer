import { specComparison } from "./spec-comparison.js";
import { specReview } from "./spec-review.js";
import { esc, when } from "@locusipse/ui-framework";

export const workspaceStyles = `
.workfiles .preview,.workfiles .choices{min-width:0}
.spec-compare{container-type:inline-size}
.spec-compare .pan-hint{display:none}
@container(max-width:541px){.spec-compare .pan-hint{display:block;margin-bottom:6px}}
.spec-compare .tools{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.spec-compare .tools label{font-size:12px}
.spec-compare .diffbox table:has(th[colspan]){min-width:540px}
.spec-compare .diffbox th{white-space:normal}
.spec-compare p{margin:8px 0}
.spec-compare+div[hidden]{display:none}
.workfiles .choices button.active{background:var(--tint);box-shadow:inset 3px 0 var(--accent)}
.workfiles .sections{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
.workfiles .sections a{margin-left:auto}
.workfiles .columns{display:grid;grid-template-columns:minmax(185px,30%) minmax(0,1fr);gap:14px}
.workfiles .choices{max-height:60vh;overflow:auto}
.workfiles .choices button{display:block;text-align:left;padding:10px;width:100%;height:auto;white-space:normal}
.workfiles .choices input{width:100%;border:1px solid var(--line);border-radius:7px;padding:8px;margin-bottom:8px}
.workfiles .reader{height:54vh;border:1px solid var(--line);border-radius:9px}
.workfiles .preview:has(.spec-review) .reader{height:auto;max-height:max(240px,54vh)}
.workfiles .preview:has(.spec-review) .document{flex:1 1 auto}
.spec-review fieldset label{display:block;margin:6px 0}
.spec-review h3{margin-top:14px}
.workfiles .spec-review{margin:12px 0;overflow-wrap:anywhere}
.spec-review article,.spec-review fieldset{min-width:0;margin:10px 0;padding:12px;border:1px solid var(--line);border-radius:8px}
.spec-review blockquote,.spec-review .verbatim{white-space:pre-wrap;margin:8px 0}
.spec-review blockquote{border-left:3px solid var(--accent);padding:6px 10px;background:var(--muted);font:12px/1.6 monospace}
.spec-review input,.spec-review select{padding:6px;border:1px solid var(--line);border-radius:5px}
.spec-review input{width:80px}
.spec-review .actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:10px}
.workfiles .paths{max-height:160px;overflow:auto;margin-bottom:10px}
.workfiles .paths div{padding:4px 0;font:12px monospace}
.workfiles .insert{color:#166443;background:#e7f6ed}
.workfiles .remove{color:#942f29;background:#ffefee}
@container (max-width:750px){.workfiles .columns{grid-template-columns:minmax(0,1fr)}.workfiles .choices{max-height:180px}}
@media(max-width:720px){.workfiles .columns{grid-template-columns:minmax(0,1fr)}.workfiles .choices{max-height:180px}}
`;

export async function workspaceView(
  panel,
  api,
  run,
  reader,
  full,
  signal,
  { drafts, selection, remember },
) {
  const read = async (path) => {
    const params = new URLSearchParams({ run });
    if (path !== undefined) params.set("path", path);
    const response = await fetch(api + "prototype/workspace?" + params, {
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (!response.ok) throw Error("Workspace unavailable");
    return response.json();
  };
  function save(value, push = false) {
    selection = value;
    remember(value, push);
  }
  let ticket = 0;
  const note = (el, text) => {
    const p = document.createElement("p");
    p.textContent = text;
    el.replaceChildren(p);
  };
  const show = (el, name, value, type) => {
    const doc = document.createElement("div");
    el.append(doc);
    reader(
      doc,
      name,
      value,
      type,
      type,
      type === "Text" ? [{ name: "Text", type, value }] : undefined,
    );
    return doc;
  };
  async function refresh(section) {
    const request = ++ticket;
    note(panel, "Loading workspace…");
    try {
      const result = await read();
      if (!panel.isConnected || request !== ticket) return;
      if (result.run !== run) throw Error("Wrong workspace");
      render(result, section);
    } catch {
      if (!panel.isConnected || request !== ticket) return;
      panel.innerHTML =
        "<div class=sections><button class=border>Retry</button>" +
        full +
        "</div><p>Unable to load this workspace.</p>";
      panel.querySelector("button").onclick = () => refresh(section);
    }
  }
  function render({ files, snapshots, spec, root, offers = [] }, selected) {
    const tree = files?.tree;
    const live = tree?.files ?? [];
    const changes = [...(snapshots?.value ?? [])].reverse();
    const versions = (spec?.history?.conductors ?? [])
      .flatMap((c) =>
        c.versions.map((v) => ({
          ...v,
          writer: c.conductor_run_id,
          latest: c.versions.at(-1).revision,
          batches: (c.batches ?? [])
            .filter((b) => b.blob === v.blob && b.spec_path === v.path)
            .sort((a, b) => b.sent_at_ms - a.sent_at_ms),
        })),
      )
      .sort(
        (a, b) =>
          b.recorded_at_ms - a.recorded_at_ms || b.revision - a.revision,
      );
    const sections = { Files: live, Changes: changes, Specs: versions };
    const initial =
      selected ||
      selection?.section ||
      Object.keys(sections).find((k) => sections[k].length) ||
      "Files";
    const storeNote = (source, kind) =>
      source?.state === "unconfigured"
        ? "The Centurion store is not configured."
        : source?.state === "error"
          ? "Could not read " + kind + " from the store."
          : "No " + kind + " recorded for this workspace.";
    const empty = {
      Files: !files
        ? "The daemon does not offer live files."
        : files.state === "refused"
          ? "Live file listing unavailable."
          : tree?.state === "no_worktree"
            ? "This run has no worktree yet."
            : "No files in this worktree.",
      Changes: storeNote(snapshots, "snapshots"),
      Specs: storeNote(spec, "spec versions"),
    };
    panel.innerHTML = `<div class=sections>${Object.entries(sections)
      .map(
        ([k, v]) =>
          `<button class=border data-section="${k}">${k} · ${v.length}</button>`,
      )
      .join(
        "",
      )}<button class=border data-refresh>Refresh</button>${full}</div><p>Root run · ${esc(root)}</p><div class=results></div>`;
    const results = panel.querySelector(".results");
    const tabs = panel.querySelectorAll("[data-section]");
    function select(key, target, push = false) {
      if (!target) save({ section: key });

      ++ticket;
      for (const b of tabs) {
        const active = b.dataset.section === key;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", String(active));
      }
      panel.querySelector("[data-refresh]").onclick = () => refresh(key);
      const rows = sections[key];
      if (!rows.length) return note(results, empty[key]);
      results.innerHTML = `<div class=columns><div class=choices><input type=search aria-label="Filter workspace entries" placeholder="Filter ${key.toLowerCase()}"><div></div></div><div class=preview></div></div>`;
      const list = results.querySelector(".choices div"),
        filter = results.querySelector("input"),
        preview = results.querySelector(".preview");
      const label = (x) =>
        key === "Files"
          ? [x.path, x.kind + " · " + x.size + " bytes"]
          : key === "Changes"
            ? [x.label || x.key, x.run.slice(-8) + " · " + when(x.at) + " UTC"]
            : [
                x.path,
                "Revision " +
                  x.revision +
                  " · " +
                  x.writer.slice(-8) +
                  (x.batches.length
                    ? " · " +
                      x.batches.reduce((n, b) => n + b.comments.length, 0) +
                      " comments"
                    : ""),
              ];
      let selectedItem;
      function draw(link) {
        list.replaceChildren();
        const term = filter.value.trim().toLowerCase();
        for (const item of rows) {
          const [name, meta] = label(item);
          if (![name, meta].join(" ").toLowerCase().includes(term)) continue;
          const button = document.createElement("button");
          button.innerHTML = esc(name) + "<small>" + esc(meta) + "</small>";
          button.classList.toggle("active", selectedItem === item);
          const choose = (follow = false, comparison) => {
            if (key === "Specs")
              save(
                {
                  section: key,
                  conductor: item.writer,
                  revision: String(item.revision),
                  ...comparison,
                },
                follow,
              );
            selectedItem = item;
            list.querySelector(".active")?.classList.remove("active");
            button.classList.add("active");
            display(item, ++ticket);
          };
          button.onclick = () => choose();
          list.append(button);
          if (
            link &&
            item.writer === link.conductor &&
            String(item.revision) === link.revision
          ) {
            choose(
              push,
              link.base === undefined
                ? {}
                : { base: link.base, mode: link.mode },
            );
          }
        }
        const active = list.querySelector(".active");
        if (active) {
          if (link) {
            const choices = list.parentElement;
            const overflow =
              active.getBoundingClientRect().bottom -
              choices.getBoundingClientRect().bottom;
            if (overflow > 0) choices.scrollTop += overflow;
          }
          return;
        }
        ++ticket;
        selectedItem = undefined;
        preview.replaceChildren();
        if (link)
          return note(
            preview,
            "Linked revision unavailable for this run. Select a revision to continue.",
          );
        if (key === "Specs") save({ section: key });
        if (!list.childElementCount) return note(list, "No matches");
        if (key === "Files")
          note(preview, "Select a file to preview its contents.");
        else list.querySelector("button").click();
      }
      async function display(x, id) {
        preview.replaceChildren();
        if (key === "Specs") {
          const doc = show(preview, x.path, x.text, "Markdown");
          specComparison(doc, x, versions, selection, save, (revision, mode) =>
            select(
              "Specs",
              {
                section: "Specs",
                conductor: x.writer,
                revision,
                base: String(x.revision),
                mode,
              },
              true,
            ),
          );
          return specReview(preview, x, {
            offers,
            api,
            run,
            root,
            signal,
            drafts,
            jump(revision) {
              select(
                "Specs",
                { conductor: x.writer, revision: String(revision) },
                true,
              );
              results
                .querySelector(".preview")
                ?.scrollIntoView({ block: "start" });
            },
            source:
              x.batch_id &&
              versions.find(
                (other) =>
                  other.writer === x.writer &&
                  other.revision < x.revision &&
                  other.batches.some((b) => b.batch_id === x.batch_id),
              )?.revision,
          });
        }
        if (key === "Changes") {
          const s = x.snapshot;
          preview.innerHTML = `<p>${esc(s.base_commit.slice(0, 10))} → ${esc(s.head.slice(0, 10))} · ${s.files.length} files${s.truncated ? " · Truncated" : ""}</p><div class=paths>${s.files.map((f) => `<div>${esc(f.status)} · ${esc(f.path)}${f.path_truncated ? "…" : ""} +${f.added} −${f.removed}</div>`).join("")}</div>`;
          const diff = s.diff || "No diff recorded.";
          const doc = show(preview, "Recorded diff", diff, "Text");
          const pre = doc.querySelector("pre");
          pre.replaceChildren();
          for (const line of diff.split("\n")) {
            const span = document.createElement("span");
            span.className = line.startsWith("+")
              ? "insert"
              : line.startsWith("-")
                ? "remove"
                : "";
            span.textContent = line + "\n";
            pre.append(span);
          }
          return;
        }
        if (x.path_truncated || x.kind !== "file")
          return note(
            preview,
            "Only files with complete paths can be previewed.",
          );
        note(preview, "Reading file…");
        try {
          const result = await read(x.path);
          if (id !== ticket || !preview.isConnected) return;
          const file = result.file;
          if (
            result.state !== "ok" ||
            file.path !== x.path ||
            file.state !== "live"
          )
            throw Error("Unavailable");
          if (file.encoding === "binary")
            return note(preview, "Binary file · " + file.bytes + " bytes");
          const type = /\.md(x|own)?$/i.test(x.path)
            ? "Markdown"
            : /\.lua$/i.test(x.path)
              ? "Lua"
              : /\.json$/i.test(x.path)
                ? "JSON"
                : "Text";
          preview.replaceChildren();
          show(preview, x.path, file.text, type);
        } catch {
          if (id === ticket)
            note(preview, "File unavailable. Refresh to check for changes.");
        }
      }
      filter.oninput = () => draw();
      draw(target);
      if (key === "Files") {
        if (tree.truncated)
          results.insertAdjacentHTML(
            "afterbegin",
            "<p>File list truncated by the daemon.</p>",
          );
      }
    }
    for (const b of tabs) b.onclick = () => select(b.dataset.section);
    select(
      initial,
      initial === "Specs" && selection?.revision !== undefined
        ? selection
        : undefined,
    );
  }
  await refresh();
}
