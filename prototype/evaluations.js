import { definitionEditor } from "./evaluation-editor.js";
import {
  revisionList,
  revisionDetails,
  revisionCompare,
} from "./evaluation-revisions.js";
import { liveJob, jobList } from "./evaluation-jobs.js";
import { launchPanel } from "./evaluation-launch.js";
import { esc, space, when } from "@locusipse/ui-framework";

export function evaluations(
  panel,
  api,
  state,
  destination,
  signal,
  save,
  open,
  scroll,
  session,
  focusCheck,
) {
  const revision = state.definition;
  const comparing = state.against != null;
  const hasRuns = state.baselineRun != null || state.currentRun != null;
  const settings = revision != null || comparing || hasRuns;
  const focused = state.checkStage != null || state.checkName != null;
  const invalidFocus =
    focused &&
    (!state.checkStage ||
      !state.checkName ||
      !(
        (state.baseline && state.evaluation && !settings && !state.job) ||
        (comparing &&
          revision &&
          !state.evaluation &&
          !state.baseline &&
          !state.job)
      ));
  panel.innerHTML = `<div class="controls">${state.evaluation || state.job || state.baseline || settings || invalidFocus ? '<button class="border" data-all>All evaluations</button>' : `<input type="search" aria-label="Find evaluation" placeholder="Name, status or ID" value="${esc(state.query || "")}">`}<button class="border" data-refresh>Refresh</button>${space}${destination("evals", "Manage evaluations")}</div><div class="revisions"></div><div class="definition-actions"><div class="editor"></div><div class="launcher"></div></div><div class="jobs"></div><div class="results"></div>`;
  const results = panel.querySelector(".results"),
    revisions = panel.querySelector(".revisions"),
    filter = panel.querySelector("input"),
    refresh = panel.querySelector("[data-refresh]");
  let runs,
    definitions = [],
    jobs = [],
    stop;
  if (filter)
    filter.oninput = () => {
      state.query = filter.value;
      save();
      if (runs) draw();
    };
  else panel.querySelector("[data-all]").onclick = () => open(null);
  function draw() {
    if (state.job) {
      const job = jobs.find((j) => j.id === state.job);
      if (!job) {
        results.textContent =
          "Live job unavailable. Return to all evaluations to choose a job.";
        return;
      }
      stop = liveJob(
        results,
        job,
        api,
        signal,
        destination,
        open,
        read,
        !!job.verdict && runs.some((r) => r.id === job.id),
      );
      return;
    }
    if (state.baseline) {
      compare(results, runs, state, open, definitions, save, focusCheck);
      return;
    }
    if (state.evaluation) {
      const run = runs.find((r) => r.id === state.evaluation);
      results.innerHTML = run
        ? report(run)
        : "<p>Evaluation unavailable. Return to all evaluations to choose another record.</p>";
      if (run && jobs.some((job) => job.id === run.id)) {
        const evidence = document.createElement("button");
        evidence.className = "border";
        evidence.dataset.evidence = "";
        evidence.textContent = "View live job and evidence";
        evidence.onclick = () => open(null, null, run.id);
        results.prepend(evidence);
      }
      if (run && definitions.some((d) => d.revision === run.revision)) {
        const button = document.createElement("button");
        button.className = "border";
        button.dataset.revision = "";
        button.textContent = "View saved revision";
        button.onclick = () => open(null, null, null, run.revision);
        results.prepend(button);
      }
      if (run && runs.length > 1) addCompare(run);
      return;
    }
    const term = filter?.value.trim().toLowerCase() ?? "";
    if (filter) revisionList(revisions, definitions, runs, term, open);
    if (filter) jobList(panel.querySelector(".jobs"), jobs, term, open);
    const matches = runs.filter((r) =>
      [r.name, r.status, r.id, r.revision, r.profile]
        .join(" ")
        .toLowerCase()
        .includes(term),
    );
    if (!matches.length) {
      results.textContent = revision
        ? "No runs recorded for this revision."
        : runs.length
          ? "No matching evaluations."
          : "No evaluation runs recorded.";
      return;
    }
    results.innerHTML = matches
      .map(
        (r) =>
          `<div class="entry"><button class="openrun"><b>${esc(r.name)}</b><small>${esc(r.id)} · ${when(r.started_at)} UTC</small></button>${verdict(r.status)}</div>`,
      )
      .join("");
    results
      .querySelectorAll("button")
      .forEach((button, i) => (button.onclick = () => open(matches[i].id)));
    if (runs.length > 1) addCompare(matches[0]);
  }
  function addCompare(candidate) {
    const peers = runs.filter((r) => r.id !== candidate.id);
    const base =
      peers.find((r) => r.revision === candidate.revision) ??
      peers.find((r) => r.name === candidate.name) ??
      peers[0];
    const button = document.createElement("button");
    button.className = "border";
    button.textContent = "Compare results";
    button.onclick = () => open(candidate.id, base.id);
    results.prepend(button);
  }
  async function read() {
    stop?.();
    panel.querySelector(".editor").replaceChildren();
    revisions.replaceChildren();
    panel.querySelector(".jobs").replaceChildren();
    refresh.disabled = true;
    panel.querySelector(".launcher").replaceChildren();
    runs = null;
    results.textContent = "Loading evaluations…";
    try {
      const response = await fetch(api + "prototype/evaluations", {
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(65000)]),
      });
      if (response.status === 404) {
        results.textContent = "Evaluations are not configured on this server.";
        return;
      }
      if (!response.ok) throw Error();
      const data = await response.json();
      runs = data.runs;
      jobs = data.jobs ?? [];
      if (!panel.isConnected) return;
      definitions = data.definitions ?? [];
      if (invalidFocus) {
        results.innerHTML =
          '<p role="alert">Incomplete check link. Choose a comparison and select a check within its stage.</p>';
        return;
      }
      if (settings) {
        if (
          state.job ||
          state.evaluation ||
          state.baseline ||
          !revision ||
          (hasRuns && !comparing)
        ) {
          results.textContent =
            "Invalid revision link. Return to all evaluations and select a saved revision.";
          return;
        }
        const selected = definitions.find((d) => d.revision === revision);
        if (!selected) {
          results.textContent =
            "Saved revision unavailable. Return to all evaluations to choose a revision.";
          return;
        }
        const showRevision = (id, against) => {
          const runFor = (revisionId) =>
            revisionId === revision
              ? state.currentRun
              : revisionId === state.against
                ? state.baselineRun
                : undefined;
          open(
            null,
            null,
            null,
            id,
            against,
            against
              ? {
                  baselineRun: runFor(against),
                  currentRun: runFor(id),
                }
              : undefined,
          );
        };
        if (comparing) {
          results.replaceChildren();
          await revisionCompare(
            revisions,
            definitions,
            selected,
            state.against,
            showRevision,
            api,
            signal,
          );
          if (
            panel.isConnected &&
            !signal.aborted &&
            revision !== state.against &&
            definitions.some((d) => d.revision === state.against)
          )
            revisionOutcomes(results, runs, state, open, save);
          if (scroll && panel.isConnected)
            panel.parentElement.scrollTop = scroll;
          scroll = 0;
          return;
        }
        revisionDetails(revisions, selected, destination);
        const peer =
          definitions.find(
            (d) => d.id === selected.id && d.revision !== revision,
          ) ?? definitions.find((d) => d.revision !== revision);
        if (peer) {
          const compare = document.createElement("button");
          compare.className = "border";
          compare.dataset.compareRevisions = "";
          compare.textContent = "Compare revisions";
          compare.onclick = () => showRevision(revision, peer.revision);
          revisions.prepend(compare);
        }
        runs = runs.filter((r) => r.revision === revision);
        jobs = [];
        launchPanel(
          panel.querySelector(".launcher"),
          { definitions: [selected] },
          api,
          open,
          session,
          refresh,
        );
        const heading = document.createElement("h2");
        heading.textContent = "Runs for this revision · " + runs.length;
        panel.querySelector(".jobs").append(heading);
      } else if (filter)
        launchPanel(
          panel.querySelector(".launcher"),
          data,
          api,
          open,
          session,
          refresh,
        );
      if (filter || revision)
        definitionEditor(
          panel,
          data.sources ?? [],
          revision ? definitions.find((d) => d.revision === revision) : null,
          api,
          signal,
          open,
          refresh,
          session,
        );
      draw();
      if (scroll) panel.parentElement.scrollTop = scroll;
      scroll = 0;
    } catch {
      runs = null;
      results.textContent = "Could not load evaluations. Refresh to retry.";
    } finally {
      refresh.disabled = !!session.pending;
    }
  }
  refresh.onclick = read;
  read();
}
function verdict(status) {
  return `<strong class="verdict ${["pass", "fail"].includes(status) ? status : ""}">${esc(status)}</strong>`;
}
function report(run) {
  return `<h2>${esc(run.name)} · ${esc(run.status)}</h2>
 <p>${when(run.started_at)} UTC · Grader ${esc(String(run.grader))}${run.profile ? " · " + esc(run.profile) : ""}</p>
 <small>Run · ${esc(run.id)}</small><small>Definition · ${esc(run.revision)}</small>
 ${
   run.stages
     .map(
       (stage) => `<h2>${esc(stage.name)} · ${esc(stage.status)}</h2>
 ${
   stage.checks
     .map(
       (c) => `<div class="entry"><div class="check">${esc(c.name)}
 ${details(c)}</div>
 ${verdict(c.status)}</div>`,
     )
     .join("") || "<p>No checks recorded.</p>"
 }`,
     )
     .join("") || "<p>No stages recorded.</p>"
 }`;
}

function details(c) {
  const values = [
    c.expected != null && `Expected ${esc(c.expected)}`,
    c.actual != null && `Observed ${esc(c.actual)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return [
    values,
    c.detail && esc(c.detail),
    typeof c.overlap_ns === "number" && `${c.overlap_ns / 1e6} ms observed`,
    typeof c.minimum_ms === "number" && `${c.minimum_ms} ms required`,
  ]
    .filter(Boolean)
    .map((text) => `<small>${text}</small>`)
    .join("");
}
function runLabeler(runs) {
  const suffixes = runs.map((run) => run.id.slice(-8));
  const unique = new Set(suffixes).size === runs.length;
  return (run) => esc(unique ? run.id.slice(-8) : run.id);
}

function compare(host, runs, state, open, definitions, save, focusCheck) {
  const a = runs.find((r) => r.id === state.baseline),
    b = runs.find((r) => r.id === state.evaluation);
  if (!a || !b || a === b) {
    host.textContent =
      "Comparison unavailable. Select two different evaluations from history.";
    return;
  }
  const label = runLabeler(runs);
  const select = (name, selected, other) =>
    `<label>${name}<select aria-label="${name}">${runs.map((r, i) => `<option value="${i}" ${r === selected ? "selected" : ""} ${r === other ? "disabled" : ""}>${label(r)} · ${esc(r.status)} · ${esc(r.name)}${r === selected ? "" : " · " + when(r.started_at) + " UTC"}</option>`).join("")}</select><small>${when(selected.started_at)} UTC</small></label>`;
  const wrapName = (name) => esc(name).replace(/[_/]/g, "$&<wbr>");
  const index = (r) => new Map(r.stages.map((s) => [s.name, s]));
  const left = index(a),
    right = index(b);
  const revision = (value) =>
    value?.length > 12
      ? `<details><summary>${esc(value.slice(0, 10))}…</summary><code>${esc(value)}</code></details>`
      : esc(value ?? "—");
  const pair = (name, l, r) =>
    `<tr><th scope="row">${name}</th><td>${esc(String(l ?? "—"))}</td><td>${esc(String(r ?? "—"))}</td></tr>`;
  const cell = (c) => (c ? `${verdict(c.status)}${details(c)}` : "Missing");
  const rows = [];
  const focused = state.checkStage != null || state.checkName != null;
  const targets = [];
  const counts = { added: 0, removed: 0, status: 0, details: 0 };
  let stageChanges = 0;
  const fields = [
    ["expected", "Expected value"],
    ["actual", "Observed value"],
    ["minimum_ms", "Threshold"],
    ["overlap_ns", "Overlap"],
    ["detail", "Details"],
  ];
  for (const stage of new Set([...left.keys(), ...right.keys()])) {
    if (focused && state.checkStage !== stage) continue;
    const l = left.get(stage),
      r = right.get(stage);
    const stageRows = [];
    let includeStage = l?.status !== r?.status;
    if (includeStage) stageChanges++;
    const checks = (s) => new Map(s?.checks.map((c) => [c.name, c]) ?? []);
    const x = checks(l),
      y = checks(r);
    for (const name of new Set([...x.keys(), ...y.keys()])) {
      if (focused && state.checkName !== name) continue;
      const before = x.get(name),
        after = y.get(name);
      const reasons = [];
      if (!before || !after || before.status !== after.status) {
        const change = !before ? "added" : !after ? "removed" : "status";
        counts[change]++;
        reasons.push(
          change === "status"
            ? "Status"
            : change === "added"
              ? "Added"
              : "Removed",
        );
      }
      if (before && after) {
        for (const [field, label] of fields) {
          if (before[field] !== after[field]) reasons.push(label);
        }
        if (reasons.length && before.status === after.status) counts.details++;
      }
      const different = reasons.length > 0;
      includeStage ||= different;
      const target = targets.push({ stage, name }) - 1;
      const title = focused
        ? wrapName(name)
        : `<button type="button" class="check-link" data-focus-check="${target}">${wrapName(name)}</button>`;
      stageRows.push(
        `<tr class="${different ? "changed" : ""}" ${different ? "" : "data-unchanged"}><th scope="row">${title}${different ? "<small>" + reasons.join(" · ") + "</small>" : ""}</th><td>${cell(before)}</td><td>${cell(after)}</td></tr>`,
      );
    }
    if (focused && !stageRows.length) continue;
    rows.push(
      `<tr class="stage" ${includeStage ? "" : "data-unchanged"}><th scope="row">${wrapName(stage)}</th><td>${esc(l?.status ?? "Missing")}</td><td>${esc(r?.status ?? "Missing")}</td></tr>`,
      ...stageRows,
    );
  }
  const summary =
    [
      counts.added && `${counts.added} added`,
      counts.removed && `${counts.removed} removed`,
      counts.status &&
        `${counts.status} status ${counts.status === 1 ? "change" : "changes"}`,
      counts.details &&
        `${counts.details} ${counts.details === 1 ? "check" : "checks"} with changed details only`,
    ]
      .filter(Boolean)
      .join(" · ") ||
    (stageChanges ? "Only stage statuses differ" : "No check differences");
  host.innerHTML = `<div class="pair">${select("Baseline", a, b)}${select("Candidate", b, a)}</div>
 <div class="controls"><button class="border" data-swap>Swap</button><button class="border" data-base>Open baseline</button><button class="border" data-candidate>Open candidate</button></div>
 <div class="controls check-filter"><label><input type="checkbox" data-changes ${state.changesOnly ? "checked" : ""}> Changed checks only</label>
 <span role="status">${summary}</span></div>
 <table aria-label="Evaluation comparison"><thead><tr><th>Evidence</th><th>Baseline</th><th>Candidate</th></tr></thead><tbody>
 ${pair("Result", a.status, b.status)}<tr><th scope="row">Definition</th><td>${revision(a.revision)}</td><td>${revision(b.revision)}</td></tr>${pair("Profile", a.profile, b.profile)}${pair("Grader", a.grader, b.grader)}${rows.join("")}</tbody></table>`;
  if (
    a.revision !== b.revision &&
    [a, b].every((run) => definitions.some((d) => d.revision === run.revision))
  ) {
    const settings = document.createElement("button");
    settings.className = "border";
    settings.dataset.settings = "";
    settings.textContent = "Compare settings";
    settings.onclick = () =>
      open(null, null, null, b.revision, a.revision, {
        baselineRun: a.id,
        currentRun: b.id,
      });
    host.querySelector(".controls").append(settings);
  }
  if (focused) {
    const controls = host.querySelector(".check-filter");
    controls.innerHTML =
      '<button class="border" data-return-checks>Back to comparison</button><span role="status"></span>';
    controls.querySelector("[data-return-checks]").onclick = () =>
      focusCheck(null, null);
    controls.querySelector("[role=status]").textContent = targets.length
      ? "Selected check"
      : "Check unavailable in this stage. Return to the comparison to select another check.";
  } else {
    for (const button of host.querySelectorAll("[data-focus-check]")) {
      const { stage, name } = targets[button.dataset.focusCheck];
      button.setAttribute("aria-label", name);
      button.title = "Focus " + stage + " / " + name;
      button.onclick = () => focusCheck(stage, name);
    }
    const filter = host.querySelector("[data-changes]");
    const applyFilter = () => {
      for (const row of host.querySelectorAll("[data-unchanged]"))
        row.hidden = filter.checked;
    };
    filter.onchange = () => {
      state.changesOnly = filter.checked;
      applyFilter();
      save();
    };
    applyFilter();
  }
  const [base, candidate] = host.querySelectorAll("select");
  base.onchange = () => open(b.id, runs[base.value].id);
  candidate.onchange = () => open(runs[candidate.value].id, a.id);
  host.querySelector("[data-swap]").onclick = () =>
    focused
      ? focusCheck(state.checkStage, state.checkName, true)
      : open(a.id, b.id);
  host.querySelector("[data-base]").onclick = () => open(a.id);
  host.querySelector("[data-candidate]").onclick = () => open(b.id);
}

function revisionOutcomes(host, runs, state, open, save) {
  const groups = [state.against, state.definition].map((revision) =>
    runs.filter((run) => run.revision === revision),
  );
  const picker = (name, group, requested) => {
    const missing =
      requested != null && !group.some((run) => run.id === requested);
    const label = runLabeler(group);
    const options = group
      .map(
        (run) =>
          `<option value="${esc(run.id)}" ${requested === run.id ? "selected" : ""}>${esc(run.status)} · ${label(run)} · ${when(run.started_at)} UTC</option>`,
      )
      .join("");
    const placeholder = missing
      ? '<option value="" disabled selected>Choose another run</option>'
      : "";
    return `<label>${name}<select aria-label="${name}" ${group.length ? "" : "disabled"}>${group.length ? placeholder + options : '<option value="">No graded runs</option>'}</select></label>`;
  };
  host.innerHTML = `<h2>Graded runs</h2><div class="pair">${picker("Baseline run", groups[0], state.baselineRun)}${picker("Current run", groups[1], state.currentRun)}</div><p role="status"></p>`;
  const [left, right] = host.querySelectorAll("select");
  const status = host.querySelector("[role=status]");
  const empty = groups.some((group) => !group.length);
  const compare = document.createElement("button");
  compare.className = "border";
  compare.dataset.outcomes = "";
  compare.textContent = "Compare results";
  if (!empty) host.append(compare);
  function update() {
    compare.disabled = !left.value || !right.value;
    status.textContent = empty
      ? "Both revisions need a graded run to compare results."
      : compare.disabled
        ? "A linked run is unavailable for this revision. Choose another run to compare."
        : "";
    status.hidden = !status.textContent;
  }
  function remember() {
    if (!host.isConnected) return;
    state.baselineRun = left.value;
    state.currentRun = right.value;
    save();
    update();
  }
  left.onchange = right.onchange = remember;
  compare.onclick = () => {
    remember();
    if (!compare.disabled) open(right.value, left.value);
  };
  update();
}
