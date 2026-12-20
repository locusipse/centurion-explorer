import { esc } from "@locusipse/ui-framework";

export function actionReview(host, api, run, signal) {
  const endpoint = api + "runs/" + encodeURIComponent(run) + "/actions";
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
        409: "The target changed or the request conflicts. Refresh the run.",
        413: "The message is too long. Shorten it and try again.",
      };
      throw Object.assign(
        new Error(messages[response.status] || "Could not verify the result."),
        { refused: response.status < 500 },
      );
    }
    return response.json();
  }
  function confirmReview(
    { facts, label, confirmation },
    { choice = "", title = label, details = "", onEdit, onCancel, accepted },
  ) {
    host.innerHTML = `<div class="draft"><strong>Review before sending</strong><dl>${facts.map(([key, v]) => `<dt>${esc(key)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>${details}
 <div class="actions"><button class="border primary ${choice}" data-confirm>${esc(title)}</button>${onEdit ? '<button class="border" data-edit>Edit</button>' : ""}<button class="border" data-cancel>Cancel</button></div><p role="alert"></p></div>`;
    const send = host.querySelector("[data-confirm]"),
      edit = host.querySelector("[data-edit]"),
      cancel = host.querySelector("[data-cancel]"),
      error = host.querySelector("[role=alert]");
    if (edit) edit.onclick = onEdit;
    cancel.onclick = onCancel;
    send.onclick = async () => {
      if (send.disabled) return;
      send.disabled = cancel.disabled = true;
      if (edit) edit.disabled = true;
      error.textContent = "";
      try {
        const result = await request("confirm", confirmation);
        if (!result.accepted) throw Error();
        if (!host.isConnected) return;
        accepted();
      } catch (e) {
        error.textContent = e.refused
          ? e.message
          : "Delivery uncertain. Retry this confirmation with the same request key or refresh to check the run.";
        if (e.refused) {
          cancel.disabled = false;
          if (edit) edit.disabled = false;
        } else {
          send.disabled = false;
          send.textContent = "Retry confirmation";
        }
      }
    };
  }
  return { request, confirmReview };
}
