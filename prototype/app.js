import { active as browsing, onActivityChange, scheduleRead } from "../src/activity-window.ts";
import { evaluations } from "./evaluations.js";
import { decisionsView } from "./decisions.js";
import { workflows, workflowHash } from "./workflows.js";
import { evidenceView, evidenceStyles } from "./evidence.js";
import { completion, retainedView, hasRunDocuments } from "./retained.js";
import { workspaceView, workspaceStyles } from "./workspace.js";
import { overview, comparison, reviewStyles, failure } from "./review.js";
import {
  timelineView,
  readEvent,
  waitingMessage,
  terminal,
  watchRun,
} from "./timeline.js";
import { createActivityInspector } from "./activity.js";
import { styles } from "./navigation.js";
import { resolve, paramsOf, route as makeRoute } from "./routes.js";
import { backend } from "./backend.js";
import { createModel } from "./model.js";
import {
  createWorkspace,
  createNavigation,
  externalLink,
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
    workflow: stateIcon(n.status),
    activity: "SquareTerminal",
    event: "Activity",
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
  const workspace = createWorkspace(host, {
    standalone,
    route,
    accent: styles + reviewStyles + workspaceStyles + evidenceStyles,
  });
  const { root, $, signal, docs, reader } = workspace;
  let timer;
  const modal = $("modal"),
    app = $("app");
  const main = app.querySelector("main");
  main.tabIndex = -1;
  $("nav").setAttribute("aria-label", "Explorer navigation");
  $("inspect").setAttribute("aria-label", "Inspector");
  const skip = document.createElement("button");
  skip.className = "skip-main";
  skip.textContent = "Skip to main content";
  skip.onclick = () => {
    if (compact) navHide = true;
    if (narrow) insHide = true;
    panels();
    main.focus();
  };
  app.before(skip);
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
    replayCam,
    playing = -1,
    filter = "All",
    compact = host.clientWidth < 920,
    narrow = host.clientWidth < 720,
    navHide = host.clientWidth < 920,
    insHide = host.clientWidth < 720;
  let query = "",
    cursors = [],
    nextPage,
    historyIndex,
    statuses = [],
    evals = false,
    pending = "",
    generation = 0;
  const positions = new Map();
  const specDrafts = new Map();
  const evaluationLaunch = {};
  const eventsView = timelineView({
    workspace,
    current: () => ({ g, s }),
    select: selectEvent,
    save: () => navigation.schedule(),
  });
  let stopEvent,
    record,
    recordKey,
    lastSync,
    stopWatch,
    watched,
    wake,
    fetching = false;
  function syncWatch() {
    const ref = browsing() && g && !terminal(g.status) ? g.ref : undefined;
    if (watched === ref) return;
    stopWatch?.();
    clearTimeout(wake);
    wake = null;
    watched = ref;
    if (ref)
      stopWatch = watchRun(
        api + runPath() + "/events",
        g.events.at(-1).seq,
        () => {
          if (!browsing() || wake || signal.aborted) return;
          wake = setTimeout(() => {
            wake = null;
            if (!fetching && !pending && !signal.aborted) refresh();
          }, 120);
        },
      );
  }
  signal.addEventListener("abort", () => {
    stopWatch?.();
    clearTimeout(wake);
  });
  signal.addEventListener("abort", () => stopEvent?.());

  function snapshot() {
    return {
      filter,
      query,
      cursors,
      navHide,
      insHide,
      compact,
      cam: viewPos || positions.get(g?.ref),
      view: s?.view,
      timeline: eventsView.snapshot(),
      scroll: $("content").scrollTop,
      body: $("body")?.scrollTop,
      article: $("body")?.querySelector("article")?.scrollTop,
      list: $("runs")?.scrollTop,
      outline: $("outline")?.scrollTop,
    };
  }
  function apply(value) {
    if (!value) return;
    query = value.query || "";
    filter = value.filter || "All";
    cursors = value.cursors || [];
    if (value.compact === compact) {
      navHide = value.navHide;
      insHide = value.insHide;
    }
  }
  const navigation = createNavigation(workspace, {
    key: standalone ? "centurion:v2:" + api : undefined,
    snapshot,
    restore(url, value) {
      dismiss();
      halt();
      const samePage =
        value &&
        value.filter === filter &&
        value.cursors.at(-1) === cursors.at(-1);
      apply(value);
      if (samePage && sets.some((d) => d.ref === paramsOf(url).get("ref"))) {
        pending = url;
        return go(resolve(url, sets, base), true, value);
      }
      pending = url;
      refresh(true, value);
    },
  });
  let rendering = false;
  const activity = createActivityInspector({
    api,
    workspace,
    current: () => ({ g, n, s }),
    navigate: (next) => go(next),
    destination: (...args) => destination(...args),
    remember: () => {
      if (!rendering) navigation.write(hash(s));
    },
  });
  apply(navigation.value);
  pending =
    navigation.initial ||
    (standalone && location.pathname === "/" ? "#view=Overview" : "");
  function hash(state) {
    if (state.view === "Evaluations")
      return (
        "#" +
        new URLSearchParams({
          view: state.view,
          ...(state.job ? { job: state.job } : {}),
          ...(state.definition != null ? { definition: state.definition } : {}),
          ...(state.against != null ? { against: state.against } : {}),
          ...(state.baselineRun != null
            ? { baselineRun: state.baselineRun }
            : {}),
          ...(state.currentRun != null ? { currentRun: state.currentRun } : {}),
          ...(state.evaluation ? { evaluation: state.evaluation } : {}),
          ...(state.baseline ? { baseline: state.baseline } : {}),
          ...(state.checkStage != null ? { checkStage: state.checkStage } : {}),
          ...(state.checkName != null ? { check: state.checkName } : {}),
          ...(state.changesOnly && (state.baseline || state.against)
            ? { changes: "1" }
            : {}),
          ...(state.query ? { q: state.query } : {}),
        })
      );
    if (state.view === "Workflows") return workflowHash(state);
    if (state.view === "Overview") return "#view=Overview";
    if (state.view === "Compare")
      return makeRoute(state.ref || sets[state.i].ref, {
        view: "Compare",
        ...(state.baseline ? { baseline: state.baseline } : {}),
      });
    if (state.error) return pending || (state.ref ? makeRoute(state.ref) : "#");
    const { view, tab, event } = state;
    return makeRoute(state.ref || sets[state.i].ref, {
      view,
      tab,
      ...(state.sel >= 0 ? { sel: sets[state.i].nodes[state.sel].id } : {}),
      ...(event ? { event } : {}),
      ...(view === "Workspace" ? state.workspace : {}),
      ...(view === "Evidence" && state.evidenceActivity
        ? { activity: state.evidenceActivity }
        : {}),
      ...(tab === "Documents" && state.documentId
        ? { doc: state.documentId }
        : {}),
      ...(state.attempt ? { attempt: state.attempt } : {}),
      ...(state.call != null ? { call: state.call } : {}),
      ...(state.format ? { format: state.format } : {}),
    });
  }
  function storeCamera() {
    if (!g || s.error) return;
    if (viewPos) {
      positions.set(g.ref, viewPos);
      if (positions.size > 50) positions.delete(positions.keys().next().value);
    }
    navigation.schedule();
  }
  root.addEventListener("scroll", navigation.schedule, {
    capture: true,
    signal,
  });
  function go(next, reset = false, restore = null, saved = false) {
    halt();
    if (
      ["Compare", "Overview"].includes(next.view) &&
      !historyIndex &&
      (nextPage || cursors.length || filter !== "All")
    ) {
      navigation.flush();
      pending = hash(next);
      return refresh(true, restore, !restore);
    }
    const old = s,
      changed = !g || g.ref !== sets[next.i]?.ref;
    if (old && !restore && !saved) {
      storeCamera();
      navigation.flush();
    }
    if (restore?.cam && next.ref) positions.set(next.ref, restore.cam);
    const redraw = reset || changed || old?.view !== next.view || !!restore;
    if (changed || restore?.timeline) eventsView.restore(restore?.timeline);
    stopEvent?.();
    stopEvent = null;
    if (changed || next.event !== old?.event) {
      record = recordKey = undefined;
    }
    if (changed || next.view !== "Workspace") specDrafts.clear();
    s = next;
    g = sets[s.i];
    syncWatch();
    app.className = "explorer";
    if (s.error || ["Overview", "Workflows", "Evaluations"].includes(s.view)) {
      activity.reset();
      observer?.disconnect();
      dispose?.();
      dispose = canvas = graph = viewPos = n = null;
      $("inspect").replaceChildren();
      $("head").replaceChildren();
      $("content").className = "";
      if (s.view === "Evaluations") {
        $("head").innerHTML = "<div class=heading><h1>Evaluations</h1></div>";
        $("content").innerHTML =
          '<section class="review evidence evaluations"></section>';
        evaluations(
          $("content").firstChild,
          api,
          s,
          destination,
          signal,
          () => navigation.write(hash(s)),
          (evaluation, baseline, job, definition, against, pair) =>
            go(
              {
                view: "Evaluations",
                query: s.query,
                evaluation,
                baseline,
                job,
                definition,
                against,
                changesOnly: !!(baseline || against) && s.changesOnly,
                ...(baseline || against
                  ? { checkStage: s.checkStage, checkName: s.checkName }
                  : {}),
                baselineRun: pair?.baselineRun,
                currentRun: pair?.currentRun,
              },
              true,
            ),
          restore?.scroll,
          evaluationLaunch,
          (checkStage, checkName, swap = false) =>
            go(
              {
                ...s,
                checkStage,
                checkName,
                evaluation: swap ? s.baseline : s.evaluation,
                baseline: swap ? s.evaluation : s.baseline,
              },
              true,
            ),
        );
      } else if (s.view === "Workflows") {
        $("head").innerHTML = "<div class=heading><h1>Workflows</h1></div>";
        $("content").innerHTML =
          '<section class="review evidence workflows"></section>';
        workflows(
          $("content").firstChild,
          api,
          s,
          destination,
          signal,
          () => navigation.write(hash(s)),
          restore?.scroll,
          reader,
          (options) =>
            go({ view: "Workflows", query: s.query, ...options }, true),
        );
      } else if (s.view === "Overview") {
        $("head").innerHTML = "<div class=heading><h1>Run overview</h1></div>";
        $("content").innerHTML = overview(
          sets,
          filter,
          cursors.length + 1,
          destination,
          historyIndex,
        );
        $("content").scrollTop = restore?.scroll || 0;
      } else
        $("content").innerHTML =
          "<section class=summary><h1>" +
          esc(s.error) +
          "</h1>" +
          mono(s.ref || "") +
          "<p>Choose a run or check the link.</p>" +
          btn("datasets", "Browse runs", "History", "border") +
          "</section>";
    } else {
      n = inspectedNode();
      if (!tabs().includes(s.tab)) s.tab = "Details";
      top();
      if (wideView()) {
        activity.reset();
        $("inspect").replaceChildren();
      } else {
        rendering = true;
        try {
          inspector(restore);
        } finally {
          rendering = false;
        }
      }
    }
    if (standalone)
      document.title = (g?.name || s.error || s.view) + " · " + title();
    panels();
    sidebar();
    header();
    if (g) {
      revealActiveView();
      if (redraw) {
        draw(restore?.cam || positions.get(g.ref));
        $("content").scrollTop = restore?.scroll || 0;
        if ($("body")) $("body").scrollTop = restore?.body || 0;
        if (restore?.view !== "Timeline" && s.event && s.view === "Timeline")
          $("content")
            .querySelector(".exact")
            ?.scrollIntoView({ block: "center" });
      } else {
        highlight();
        if (s.view === "Timeline") timeline();
        if (canvas && old.sel !== s.sel) reveal();
      }
    }
    if (!restore && g && old?.sel !== s.sel)
      $("outline")
        ?.querySelector(".stage.active")
        ?.scrollIntoView({ block: "nearest" });
    if (restore) {
      $("runs").scrollTop = restore.list || 0;
      if ($("outline")) $("outline").scrollTop = restore.outline || 0;
    }
    const url = hash(s);
    pending = "";
    navigation.write(url, !!old && !restore);
    updateArrows();
    status(connection);
  }
  function updateArrows() {
    for (const [a, delta] of [
      ["back", -1],
      ["next", 1],
    ])
      $("bar").querySelector('[data-act="' + a + '"]').disabled =
        !navigation.canGo(delta);
  }
  function openRef(ref, options = {}) {
    const url = makeRoute(ref, options);
    if (sets.some((d) => d.ref === ref)) {
      pending = url;
      return go(resolve(url, sets, base), true);
    }
    navigation.flush();
    pending = url;
    refresh(true, null, true);
  }
  function wideView() {
    return ["Compare", "Workspace", "Evidence", "Decisions"].includes(s?.view);
  }
  function panels() {
    app.classList.toggle("hide-nav", navHide);
    app.classList.toggle("hide-ins", insHide || !g || wideView());
    $("inspect").hidden = insHide || !g || wideView();
    navigation.schedule();
    $("nav").hidden = navHide;
    syncToggles();
  }
  function syncToggles() {
    for (const [action, id] of [
      ["left", "nav"],
      ["right", "inspect"],
    ]) {
      const button = $("bar").querySelector("[data-act=" + action + "]");
      if (!button) continue;
      button.setAttribute("aria-controls", id);
      button.setAttribute("aria-expanded", String(!$(id).hidden));
      if (action === "right") button.classList.toggle("active", !$(id).hidden);
    }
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
      `<div class="crumb">${btn("datasets", "Runs")}${g ? icon("ChevronRight", 13) + parentButton() + "<b>" + esc(g.ref.slice(-8)) + "</b>" : ""}</div>` +
      space +
      (g || ["Workflows", "Evaluations"].includes(s.view)
        ? tool("permalink", "Copy", "Copy link")
        : "") +
      `<button class="search" data-act="search" aria-label="Search workspace">${icon("Search")}<span>Search</span><kbd>⌘ K</kbd></button>` +
      (g && !wideView()
        ? tool(
            "right",
            "PanelRight",
            "Toggle inspector",
            insHide ? "" : "active",
          )
        : "");
    syncToggles();
    updateArrows();
    $("foot").innerHTML =
      btn("about", connection, "Activity", "connection") +
      space +
      tool("shortcuts", "Command", "Keyboard shortcuts");
  }
  const destination = (path, text) => externalLink(api, path, text);
  const runPath = () => "runs/" + encodeURIComponent(g.source);
  function parentButton() {
    return g?.parent
      ? btn("parent", "Parent · " + g.parent.slice(-8), "ArrowLeft", "textlink")
      : "";
  }
  function runRow(d) {
    const id = d.ref.slice(-8),
      version = d.version != null ? "v" + d.version + " · " : "";
    return row(
      "data:" + d.idx,
      stateIcon(d.status),
      d.name,
      version +
        id +
        " · " +
        d.status +
        " · " +
        when(d.start) +
        " UTC" +
        (d.parent ? " · Child " + (d.itemKey ?? "") : ""),
      "run " + d.status + active(g === d),
    );
  }
  function list() {
    const old = $("runs").scrollTop;
    const term = query.trim().toLowerCase();
    const runs = sets.filter(
      (d) =>
        !d.pinned &&
        (filter === "All" || filter === "Live" || filter === d.status) &&
        [
          d.name,
          d.source,
          d.parent,
          d.itemKey,
          d.status,
          d.version != null ? "v" + d.version : "",
        ]
          .join(" ")
          .toLowerCase()
          .includes(term),
    );
    $("runs").innerHTML =
      runs.map(runRow).join("") || "<p>No matches on this page.</p>";
    $("runs")
      .querySelectorAll(".run")
      .forEach((row, i) => {
        row.dataset.ref = runs[i].ref;
      });
    $("runs").scrollTop = old;
    $("matches").textContent =
      runs.length + (runs.length === 1 ? " run" : " runs");
    root.querySelector("[data-act=lookup]").hidden = !term;
  }
  function sidebar() {
    const old = $("runs")?.scrollTop || 0,
      outline = $("outline")?.scrollTop || 0;
    const focusedRun = root.activeElement?.closest("#runs .run")?.dataset.ref;
    const input = root.activeElement === $("find") ? $("find") : null;
    $("navcontent").innerHTML =
      '<nav aria-label="Explorer">' +
      btn("overview", "Overview", "", active(s.view === "Overview")) +
      btn("datasets", "Runs", "", active(!!g)) +
      btn("workflows", "Workflows", "", active(s.view === "Workflows")) +
      (evals
        ? btn(
            "evaluations",
            "Evaluations",
            "",
            active(s.view === "Evaluations"),
          )
        : "") +
      "</nav>" +
      '<input type=search id=find placeholder="Workflow or run ID" aria-label="Search this page or open a run ID">' +
      "<div class=sidehead><b id=matches></b>" +
      space +
      btn("lookup", "Open ID", "", "textlink") +
      (filter === "All" ? "" : btn("clearfilter", filter, "X", "tag")) +
      tool(
        "filter",
        "Filter",
        "Filter runs",
        filter === "All" ? "" : "active",
      ) +
      "</div>" +
      '<div class=split-list id=runs aria-label="Run history"></div>' +
      (nextPage || cursors.length
        ? "<div class=pager>" +
          (cursors.length ? btn("newer", "Newer", "ArrowLeft") : "") +
          space +
          "Page " +
          (cursors.length + 1) +
          space +
          (nextPage ? btn("older", "Older", "ChevronRight") : "") +
          "</div>"
        : "") +
      (g && !wideView()
        ? "<div class=sidehead><b>Stages · " +
          esc(g.ref.slice(-8)) +
          "</b>" +
          space +
          "<span class=count>" +
          g.nodes.length +
          "</span></div><div class=split-list id=outline>" +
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
            .join("") +
          "</div>"
        : "");
    const find = $("find");
    find.value = query;
    find.oninput = () => {
      query = find.value;
      list();
      $("runs").scrollTop = 0;
      navigation.schedule();
    };
    find.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (
          /^[0-9a-f-]{36}$/i.test(query.trim()) ||
          !$("runs").querySelector(".run")
        )
          root.querySelector("[data-act=lookup]").click();
        else $("runs").querySelector(".run").click();
      }
    };
    list();
    $("runs").scrollTop = old;
    if ($("outline")) $("outline").scrollTop = outline;
    if (focusedRun && !navHide) {
      const match = Array.from($("runs").children).find(
        (row) => row.dataset.ref === focusedRun,
      );
      (match || find).focus({ preventScroll: true });
    }
    if (input) {
      find.focus();
      find.setSelectionRange(input.selectionStart, input.selectionEnd);
    }
  }
  function summary() {
    $("content").innerHTML =
      "<section class=summary>" +
      label("Run") +
      field(
        "Identifier",
        mono(g.ref) + tool("copyrun", "Copy", "Copy run ID"),
      ) +
      field("Status", pill(g.status)) +
      field("Duration", sec(g.elapsed)) +
      (g.bundle
        ? field(
            "Workflow",
            btn("definition", g.bundle + " v" + g.version, "", "textlink"),
          )
        : "") +
      (g.parent
        ? field(
            "Launched by",
            parentButton() + " " + esc(g.parentKey) + " · " + esc(g.itemKey),
          )
        : "") +
      (g.root && g.root !== g.ref && g.root !== g.parent
        ? btn("root", "Root run", "ArrowLeft")
        : "") +
      (g.children.length
        ? label("Child runs") + g.children.map(runRow).join("")
        : "") +
      label("Run resources") +
      destination(runPath(), "Run details & usage") +
      destination(runPath() + "/logs", "Activity logs & artifacts") +
      destination(runPath() + "/workspace", "Workspace") +
      "</section>";
  }
  function top() {
    const items = [
      ["Summary", "History"],
      ["Graph", "Workflow"],
      ["Timeline", "List"],
      ["Lua", "Code2"],
      ["Compare", "GitFork"],
      ["Workspace", "FileText"],
      ["Evidence", "List"],
      ["Decisions", "Activity"],
    ];
    const heading = g.name;
    const sub =
      (g.version != null ? "v" + g.version + " · " : "") +
      when(g.start) +
      " UTC  ·  " +
      sec(g.elapsed) +
      "  ·  " +
      g.events.length +
      " events";
    $("head").innerHTML =
      `<div id=freshness role=status></div><div class="heading"><h1 title="${esc(heading)}">${esc(heading)}</h1>${pill(g.status)}${space}${s.view === "Graph" ? btn("replay", "Stage walkthrough", "Play", "border", "Step through stages every 1.4 seconds") : ""}</div><div class=subtitle>${esc(sub)}</div>${waitingMessage(g) ? "<div class=waiting role=status>" + icon("Activity", 13) + esc(waitingMessage(g)) + (g.status === "Waiting user" && s.view !== "Decisions" ? btn("view:Decisions", "Review request", "", "textlink") : "") + "</div>" : ""}<nav class=views>${items.map(([v, i]) => btn("view:" + v, v, i, active(v === s.view))).join("")}${destination(runPath() + "/logs", "Logs")}</nav>`;
  }
  function pick(idx, focus = false) {
    if (idx >= g.nodes.length) {
      const child = graph.nodes.find((v) => v.idx === idx);
      if (child?.childRef) return openRef(child.childRef);
      return;
    }
    const a = {
      ...s,
      sel: idx,
      attempt: undefined,
      call: undefined,
      format: undefined,
      event: undefined,
      tab: "Details",
    };
    if (["Summary", "Lua"].includes(s.view)) a.view = "Graph";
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
    if (s.view === "Compare") {
      const container = document.createElement("div");
      $("content").append(container);
      return comparison(
        container,
        g,
        sets,
        s.baseline,
        load,
        openRef,
        destination,
        historyIndex,
      );
    }
    if (s.view === "Decisions") {
      const panel = document.createElement("section");
      panel.className = "review evidence decisions";
      $("content").append(panel);
      return decisionsView(
        panel,
        api,
        g,
        (ref, options) => {
          insHide = false;
          if (compact) navHide = true;
          openRef(ref, options);
        },
        destination,
        signal,
      );
    }
    if (s.view === "Evidence") {
      const panel = document.createElement("section");
      panel.className = "review evidence";
      $("content").append(panel);
      return evidenceView(
        panel,
        api,
        g,
        (ref, options) => {
          insHide = false;
          if (compact) navHide = true;
          openRef(ref, options);
        },
        destination,
        signal,
        s.evidenceActivity || "",
        (activity) => {
          s.evidenceActivity = activity;
          navigation.write(hash(s));
        },
      );
    }
    if (s.view === "Workspace") {
      const panel = document.createElement("section");
      panel.className = "review workfiles";
      $("content").append(panel);
      return workspaceView(
        panel,
        api,
        g.ref,
        reader,
        destination(runPath() + "/workspace", "Full workspace"),
        signal,
        {
          drafts: specDrafts,
          selection: s.workspace,
          remember(selection, push) {
            if (!panel.isConnected || s.view !== "Workspace") return;
            if (push) navigation.flush();
            s.workspace = selection;
            navigation.write(hash(s), push);
            updateArrows();
          },
        },
      );
    }
    if (s.view === "Summary") return summary();
    if (s.view === "Timeline") return timeline();
    if (s.view === "Lua")
      return reader(
        $("content"),
        g.name + ".lua",
        g.lua || "-- No bundled source available for this run.",
        "Lua",
      );
    graph = project(g);
    $("content").innerHTML =
      `<div id="surface" class="surface"></div><div class="graphhud">${tool("minus", "Minus", "Zoom out")}<button id="pct" data-act="one" title="Actual size"></button>${tool("plus", "Plus", "Zoom in")}${divider()}${tool("fit", "Scan", "Fit graph")}${tool("center", "Focus", "Center selection")}</div><div class=legend>${g.nodes.length} stages${graph.nodes.length > g.nodes.length ? " · " + (graph.nodes.length - g.nodes.length) + " child runs" : ""}</div>`;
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
      r = Math.max(...ns.map((v) => v.x + (v.width ?? w))),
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
    eventsView.render();
  }
  function selectEvent(ev) {
    if (!ev) return;
    dismiss();
    navigation.flush();
    eventsView.reveal(ev);
    insHide = false;
    if (compact) navHide = true;
    go(
      {
        ...s,
        sel: ev.stage,
        attempt: ev.attempt,
        call: undefined,
        format: undefined,
        event: ev.seq,
        tab: "Events",
        view: "Timeline",
      },
      false,
      null,
      true,
    );
    $("content").querySelector(".exact")?.scrollIntoView({ block: "center" });
  }
  function eventInspector(b, restore) {
    const ev = g.events.find((e) => e.seq === s.event);
    if (!ev) return;
    b.classList.add("event-detail");
    b.innerHTML =
      "<div class=event-meta>" +
      (s.sel === -1 ? "" : "<strong>" + esc(ev.kind) + "</strong>") +
      field(
        "Event #" + ev.seq,
        mono(
          new Date(ev.at).toISOString().replace("T", " ").replace("Z", " UTC"),
        ),
      ) +
      (ev.attempt && n.activity
        ? btn(
            "attemptEvent",
            "Inspect attempt · " + ev.attempt.slice(-8),
            "ArrowRight",
            "border wide",
          )
        : "") +
      destination(runPath() + "#event-" + ev.seq, "Open in history") +
      "</div><div id=eventRecord role=status>Loading event…</div>";
    const target = $("eventRecord"),
      key = JSON.stringify([g.ref, ev.seq]);
    function renderRecord(value) {
      if (!target.isConnected) return;
      record = value;
      recordKey = key;
      const views = [
        ...(Object.hasOwn(value, "payload")
          ? [
              {
                name: "Payload",
                type: "JSON",
                value: JSON.stringify(value.payload, null, 2),
              },
            ]
          : []),
        { name: "Event", type: "JSON", value: JSON.stringify(value, null, 2) },
      ];
      target.removeAttribute("role");
      reader(
        target,
        "Event #" + ev.seq,
        value,
        "JSON",
        s.format || views[0].name,
        views,
      );
      target.querySelector("article").scrollTop = restore?.article || 0;
    }
    if (recordKey === key) return renderRecord(record);
    stopEvent = readEvent(api + runPath() + "/events", ev, renderRecord, () => {
      target.innerHTML =
        "<p>Event data unavailable.</p>" +
        btn("retryEvent", "Retry", "", "border");
    });
  }
  function inspectedNode() {
    return s.sel === -1
      ? {
          kind: "event",
          kindLabel: "Run event",
          label: g.events.find((e) => e.seq === s.event)?.kind,
          name: "Run event",
          status: "",
        }
      : g.nodes[s.sel];
  }
  function tabs() {
    if (s.sel === -1) return ["Events"];
    if (n.activity)
      return [
        "Details",
        "Attempts",
        "Input",
        "Output",
        ...(completion(g, n) ? ["Documents"] : []),
        ...(s.tab === "Failure" ? ["Failure"] : []),
        "Events",
      ];
    return [
      "Details",
      ...(n.input ? ["Input"] : []),
      ...(hasRunDocuments(n) ? ["Documents"] : []),
      "Events",
    ];
  }
  function docFor() {
    return [n.label + " / prompt", n.input.prompt, "Markdown"];
  }
  function inspector(restore) {
    const b = workspace.inspect(n, tabs, s, kindIcon);
    if (s.tab === "Documents") {
      activity.reset();
      stopEvent = retainedView(
        b,
        g,
        n,
        s,
        api + runPath() + "/events",
        reader,
        (parent, doc, attempt) => {
          dismiss();
          openRef(g.ref, {
            view: parent === n ? s.view : "Graph",
            sel: parent.id,
            tab: "Documents",
            doc,
            ...(attempt ? { attempt } : {}),
          });
        },
      );
      return;
    }
    if (n.activity && s.tab !== "Events") return activity.show(restore);
    activity.reset();
    if (["JSON", "Notes", "Input"].includes(s.tab))
      return reader(b, ...docFor());
    if (s.tab === "Events") {
      if (s.event) return eventInspector(b, restore);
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
      (n.group && n.group.count > n.children.length
        ? btn(
            "family",
            "Find children in run history",
            "GitFork",
            "border wide",
          )
        : "") +
      (n.children?.length
        ? label("Parallel runs · " + n.children.length) +
          n.children
            .map((child, i) =>
              row(
                "child:" + i,
                stateIcon(cap(child.status)),
                child.itemKey || child.name,
                child.ref.slice(-8) + " · " + child.status,
                "rel " + child.status,
                icon("ChevronRight", 14),
              ),
            )
            .join("")
        : "") +
      (s.event
        ? field(
            "Event #" + s.event,
            destination(runPath() + "#event-" + s.event, "View event"),
          )
        : "") +
      label("Stage events") +
      stageEvents() +
      btn("lua", "Workflow source", "Code2", "border wide");
  }
  function stageEvents() {
    return g.events
      .filter((e) => e.stage === s.sel)
      .map((e) =>
        row(
          "event:" + e.seq,
          e.kind.includes("failed") ? "CircleX" : "CircleDot",
          e.kind,
          "#" + e.seq + " · " + stamp(e.at) + " UTC",
          "rel " +
            active(e.seq === s.event) +
            (e.kind.includes("failed") ? "Failed" : ""),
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
  function bigread(name, value, type, initial, views) {
    dialog(name, "<div id=bigread></div>", "big");
    reader($("bigread"), name, value, type, initial, views);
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
      if (playing >= g.nodes.length) {
        halt();
        toast("Walkthrough finished");
        return;
      }
      const v = graph.nodes.find((item) => item.idx === playing);
      for (const item of graph.nodes)
        patch(
          (item.owner ?? item.idx) <= playing
            ? item
            : { ...item, status: "Pending" },
        );
      $("selected").textContent =
        '.card[data-id="' +
        v.idx +
        '"]{outline:2px solid var(--accent);box-shadow:0 0 0 6px var(--tint)}';
      $("head").querySelector("[data-act=replay]").innerHTML =
        icon("Pause") + " Stop " + (playing + 1) + "/" + g.nodes.length;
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
    if (a === "call") {
      const [i, k] = v.split(",").map(Number);
      const t = activity.attempt(i);
      return activity.choose(t, t.calls[k], "Details");
    }
    if (a === "attemptId") return copy(activity.attempt(idx).id);
    if (a === "resetCalls")
      return activity.choose(undefined, undefined, "Attempts");
    if (a === "retryCalls") return activity.load();
    if (a === "format") {
      if (doc.views && docEl !== $("bigread") && s.view !== "Workspace") {
        s.format = v;
        navigation.write(hash(s));
      }
      return reader(docEl, doc.name, doc.value, doc.type, v, doc.views);
    }
    if (a === "bigdoc")
      return bigread(doc.name, doc.value, doc.type, doc.initial, doc.views);
    if (a === "copydoc") return copy(doc.display);
    if (a === "permalink")
      return copy(api + (standalone ? "" : "prototype") + hash(s));
    if (a === "lookup" && query.trim()) {
      if (compact) navHide = true;
      return openRef(query.trim());
    }
    if (a === "parent")
      return openRef(
        g.parent,
        g.parentKey
          ? { sel: JSON.stringify(["children", g.parentKey]), view: "Graph" }
          : {},
      );
    if (a === "root") return openRef(g.root);
    if (a === "older" || a === "newer") {
      if (a === "older") cursors.push(nextPage);
      else cursors.pop();
      $("runs").scrollTop = 0;
      return refresh(true);
    }
    if (a === "copyid") return copy(n.id);
    if (a === "copyrun") return copy(g?.source || s.ref);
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
    if (a === "datasets") {
      navHide = false;
      if (compact) insHide = true;
      panels();
      $("find").focus();
      $("find").select();
      return;
    }
    if (a === "about")
      return dialog(
        "Backend connection",
        "<div class=about><p>" +
          esc(connection) +
          " · " +
          esc(location.host) +
          "</p><p>Last successful poll " +
          (lastSync ? stamp(lastSync) + " UTC" : "pending") +
          ". Updates every two seconds while browsing. Interact to resume after a pause. Changes appear after closing a dialog or stopping the walkthrough. " +
          "Run history · 50 per page · Selected run ID" +
          "</p>" +
          mono(g?.source || s.ref) +
          btn("copyrun", "Copy identifier", "Copy", "border wide") +
          "</div>",
      );
    if (a === "shortcuts")
      return dialog(
        "Keyboard shortcuts",
        "<div class=about>" +
          field("Search", "⌘ / Ctrl K") +
          field("Run list", "↑ / ↓ · Home / End") +
          field("Previous or next stage or event", "↑ / ↓") +
          field("Fit graph", "F") +
          field("Toggle inspector", "I") +
          field("Close", "Esc") +
          "</div>",
      );
    if (a === "search") return search();
    if (a === "filter")
      return dialog(
        "Filter run history",
        (statuses.length
          ? statuses.map((t) => cap(t.replaceAll("_", " ")))
          : ["All", ...new Set(sets.map((d) => d.status))]
        )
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
    if (a === "family") {
      query = g.ref;
      filter = "All";
      cursors = [];
      navHide = false;
      if (compact) insHide = true;
      panels();
      sidebar();
      return refresh(true);
    }
    if (a === "filterby" || a === "clearfilter") {
      filter = v || "All";
      cursors = [];
      sidebar();
      $("runs").scrollTop = 0;
      return refresh(true);
    }
    if (a === "left") {
      navHide = !navHide;
      if (host.clientWidth < 720 && !navHide) insHide = true;
      panels();
      return $("bar")
        .querySelector("[data-act=" + a + "]")
        ?.focus();
    }
    if (a === "right") {
      insHide = !insHide;
      if (compact && !insHide) navHide = true;
      panels();
      return $("bar")
        .querySelector("[data-act=" + a + "]")
        ?.focus();
    }
    if (a === "back" || a === "next") {
      storeCamera();
      return navigation.go(a === "back" ? -1 : 1);
    }
    if (a === "definition" && g?.bundle)
      return go(
        { view: "Workflows", name: g.bundle, version: g.version },
        true,
      );
    if (a === "evaluations") {
      if (compact) navHide = true;
      return go({ view: "Evaluations" }, true);
    }
    if (a === "workflows") {
      if (compact) navHide = true;
      return go({ view: "Workflows" }, true);
    }
    if (a === "overview") {
      if (compact) navHide = true;
      return go({ view: "Overview" }, true);
    }
    if (a === "compareRun") return openRef(sets[idx].ref, { view: "Compare" });
    if (a === "fault") {
      const d = sets[idx],
        event = failure(d);
      insHide = false;
      if (compact) navHide = true;
      return openRef(d.ref, { event: event.seq });
    }
    if (a === "data") {
      dismiss();
      openRef(sets[idx].ref);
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
      if (v === "Documents")
        return go({
          ...s,
          tab: v,
          documentId: undefined,
          attempt: completion(g, n)?.attempt,
          call: undefined,
          event: undefined,
          format: undefined,
        });
      go({ ...s, tab: v, format: undefined, documentId: undefined });
      return;
    }
    if (a === "view") {
      dismiss();
      if (v === "Compare") return openRef(g.ref, { view: v });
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
      return openRef(n.children[idx].ref);
    }
    if (a === "event") return selectEvent(g.events.find((e) => e.seq === idx));
    if (a === "retryEvent") return inspector();
    if (a === "attemptEvent")
      return go({
        ...s,
        tab: "Attempts",
        attempt: g.events.find((e) => e.seq === s.event)?.attempt,
        call: undefined,
        format: undefined,
      });
    if (g && s.view === "Timeline" && eventsView.action(a)) return;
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
      if (connection === "Updates pending" && !fetching && !pending) refresh();
      unexpand();
      modal.replaceChildren();
    }
  });
  modal.addEventListener("cancel", unexpand);
  const keyTarget = standalone ? window : root;
  keyTarget.addEventListener(
    "keydown",
    (e) => {
      if (!s || e.defaultPrevented) return;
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
      const target = e.composedPath()[0];
      if (
        target.closest?.("#runs") &&
        ["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)
      ) {
        e.preventDefault();
        const row = target.closest(".run");
        const next =
          e.key === "Home"
            ? $("runs").firstElementChild
            : e.key === "End"
              ? $("runs").lastElementChild
              : e.key === "ArrowUp"
                ? row?.previousElementSibling
                : row?.nextElementSibling;
        next?.focus();
        return;
      }
      if (e.key === "Escape") {
        halt();
        const toggle =
          compact && !navHide ? "left" : narrow && !insHide ? "right" : null;
        if (compact) navHide = true;
        if (host.clientWidth < 720) insHide = true;
        panels();
        if (toggle)
          $("bar")
            .querySelector("[data-act=" + toggle + "]")
            ?.focus();
        return;
      }
      if (!g || wideView()) return;
      if (e.key === "f" && canvas) pos(fit());
      if (e.key === "i") {
        insHide = !insHide;
        if (compact && !insHide) navHide = true;
        panels();
      }
      if (["ArrowDown", "ArrowUp"].includes(e.key) && s.view === "Timeline") {
        e.preventDefault();
        return eventsView.action(
          e.key === "ArrowDown" ? "nextEvent" : "previousEvent",
        );
      }
      if (["ArrowDown", "ArrowUp"].includes(e.key) && canvas) {
        e.preventDefault();
        const ns = g.nodes;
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
  function revealActiveView() {
    $("head")
      .querySelector(".views .active")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  const resize = new ResizeObserver(() => {
    if (
      compact !== host.clientWidth < 920 ||
      narrow !== host.clientWidth < 720
    ) {
      narrow = host.clientWidth < 720;
      compact = host.clientWidth < 920;
      navHide = compact;
      insHide = host.clientWidth < 720;
      panels();
    }
    revealActiveView();
  });
  resize.observe(host);
  let revision,
    connection = "Connecting";
  function status(message) {
    connection = message;
    const b = root.querySelector(".connection");
    if (b) {
      b.innerHTML = icon("Activity") + esc(message);
      b.setAttribute("aria-label", "Backend connection · " + message);
      b.title = lastSync
        ? "Last successful poll · " + stamp(lastSync) + " UTC"
        : "Connecting to Explorer";
      const freshness = $("freshness");
      if (freshness)
        freshness.textContent = message.startsWith("Stale")
          ? "Disconnected · Last updated " +
            stamp(lastSync) +
            " UTC · Retrying…"
          : "";
      b.classList.toggle("stale", message !== "Live");
    } else $("foot").textContent = message;
  }
  async function refresh(force = false, restore = null, push = false) {
    timer?.();
    const token = ++generation;
    fetching = true;
    try {
      const url = pending || workspace.getHash();
      const ref = paramsOf(url).get("ref");
      const result = await load(
        force ? null : revision,
        ref,
        cursors.at(-1),
        filter,
        ["Overview", "Compare"].includes(paramsOf(url).get("view")),
      );
      if (signal.aborted || token !== generation) return;
      lastSync = Date.now();
      if (clock || (modal.open && !modal.contains($("inspect")))) {
        status(result?.data ? "Updates pending" : "Live");
        return;
      }
      if (!result?.data) {
        status("Live");
        return;
      }
      if (url !== (pending || workspace.getHash())) {
        revision = null;
        return;
      }
      const before = snapshot();
      if (
        ["Overview", "Compare"].includes(paramsOf(url).get("view")) &&
        (result.next || cursors.length || filter !== "All") &&
        !result.index
      )
        throw Error("Incomplete run index");
      nextPage = result.next;
      historyIndex = result.index;
      evals = result.evals;
      statuses = result.statuses || [];
      ingest(result.data);
      const target = pending || workspace.getHash();
      const next = resolve(target, sets, base);
      if (
        !force &&
        ["Workflows", "Evaluations"].includes(s?.view) &&
        next.view === s.view
      ) {
        revision = result.revision;
        sidebar();
        status("Live");
        return;
      }
      const same =
        (s?.view === "Overview" && next.view === "Overview") ||
        (g && g.ref === next.ref);
      if (
        !force &&
        same &&
        g &&
        next.view !== "Compare" &&
        !next.error &&
        sets[next.i].revision === g.revision &&
        sets[next.i].children.map((c) => c.ref + c.revision).join() ===
          g.children.map((c) => c.ref + c.revision).join() &&
        next.tab === s.tab
      ) {
        s = next;
        g = sets[s.i];
        n = inspectedNode();
        sidebar();
      } else {
        pending = target;
        go(
          next,
          true,
          push
            ? null
            : restore ||
                (same
                  ? before
                  : {
                      ...before,
                      view: null,
                      timeline: null,
                      cam: null,
                      scroll: 0,
                      body: 0,
                      article: 0,
                    }),
        );
      }
      revision = result.revision;
      status("Live");
    } catch (error) {
      console.error(error);
      status(s ? "Stale · retrying" : "Offline · retrying");
    } finally {
      if (token === generation) {
        fetching = false;
        if (!signal.aborted && !browsing()) status("Paused · interact to resume");
      }
      if (!signal.aborted && token === generation)
        timer = scheduleRead(
          () => (pending ? refresh(true, restore, push) : refresh()),
          2000,
        );
    }
  }
  const unsubscribe = onActivityChange((ready) => {
    syncWatch();
    status(ready ? "Connecting" : "Paused · interact to resume");
  });
  signal.addEventListener("abort", unsubscribe);
  status(connection);
  refresh(true, navigation.value);
  return () => {
    navigation.flush();
    timer?.();
    clearTimeout(toast.timer);
    clearInterval(clock);
    resize.disconnect();
    observer?.disconnect();
    dispose?.();
    workspace.destroy();
  };
}
if (document.currentScript?.hasAttribute("data-standalone")) {
  const graph = /^\/runs\/([^/]+)\/flow$/.exec(location.pathname);
  if (graph) {
    const params = paramsOf(location.hash);
    params.set("ref", decodeURIComponent(graph[1]));
    history.replaceState(null, "", "/#" + params);
  }
  mountApp(document.getElementById("host"), {
    standalone: true,
    links: JSON.parse(document.currentScript.dataset.links || "[]"),
  });
}
