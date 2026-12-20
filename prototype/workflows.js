import { esc, space } from "@locusipse/ui-framework";

export function workflows(
  panel,
  api,
  state,
  destination,
  signal,
  save,
  scroll,
  reader,
  open,
) {
  if (state.name)
    return definition(
      panel,
      api,
      state,
      destination,
      signal,
      reader,
      open,
      scroll,
    );
  panel.innerHTML = `<div class="controls"><input type="search" aria-label="Find workflow" placeholder="Find workflow" value="${esc(state.query || "")}">
    <button class="border">Refresh</button>${space}${destination("bundles", "Full catalog")}</div>
    <div class="results"></div>`;
  const search = panel.querySelector("input"),
    results = panel.querySelector(".results"),
    refresh = panel.querySelector("button");
  let items;
  search.oninput = () => {
    state.query = search.value;
    save();
    if (items) draw();
  };
  function draw() {
    const term = search.value.trim().toLowerCase();
    const groups = new Map();
    for (const item of items) {
      if (!item.name.toLowerCase().includes(term)) continue;
      if (!groups.has(item.name)) groups.set(item.name, []);
      groups.get(item.name).push(item);
    }
    results.innerHTML =
      Array.from(groups.keys())
        .sort()
        .map((name) => {
          const versions = groups
            .get(name)
            .sort((a, b) => b.version - a.version);
          return `<section><h2>${esc(name)}</h2>${versions
            .map((item, i) => {
              const base =
                "bundles/" + encodeURIComponent(name) + "/" + item.version;
              const previous = versions[i + 1];
              return `<div class="tile"><header><strong>v${item.version}</strong><small>${item.published ? "Published" : "Installed"}</small>${space}
        <button class="border" data-version="${item.version}" data-name="${esc(name)}">Source &amp; contract</button>
        ${item.history ? destination(base + "/runs", "Runs") : ""}
        ${previous ? `<button class="border" data-name="${esc(name)}" data-version="${item.version}" data-left="${previous.version}">Compare with v${previous.version}</button>` : ""}</header></div>`;
            })
            .join("")}</section>`;
        })
        .join("") ||
      (items.length
        ? "<p>No matching workflows.</p>"
        : "<p>No installed workflows.</p>");
  }
  results.onclick = (e) => {
    const button = e.target.closest("button[data-name]");
    if (button) open({ ...button.dataset });
  };
  async function load() {
    refresh.disabled = true;
    items = null;
    results.innerHTML = "<p role=status>Loading workflows…</p>";
    try {
      const response = await fetch(api + "prototype/workflows", {
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) throw Error("Unavailable");
      const { versions } = await response.json();
      if (!panel.isConnected) return;
      if (versions === null) {
        results.innerHTML =
          "<p>This daemon does not support workflow discovery.</p>";
        return;
      }
      items = versions;
      draw();
      panel.parentElement.scrollTop = scroll || 0;
      scroll = 0;
    } catch {
      results.innerHTML =
        "<p role=status>Workflow catalog unavailable. Refresh to retry.</p>";
    } finally {
      refresh.disabled = false;
    }
  }
  refresh.onclick = load;
  return load();
}

export function workflowHash(state) {
  const p = new URLSearchParams({ view: "Workflows" });
  if (state.query) p.set("q", state.query);
  if (state.name) {
    for (const key of ["name", "version", "file", "left", "mode"])
      if (state[key]) p.set(key, state[key]);
  }
  return "#" + p;
}

function comparisonTable({ rows, mode, left, right, file }) {
  if (!rows)
    return "<p>This file exceeds the comparison limit. Open either version to read its source.</p>";
  if (!rows.length) return "<p>Empty file.</p>";
  const split = mode === "split";
  const number = (line) => `<td class="lineno">${line?.number ?? ""}</td>`;
  const cell = (line) =>
    !line
      ? "<td></td>"
      : `<td class="${line.sign === "+" ? "added" : line.sign ? "removed" : ""}"><code>${line.sign || " "} ${esc(line.text.replace(/\n$/, ""))}</code>${file.id === "contract" || line.text.endsWith("\n") ? "" : "<small>No final newline</small>"}</td>`;
  return `<div class="diffbox" tabindex="0"><table aria-label="${esc(file.label)} comparison"><colgroup><col class="num">${split ? "<col>" : ""}<col class="num"><col></colgroup>
 <thead><tr>${split ? `<th colspan="2">Base · v${left}</th><th colspan="2">Compare · v${right}</th>` : `<th>v${left}</th><th>v${right}</th><th>Unified changes</th>`}</tr></thead>
 <tbody>${rows.map((r) => `<tr>${number(r.left)}${split ? cell(r.left) : ""}${number(r.right)}${cell(split ? r.right : (r.right ?? r.left))}</tr>`).join("")}</tbody></table></div>`;
}
async function definition(
  panel,
  api,
  state,
  destination,
  signal,
  reader,
  open,
  scroll,
) {
  const { name, version, left, file = "entry", mode } = state;
  const current = file || "entry";
  const options = { name, version, left, file: current, mode };
  const params = new URLSearchParams({ name, version, file: current });
  if (left) {
    params.set("left", left);
    params.set("right", version);
    params.set("view", mode || "split");
  }
  panel.innerHTML = `<div class="controls"><button class="border" data-catalog>← Workflows</button><h2>${esc(name)}</h2></div><div class="definition" role="region" aria-label="Workflow contents"><p role=status>Loading workflow…</p></div>`;
  panel.querySelector("[data-catalog]").onclick = () => open({});
  const body = panel.querySelector(".definition");
  const get = async (path) => {
    const response = await fetch(api + "prototype/" + path, {
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (!response.ok) throw Error("Unavailable");
    return response.json();
  };
  try {
    const [{ versions }, data] = await Promise.all([
      get("workflows"),
      get("workflow?" + params),
    ]);
    if (!panel.isConnected) return;
    const installed = (versions || [])
      .filter((v) => v.name === name)
      .sort((a, b) => b.version - a.version);
    const index = installed.findIndex((v) => v.version === Number(version));
    if (index < 0 || !data || (left && Number(left) === Number(version)))
      throw Error("Unavailable");
    const other = installed[index + 1] || installed[index - 1];
    const select = (label, id, idValue) =>
      `<label>${label} <select data-field="${id}">${installed.map((v) => `<option value="${v.version}" ${left && v.version === Number(id === "left" ? version : left) ? "disabled" : ""} ${v.version === Number(idValue) ? "selected" : ""}>v${v.version}</option>`).join("")}</select></label>`;
    const key = (f) => (f.module ? "module:" + f.module : f.id);
    const files = data.files
      .map(
        (f) =>
          `<button class="border" data-file="${esc(key(f))}" aria-pressed="${key(f) === current}">${esc(f.label)}${f.status ? ` <small>${esc(f.status)}</small>` : ""}</button>`,
      )
      .join("");
    const sourceButton = (v) =>
      `<button class="border" data-source="${v}">Open v${v}</button>`;
    const modes = left
      ? `<div class="controls">${["split", "unified"].map((m) => `<button class="border" data-mode="${m}" aria-pressed="${m === data.mode}">${m === "split" ? "Side by side" : "Unified"}</button>`).join("")}${space}${data.file.status !== "Added" ? sourceButton(data.left) : ""}${data.file.status !== "Removed" ? sourceButton(data.right) : ""}</div>`
      : "";
    body.innerHTML = `<div class="controls">${left ? select("Base version", "left", left) : ""}${select(left ? "Compare version" : "Version", "version", version)}
 ${left ? '<button class="border" data-swap>Swap</button>' : `<small>${installed[index].published ? "Published" : "Installed"}</small>${other && data.available ? '<button class="border" data-compare>Compare versions</button>' : ""}`}
 ${space}${installed[index].history ? destination("bundles/" + encodeURIComponent(name) + "/" + version + "/runs", "Runs for v" + version) : ""}</div>
 <div class="controls files" role="group" aria-label="Workflow files">${files}</div>${modes}
 <div class="preview"></div>`;
    const preview = body.querySelector(".preview");
    if (left) preview.innerHTML = comparisonTable(data);
    else if (data.source === undefined)
      preview.textContent =
        "This daemon provides the contract and metadata only.";
    else {
      const doc = document.createElement("div");
      preview.append(doc);
      const { language, label } = data.selected;
      reader(doc, label, data.source, language, language);
      if (data.digest) {
        const digest = document.createElement("small");
        digest.textContent = "SHA-256 " + data.digest;
        preview.append(digest);
      }
    }
    body.onchange = (e) => {
      const field = e.target.dataset.field;
      if (field)
        open({
          ...options,
          [field]: e.target.value,
          file: current.startsWith("module:") ? "entry" : current,
        });
    };
    body.onclick = (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const d = b.dataset;
      if (d.file) open({ ...options, file: d.file });
      if (d.mode) open({ ...options, mode: d.mode });
      if (d.source) open({ name, version: d.source, file: current });
      if (b.hasAttribute("data-swap"))
        open({ ...options, version: left, left: version });
      if (b.hasAttribute("data-compare"))
        open({
          ...options,
          left: other.version,
          file: current === "metadata" ? "entry" : current,
        });
    };
    panel.parentElement.scrollTop = scroll || 0;
  } catch {
    body.innerHTML =
      '<p role=status>Workflow version or file unavailable.</p><button class="border">Retry</button>';
    body.querySelector("button").onclick = () =>
      definition(panel, api, state, destination, signal, reader, open, scroll);
  }
}
