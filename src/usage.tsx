import type { Effect } from "./logs.js";

const profiles = new Map([
  ["docker-codex-exec", "Codex"],
  ["docker-claude-print", "Claude"],
]);
const vendors = new Map([
  ["claude", "Claude"],
  ["codex", "Codex"],
]);
const fields = [
  ["input_tokens", "Input tokens"],
  ["output_tokens", "Output tokens"],
  ["cache_read_tokens", "Cache read tokens"],
  ["cache_write_tokens", "Cache write tokens"],
  ["cost_usd", "Cost (USD)"],
] as const;

function object(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function counted(value: unknown, key: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return;
  if (key === "cost_usd" || Number.isSafeInteger(value)) return value;
}

// A session receipt keeps every measurement under `model_usage`; an agent result keeps the
// token counts under `usage` and the cost beside it (ADR-0106 section 3).
function measured(call: Effect, key: string) {
  if (call.capture !== "full" || call.state !== "finished") return;
  const output = object(call.output);
  if (!output) return;
  if (call.capability === "agent.run")
    return counted(
      key === "cost_usd" ? output.cost_usd : object(output.usage)?.[key],
      key,
    );
  return counted(object(output.model_usage)?.[key], key);
}

const implementations = [
  ["agent.run/codex-exec@", "codex"],
  ["agent.run/claude-headless@", "claude"],
] as const;

/// The vendor of an agent call. Its implementation names it, and is recorded even when the
/// input and output are not (metadata capture, or a call still running); otherwise its
/// result or a version 2 input names it, and a version 1 call is always Claude's.
export function agentVendor(call: Effect) {
  const known = implementations.find(([prefix]) =>
    call.implementation?.startsWith(prefix),
  );
  if (known) return known[1];
  const named = object(call.output)?.vendor ?? object(call.input)?.vendor;
  return typeof named === "string" ? named : "claude";
}

function agentModel(call: Effect) {
  const model = object(call.input)?.model ?? object(call.output)?.model;
  return typeof model === "string" && model ? model : "unknown model";
}

export function vendorName(vendor: string) {
  return vendors.get(vendor) ?? vendor;
}

interface Group {
  key: string;
  vendor: string;
  model?: string;
  calls: Effect[];
}

function groups(calls: Effect[]): Group[] {
  const current = calls.filter((call) => call.reuses == null);
  const out: Group[] = [];
  for (const [implementation, vendor] of profiles) {
    const group = current.filter(
      (call) =>
        call.capability === "session.run" &&
        call.capability_version === 1 &&
        call.implementation === implementation,
    );
    if (group.length) out.push({ key: implementation, vendor, calls: group });
  }
  const agents = new Map<string, Group>();
  for (const call of current) {
    if (call.capability !== "agent.run") continue;
    const vendor = agentVendor(call),
      model = agentModel(call),
      key = JSON.stringify([vendor, model]);
    const group = agents.get(key);
    if (group) group.calls.push(call);
    else agents.set(key, { key, vendor: vendorName(vendor), model, calls: [call] });
  }
  const order = Array.from(vendors.values());
  const rank = (vendor: string) =>
    order.includes(vendor) ? order.indexOf(vendor) : order.length;
  out.push(
    ...Array.from(agents.values()).sort(
      (a, b) => rank(a.vendor) - rank(b.vendor),
    ),
  );
  return out;
}

export function Usage({ calls }: { calls: Effect[] }) {
  return (
    <>
      {groups(calls).map(({ key: group, vendor, model, calls: members }) => (
        <section key={group}>
          <h3>
            {vendor} usage{model !== undefined && " · " + model}
          </h3>
          <dl>
            {model !== undefined && (
              <div>
                <dt>Agent calls</dt>
                <dd>{members.length}</dd>
              </div>
            )}
            {fields
              .filter(
                ([key]) => vendor !== "Codex" || key !== "cache_write_tokens",
              )
              .map(([key, label]) => {
                const values = members
                  .map((call) => measured(call, key))
                  .filter((value) => value !== undefined);
                const sum = values.reduce((total, value) => total + value, 0);
                const display =
                  key === "cost_usd"
                    ? Number(sum.toPrecision(15)).toString()
                    : values
                        .reduce((total, value) => total + BigInt(value), 0n)
                        .toLocaleString("en-US");
                // Codex reports no cost: an agent call's absent cost is not zero (ADR-0106 section 3).
                const unreported =
                  model !== undefined &&
                  vendor === "Codex" &&
                  key === "cost_usd"
                    ? "Not reported by Codex"
                    : "Unreported";
                return (
                  <div key={key}>
                    <dt>
                      {vendor === "Codex" && key === "input_tokens"
                        ? "Input tokens (includes cache reads)"
                        : label}
                    </dt>
                    <dd>
                      {values.length ? display : unreported}
                      {values.length > 0 &&
                        values.length < members.length &&
                        " · reported for " +
                          values.length +
                          " of " +
                          members.length +
                          " calls"}
                    </dd>
                  </div>
                );
              })}
          </dl>
        </section>
      ))}
    </>
  );
}
