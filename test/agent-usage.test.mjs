import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { activityLogs } from "../dist/logs.js";

// The agent activity's version 2 result schema, copied byte for byte from Centurion
// (`result_schema_v2` in src/host/agent_contract.cpp). Its digest is pinned so a change
// to the recorded result fails here (ADR-0106 section 9, proposal 0017 check C10).
const schemaText = readFileSync(new URL("fixtures/agent-result-v2.schema.json", import.meta.url), "utf8");
const resultSchemaV2Sha256 = "ea7b6775719972baf71aeecc1feab8d4eecd2f5f25f8be809cd5eed2d65fb4e1";
const calls = JSON.parse(readFileSync(new URL("fixtures/agent-run-v2-calls.json", import.meta.url), "utf8"));
const text = (html) => html.replace(/<[^>]+>/g, "");

// The subset of JSON Schema the result schema uses.
function violations(schema, value, at = "") {
  const type = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
  const out = [];
  if (schema.const !== undefined && value !== schema.const) out.push(at + " const");
  if (schema.enum && !schema.enum.includes(value)) out.push(at + " enum");
  if (schema.type) {
    const types = [schema.type].flat();
    const t = type(value);
    if (!types.includes(t) && !(t === "integer" && types.includes("number"))) out.push(at + " type");
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) out.push(at + " minimum");
  if (typeof value === "string" && schema.maxLength !== undefined && value.length > schema.maxLength) out.push(at + " maxLength");
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(at + " pattern");
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(at + " maxItems");
    if (schema.items) value.forEach((item, i) => out.push(...violations(schema.items, item, at + "/" + i)));
  } else if (value && typeof value === "object") {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) out.push(at + "/" + key + " required");
    for (const [key, item] of Object.entries(value)) {
      const sub = schema.properties?.[key];
      if (sub) out.push(...violations(sub, item, at + "/" + key));
      else if (schema.additionalProperties === false) out.push(at + "/" + key + " additional");
    }
  }
  return out;
}

test("the fixture is built from the agent activity's version 2 result schema, whose digest is pinned", () => {
  assert.equal(createHash("sha256").update(schemaText).digest("hex"), resultSchemaV2Sha256);
  const schema = JSON.parse(schemaText);
  for (const call of calls) assert.deepEqual(violations(schema, call.output), [], "call " + call.id);
  assert.notDeepEqual(violations(schema, {...calls[1].output, cost_usd: "0"}), []);
});

test("usage counts agent.run calls by vendor and model, and a Codex cost is not reported", () => {
  const html = activityLogs("run", "", calls);
  const page = text(html);
  assert.match(page, /Claude usage · claude-opus-5-5/);
  assert.match(page, /Codex usage · gpt-6\.2-astra/);
  assert.match(html, /Agent calls<\/dt><dd>1<\/dd>/);
  assert.match(html, /Input tokens<\/dt><dd>1,200/);
  assert.match(html, /Cost \(USD\)<\/dt><dd>0\.42/);
  assert.match(html, /Input tokens \(includes cache reads\)<\/dt><dd>900/);
  assert.match(html, /Cost \(USD\)<\/dt><dd>Not reported by Codex/);
  assert.doesNotMatch(html.match(/<h3>Codex usage[^]*?<\/section>/)[0], /Cache write tokens/);
});

test("agent.run usage groups by model, skips reused calls and reads a version 1 call as Claude", () => {
  const [claude, codex] = calls;
  const html = activityLogs("run", "", [
    claude,
    {...claude, id: 3, reuses: 1},
    {...claude, id: 4, input: {...claude.input, model: "claude-haiku-5"}, output: {...claude.output, model: "claude-haiku-5", cost_usd: 0.01}},
    {...claude, id: 5, implementation: "agent.run/claude-headless@1",
      input: {model: "claude-opus-5-5", prompt: "v1"},
      output: {outcome: "completed", vendor: "claude", implementation: "agent.run/claude-headless@1", permission_denials: [], usage: {input_tokens: 5}}},
    codex,
    {...codex, id: 6, output: {...codex.output, usage: undefined}},
  ]);
  const page = text(html);
  assert.match(page, /Claude usage · claude-opus-5-5Agent calls2Input tokens1,205/);
  assert.match(page, /Cost \(USD\)0\.42 · reported for 1 of 2 calls/);
  assert.match(page, /Claude usage · claude-haiku-5Agent calls1/);
  assert.match(page, /Codex usage · gpt-6\.2-astraAgent calls2Input tokens \(includes cache reads\)900 · reported for 1 of 2 calls/);
});

test("the call view shows an agent call's vendor and its recorded commands", () => {
  const html = activityLogs("run", "", calls);
  const page = text(html);
  assert.match(page, /VendorClaude/);
  assert.match(page, /VendorCodex/);
  assert.match(page, /Commands/);
  assert.match(page, /make buildran · exit 0/);
  assert.match(page, /make testran · exit 2/);
  assert.match(page, /curl https:\/\/example\.com\/&lt;script&gt;denied/);
  assert.match(page, /rm -rf buildfailed/);
  assert.match(page, /More commands ran than were recorded/);
  assert.doesNotMatch(html, /example\.com\/<script>/);
});

test("an agent call with no recorded input or output takes its vendor from its implementation", () => {
  const [claude, codex] = calls;
  const metadata = {...codex, id: 7, capture: "metadata", input: undefined, output: undefined};
  const running = {...codex, id: 8, state: "running", output: undefined};
  const unrecorded = {...claude, id: 9, capture: "metadata", input: undefined, output: undefined};
  for (const call of [metadata, running]) {
    const page = text(activityLogs("run", "", [call]));
    assert.match(page, /VendorCodex/, "call " + call.id);
    assert.doesNotMatch(page, /VendorClaude|Claude usage/, "call " + call.id);
    assert.match(page, /Codex usage · /, "call " + call.id);
  }
  const page = text(activityLogs("run", "", [unrecorded]));
  assert.match(page, /VendorClaude/);
  assert.match(page, /Claude usage · unknown modelAgent calls1/);
  assert.match(text(activityLogs("run", "", [running])), /Codex usage · gpt-6\.2-astraAgent calls1/);
  assert.match(text(activityLogs("run", "", [metadata])), /Codex usage · unknown modelAgent calls1/);
});

// A model turn of `centurion.turn@1` over `turn.call` (Centurion ADR-0110, change P-96): its metrics are in
// `model_calls`, each with `kind: "model"`; Codex reports no cost (`cost_usd` null, `billing` tokens_only).
function turn(id, vendor, model, usage, cost) {
  return {
    id, activity_id: "turn-" + id, attempt_id: "turn-" + id + "-1", position: 0,
    capability: "turn.call", capability_version: 1, implementation: "turn.call/headless@1",
    rule: "once", state: "finished", capture: "full", started_at_ms: 1000, finished_at_ms: 2000,
    input_digest: "2".repeat(64),
    input: {vendor, model, effort: "low", messages: [], deadline_ms: 60000},
    output: {
      outcome: "completed", content: [{type: "text", text: "teal"}], stop_reason: "end_turn", structured: null,
      model_calls: [{kind: "model", vendor, model, usage, cost_usd: cost,
        billing: cost === null ? "tokens_only" : "cli_reported", latency_ms: 900, backend_version: "1.0"}],
      extras: {},
    },
  };
}

test("usage counts model turns apart from agent calls, by vendor and model", () => {
  const [claude] = calls;
  const html = activityLogs("run", "", [
    claude,
    turn(7, "claude", "sonnet", {input_tokens: 100, output_tokens: 20}, 0.01),
    turn(8, "claude", "sonnet", {input_tokens: 50, output_tokens: 5}, 0.02),
    turn(9, "codex", "gpt-6.2-astra", {input_tokens: 300, output_tokens: 40}, null),
  ]);
  const page = text(html);
  assert.match(page, /Claude usage · claude-opus-5-5Agent calls1/);
  assert.match(page, /Claude usage · sonnetModel calls2Input tokens150Output tokens25/);
  assert.match(page, /Model calls2[^]*?Cost \(USD\)0\.03/);
  assert.match(page, /Codex usage · gpt-6\.2-astraModel calls1Input tokens \(includes cache reads\)300/);
  assert.match(html.match(/<h3>Codex usage[^]*?<\/section>/)[0], /Not reported by Codex/);
  // The agent call's group comes before the model turns' of the same vendor.
  assert.ok(page.indexOf("claude-opus-5-5") < page.indexOf("sonnet"));
});

test("a model turn's call view names its vendor and its kind", () => {
  const page = text(activityLogs("run", "", [turn(7, "codex", "gpt-6.2-astra", {input_tokens: 1}, null)]));
  assert.match(page, /VendorCodex/);
  assert.match(page, /Kindmodel/);
  assert.match(page, /turn\.call\/headless@1 · version 1/);
});

// An `anthropic` turn (Centurion ADR-0116 section 9, change P-110): usage under the turn contract's names, cache tokens
// included, and `cost_usd` at list price (`api_list_price`) or null for a model the price table lacks (`api_unpriced`).
function apiTurn(id, model, usage, cost) {
  const call = turn(id, "anthropic", model, usage, cost);
  call.output.model_calls[0].billing = cost === null ? "api_unpriced" : "api_list_price";
  call.output.model_calls[0].backend_version = "2026-10-21";
  call.output.content = [{type: "opaque", vendor: "anthropic", block: {type: "thinking", thinking: "", signature: "c2ln"}},
    {type: "text", text: "teal"}];
  return call;
}

test("usage counts Anthropic API turns with cache tokens at list price, and an unpriced model is said so", () => {
  const html = activityLogs("run", "", [
    apiTurn(11, "claude-opus-5-5",
      {input_tokens: 100, output_tokens: 20, cache_read_tokens: 4000, cache_write_tokens: 300}, 0.0012),
    apiTurn(12, "claude-opus-5-5",
      {input_tokens: 50, output_tokens: 5, cache_read_tokens: 4300, cache_write_tokens: 0}, 0.0009),
    apiTurn(13, "claude-haiku-5-5", {input_tokens: 10, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0}, null),
  ]);
  const page = text(html);
  assert.match(page, /Anthropic API usage · claude-opus-5-5Model calls2Input tokens150Output tokens25/);
  assert.match(page, /Cache read tokens8,300Cache write tokens300Cost \(USD, list price\)0\.0021/);
  assert.match(page, /Anthropic API usage · claude-haiku-5-5Model calls1/);
  assert.match(html.match(/<h3>Anthropic API usage · claude-haiku-5-5[^]*?<\/section>/)[0],
    /Unpriced: the model is not in Centurion&#x27;s price table|Unpriced: the model is not in Centurion's price table/);
  assert.match(text(activityLogs("run", "", [apiTurn(11, "claude-opus-5-5", {input_tokens: 1}, 0.1)])), /VendorAnthropic API/);
});
