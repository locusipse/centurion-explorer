import { esc } from "@locusipse/ui-framework";

export function definitionEditor(
  panel,
  sources,
  selected,
  api,
  signal,
  open,
  refresh,
  session,
) {
  const host = panel.querySelector(".editor");
  const launcher = panel.querySelector(".launcher");
  const handoff = "document-handoff";
  const available = sources.filter((s) => s !== handoff);
  const trigger = document.createElement("button");
  trigger.className = "border";
  trigger.textContent = selected ? "Edit definition" : "New definition";
  trigger.dataset.editDefinition = "";
  host.replaceChildren(trigger);
  trigger.onclick = async () => {
    if (session.pending || trigger.disabled) return;
    // A reviewed launch must not survive a switch into editing.
    launcher.querySelector("[data-cancel]")?.click();
    trigger.disabled = true;
    refresh.disabled = true;
    launcher.hidden = true;
    const close = () => {
      host.replaceChildren(trigger);
      trigger.disabled = false;
      refresh.disabled = false;
      launcher.hidden = false;
      trigger.focus();
    };
    let expected = "";
    if (selected?.checks_result) {
      trigger.textContent = "Loading settings…";
      try {
        const response = await fetch(
          api +
            "prototype/evaluations?edit=" +
            encodeURIComponent(selected.revision),
          {
            cache: "no-store",
            signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
          },
        );
        if (!response.ok) throw Error();
        const data = await response.json();
        if (
          data.revision !== selected.revision ||
          !Object.hasOwn(data, "expected_result")
        )
          throw Error();
        expected = JSON.stringify(data.expected_result, null, 2);
      } catch {
        close();
        trigger.textContent = "Retry editing";
        host.insertAdjacentHTML(
          "beforeend",
          '<p role="alert">Could not load the saved result. Editing is paused to preserve the check.</p>',
        );
        return;
      }
      trigger.textContent = "Edit definition";
    }
    if (!trigger.isConnected || signal.aborted) return;
    host.innerHTML = `<form class="launch" aria-label="Evaluation definition">
      <h3>${selected ? "Edit definition" : "New definition"}</h3>
      <p>Saving keeps earlier revisions and does not run the evaluation.</p>
      <label>Name<input name="id" required maxlength="64" pattern="[a-z0-9][a-z0-9\\-]{0,63}" placeholder="my-evaluation" autocomplete="off"></label>
      <small>Use lowercase letters, numbers and hyphens. Start with a letter or number.</small>
      <label>Evaluation kind<select name="kind">
      <option value="colours">Colours scenario</option><option value="workflow">Workflow replay</option><option value="document-handoff">Document handoff</option></select></label>
      <label data-source>Evidence source<select name="source" required><option value="">Choose a registered source</option>${available.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select></label>
      <p data-missing></p>
      <label data-colours>Minimum overlap (ms)<input name="minimum" type="number" required min="1" max="3600000" step="1"></label>
      <div data-workflow><label>Expected status<select name="expected_status">${["completed", "failed", "cancelled", "nondeterministic"].map((s) => `<option>${s}</option>`).join("")}</select></label>
      <label>Expected result (optional JSON)<textarea name="expected_result" rows="5" spellcheck="false"></textarea></label>
      <small>Leave blank to skip the result check. Use null to require a JSON null.</small></div>
      <p role="alert"></p><div class="controls"><button class="border" type="submit">Save revision</button><button class="border" type="button">Cancel</button></div></form>`;
    const form = host.querySelector("form"),
      field = (name) => form.elements.namedItem(name);
    const error = form.querySelector("[role=alert]"),
      save = form.querySelector("[type=submit]"),
      cancel = form.querySelector("[type=button]");
    field("id").value = selected?.id ?? "";
    field("kind").value =
      selected?.kind ?? (available.length ? "colours" : handoff);
    field("source").value = available.includes(selected?.source)
      ? selected.source
      : "";
    field("minimum").value = selected?.minimum_overlap_ms ?? 1;
    field("expected_status").value = selected?.expected_status ?? "completed";
    field("expected_result").value = expected;
    function change() {
      const kind = field("kind").value;
      for (const [group, shown] of [
        ["source", kind !== handoff],
        ["colours", kind === "colours"],
        ["workflow", kind === "workflow"],
      ]) {
        const el = form.querySelector("[data-" + group + "]");
        el.hidden = !shown;
        for (const control of el.querySelectorAll("input,select,textarea"))
          control.disabled = !shown;
      }
      const missing = kind !== handoff && !available.length;
      form.querySelector("[data-missing]").textContent = missing
        ? "Register an evidence source in Workbench to use this kind."
        : "";
      save.disabled = missing;
      error.textContent = "";
    }
    field("kind").onchange = () => {
      field("source").value = "";
      change();
    };
    change();
    cancel.onclick = close;
    field("id").focus();
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled || !form.isConnected) return;
      const body = new URLSearchParams(new FormData(form));
      body.set("op", "save");
      if (body.get("kind") === handoff) body.set("source", handoff);
      const raw = body.get("expected_result")?.trim();
      if (raw) {
        try {
          JSON.parse(raw);
        } catch {
          error.textContent =
            "Enter valid JSON or leave the expected result blank.";
          field("expected_result").focus();
          return;
        }
      }
      if (body.toString().length > 16384) {
        error.textContent = "Reduce the settings to fit the 16 KiB form limit.";
        return;
      }
      save.disabled = cancel.disabled = true;
      save.textContent = "Saving…";
      error.textContent = "";
      const inputs = Array.from(
        form.querySelectorAll("input:enabled,select:enabled,textarea:enabled"),
      );
      inputs.forEach((el) => (el.disabled = true));
      try {
        const response = await fetch(api + "evals", {
          method: "POST",
          redirect: "error",
          cache: "no-store",
          headers: { "X-Explorer-Evaluation": "save" },
          body,
          signal: AbortSignal.timeout(70000),
        });
        if (!response.ok) throw Error();
        const { revision } = await response.json();
        if (!/^[a-f0-9]{64}$/.test(revision)) throw Error();
        if (!form.isConnected || signal.aborted) return;
        if (revision === selected?.revision) {
          close();
          host.insertAdjacentHTML(
            "beforeend",
            '<p role="status">No changes. This revision is already saved.</p>',
          );
        } else open(null, null, null, revision);
      } catch {
        inputs.forEach((el) => (el.disabled = false));
        save.disabled = cancel.disabled = false;
        save.textContent = "Save revision";
        error.textContent =
          "Could not confirm the save. Check your settings and registered source, then retry.";
      }
    };
  };
}
