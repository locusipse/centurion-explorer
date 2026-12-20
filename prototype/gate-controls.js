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
  const endpoint = api + "runs/" + encodeURIComponent(gate.run_id) + "/actions";
  async function request(phase, fields) {
    const response = await fetch(endpoint, {
      method: "POST",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
      headers: { "X-Explorer-Decision": phase },
      body: new URLSearchParams(fields),
    });
    if (!response.ok) {
      const messages = {
        400: "Check the text and try again.",
        403: "Permission denied. Refresh to check your grants.",
        404: "This request is no longer available. Refresh the run.",
        405: "This operation is unavailable.",
        409: "The request conflicts with a previous action. Refresh the run.",
        413: "The message is too long. Shorten it and try again.",
      };
      throw Object.assign(
        new Error(messages[response.status] || "Could not verify the result."),
        { refused: response.status < 500 },
      );
    }
    return response.json();
  }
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
        if (host.isConnected) confirmReview(data, choice, text.value);
      } catch (e) {
        error.textContent = e.refused
          ? e.message
          : "Review unavailable. Nothing was sent.";
        text.disabled = review.disabled = cancel.disabled = false;
      }
    };
  }
  function confirmReview({ facts, label, confirmation }, choice, value) {
    host.innerHTML = `<div class="draft"><strong>Review before sending</strong><dl>${facts.map(([key, v]) => `<dt>${esc(key)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
 <div class="actions"><button class="border primary ${choice}" data-confirm>${esc(choice === "steer" ? label : names[choice] + " gate " + gate.name)}</button><button class="border" data-edit>Edit</button><button class="border" data-cancel>Cancel</button></div><p role="alert"></p></div>`;
    const send = host.querySelector("[data-confirm]"),
      edit = host.querySelector("[data-edit]"),
      cancel = host.querySelector("[data-cancel]"),
      error = host.querySelector("[role=alert]");
    edit.onclick = () => draft(choice, value);
    cancel.onclick = () => choose();
    send.onclick = async () => {
      if (send.disabled) return;
      send.disabled = edit.disabled = cancel.disabled = true;
      error.textContent = "";
      try {
        const result = await request("confirm", confirmation);
        if (!result.accepted) throw Error();
        if (!host.isConnected) return;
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
      } catch (e) {
        error.textContent = e.refused
          ? e.message
          : "Delivery uncertain. Retry this confirmation with the same request key or refresh to check the run.";
        if (e.refused) {
          edit.disabled = cancel.disabled = false;
        } else {
          send.disabled = false;
          send.textContent = "Retry confirmation";
        }
      }
    };
  }
  choose();
}
