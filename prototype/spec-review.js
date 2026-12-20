import { esc, when } from "@locusipse/ui-framework";
import { actionReview } from "./action-review.js";

function commentCard(c, lines) {
  const { start, end } = c.lines;
  const mismatch =
    lines &&
    (end > lines.length || lines.slice(start - 1, end).join("\n") !== c.quote);
  return `<article><strong>${esc(c.kind)} · L${start}${start === end ? "" : "–" + end}</strong>
 ${c.requirement_id ? esc(c.requirement_id) : ""}
 ${mismatch ? "<small>Recorded quote differs from these lines.</small>" : ""}
 <blockquote>${esc(c.quote)}</blockquote>
 <div class="verbatim">${esc(c.text)}</div>
 ${c.replacement ? `<small>Proposed text</small><blockquote>${esc(c.replacement)}</blockquote>` : ""}
 ${c.answer ? `<strong>${esc(c.answer.verdict)} · Revision ${c.answer.revision}</strong><div class="verbatim">${esc(c.answer.text)}</div><button class="border" data-jump="${c.answer.revision}">Open revision ${c.answer.revision}</button>` : ""}</article>`;
}

export function specReview(
  preview,
  v,
  { offers, api, run, root, signal, drafts, jump, source },
) {
  const lines = v.text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const { latest, batches } = v;
  const current = v.revision === latest;
  const section = document.createElement("div");
  section.className = "spec-review";
  const key = JSON.stringify([root, v.writer, v.blob, v.path, v.revision]);
  const rows = drafts.get(key) ?? [];
  drafts.set(key, rows);
  section.innerHTML = `<strong>Revision ${v.revision} · ${current ? "Latest" : "Historical"}</strong>
 <small>Conductor · ${esc(v.writer)}</small>
 ${source ? `<button class="border" data-jump="${source}">View comments on revision ${source}</button>` : ""}
 <div class="gate-controls"></div>
 <h3>Comments · ${batches.reduce((sum, b) => sum + b.comments.length, 0)}</h3>
 ${batches.map((b) => `<small>Claimed author · ${esc(b.by_claimed)} · ${when(b.sent_at_ms)} UTC</small>${b.comments.map((c) => commentCard(c, lines)).join("")}`).join("")}`;
  preview.append(section);
  for (const button of section.querySelectorAll("[data-jump]"))
    button.onclick = () => jump(button.dataset.jump);
  const host = section.querySelector(".gate-controls");
  const comment = current && offers.includes("comment") && lines.length > 0;
  const ready = current && offers.includes("ready");
  const { request, confirmReview } = actionReview(host, api, run, signal);

  function draw() {
    host.innerHTML = `<div class="draft">
 ${!current ? `Read-only · Review revision ${latest} to act.` : !comment && !ready ? "Read-only · No spec actions available." : ""}
 ${rows.length ? "<small>Drafts stay on this revision until you leave Workspace.</small>" : ""}
 <div class="rows"></div>
 <div class="actions">
 ${comment && rows.length < 64 ? "<button class=border data-add>Add comment</button>" : ""}
 ${comment && rows.length ? '<button class="border primary" data-send>Review comments</button>' : ""}
 ${ready && !rows.length ? "<button class=border data-ready>Review readiness</button>" : ""}
 </div><p role=alert></p></div>`;
    for (const row of rows) {
      const box = document.createElement("fieldset");
      box.innerHTML = `<div class=actions><select aria-label="Comment kind"><option value=remark>Remark</option><option value=replace>Replace</option><option value=insert>Insert</option><option value=delete>Delete</option></select>
 <label>From <input type=number min=1 max=${lines.length} required></label><label>To <input type=number min=1 max=${lines.length} required></label>
 </div><blockquote></blockquote><label>Comment<textarea rows=2></textarea></label>
 <label>Proposed text<textarea rows=2></textarea></label>
 <button class=border>Discard comment</button>`;
      const [from, to] = box.querySelectorAll("input"),
        kind = box.querySelector("select"),
        [text, replacement] = box.querySelectorAll("textarea");
      from.value = row.start;
      to.value = row.end;
      kind.value = row.kind;
      text.value = row.text;
      replacement.value = row.replacement ?? "";
      function update() {
        row.kind = kind.value;
        row.start = Number(from.value);
        row.end = Number(to.value);
        row.text = text.value;
        replacement.parentElement.hidden = !["insert", "replace"].includes(
          kind.value,
        );
        if (replacement.parentElement.hidden) delete row.replacement;
        else row.replacement = replacement.value;
        const valid =
          from.validity.valid && to.validity.valid && row.start <= row.end;
        box.querySelector("blockquote").textContent = valid
          ? lines.slice(row.start - 1, row.end).join("\n")
          : "Choose a valid line range.";
      }
      box.oninput = update;
      update();
      if (!comment)
        for (const el of box.querySelectorAll("input,select,textarea"))
          el.disabled = true;
      box.querySelector("button").onclick = () => {
        rows.splice(rows.indexOf(row), 1);
        draw();
      };
      host.querySelector(".rows").append(box);
    }
    const add = host.querySelector("[data-add]"),
      send = host.querySelector("[data-send]"),
      mark = host.querySelector("[data-ready]");
    if (add)
      add.onclick = () => {
        rows.push({ kind: "remark", start: 1, end: 1, text: "" });
        draw();
        host.querySelector("fieldset:last-child input").focus();
      };
    if (send) send.onclick = () => review("spec.send");
    if (mark) mark.onclick = () => review("spec.ready");
  }
  async function review(action) {
    const sending = action === "spec.send";
    const fields = {
      action,
      conductor: v.writer,
      blob: v.blob,
      revision: String(v.revision),
    };
    if (sending) fields.comments = JSON.stringify(rows);
    for (const el of host.querySelectorAll("button,input,select,textarea"))
      el.disabled = true;
    try {
      const data = await request("review", fields);
      if (!host.isConnected) return;
      confirmReview(data, {
        details: (data.comments ?? []).map((c) => commentCard(c)).join(""),
        onEdit: sending ? draw : undefined,
        onCancel: draw,
        accepted() {
          if (sending) rows.length = 0;
          host.innerHTML = `<p role=status>${sending ? "Comments accepted." : "Readiness recorded."} Refresh to check the latest revision.</p>`;
        },
      });
    } catch (e) {
      draw();
      host.querySelector("[role=alert]").textContent = e.refused
        ? e.message.startsWith("Check the text")
          ? "Check line ranges and required text. Quotes and comments are limited to 2 KiB each, proposed text to 4 KiB."
          : e.message
        : "Review unavailable. Nothing was sent.";
    }
  }
  draw();
}
