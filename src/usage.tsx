import type { Effect } from "./logs.js";

const profiles = new Map([
  ["docker-codex-exec", "Codex"],
  ["docker-claude-print", "Claude"],
]);
const fields = [
  ["input_tokens", "Input tokens"],
  ["output_tokens", "Output tokens"],
  ["cache_read_tokens", "Cache read tokens"],
  ["cache_write_tokens", "Cache write tokens"],
  ["cost_usd", "Cost (USD)"],
] as const;

function measured(call: Effect, key: string) {
  if (call.capture !== "full" || call.state !== "finished") return;
  const receipt = call.output;
  if (!receipt || typeof receipt !== "object" || !("model_usage" in receipt))
    return;
  const usage = receipt.model_usage;
  if (!usage || typeof usage !== "object") return;
  const value = (usage as Record<string, unknown>)[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return;
  if (key === "cost_usd" || Number.isSafeInteger(value)) return value;
}

export function Usage({ calls }: { calls: Effect[] }) {
  const modelCalls = calls.filter(
    (call) =>
      call.capability === "session.run" &&
      call.capability_version === 1 &&
      call.reuses == null &&
      profiles.has(call.implementation),
  );
  return (
    <>
      {Array.from(profiles, ([implementation, vendor]) => {
        const group = modelCalls.filter(
          (call) => call.implementation === implementation,
        );
        if (!group.length) return null;
        return (
          <section key={implementation}>
            <h3>{vendor} usage</h3>
            <dl>
              {fields
                .filter(
                  ([key]) => vendor !== "Codex" || key !== "cache_write_tokens",
                )
                .map(([key, label]) => {
                  const values = group
                    .map((call) => measured(call, key))
                    .filter((value) => value !== undefined);
                  const sum = values.reduce((total, value) => total + value, 0);
                  const display =
                    key === "cost_usd"
                      ? Number(sum.toPrecision(15)).toString()
                      : values
                          .reduce((total, value) => total + BigInt(value), 0n)
                          .toLocaleString("en-US");
                  return (
                    <div key={key}>
                      <dt>
                        {vendor === "Codex" && key === "input_tokens"
                          ? "Input tokens (includes cache reads)"
                          : label}
                      </dt>
                      <dd>
                        {values.length ? display : "Unreported"}
                        {values.length > 0 &&
                          values.length < group.length &&
                          " · reported for " +
                            values.length +
                            " of " +
                            group.length +
                            " calls"}
                      </dd>
                    </div>
                  );
                })}
            </dl>
          </section>
        );
      })}
    </>
  );
}
