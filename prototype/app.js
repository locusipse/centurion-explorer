import { backend } from "./backend.js";
import { createModel } from "./model.js";
import {
  createWorkspace,
  mount,
  icon,
  esc,
  btn,
  tool,
  sec,
  stamp,
  when,
  cap,
  stateIcon,
  pill,
  kind,
  w,
  h,
  space,
  label,
  mono,
  divider,
  field,
  active,
  row,
} from "@locusipse/ui-framework";
const kindIcon = (n) =>
  ({
    workflow:
      n.status === "Started"
        ? "Play"
        : n.status === "Failed"
          ? "CircleX"
          : "CircleCheck",
    activity: "SquareTerminal",
    children: "GitFork",
    service: "Layers",
    "command-line": "SquareTerminal",
  })[n.kind] || "Box";
export function mountApp(
  host,
  { baseURL = "/", standalone = false, links = [], route = "" } = {},
) {
  host.tabIndex = 0;
  const api = new URL(baseURL, location.href).href.replace(/\/?$/, "/");
  const load = backend(api);
  const { sets, base, project, ingest } = createModel();
  const workspace = createWorkspace(host, { standalone, route, accent: "" });
  const { root, $, signal, docs, reader, history } = workspace;
  let timer;
  const modal = $("modal"),
    app = $("app");
  const title = () => "Centurion Explorer";
  let s,
    g,
    n,
    graph,
    canvas,
    dispose,
    move,
    patch,
    observer,
    viewPos,
    clock,
    playing = -1,
    filter = "All",
    compact = host.clientWidth < 920,
    navHide = host.clientWidth < 920,
    insHide = host.clientWidth < 720;
  let trail = [],
    cursor = -1,
    replayCam;
  const keys = ["sel", "focus", "feature"];
  const hash = (state) => {
    const d = sets[state.i];
    const params = new URLSearchParams({
      ref: d.ref,
      view: state.view,
      tab: state.tab,
    });
    for (const k of keys) params.set(k, d.nodes[state[k]].id);
    return "#" + params;
  };
  function decode() {
    const p = new URLSearchParams(workspace.getHash().slice(1));
    const i = Math.max(
      0,
      sets.findIndex((v) => v.ref === p.get("ref")),
    );
    const a = base(i),
      d = sets[i];
    if (d.ref !== p.get("ref")) return a;
    for (const k of keys)
      if (d.byId.has(p.get(k))) a[k] = d.byId.get(p.get(k)).idx;
    if (["Graph", "Timeline", "Lua"].includes(p.get("view")))
      a.view = p.get("view");
    if (
      ["Details", "Input", "Events", "Contract", "JSON", "Notes"].includes(
        p.get("tab"),
      )
    )
      a.tab = p.get("tab");
    return a;
  }
  function storeCamera() {
    if (!s) return;
    const x = { state: s, cam: viewPos, scroll: $("content").scrollTop };
    trail[cursor] = x;
    history.replaceState({ cursor, ...x }, "", hash(s));
  }
  function go(next, reset = false, restore = null, resume = null) {
    halt();
    if (!restore) storeCamera();
    const old = s,
      changed = !old || old.i !== next.i;
    const redraw =
      reset ||
      changed ||
      old.view !== next.view ||
      old.focus !== next.focus ||
      old.feature !== next.feature ||
      !!restore;
    s = next;
    g = sets[s.i];
    n = g.nodes[s.sel];
    if (changed) {
      filter = "All";
      navHide = host.clientWidth < 920;
      insHide = host.clientWidth < 720;
    }
    if (!tabs().includes(s.tab)) s.tab = "Details";
    if (!restore) {
      trail.splice(++cursor);
      trail.push({ state: s });
      const h = { cursor, state: s };
      if (!old) history.replaceState(h, "", hash(s));
      else history.pushState(h, "", hash(s));
    }
    app.className = "explorer";
    if (standalone) document.title = g.name + " · " + title(g);
    panels();
    sidebar();
    header();
    top();
    inspector();
    if (redraw) {
      draw(restore?.cam || resume?.cam);
      $("content").scrollTop = restore?.scroll || resume?.scroll || 0;
    } else {
      highlight();
      if (s.view === "Timeline") timeline();
    }
    if (!redraw && canvas && old.sel !== s.sel) reveal();
  }
  workspace.listen((e) => {
    const state = e.state;
    if (!s) return;
    if (state?.state) {
      cursor = state.cursor;
      trail[cursor] = state;
      go(decode(), true, state);
    } else {
      const a = decode();
      cursor++;
      trail[cursor] = { state: a };
      go(a, true, trail[cursor]);
      storeCamera();
    }
  });
  function panels() {
    app.classList.toggle("hide-nav", navHide);
    app.classList.toggle("hide-ins", insHide);
    $("inspect").hidden = insHide;
    $("nav").hidden = navHide;
  }
  function highlight() {
    $("selected").textContent =
      '.card[data-id="' +
      s.sel +
      '"]{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent),0 0 0 5px var(--tint),0 4px 12px #20355214;background:var(--pale)}';
  }
  function header() {
    const brand = "Centurion";
    $("brand").innerHTML =
      `<button class="brand" data-act="switch" aria-label="Switch product"><span class=logo>${icon("Workflow", 23)}</span><div>${brand}<small>${"Explorer"}</small></div>${space}${icon("ChevronsUpDown")}</button>`;
    $("bar").innerHTML =
      tool("left", "PanelLeft", "Toggle navigation") +
      tool("back", "ChevronLeft", "Back") +
      tool("next", "ChevronRight", "Forward") +
      divider() +
      `<div class="crumb">${btn("switch", title(g))}${icon("ChevronRight", 13)}${btn("datasets", "Runs")}${icon("ChevronRight", 13)}<b>${esc(g.source.slice(-8))}</b></div>` +
      space +
      `<a class="compare" target="_blank" rel="noopener" href="${esc(api) + "runs/" + encodeURIComponent(g.source) + "/flow"}">Current UI ${icon("ExternalLink", 14)}</a><button class="search" data-act="search" aria-label="Search workspace">${icon("Search")}<span>Search</span><kbd>⌘ K</kbd></button>` +
      tool("right", "PanelRight", "Toggle inspector", insHide ? "" : "active");
    for (const [a, v] of [
      ["back", cursor <= 0],
      ["next", cursor >= trail.length - 1],
    ])
      $("bar").querySelector('[data-act="' + a + '"]').disabled = v;
    $("foot").innerHTML =
      btn("about", connection, "Activity", "connection") +
      space +
      tool("shortcuts", "Command", "Keyboard shortcuts");
  }
  function sidebar() {
    const old = $("navcontent").scrollTop;
    const runs = sets
      .filter((d) => filter === "All" || d.status === filter)
      .sort((a, b) => b.start - a.start);
    $("navcontent").innerHTML =
      `<div class=sidehead><b>Run history</b>${space}${tool("filter", "Filter", "Filter runs", filter === "All" ? "" : "active")}</div>` +
      (filter === "All" ? "" : btn("clearfilter", filter, "X", "tag")) +
      runs
        .map((d) =>
          row(
            "data:" + d.idx,
            stateIcon(d.status),
            d.name,
            when(d.start) + " UTC · " + sec(d.elapsed),
            "run " + d.status + active(s.i === d.idx),
          ),
        )
        .join("") +
      `<div class=sidehead><b>Run stages</b>${space}<span class=count>${g.nodes.length}</span></div>` +
      g.nodes
        .map((v) =>
          row(
            "pick:" + v.idx,
            kindIcon(v),
            v.name,
            "",
            "stage " + v.status + active(v === n),
            v.status === "Failed" ? "<i class=red></i>" : "",
          ),
        )
        .join("");
    $("navcontent").scrollTop = old;
    const item = $("navcontent").querySelector(".active:not(.tool):not(.run)");
    if (
      item &&
      item.getBoundingClientRect().bottom >
        $("navcontent").getBoundingClientRect().bottom
    )
      item.scrollIntoView({ block: "nearest" });
  }
  function top() {
    const items = [
      ["Graph", "Workflow"],
      ["Timeline", "List"],
      ["Lua", "Code2"],
    ];
    const heading = g.name;
    const sub =
      when(g.start) +
      " UTC  ·  " +
      sec(g.elapsed) +
      "  ·  " +
      g.events.length +
      " events";
    $("head").innerHTML =
      `<div class="heading"><h1 title="${esc(heading)}">${esc(heading)}</h1>${pill(g.status)}${space}${s.view === "Graph" ? btn("replay", "Replay", "Play", "border") : ""}</div><div class=subtitle>${esc(sub)}</div><nav class=views>${items.map(([v, i]) => btn("view:" + v, v, i, active(v === s.view))).join("")}</nav>`;
  }
  function pick(idx, focus = false) {
    const a = { ...s, sel: idx, tab: "Details" };
    if (s.view === "Lua") a.view = "Graph";
    if (compact) navHide = true;
    insHide = false;
    go(a);
  }
  function draw(cam) {
    observer?.disconnect();
    dispose?.();
    dispose = canvas = graph = viewPos = null;
    $("content").className = "";
    $("content").replaceChildren();
    highlight();
    if (s.view === "Timeline") return timeline();
    if (s.view === "Lua")
      return reader(
        $("content"),
        g.name + ".lua",
        g.lua || "-- No bundled source available for this run.",
        "Lua",
      );
    graph = project(g, s);
    $("content").innerHTML =
      `<div id="surface" class="surface"></div><div class="graphhud">${tool("minus", "Minus", "Zoom out")}<button id="pct" data-act="one" title="Actual size"></button>${tool("plus", "Plus", "Zoom in")}${divider()}${tool("fit", "Scan", "Fit graph")}${tool("center", "Focus", "Center selection")}</div><div class=legend>${graph.nodes.length} ${"stages"}</div>`;
    canvas = $("surface");
    graph.cull = true;
    graph.initial = cam || fit();
    dispose = mount(
      canvas,
      graph,
      (p) => {
        pos(p, false);
        storeCamera();
      },
      (idx) => pick(idx),
      (fn, update) => {
        move = fn;
        patch = update;
      },
      kindIcon,
    );
    pos(graph.initial);
    let cw = canvas.clientWidth,
      ch = canvas.clientHeight;
    observer = new ResizeObserver(() => {
      if (!canvas) return;
      const a = canvas.clientWidth,
        b = canvas.clientHeight;
      if (!a || !b) return;
      if (cw !== a || ch !== b) {
        pos({
          ...viewPos,
          x: viewPos.x + (a - cw) / 2,
          y: viewPos.y + (b - ch) / 2,
        });
        cw = a;
        ch = b;
      }
    });
    observer.observe(canvas);
  }
  function fit() {
    const ns = graph.nodes,
      l = Math.min(...ns.map((v) => v.x)),
      t = Math.min(...ns.map((v) => v.y)),
      r = Math.max(...ns.map((v) => v.x)) + w,
      b = Math.max(...ns.map((v) => v.y)) + h;
    const zoom = Math.max(
      0.05,
      Math.min(
        1.08,
        (canvas.clientWidth - 54) / (r - l),
        (canvas.clientHeight - 110) / (b - t),
      ),
    );
    return {
      zoom,
      x: (canvas.clientWidth - (l + r) * zoom) / 2,
      y: (canvas.clientHeight - (t + b) * zoom) / 2 - 14,
    };
  }
  function pos(p, apply = true) {
    viewPos = p;
    if (apply) move(p);
    $("pct").textContent = Math.round(p.zoom * 100) + "%";
  }
  function zoom(k) {
    const z = Math.min(3, Math.max(0.04, k)),
      x = canvas.clientWidth / 2,
      y = canvas.clientHeight / 2;
    pos({
      zoom: z,
      x: x + ((viewPos.x - x) * z) / viewPos.zoom,
      y: y + ((viewPos.y - y) * z) / viewPos.zoom,
    });
  }
  function reveal(force = false) {
    const v = graph?.nodes.find((v) => v.idx === n.idx);
    if (!v) return;
    const { zoom: z, x, y } = viewPos;
    if (
      force ||
      z < 0.5 ||
      v.x * z + x < 0 ||
      (v.x + w) * z + x > canvas.clientWidth ||
      v.y * z + y < 0 ||
      (v.y + h) * z + y > canvas.clientHeight - 52
    ) {
      const k = force || z < 0.5 ? 1 : z;
      pos({
        zoom: k,
        x: canvas.clientWidth / 2 - (v.x + w / 2) * k,
        y: canvas.clientHeight / 2 - (v.y + h / 2) * k - 12,
      });
    }
  }
  function timeline() {
    $("content").innerHTML =
      "<div class=timeline>" +
      g.events
        .map(
          (e) =>
            `<button data-act="event:${e.seq}" class="event ${active(e.stage === s.sel)}"><code>#${String(e.seq).padStart(2, "0")}</code>${icon(e.kind.includes("failed") ? "CircleX" : "CircleDot")}<span><strong>${esc(e.kind)}</strong><small>${esc(e.key || "Workflow")}</small></span>${space}<code>${stamp(e.at)}</code></button>`,
        )
        .join("") +
      "</div>";
  }
  function tabs() {
    return ["Details", ...(n.input ? ["Input"] : []), "Events"];
  }
  function docFor() {
    return [n.label + " / prompt", n.input.prompt, "Markdown"];
  }
  function inspector() {
    const b = workspace.inspect(n, tabs, s, kindIcon);
    if (["JSON", "Notes", "Input"].includes(s.tab))
      return reader(b, ...docFor());
    if (s.tab === "Events") {
      b.innerHTML =
        label("Stage events") +
        stageEvents() +
        btn("view:Timeline", "Full timeline", "List", "border wide");
      return;
    }
    b.innerHTML =
      (n.error
        ? `<div class=error><b>${icon("CircleAlert")}Stage failed</b><p>${esc(n.error.limit === 1 ? "The activity used its only allowed attempt." : cap(n.error.message))}</p>${mono(n.error.code)}</div>`
        : "") +
      (n.id === "workflow.failed" &&
      g.nodes.some((v) => v.kind === "activity" && v.status === "Failed")
        ? btn("failed", "Inspect failed activity", "CircleAlert", "border wide")
        : "") +
      field("Status", pill(n.status)) +
      (n.time ? field("Duration", sec(n.time)) : "") +
      field("Started", mono(stamp(g.events[n.first - 1].at) + " UTC")) +
      field(
        "Event range",
        btn(
          "event:" + n.first,
          n.first === n.last ? "#" + n.first : "#" + n.first + " – #" + n.last,
          "",
          "textlink",
        ),
      ) +
      (n.input
        ? (n.input.model
            ? field("Model", esc(n.input.vendor + " / " + n.input.model))
            : "") +
          (n.input.effort ? field("Effort", esc(n.input.effort)) : "") +
          `<div class=chunk>${label("Input")}${space}${tool("read", "Expand", "Open full prompt")}</div><button data-act="tab:Input" class=snippet>${esc(n.input.prompt.slice(0, 235))}${n.input.prompt.length > 235 ? "…" : ""}</button>` +
          btn("tab:Input", "Read input", "FileText", "border wide")
        : "") +
      (n.group
        ? field("Parallel runs", esc(n.group.count)) +
          (n.group.completed != null
            ? field(
                "Succeeded / failed",
                esc(n.group.completed) + " / " + esc(n.group.failed),
              )
            : "")
        : "") +
      (n.children
        ? label("Parallel runs · " + n.children.length) +
          n.children
            .map((child, i) =>
              row(
                "child:" + i,
                stateIcon(cap(child.status)),
                child.name,
                sec(child.time) + " · " + child.status,
                "rel Completed",
                icon("ChevronRight", 14),
              ),
            )
            .join("")
        : "") +
      label("Stage events") +
      stageEvents() +
      btn("lua", "Workflow source", "Code2", "border wide");
  }
  function stageEvents() {
    return g.events
      .filter((e) => e.seq >= n.first && e.seq <= n.last)
      .map((e) =>
        row(
          "event:" + e.seq,
          e.kind.includes("failed") ? "CircleX" : "CircleDot",
          e.kind,
          "#" + e.seq + " · " + stamp(e.at) + " UTC",
          "rel " + (e.kind.includes("failed") ? "Failed" : ""),
        ),
      )
      .join("");
  }
  function dialog(t, html, cls = "") {
    unexpand();
    modal.className = cls;
    modal.innerHTML =
      "<div class=modhead><b>" +
      esc(t) +
      "</b>" +
      space +
      tool("close", "X", "Close dialog") +
      "</div>" +
      html;
    if (!modal.open) modal.showModal();
  }
  function bigread(name, value, type, initial) {
    dialog(name, "<div id=bigread></div>", "big");
    reader($("bigread"), name, value, type, initial);
  }
  function search() {
    workspace.search(dialog, g, sets, kindIcon, (d) => ({
      image: "History",
      meta: "Explorer · " + d.status + " · " + d.source.slice(-6),
    }));
  }
  function toast(t) {
    $("toast").textContent = t;
    $("toast").className = "up";
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => ($("toast").className = ""), 2000);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast("Copied");
    } catch {
      dialog("Select and copy", "<textarea readonly id=fallback></textarea>");
      $("fallback").value = text;
      $("fallback").select();
    }
  }
  function halt() {
    if (!clock) return;
    clearInterval(clock);
    clock = null;
    playing = -1;
    if (canvas) {
      for (const v of graph.nodes) patch(v);
      highlight();
      top();
      if (replayCam) pos(replayCam);
    }
  }
  function replay() {
    if (clock) {
      halt();
      return;
    }
    playing = 0;
    replayCam = viewPos;
    const tick = () => {
      if (playing >= graph.nodes.length) {
        halt();
        toast("Replay finished");
        return;
      }
      const v = graph.nodes[playing];
      for (const item of graph.nodes)
        patch(item.idx <= playing ? item : { ...item, status: "Pending" });
      $("selected").textContent =
        '.card[data-id="' +
        v.idx +
        '"]{outline:2px solid var(--accent);box-shadow:0 0 0 6px var(--tint)}';
      $("head").querySelector("[data-act=replay]").innerHTML =
        icon("Pause") + " Stop " + (playing + 1) + "/" + graph.nodes.length;
      if (replayCam.zoom < 0.6)
        pos({
          zoom: 0.85,
          x: canvas.clientWidth / 2 - w * 0.425,
          y: canvas.clientHeight / 2 - (v.y + h / 2) * 0.85,
        });
      playing++;
    };
    clock = setInterval(tick, 1400);
    tick();
  }
  function dismiss() {
    unexpand();
    if (modal.open) modal.close();
    modal.replaceChildren();
  }
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b) {
      if (e.target === modal) dismiss();
      return;
    }
    const [a, v] = b.dataset.act.split(":");
    const idx = Number(v);
    const docEl = b.closest(".reader"),
      doc = docs.get(docEl);
    if (a === "format") return reader(docEl, doc.name, doc.value, doc.type, v);
    if (a === "bigdoc")
      return bigread(doc.name, doc.value, doc.type, doc.initial);
    if (a === "copydoc") return copy(doc.display);
    if (a === "copyid") return copy(n.id);
    if (a === "copyrun") return copy(g.source);
    if (a === "close") return dismiss();
    if (a === "expand") {
      dialog(n.name, "<div id=expanded></div>", "expanded");
      $("expanded").append($("inspect"));
      $("inspect").querySelector("[data-act=expand]").hidden = true;
      return;
    }
    if (a === "right" && modal.contains($("inspect"))) {
      dismiss();
      return;
    }
    if (modal.contains(b) && !modal.contains($("inspect"))) dismiss();
    if (a === "switch")
      return dialog(
        "Workspace",
        links.length
          ? links
              .filter(({ href }) =>
                /^https?:$/.test(new URL(href, location.href).protocol),
              )
              .map(
                ({ href, name }) =>
                  '<a class=row href="' +
                  esc(new URL(href, location.href).href) +
                  '">' +
                  esc(name) +
                  "</a>",
              )
              .join("")
          : row("datasets", "Boxes", title(g)),
      );
    if (a === "datasets")
      return dialog(
        "Choose run",
        sets
          .map((d) =>
            row(
              "data:" + d.idx,
              stateIcon(d.status),
              d.name,
              d.status + " · " + stamp(d.start) + " UTC",
              "",
              d === g ? icon("Check") : "",
            ),
          )
          .join(""),
      );
    if (a === "about")
      return dialog(
        "Backend connection",
        "<div class=about><p>" +
          esc(connection) +
          " · " +
          esc(location.host) +
          "</p><p>Refresh every two seconds, paused during dialogs and replay. " +
          "Explorer root runs from the latest 50 runs · Selected run ID" +
          "</p>" +
          mono(g.source) +
          btn("copyrun", "Copy identifier", "Copy", "border wide") +
          "</div>",
      );
    if (a === "shortcuts")
      return dialog(
        "Keyboard shortcuts",
        "<div class=about>" +
          field("Search", "⌘ / Ctrl K") +
          field("Previous or next item", "↑ / ↓") +
          field("Fit graph", "F") +
          field("Toggle inspector", "I") +
          field("Close", "Esc") +
          "</div>",
      );
    if (a === "search") return search();
    if (a === "filter")
      return dialog(
        "Filter run history",
        ["All", ...new Set(sets.map((d) => d.status))]
          .map((t) =>
            row(
              "filterby:" + t,
              t === "All" ? "History" : stateIcon(t),
              t,
              "",
              "",
              filter === t ? icon("Check") : "",
            ),
          )
          .join(""),
      );
    if (a === "filterby" || a === "clearfilter") {
      filter = v || "All";
      return sidebar();
    }
    if (a === "left") {
      navHide = !navHide;
      if (host.clientWidth < 720 && !navHide) insHide = true;
      panels();
      return header();
    }
    if (a === "right") {
      insHide = !insHide;
      if (compact && !insHide) navHide = true;
      panels();
      return header();
    }
    if (a === "back" || a === "next") {
      storeCamera();
      return history.go(a === "back" ? -1 : 1);
    }
    if (a === "data") {
      if (filter !== "All" && filter !== sets[idx].status) filter = "All";
      go(base(idx), true);
      if (compact) {
        navHide = true;
        panels();
      }
      return;
    }
    if (a === "jump") {
      const [i, k] = v.split(",").map(Number);
      const t = base(i);
      t.sel = k;
      insHide = false;
      go(t, true);
      if (compact) navHide = true;
      insHide = false;
      panels();
      return;
    }
    if (a === "tab") {
      go({ ...s, tab: v });
      return;
    }
    if (a === "view") {
      dismiss();
      const q = { ...s, view: v };
      return go(q, true);
    }
    if (a === "focus" || a === "pick") {
      dismiss();
      return pick(idx, a === "focus");
    }
    if (a === "failed") {
      dismiss();
      return pick(
        g.nodes.find((v) => v.kind === "activity" && v.status === "Failed").idx,
      );
    }
    if (a === "lua") {
      dismiss();
      if (host.clientWidth < 720) insHide = true;
      return go({ ...s, view: "Lua" });
    }
    if (a === "read") {
      dismiss();
      return bigread(n.label + " / prompt", n.input.prompt, "Markdown");
    }
    if (a === "child") {
      dismiss();
      const child = n.children[idx];
      return dialog(
        child.name,
        "<div class=about>" +
          field("Child status", pill(cap(child.status))) +
          field("Duration", sec(child.time)) +
          label("Run ID") +
          mono(child.id) +
          btn("event:" + n.first, "Fan-out event", "List", "border wide") +
          "</div>",
      );
    }
    if (a === "event") {
      dismiss();
      const ev = g.events[idx - 1];
      insHide = false;
      go({ ...s, sel: ev.stage, tab: "Events", view: "Timeline" });
      $("content")
        .querySelector('[data-act="event:' + idx + '"]')
        ?.scrollIntoView({ block: "center" });
      return;
    }
    if (a === "replay") return replay();
    if (a === "plus" || a === "minus")
      zoom(viewPos.zoom * (a === "plus" ? 1.3 : 1 / 1.3));
    if (a === "fit") pos(fit());
    if (a === "one") zoom(1);
    if (a === "center") reveal(true);
    if (["center", "plus", "minus", "fit", "one"].includes(a)) storeCamera();
  });
  function unexpand() {
    if (modal.contains($("inspect"))) {
      app.append($("inspect"));
      $("inspect").querySelector("[data-act=expand]").hidden = false;
    }
  }
  modal.addEventListener("close", () => {
    if (!modal.open) {
      unexpand();
      modal.replaceChildren();
    }
  });
  modal.addEventListener("cancel", unexpand);
  const keyTarget = standalone ? window : root;
  keyTarget.addEventListener(
    "keydown",
    (e) => {
      if (!s) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        unexpand();
        return search();
      }
      if (
        modal.open ||
        e.composedPath()[0].matches?.("input,textarea,select") ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      )
        return;
      if (e.key === "Escape") {
        halt();
        if (compact) navHide = true;
        if (host.clientWidth < 720) insHide = true;
        panels();
      }
      if (e.key === "f" && canvas) pos(fit());
      if (e.key === "i") {
        insHide = !insHide;
        panels();
      }
      if (["ArrowDown", "ArrowUp"].includes(e.key) && canvas) {
        e.preventDefault();
        const ns = graph.nodes;
        pick(
          ns[
            (ns.findIndex((v) => v.idx === s.sel) +
              (e.key === "ArrowDown" ? 1 : -1) +
              ns.length) %
              ns.length
          ].idx,
        );
      }
    },
    { signal },
  );
  const resize = new ResizeObserver(() => {
    if (compact !== host.clientWidth < 920) {
      compact = host.clientWidth < 920;
      navHide = compact;
      insHide = host.clientWidth < 720;
      panels();
    }
  });
  resize.observe(host);
  let revision,
    connection = "Connecting";
  function status(message) {
    connection = message;
    const b = root.querySelector(".connection");
    if (b) {
      b.innerHTML = icon("Activity") + esc(message);
      b.classList.toggle("stale", message !== "Live");
    } else $("foot").textContent = message;
  }
  async function refresh() {
    try {
      if (clock || modal.open) {
        if (s) status("Paused");
        return;
      }
      const result = await load(revision);
      if (signal.aborted) return;
      if (clock || modal.open) {
        if (s) status("Paused");
        return;
      }
      if (!result?.data) {
        if (connection !== "Live") status("Live");
        return;
      }
      if (!result.data.length) {
        status("No data · retrying");
        return;
      }
      const previous = g,
        scroll = $("content").scrollTop,
        body = $("body")?.scrollTop;
      ingest(result.data);
      const next = decode();
      if (!s) go(next, true);
      else if (sets[next.i].revision === previous.revision) {
        s = next;
        g = sets[next.i];
        n = g.nodes[s.sel];
        sidebar();
      } else {
        const same = sets[next.i].ref === previous.ref;
        go(next, true, {
          cam: same ? viewPos : null,
          scroll: same ? scroll : 0,
        });
        if (same) $("body").scrollTop = body || 0;
        storeCamera();
      }
      revision = result.revision;
      status("Live");
    } catch (error) {
      console.error(error);
      status(s ? "Stale · retrying" : "Offline · retrying");
    } finally {
      if (!signal.aborted) timer = setTimeout(refresh, 2000);
    }
  }
  status(connection);
  refresh();
  return () => {
    clearTimeout(timer);
    clearTimeout(toast.timer);
    clearInterval(clock);
    resize.disconnect();
    observer?.disconnect();
    dispose?.();
    workspace.destroy();
  };
}
if (document.currentScript?.hasAttribute("data-standalone"))
  mountApp(document.getElementById("host"), {
    standalone: true,
    links: JSON.parse(document.currentScript.dataset.links || "[]"),
  });
