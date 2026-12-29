import assert from "node:assert/strict";
import test from "node:test";
import { decisions } from "../dist/prototype-decisions.js";
import { fakeDaemon } from "./fake-daemon.mjs";
import { runner } from "./fake-centurion.mjs";

test("decisions join exact requests and omit inaccessible runs and sibling summaries", async (t) => {
  const fake = await runner();
  const socket = fake.dir + "/gate.sock";
  const daemon = await fakeDaemon(socket, {
    runs: ["root", "kid"].map((id) => ({
      id,
      root_run_id: "root",
      status: "waiting_user",
    })),
    interactions: {
      root: [
        { type: "question", id: "ask", prompt: "centurion gate phase-0.gate-1" },
        { type: "approval", id: "other", prompt: "centurion gate phase-0.gate-1" },
      ],
    },
  });
  t.after(async () => {
    daemon.close();
    await fake.close();
  });
  const gate = {
    run_id: "root",
    name: "plan",
    key: "phase-0.gate-1",
    summary: "Ready?",
    answers: ["approve", "reject"],
    status: "open",
    opened_at_ms: 1,
  };
  await fake.mode({
    stdout: JSON.stringify({
      format: "centurion.gates.v1",
      root_run_id: "root",
      other_interactions: [],
      gates: [
        gate,
        { ...gate, run_id: "kid", summary: "private" },
        { ...gate, run_id: "hidden", summary: "private" },
        {
          ...gate,
          key: "phase-0.gate-0",
          status: "settled",
          settlement: { decision: "approve", settled_at_ms: 2 },
        },
      ],
    }),
  });
  const source = { socket, scope: "local", centurion: fake };
  await assert.rejects(decisions(source, "hidden"), { code: "not_found" });
  assert.deepEqual(await fake.calls(), []);
  const data = await decisions(source, "root");
  assert.equal(data.store, "ok");
  assert.equal(data.open[0].interaction.id, "ask");
  assert.deepEqual(
    data.pending.map((p) => p.id),
    ["other"],
  );
  assert.equal(data.settled[0].settlement.decision, "approve");
  assert.deepEqual(data.related, [
    { run: "kid", name: "plan", status: "open" },
  ]);
  assert(!JSON.stringify(data).includes("private"));
});

test("a newly requested gate cannot reuse a previous revision's open gate", async (t) => {
  const fake = await runner();
  const socket = fake.dir + "/next.sock";
  const run = { id: "root", root_run_id: "root", status: "waiting_user" };
  const daemon = await fakeDaemon(socket, { runs: [run] });
  t.after(async () => {
    daemon.close();
    await fake.close();
  });
  for (const [seq, name] of [
    [7, "one"],
    [28, "two"],
  ]) {
    run.last_event_sequence = seq;
    daemon.world.interactions.root = [
      { type: "question", id: name, prompt: "centurion gate phase-" + seq + ".gate-0" },
    ];
    await fake.mode({
      stdout: JSON.stringify({
        format: "centurion.gates.v1",
        root_run_id: "root",
        other_interactions: [],
        gates: [
          {
            run_id: "root",
            key: "phase-" + seq + ".gate-0",
            name,
            summary: "Check",
            answers: ["approve"],
            status: "open",
            opened_at_ms: seq,
          },
        ],
      }),
    });
    const data = await decisions(
      { socket, scope: "local", centurion: fake },
      "root",
      async () => new Set(["gate.answer"]),
    );
    assert.equal(data.open[0].interaction.id, name);
    assert.deepEqual(data.open[0].decisions, ["approve"]);
    assert.equal(data.open[0].steer, false);
  }
});

test("the view lists a question's choices, says a question for text asks for text, and says what could not be read", async (t) => {
  const panel = { innerHTML: "", isConnected: true, querySelector: () => ({}), querySelectorAll: () => [] };
  const gate = (name, answers) => ({ gate: { name, key: "phase-0.gate-0", kind: "question", summary: "?", answers, opened_at_ms: 1 },
    interaction: { id: name, type: "question" } });
  const fetched = globalThis.fetch;
  t.after(() => (globalThis.fetch = fetched));
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ run: "r", root: "r", store: "ok", pending: [], settled: [], related: [],
    open: [gate("choices", ["answer", "red", "blue"]), gate("text", ["answer"])], unreadable: "1 gate is <not> shown." }) });
  const { decisionsView } = await import("../prototype/decisions.js");
  await decisionsView(panel, "/", { ref: "r", events: [] }, () => {}, () => "", new AbortController().signal);
  assert.match(panel.innerHTML, /Recorded answers · red · blue</);
  assert.match(panel.innerHTML, /<small>Asks for text<\/small>/);
  assert.doesNotMatch(panel.innerHTML, /Recorded answers · answer/);
  assert.match(panel.innerHTML, /1 gate is &lt;not&gt; shown\./);
});
