import { documents, receipt, verified, originStage } from "../src/documents.ts";
import { btn, esc, mono } from "@locusipse/ui-framework";
import { readEvent } from "./timeline.js";

export function completion(run, node) {
  const event = run.events[node.last - 1];
  return event?.kind === "activity.completed" && event.stageId === node.id
    ? event
    : undefined;
}

export function hasRunDocuments(node) {
  if (
    node.id !== "workflow.started" ||
    !node.input?.prompt?.includes("documents_v1")
  )
    return false;
  try {
    return documents(JSON.parse(node.input.prompt)?.documents_v1).length > 0;
  } catch {
    return false;
  }
}
const runDocuments = (event) => documents(event.payload?.input?.documents_v1);
const matches = (a, b) =>
  a.name === b.name && a.sha256 === b.sha256 && a.text === b.text;

// Read the exact completion on demand. Keep retained text out of run discovery and navigation state.
export function retainedView(body, run, node, state, url, reader, open) {
  let stopped = false,
    stop;
  const submitted = node.id === "workflow.started";
  const event = submitted ? run.events[node.first - 1] : completion(run, node);
  const note = (text) => {
    body.innerHTML = "<div class=notice>" + esc(text) + "</div>";
  };
  const unavailable = () => {
    note("The completion record is unavailable.");
    body.insertAdjacentHTML(
      "beforeend",
      btn("tab:Documents", "Retry", "", "border"),
    );
  };
  note("Loading retained documents…");
  function stage(n, last) {
    return { activity: n.activity, first: { sequence: n.first }, last };
  }
  function render(last) {
    if (
      submitted
        ? last.type !== "workflow.started"
        : last.activity_id !== node.activity ||
          last.payload?.attempt_id !== event.attempt
    )
      return unavailable();
    const consumer = stage(node, last);
    const record = submitted
      ? { inputs: runDocuments(last), outputs: [] }
      : receipt(consumer);
    if (!record)
      return note(
        "No documents were retained for this activity. Captured calls are available separately under Input and Output.",
      );
    if (state.attempt && state.attempt !== record.attempt)
      return note("This receipt belongs to another attempt.");
    const entries = ["inputs", "outputs"].flatMap((kind) =>
      record[kind].map((doc, i) => ({ kind, doc, id: kind + "-" + i })),
    );
    if (!entries.length) return note("This receipt contains no documents.");
    const selected = state.documentId
      ? entries.find((x) => x.id === state.documentId)
      : entries[0];
    body.innerHTML = `<div class=retained>${submitted ? "<small>Submitted with the run</small>" : "<small>Completed attempt</small>" + mono(record.attempt)}<label>Retained document<select>${entries.map((x) => `<option value="${x.id}" ${x === selected ? "selected" : ""}>${x.kind === "inputs" ? "Input" : "Output"} · ${esc(x.doc.name)}</option>`).join("")}</select></label><div role=status>Checking SHA-256…</div><div class=producer></div></div><div class=retained-reader></div>`;
    const select = body.querySelector("select");
    if (!selected) select.selectedIndex = -1;
    select.onchange = () => open(node, select.value, record.attempt);
    const status = body.querySelector("[role=status]");
    if (!selected) {
      status.textContent = "Document unavailable. Choose another document.";
      return;
    }
    const { doc, kind } = selected;
    status.insertAdjacentHTML(
      "afterend",
      `<details><summary>Recorded SHA-256</summary>${mono(doc.sha256)}</details>`,
    );
    const target = body.querySelector(".retained-reader");
    const type = /\.lua$/i.test(doc.name)
      ? "Lua"
      : /\.json$/i.test(doc.name)
        ? "JSON"
        : /\.md(x|own)?$/i.test(doc.name)
          ? "Markdown"
          : "Text";
    const views = [...new Set([type, "Text"])].map((name) => ({
      name,
      type: name,
      value: doc.text,
    }));
    reader(target, doc.name, doc.text, type, state.format || type, views);
    const source = body.querySelector(".producer");
    verified(doc).then(
      (ok) => {
        if (stopped) return;
        status.textContent = ok
          ? "SHA-256 verified"
          : "SHA-256 mismatch · source unverified";
        status.classList.toggle("error", !ok);
        if (!ok || submitted || kind !== "inputs") return;
        source.textContent = "Source unavailable";
        const link = (parent, id, attempt) => {
          source.replaceChildren();
          const button = document.createElement("button");
          button.className = "border wide";
          button.textContent = parent.activity
            ? "Open producer · " + parent.label
            : "Open run input";
          button.onclick = () => open(parent, id, attempt);
          source.append(button);
        };
        if (doc.source === "run-input") {
          const parent = run.byId.get("workflow.started");
          if (!parent?.input) return;
          const start = run.events[parent.first - 1];
          if (start?.kind !== "workflow.started") return;
          source.textContent = "Checking run input…";
          const missing = () => {
            source.textContent = "Run input could not be verified";
          };
          stop = readEvent(
            url,
            start,
            (value) => {
              if (
                !originStage(
                  doc,
                  consumer,
                  [{ first: value }],
                  value.payload?.input,
                )
              )
                return missing();
              const index = runDocuments(value).findIndex((d) =>
                matches(d, doc),
              );
              link(parent, "inputs-" + index);
            },
            missing,
          );
          return;
        }
        if (
          typeof doc.source?.activity_id !== "string" ||
          typeof doc.source.attempt_id !== "string"
        )
          return;
        const parent = run.nodes.find(
          (n) => n.activity === doc.source.activity_id,
        );
        const previous = parent && completion(run, parent);
        if (
          !previous ||
          previous.seq >= node.first ||
          previous.attempt !== doc.source.attempt_id
        )
          return;
        source.textContent = "Checking producer…";
        const missing = () => {
          source.textContent = "Producer could not be verified";
        };
        stop = readEvent(
          url,
          previous,
          (value) => {
            const producer = stage(parent, value);
            if (
              value.activity_id !== parent.activity ||
              !originStage(doc, consumer, [producer], null)
            )
              return missing();
            const output = receipt(producer).outputs.findIndex((d) =>
              matches(d, doc),
            );
            link(parent, "outputs-" + output, previous.attempt);
          },
          missing,
        );
      },
      () => {
        if (!stopped) status.textContent = "SHA-256 verification unavailable";
      },
    );
  }
  stop = readEvent(url, event, render, unavailable);
  return () => {
    stopped = true;
    stop?.();
  };
}
