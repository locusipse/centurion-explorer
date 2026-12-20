import { actionReview } from "./action-review.js";
import { esc } from "@locusipse/ui-framework";

export function gateControls(host, view, root, api, signal, refresh) {
  const { gate, interaction, decisions = [], steer } = view;
  const choices = decisions.filter((d) => d === "approve" || d === "reject");
  if (steer) choices.push("steer");
  if (!choices.length) {
    host.innerHTML =
      "<small>Read-only · No actions available for this gate.</small>";
    return;
  }
  const names = { approve: "Approve", reject: "Reject", steer: "Steer" };
  const { request, confirmReview } = actionReview(
    host,
    api,
    gate.run_id,
    signal,
  );
  function choose(sent = false) {
    host.innerHTML =
      (sent === true ? '<p role="status">Steering note accepted.</p>' : "") +
      '<div class="actions">' +
      choices
        .map(
          (d) =>
            `<button class="border ${d}" data-choice="${d}">${names[d]}…</button>`,
        )
        .join("") +
      "</div>";
    for (const button of host.querySelectorAll("[data-choice]"))
      button.onclick = () => draft(button.dataset.choice);
  }
  function draft(choice, value = "") {
    const steering = choice === "steer";
    host.innerHTML = `<div class="draft"><label>${steering ? "Steering note to root run " + esc(root) : names[choice] + " · Reason (optional)"}<textarea rows="3" maxlength="8192"></textarea></label>
 <div class="actions"><button class="border primary" data-review>Review ${steering ? "note" : "decision"}</button><button class="border" data-cancel>Cancel</button></div><p role="alert"></p></div>`;
    const text = host.querySelector("textarea"),
      review = host.querySelector("[data-review]"),
      cancel = host.querySelector("[data-cancel]"),
      error = host.querySelector("[role=alert]");
    text.value = value;
    text.focus();
    cancel.onclick = () => choose();
    review.onclick = async () => {
      if (steering && !text.value.trim()) {
        error.textContent = "Enter a steering note.";
        return;
      }
      if (new TextEncoder().encode(text.value).length > 8192) {
        error.textContent = "Use at most 8 KiB of text.";
        return;
      }
      const fields = steering
        ? { action: "steer", note: text.value }
        : {
            action: "gate.answer",
            interaction: interaction.id,
            decision: choice,
            reason: text.value,
          };
      text.disabled = review.disabled = cancel.disabled = true;
      error.textContent = "";
      try {
        const data = await request("review", fields);
        if (host.isConnected)
          confirmReview(data, {
            choice,
            title:
              choice === "steer"
                ? data.label
                : names[choice] + " gate " + gate.name,
            onEdit: () => draft(choice, text.value),
            onCancel: () => choose(),
            accepted() {
              if (choice === "steer") {
                choose(true);
              } else {
                host.innerHTML =
                  '<p role="status">Decision accepted. Updating gate history…</p>';
                // If the event stream has not replaced the card, reread the store after its cache window.
                setTimeout(() => {
                  if (host.isConnected) refresh();
                }, 2200);
              }
            },
          });
      } catch (e) {
        error.textContent = e.refused
          ? e.message
          : "Review unavailable. Nothing was sent.";
        text.disabled = review.disabled = cancel.disabled = false;
      }
    };
  }
  choose();
}
