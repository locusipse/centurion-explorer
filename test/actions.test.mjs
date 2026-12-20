import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import test from "node:test";
import { exportJWK, generateKeyPair } from "jose";
import { actionsEnabled, requestKey } from "../dist/actions.js";
import { messages, mutate, mutationOps, query } from "../dist/engine.js";
import { gateReference } from "../dist/gates.js";
import { routes } from "../dist/server.js";
import { runner } from "./fake-centurion.mjs";
import { fakeDaemon } from "./fake-daemon.mjs";

// The action route (Explorer ADR 0001; spec, "Acting on a run"): its opt-in, the eval launch's protections, the review
// step, idempotency through the review page's nonce, per-action visibility, and 405 on every other route.

const runRecord = (id, root = id, parent = null, status = "waiting_user") => ({
  id, definition_id: "wf", status, parent_run_id: parent, root_run_id: root,
  last_event_sequence: 1, created_at: "t", updated_at: "t", input: null, result: null, error: null,
});
const question = (key, id) => ({ id, type: "question", prompt: gateReference(key), expires_at: null });
const gateRow = (over) => ({
  run_id: "kid", key: "phase-1.gate-0", name: "plan", summary: "Approve the plan?", answers: ["approve", "reject"],
  opened_at_ms: 5, status: "open", ...over,
});
const owner = (grants, principal = "local") => ({ id: 1, kind: "person", name: "owner", principal, bundle: null, grants });
const all = ["comment", "ready", "begin", "gate.answer", "steer", "manage"];

// The spec record of the root: the kid run is the conductor, and it recorded two versions.
const v1 = "# Spec\nAlpha line.\nBeta line.\n";
const v2 = "# Spec\nAlpha line, better.\nBeta <line> & 'more'.\nGamma.\n";
const blob1 = "1".repeat(40);
const blob2 = "2".repeat(40);
const specVersion = (revision, text, blob) => ({ revision, path: "docs/spec.md", blob, bytes: Buffer.byteLength(text),
  lines: text.split("\n").length - 1, text, recorded_at_ms: revision });
const specHistory = (versions = [specVersion(1, v1, blob1), specVersion(2, v2, blob2)]) =>
  ({ format: "centurion.spec.v1", run_id: "$ROOT", conductors: [{ conductor_run_id: "kid", versions, batches: [] }] });

async function start(env, state, gates = [gateRow(), gateRow({ key: "phase-0.gate-0", name: "spec", answers: ["approve", "reject", "revise"] })], spec = specHistory()) {
  const dir = await mkdtemp("/tmp/explorer-act-");
  const socket = join(dir, "d.sock");
  const fake = await runner();
  await fake.mode({ by: {
    gate: { stdout: JSON.stringify({ format: "centurion.gates.v1", root_run_id: "$ROOT", gates, other_interactions: [] }) + "\n" },
    annotate: { stdout: JSON.stringify(spec) + "\n" },
    workspace: { stdout: JSON.stringify({ format: "centurion.workspace.v1", root_run_id: "$ROOT", snapshots: [] }) + "\n" },
  } });
  const daemon = await fakeDaemon(socket, {
    runs: [runRecord("root", "root", null, "waiting_children"), runRecord("kid", "root", "root")],
    interactions: { kid: [question("phase-1.gate-0", "int-plan"), question("phase-0.gate-0", "int-spec")] },
    actors: [owner(all)],
    ...state,
  });
  const port = 20000 + Math.floor(Math.random() * 20000);
  const origin = "http://127.0.0.1:" + port;
  const web = spawn(process.execPath, ["dist/server.js"], {
    env: { ...process.env, PORT: String(port), EXPLORER_SOCKET: socket, EXPLORER_SCOPE: "local", EXPLORER_HOSTED_CONFIG: "",
      EXPLORER_CENTURION: fake.program, EXPLORER_CENTURION_STORE: fake.store, ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (web.exitCode !== null) throw Error("the service exited");
    try {
      await fetch(origin + "/style.css");
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return {
    origin, daemon, fake,
    close: async () => {
      web.kill();
      await once(web, "exit");
      daemon.close();
      await fake.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const form = (fields) => new URLSearchParams(fields).toString();
const post = (web, path, fields, headers = {}) => fetch(web.origin + path, {
  method: "POST", body: typeof fields === "string" ? fields : form(fields),
  headers: { Origin: web.origin, "Content-Type": "application/x-www-form-urlencoded", ...headers },
  redirect: "manual",
});
const hidden = (page) => Object.fromEntries([...page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g)].map((m) => [m[1], m[2]
  .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&")]));
const on = { EXPLORER_ACTIONS: "1" };

// A request with a Host header of our choosing, which fetch does not allow.
const raw = (url, options) => new Promise((resolve, reject) => {
  const req = request(url, options, (res) => {
    res.resume();
    res.on("end", () => resolve(res.statusCode));
  });
  req.on("error", reject);
  req.end(options.body);
});

test("the route exists only locally with EXPLORER_ACTIONS=1, never hosted", () => {
  assert.equal(actionsEnabled({}), false);
  assert.equal(actionsEnabled({ EXPLORER_ACTIONS: "true" }), false);
  assert.equal(actionsEnabled({ EXPLORER_ACTIONS: "1" }), true);
  assert.equal(actionsEnabled({ EXPLORER_ACTIONS: "1", EXPLORER_HOSTED_CONFIG: "/etc/explorer.json" }), false);
});

test("a gate answer: the review page names gate, interaction, run and decision, and its form settles once", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const path = "/runs/kid/actions";
    const response = await fetch(web.origin + path + "?action=gate.answer&interaction=int-plan&decision=approve");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-security-policy"), /form-action 'self'/);
    const page = await response.text();
    for (const fact of ["<dt>Gate</dt><dd><code>plan</code>", "<dt>Interaction</dt><dd><code>int-plan</code>",
      "<dt>Run</dt><dd><code>kid</code>", "<dt>Decision</dt><dd><code>approve</code>"])
      assert.ok(page.includes(fact), fact);
    assert.match(page, /<form action="\/runs\/kid\/actions" method="post">/);
    const fields = hidden(page);
    assert.match(fields.nonce, /^[0-9a-f]{32}$/);
    assert.deepEqual({ ...fields, nonce: undefined }, { action: "gate.answer", interaction: "int-plan", gate: "phase-1.gate-0", decision: "approve", nonce: undefined });
    // Viewing the review page sent nothing.
    assert.deepEqual(web.daemon.mutations(), []);

    // The protections, each refused before anything is sent.
    assert.equal((await post(web, path, fields, { Origin: "" })).status, 403);
    assert.equal((await fetch(web.origin + path, { method: "POST", body: form(fields), headers: { "Content-Type": "application/x-www-form-urlencoded" } })).status, 403);
    assert.equal((await post(web, path, fields, { Origin: "http://127.0.0.1:1" })).status, 403);
    assert.equal((await post(web, path, fields, { Origin: "http://evil.example" })).status, 403);
    const url = new URL(web.origin + path);
    assert.equal(await raw(url, { method: "POST", headers: { Host: "evil.example:" + url.port, Origin: web.origin,
      "Content-Type": "application/x-www-form-urlencoded" }, body: form(fields) }), 403);
    assert.equal(await raw(new URL(web.origin + path + "?action=gate.answer&interaction=int-plan&decision=approve"),
      { method: "GET", headers: { Host: "localhost:" + url.port } }), 403);
    assert.equal((await post(web, path, form(fields), { "Content-Type": "text/plain" })).status, 415);
    assert.equal((await post(web, path, form(fields), { "Content-Type": "multipart/form-data; boundary=x" })).status, 415);
    assert.equal((await post(web, path, { ...fields, reason: "x".repeat(16 * 1024) })).status, 413);
    assert.equal((await post(web, path, { ...fields, nonce: "" })).status, 400);
    assert.equal((await post(web, path, { ...fields, nonce: "z".repeat(32) })).status, 400);
    assert.equal((await post(web, path, { ...fields, extra: "1" })).status, 400);
    assert.equal((await post(web, path, form(fields) + "&decision=reject")).status, 400);
    assert.equal((await post(web, path, { ...fields, action: "interaction.answer" })).status, 400);
    assert.equal((await post(web, path, { ...fields, decision: "revise" })).status, 400);
    // The gate the form names must be the one the store joins with the question.
    assert.equal((await post(web, path, { ...fields, gate: "phase-0.gate-0" })).status, 404);
    assert.equal((await post(web, path, { ...fields, gate: "" })).status, 404);
    assert.deepEqual(web.daemon.mutations(), []);

    // Sent: once, as the configured scope, with the key derived from run, target, action, scope and nonce.
    const first = await post(web, path, fields);
    assert.equal(first.status, 200);
    assert.match(first.headers.get("content-security-policy"), /form-action 'self'/);
    const firstText = await first.text();
    assert.match(firstText, /answer-1/);
    const key = requestKey("kid", "int-plan", "gate.answer", "local", fields.nonce);
    assert.deepEqual(web.daemon.mutations(), [{ op: "centurion.gate.answer", args: { target: "int-plan", decision: "approve", request_key: key } }]);
    assert.equal(web.daemon.settled.length, 1);

    // The same form again (a resubmit, a retry, a double click) is the replay of the first answer.
    const second = await post(web, path, fields);
    assert.equal(second.status, 200);
    assert.match(await second.text(), /answer-1/);
    assert.equal(web.daemon.settled.length, 1);
    assert.deepEqual(web.daemon.mutations().map((frame) => frame.args.request_key), [key, key]);

    // The same key with another body is conflict, shown with its code, and settles nothing.
    const changed = await post(web, path, { ...fields, decision: "reject" });
    assert.equal(changed.status, 409);
    assert.match(await changed.text(), /<code>conflict<\/code>/);
    assert.equal(web.daemon.settled.length, 1);
    // Once settled, the gate has no review page, and a form naming a gate the store does not hold sends nothing.
    assert.equal((await fetch(web.origin + path + "?action=gate.answer&interaction=int-plan&decision=approve")).status, 404);
    assert.equal((await post(web, path, { ...fields, gate: "phase-7.gate-0" })).status, 404);
    assert.equal(web.daemon.mutations().length, 3);
  } finally {
    await web.close();
  }
});

test("a resubmit whose fields were changed after review is conflict, and a steer goes to the root with its note", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const path = "/runs/kid/actions";
    const note = "Stop <b>now</b> & 'rethink'";
    const page = await (await fetch(web.origin + path + "?" + form({ action: "steer", note }))).text();
    assert.ok(page.includes("<dt>Root run</dt><dd><code>root</code>"));
    assert.ok(page.includes("Stop &lt;b&gt;now&lt;/b&gt; &amp; &#x27;rethink&#x27;"));
    assert.doesNotMatch(page, /<b>now<\/b>/);
    const fields = hidden(page);
    assert.equal(fields.note, note);
    assert.equal((await post(web, path, fields)).status, 200);
    const key = requestKey("kid", "root", "steer", "local", fields.nonce);
    assert.deepEqual(web.daemon.mutations().at(-1).args, { run_id: "root", note, request_key: key });
    // The note edited, the nonce kept: the daemon refuses the other body, and the page says so with its code.
    const edited = await post(web, path, { ...fields, note: "Something else" });
    assert.equal(edited.status, 409);
    assert.match(await edited.text(), /<code>conflict<\/code>/);
    assert.equal(web.daemon.settled.length, 1);
    // The note's bounds.
    assert.equal((await fetch(web.origin + path + "?" + form({ action: "steer", note: " " }))).status, 400);
    assert.equal((await fetch(web.origin + path + "?" + form({ action: "steer", note: "a\u0001" }))).status, 400);
  } finally {
    await web.close();
  }
});

test("a form is offered and a POST accepted only for an action Explorer's actor holds", { timeout: 30000 }, async () => {
  const gateAnswer = { action: "gate.answer", interaction: "int-plan", gate: "phase-1.gate-0", decision: "approve", nonce: "a".repeat(32) };
  const specAnswer = { action: "gate.answer", interaction: "int-spec", gate: "phase-0.gate-0", decision: "approve", nonce: "b".repeat(32) };
  const steer = { action: "steer", note: "go", nonce: "c".repeat(32) };
  const cases = [
    // The spec gate needs begin; any other gate gate.answer.
    { actors: [owner(["begin", "steer"])], refused: [gateAnswer], allowed: [specAnswer, steer] },
    { actors: [owner(["gate.answer", "steer"])], refused: [specAnswer], allowed: [gateAnswer, steer] },
    { actors: [owner(["gate.answer", "begin"])], refused: [steer], allowed: [gateAnswer, specAnswer] },
    // An unmapped scope, or one mapped twice, gets nothing; a workflow actor is never Explorer's.
    { actors: [owner(all, "someone-else")], refused: [gateAnswer, specAnswer, steer], allowed: [] },
    { actors: [owner(all), { ...owner(all), id: 2, name: "twin" }], refused: [gateAnswer, steer], allowed: [] },
    { actors: [{ ...owner(all), kind: "workflow", principal: "local" }], refused: [steer], allowed: [] },
  ];
  for (const { actors, refused, allowed } of cases) {
    const web = await start(on, { actors });
    try {
      for (const fields of refused) {
        const { nonce, ...query } = fields;
        const review = await fetch(web.origin + "/runs/kid/actions?" + form(query));
        assert.equal(review.status, 403, JSON.stringify([actors, fields]));
        assert.doesNotMatch(await review.text(), /<form action=/);
        assert.equal((await post(web, "/runs/kid/actions", fields)).status, 403, JSON.stringify([actors, fields]));
      }
      assert.deepEqual(web.daemon.mutations(), []);
      for (const fields of allowed) {
        const { nonce, ...query } = fields;
        assert.equal((await fetch(web.origin + "/runs/kid/actions?" + form(query))).status, 200, JSON.stringify([actors, fields]));
      }
    } finally {
      await web.close();
    }
  }
});

test("the run page and the stage panel offer the gate and steering forms per grant, and a form opens the review page", { timeout: 60000 }, async () => {
  const forms = (page) => [...page.matchAll(/<form class="(gate-[a-z]+)" action="([^"]+)" method="get">/g)].map((m) => m[1] + " " + m[2]);
  const cases = [
    { state: {}, page: ["gate-answer /runs/kid/actions", "gate-steer /runs/kid/actions", "gate-answer /runs/kid/actions", "gate-steer /runs/kid/actions"],
      offers: ["gate.answer", "begin", "steer"] },
    // The spec gate needs begin and the plan gate gate.answer: each card shows only the form its grant allows.
    { state: { actors: [owner(["gate.answer"])] }, page: ["gate-answer /runs/kid/actions"], offers: ["gate.answer"] },
    { state: { actors: [owner(["begin", "steer"])] }, page: ["gate-steer /runs/kid/actions", "gate-answer /runs/kid/actions", "gate-steer /runs/kid/actions"],
      offers: ["begin", "steer"] },
    { state: { actors: [owner(all, "someone-else")] }, page: [], offers: undefined },
    // A daemon that is not centuriond offers nothing, and Explorer asks it for no grants.
    { state: { ops: ["run.get", "run.list", "bundle.list"] }, page: [], offers: undefined },
  ];
  for (const { state, page: expected, offers } of cases) {
    const web = await start(on, state);
    try {
      const page = await (await fetch(web.origin + "/runs/kid")).text();
      assert.deepEqual(forms(page), expected, JSON.stringify(state));
      if (expected.length === 0) assert.match(page, /Explorer cannot answer a gate/);
      const stage = await (await fetch(web.origin + "/runs/kid/flow/interactions")).json();
      for (const id of ["int-plan", "int-spec"]) assert.deepEqual(stage.find((i) => i.id === id).offers, offers, JSON.stringify(state));
      if (state.ops) assert.ok(!web.daemon.seen.some((frame) => frame.op.startsWith("centurion.")));
      assert.deepEqual(web.daemon.mutations(), []);
    } finally {
      await web.close();
    }
  }
  // The answer form, submitted as the browser would (its hidden fields and the button pressed), opens the review page.
  const web = await start(on);
  try {
    const page = await (await fetch(web.origin + "/runs/kid")).text();
    const card = page.slice(page.indexOf('data-gate="plan"'));
    const answer = card.slice(card.indexOf('<form class="gate-answer"'), card.indexOf("</form>"));
    const fields = Object.fromEntries([...answer.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"\/>/g)].map((m) => [m[1], m[2]]));
    const review = await fetch(web.origin + "/runs/kid/actions?" + form({ ...fields, reason: "", decision: "reject" }));
    assert.equal(review.status, 200);
    const text = await review.text();
    assert.ok(text.includes("<dt>Interaction</dt><dd><code>int-plan</code>"));
    assert.ok(text.includes("<dt>Decision</dt><dd><code>reject</code>"));
    const steer = await fetch(web.origin + "/runs/kid/actions?" + form({ action: "steer", note: "look again" }));
    assert.equal(steer.status, 200);
    assert.ok((await steer.text()).includes("<dt>Root run</dt><dd><code>root</code>"));
    assert.deepEqual(web.daemon.mutations(), []);
  } finally {
    await web.close();
  }
  // With actions off, the same daemon and grants give no form and no offers.
  const off = await start({});
  try {
    assert.deepEqual(forms(await (await fetch(off.origin + "/runs/kid")).text()), []);
    const stage = await (await fetch(off.origin + "/runs/kid/flow/interactions")).json();
    assert.ok(stage.every((item) => item.offers === undefined));
    assert.ok(!off.daemon.seen.some((frame) => frame.op.startsWith("centurion.")));
  } finally {
    await off.close();
  }
});

test("without the operation in welcome.ops, for a run the scope cannot read, or for actions not offered, nothing is sent", { timeout: 30000 }, async () => {
  const gateAnswer = { action: "gate.answer", interaction: "int-plan", gate: "phase-1.gate-0", decision: "approve", nonce: "a".repeat(32) };
  // A daemon that is not centuriond lists none of Centurion's operations.
  let web = await start(on, { ops: ["run.get", "run.list", "bundle.list"] });
  try {
    assert.equal((await fetch(web.origin + "/runs/kid/actions?action=gate.answer&interaction=int-plan&decision=approve")).status, 405);
    assert.equal((await post(web, "/runs/kid/actions", gateAnswer)).status, 405);
    assert.ok(!web.daemon.seen.some((frame) => frame.op.startsWith("centurion.")));
  } finally {
    await web.close();
  }
  web = await start(on);
  try {
    assert.equal((await post(web, "/runs/nope/actions", gateAnswer)).status, 404);
    assert.equal((await post(web, "/runs/kid/actions", { ...gateAnswer, interaction: "int-other", gate: "phase-7.gate-0" })).status, 404);
    assert.equal((await post(web, "/runs/kid/actions", { ...gateAnswer, interaction: "-x" })).status, 404);
    // A gate the store does not record is not answered from Explorer, though the engine has a question.
    web.daemon.world.interactions.kid.push({ id: "int-free", type: "question", prompt: "Free text?", expires_at: null });
    assert.equal((await post(web, "/runs/kid/actions", { ...gateAnswer, interaction: "int-free" })).status, 404);
    for (const action of ["", "run.signal", "interaction.answer"]) {
      assert.equal((await post(web, "/runs/kid/actions", { action, nonce: "a".repeat(32) })).status, 400, action);
      assert.equal((await fetch(web.origin + "/runs/kid/actions?action=" + action)).status, 400, action);
    }
    assert.deepEqual(web.daemon.mutations(), []);
    // An interaction that is not pending, under a gate the store holds, is the case of a resubmitted form: centuriond decides,
    // here refusing it, and the page shows its code and reason.
    const stale = await post(web, "/runs/kid/actions", { ...gateAnswer, interaction: "int-other" });
    assert.equal(stale.status, 400);
    assert.match(await stale.text(), /<code>invalid<\/code> \(<code>not_pending<\/code>\)/);
    assert.equal(web.daemon.settled.length, 0);
  } finally {
    await web.close();
  }
});

test("every route but the eval launch and the action route answers 405 to POST; with actions off the action route does too", { timeout: 60000 }, async () => {
  const dirs = [await mkdtemp("/tmp/explorer-wb-"), await mkdtemp("/tmp/explorer-wbs-")];
  const evals = { EXPLORER_EVAL_WORKBENCH: dirs[0], EXPLORER_EVAL_STORE: dirs[1] };
  // Every example is a path its own route matches, and the table names each route once.
  for (const route of routes) assert.ok(route.pattern.test(route.example), route.name);
  assert.equal(new Set(routes.map((route) => route.name)).size, routes.length);
  assert.deepEqual(routes.filter((route) => route.write).map((route) => route.name), ["evals", "actions"]);
  for (const [env, writes] of [[{ ...on, ...evals }, ["evals", "actions"]], [evals, ["evals"]], [{}, []]]) {
    const web = await start(env);
    try {
      for (const route of routes) {
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
          // No content type: a write route refuses the body itself, and so sends and runs nothing.
          const response = await fetch(web.origin + route.example, { method, headers: { Origin: web.origin } });
          const expected = writes.includes(route.name) && method === "POST" ? 415 : 405;
          if (route.name === "evals" && expected === 415) assert.equal(response.status, 400, route.name);
          else assert.equal(response.status, expected, method + " " + route.name + " " + JSON.stringify(env));
          if (response.status === 405) assert.equal(response.headers.get("allow"), writes.includes(route.name) ? "GET, POST" : "GET");
        }
      }
      // A path no route matches takes GET only as well.
      assert.equal((await fetch(web.origin + "/nowhere", { method: "POST", headers: { Origin: web.origin } })).status, 405);
      if (!writes.includes("actions"))
        assert.equal((await fetch(web.origin + "/runs/kid/actions?action=steer&note=x")).status, 404);
      assert.deepEqual(web.daemon.mutations(), []);
    } finally {
      await web.close();
    }
  }
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

test("hosted, the action route does not exist whatever EXPLORER_ACTIONS says", { timeout: 30000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-hosted-");
  const { publicKey } = await generateKeyPair("ES256");
  const policy = join(dir, "policy.json");
  const origin = "https://explorer.example";
  await writeFile(policy, JSON.stringify({
    origin, issuer: "https://id.example", audience: "explorer",
    jwks: { keys: [{ ...(await exportJWK(publicKey)), kid: "k", alg: "ES256" }] },
    tenants: [{ id: "t", socket: join(dir, "d.sock"), members: [{ subject: "s", scope: "local" }] }],
  }));
  const web = await start({ ...on, EXPLORER_HOSTED_CONFIG: policy, EXPLORER_SOCKET: "" });
  try {
    const port = new URL(web.origin).port;
    const at = (path) => new URL("http://127.0.0.1:" + port + path);
    const headers = { Host: "explorer.example", Origin: origin, "Content-Type": "application/x-www-form-urlencoded" };
    assert.equal(await raw(at("/runs/kid/actions"), { method: "POST", headers, body: "action=steer&note=x&nonce=" + "a".repeat(32) }), 405);
    // The GET is no review page: without a token it is the gateway's refusal, as any page is.
    assert.equal(await raw(at("/runs/kid/actions?action=steer&note=x"), { method: "GET", headers: { Host: "explorer.example" } }), 401);
    assert.deepEqual(web.daemon.seen, []);
  } finally {
    await web.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the read client refuses every mutation before it writes to the socket, and mutate refuses reads and keyless calls", { timeout: 10000 }, async () => {
  const dir = await mkdtemp("/tmp/explorer-rc-");
  const socket = join(dir, "d.sock");
  const daemon = await fakeDaemon(socket, {});
  try {
    for (const op of mutationOps) {
      await assert.rejects(query(socket, "local", op, { request_key: "k" }), (error) => error.code === "invalid", op);
      await assert.rejects(messages(socket, "local", op, { request_key: "k" }).next(), (error) => error.code === "invalid", op);
    }
    await assert.rejects(mutate(socket, "local", "run.get", { request_key: "k" }), (error) => error.code === "invalid");
    await assert.rejects(mutate(socket, "local", "centurion.steer", { run_id: "r", note: "n" }), (error) => error.code === "invalid");
    await assert.rejects(mutate(socket, "local", "centurion.steer", { request_key: "k".repeat(129) }), (error) => error.code === "invalid");
    assert.deepEqual(daemon.seen, []);
    // The reads still read, and Centurion's actor list is a read.
    assert.deepEqual(await query(socket, "local", "centurion.actor.list", {}), { actors: [] });
  } finally {
    daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("only the action module sends a mutation", async () => {
  const dir = new URL("../src/", import.meta.url);
  const names = [...mutationOps, "mutate"];
  for (const file of await readdir(dir)) {
    if (!/\.tsx?$/.test(file) || file === "engine.ts" || file === "actions.tsx") continue;
    const source = await readFile(new URL(file, dir), "utf8");
    for (const name of names)
      assert.ok(!new RegExp("\\b" + name.replaceAll(".", "\\.") + "\\b").test(source), file + " names " + name);
  }
  assert.match(await readFile(new URL("actions.tsx", dir), "utf8"), /import \{[^}]*\bmutate\b[^}]*\} from "\.\/engine\.js"/);
});

// The four kinds, as the browser's drafts send them: the quote is not among the fields, Explorer reads it from the version.
const fourKinds = [
  { kind: "delete", start: 4, end: 4, text: "" },
  { kind: "insert", start: 2, end: 2, text: "Say more.", replacement: "Alpha line, better.\nAnd a second." },
  { kind: "replace", start: 3, end: 3, text: "Exact <b>words</b>.", replacement: "Beta line." },
  { kind: "remark", start: 1, end: 2, text: "Is this the right title?" },
];
const batchQuery = (comments, blob = blob2, conductor = "kid") => ({ action: "spec.send", conductor, blob, comments: JSON.stringify(comments) });

test("a batch: the review page names run, conductor, version and every comment with its quote, and its form sends once", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const path = "/runs/kid/actions";
    const review = await fetch(web.origin + path + "?" + form(batchQuery(fourKinds)));
    assert.equal(review.status, 200);
    const page = await review.text();
    for (const fact of ["<dt>Run</dt><dd><code>kid</code>", "<dt>Conductor run</dt><dd><code>kid</code>",
      "<dt>Version</dt><dd><code>revision 2 (docs/spec.md)</code>", "<dt>Blob</dt><dd><code>" + blob2 + "</code>",
      "<dt>Comments</dt><dd><code>4</code>"])
      assert.ok(page.includes(fact), fact);
    // Each quote is the text of its lines in that version; markup a person wrote stays text.
    assert.ok(page.includes('aria-label="Quote">Beta &lt;line&gt; &amp; &#x27;more&#x27;.</pre>'));
    assert.ok(page.includes('aria-label="Quote"># Spec\nAlpha line, better.</pre>'));
    assert.ok(page.includes("Exact &lt;b&gt;words&lt;/b&gt;."));
    assert.doesNotMatch(page, /<b>words<\/b>/);
    const fields = hidden(page);
    assert.deepEqual(Object.keys(fields), ["action", "conductor", "blob", "comments", "nonce"]);
    assert.deepEqual(web.daemon.mutations(), []);

    const first = await post(web, path, fields);
    assert.equal(first.status, 200);
    const sent = await first.text();
    assert.match(sent, /batch-1/);
    // The page that shows it sent clears this version's drafts from the tab.
    assert.ok(sent.includes('data-drafts-sent="" data-root="root" data-conductor="kid" data-blob="' + blob2 + '"'));
    assert.match(sent, /<script type="module" src="\/spec-drafts\.js"><\/script>/);
    const key = requestKey("kid", "kid/" + blob2, "spec.send", "local", fields.nonce);
    const lines = (text) => text.split("\n");
    assert.deepEqual(web.daemon.mutations(), [{ op: "centurion.spec.send", args: {
      run_id: "kid", conductor_run_id: "kid", blob: blob2, request_key: key,
      comments: [
        { id: "c1", kind: "delete", lines: { start: 4, end: 4 }, quote: "Gamma.", text: "" },
        { id: "c2", kind: "insert", lines: { start: 2, end: 2 }, quote: "Alpha line, better.", replacement: "Alpha line, better.\nAnd a second.", text: "Say more." },
        { id: "c3", kind: "replace", lines: { start: 3, end: 3 }, quote: lines(v2)[2], replacement: "Beta line.", text: "Exact <b>words</b>." },
        { id: "c4", kind: "remark", lines: { start: 1, end: 2 }, quote: "# Spec\nAlpha line, better.", text: "Is this the right title?" },
      ] } }]);
    // A resubmit replays; the comments edited under the same nonce are conflict and settle nothing more.
    assert.equal((await post(web, path, fields)).status, 200);
    assert.equal(web.daemon.settled.length, 1);
    const edited = await post(web, path, { ...fields, comments: JSON.stringify(fourKinds.slice(1)) });
    assert.equal(edited.status, 409);
    assert.match(await edited.text(), /<code>conflict<\/code>/);
    assert.equal(web.daemon.settled.length, 1);
  } finally {
    await web.close();
  }
});

test("a batch is refused before sending, with centuriond's code, when it breaks a bound or names an earlier version", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const path = "/runs/kid/actions";
    const nonce = "d".repeat(32);
    const sendAs = (comments, over = {}) => post(web, path, { ...batchQuery(comments), nonce, ...over });
    const remark = (text = "Why?", start = 1) => ({ kind: "remark", start, end: start, text });
    const expect = async (response, status, code) => {
      assert.equal(response.status, status, code);
      assert.ok((await response.text()).includes(code), code);
    };
    // Drafted on revision 1 and sent after revision 2 was recorded: refused, nothing sent, back to the spec.
    const stale = await sendAs([remark()], { blob: blob1 });
    assert.equal(stale.status, 409);
    const staleText = await stale.text();
    assert.match(staleText, /<code>conflict<\/code> \(<code>stale_version<\/code>\)/);
    assert.match(staleText, /href="\/runs\/kid\/workspace"/);
    assert.equal((await fetch(web.origin + path + "?" + form(batchQuery([remark()], blob1)))).status, 409);
    await expect(await sendAs([remark()], { blob: "3".repeat(40) }), 400, "no_version");
    assert.equal((await sendAs([remark()], { conductor: "root" })).status, 404);
    assert.equal((await sendAs([remark()], { blob: "x" })).status, 400);
    await expect(await sendAs(Array.from({ length: 65 }, () => remark())), 400, "too_many_comments");
    await expect(await sendAs(Array.from({ length: 40 }, () => remark("x".repeat(2000)))), 400, "batch_too_large");
    await expect(await sendAs([remark("Past the end", 5)]), 400, "invalid_batch");
    for (const bad of [[], {}, [{ ...remark(), quote: "mine" }], [{ ...remark(), kind: "edit" }], [{ ...remark(), start: 2, end: 1 }],
      [{ kind: "replace", start: 1, end: 1, text: "x" }], [{ ...remark(), replacement: "y" }], [remark("")], [remark("x".repeat(2049))]])
      await expect(await sendAs(bad), 400, "invalid_batch");
    await expect(await post(web, path, { action: "spec.send", conductor: "kid", blob: blob2, comments: "not json", nonce }), 400, "invalid_batch");
    assert.deepEqual(web.daemon.mutations(), []);

    // A large batch within the bounds: its review page is a GET of some 70 KiB, and its form passes the 16 KiB limit.
    const large = Array.from({ length: 30 }, (_, i) => remark("y".repeat(1500) + i));
    const review = await fetch(web.origin + path + "?" + form(batchQuery(large)));
    assert.equal(review.status, 200);
    const fields = hidden(await review.text());
    assert.ok(form(fields).length > 16 * 1024);
    assert.equal((await post(web, path, fields)).status, 200);
    assert.equal(web.daemon.settled.length, 1);
    // Past 192 KiB, the form is refused; other actions keep the 16 KiB limit.
    assert.equal((await post(web, path, { ...fields, comments: "z".repeat(193 * 1024) })).status, 413);
    assert.equal((await post(web, path, { action: "steer", note: "n", nonce, pad: "p".repeat(17 * 1024) })).status, 413);
  } finally {
    await web.close();
  }
});

test("a refusal from centuriond for a batch or a ready is shown with its code, and the drafts are not cleared", { timeout: 30000 }, async () => {
  const web = await start(on, { refuse: { "centurion.spec.send": { code: "conflict", reason: "version_ready" } } });
  try {
    const response = await post(web, "/runs/kid/actions", { ...batchQuery(fourKinds), nonce: "e".repeat(32) });
    assert.equal(response.status, 409);
    const text = await response.text();
    assert.match(text, /<code>conflict<\/code> \(<code>version_ready<\/code>\)/);
    assert.doesNotMatch(text, /data-drafts-sent/);
    assert.equal(web.daemon.settled.length, 0);
  } finally {
    await web.close();
  }
});

test("mark ready: the review page names run, conductor and version, and the form sends the version's ids once", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const path = "/runs/kid/actions";
    const page = await (await fetch(web.origin + path + "?" + form({ action: "spec.ready", conductor: "kid", blob: blob2 }))).text();
    for (const fact of ["<dt>Run</dt><dd><code>kid</code>", "<dt>Conductor run</dt><dd><code>kid</code>",
      "<dt>Version</dt><dd><code>revision 2 (docs/spec.md)</code>", "<dt>Blob</dt><dd><code>" + blob2 + "</code>"])
      assert.ok(page.includes(fact), fact);
    const fields = hidden(page);
    assert.equal((await post(web, path, fields)).status, 200);
    assert.equal((await post(web, path, fields)).status, 200);
    const key = requestKey("kid", "kid/" + blob2, "spec.ready", "local", fields.nonce);
    assert.deepEqual(web.daemon.mutations().map((frame) => frame.args),
      [{ run_id: "kid", conductor_run_id: "kid", blob: blob2, request_key: key }, { run_id: "kid", conductor_run_id: "kid", blob: blob2, request_key: key }]);
    assert.equal(web.daemon.settled.length, 1);
    // An earlier version says what a ready on it does; a version the store lacks is no_version.
    const earlier = await (await fetch(web.origin + path + "?" + form({ action: "spec.ready", conductor: "kid", blob: blob1 }))).text();
    assert.match(earlier, /not the latest: the verdict is recorded and reaches no run/);
    assert.equal((await fetch(web.origin + path + "?" + form({ action: "spec.ready", conductor: "kid", blob: "3".repeat(40) }))).status, 400);
  } finally {
    await web.close();
  }
});

test("the workspace page offers drafting with comment and ready with ready, each only with its grant and operation", { timeout: 60000 }, async () => {
  const offered = (page) => ["spec-draft", "spec-send", "spec-ready"].filter((name) => page.includes('class="' + name + '"'));
  const cases = [
    { env: on, state: {}, forms: ["spec-draft", "spec-send", "spec-ready"] },
    { env: on, state: { actors: [owner(["comment"])] }, forms: ["spec-draft", "spec-send"] },
    { env: on, state: { actors: [owner(["ready", "begin"])] }, forms: ["spec-ready"] },
    { env: on, state: { actors: [owner(all, "someone-else")] }, forms: [] },
    { env: on, state: { ops: ["run.get", "run.list", "bundle.list"] }, forms: [] },
    { env: {}, state: {}, forms: [] },
  ];
  for (const { env, state, forms } of cases) {
    const web = await start(env, state);
    try {
      const page = await (await fetch(web.origin + "/runs/root/workspace")).text();
      assert.deepEqual(offered(page), forms, JSON.stringify([env, state]));
      assert.equal(page.includes('src="/spec-drafts.js"'), forms.includes("spec-draft"));
      if (forms.includes("spec-draft")) {
        // The drafts carry the version they are made on; the send form opens the review page with GET.
        assert.ok(page.includes('data-drafts="" data-root="root" data-conductor="kid" data-revision="2" data-blob="' + blob2 + '" data-lines="4"'));
        assert.match(page, /<form class="spec-send" hidden="" action="\/runs\/root\/actions" method="get">/);
      } else assert.match(page, /EXPLORER_ACTIONS=1/);
      assert.deepEqual(web.daemon.mutations(), []);
    } finally {
      await web.close();
    }
  }
  // The script that keeps the drafts is served, and only as a script.
  const web = await start({});
  try {
    const script = await fetch(web.origin + "/spec-drafts.js");
    assert.equal(script.status, 200);
    assert.match(script.headers.get("content-type"), /javascript/);
    assert.match(await script.text(), /sessionStorage/);
  } finally {
    await web.close();
  }
});

// The review page's button names what it sends, so the page cannot be mistaken for the result.
const reviewPage = async (web, query) => (await fetch(web.origin + "/runs/kid/actions?" + form(query))).text();
const sent = "Nothing has been sent yet.";

test("the review button of a gate answer names the decision and the gate", { timeout: 30000 }, async () => {
  // The store only allows names of [a-z0-9._-], so the gate name is plain text already.
  const web = await start(on, undefined, [gateRow({ name: "release.gate-1" })]);
  try {
    for (const decision of ["approve", "reject"]) {
      const page = await reviewPage(web, { action: "gate.answer", interaction: "int-plan", decision });
      assert.ok(page.includes('<button type="submit">Send ' + decision + " for gate release.gate-1</button>"), decision);
      assert.ok(page.includes(sent));
    }
  } finally {
    await web.close();
  }
});

test("the review button of a steer names the steering note", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const page = await reviewPage(web, { action: "steer", note: "Stop" });
    assert.ok(page.includes('<button type="submit">Send the steering note</button>'));
    assert.ok(page.includes(sent));
  } finally {
    await web.close();
  }
});

test("the review button of a batch counts its comments", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const many = await reviewPage(web, batchQuery(fourKinds));
    assert.ok(many.includes('<button type="submit">Send 4 comments</button>'));
    assert.ok(many.includes(sent));
    const one = await reviewPage(web, batchQuery([fourKinds[3]]));
    assert.ok(one.includes('<button type="submit">Send 1 comment</button>'));
    assert.ok(one.includes(sent));
  } finally {
    await web.close();
  }
});

test("the review button of ready names the version", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const page = await reviewPage(web, { action: "spec.ready", conductor: "kid", blob: blob2 });
    assert.ok(page.includes('<button type="submit">Mark version 2 ready</button>'));
    assert.ok(page.includes(sent));
  } finally {
    await web.close();
  }
});

test("the review button of ready on an earlier version records it, since the verdict reaches no run", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const page = await reviewPage(web, { action: "spec.ready", conductor: "kid", blob: blob1 });
    assert.ok(page.includes('<button type="submit">Record version 1 ready</button>'));
    assert.ok(page.includes("not the latest: the verdict is recorded and reaches no run"));
    assert.ok(page.includes(sent));
  } finally {
    await web.close();
  }
});

test("the review page names its button instead of asking to confirm", { timeout: 30000 }, async () => {
  const web = await start(on);
  try {
    const page = await reviewPage(web, { action: "steer", note: "Stop" });
    assert.ok(page.includes("<p>Check what Explorer will send to Centurion. Nothing has been sent yet.</p>"));
    assert.doesNotMatch(page, /confirm/i);
  } finally {
    await web.close();
  }
});

test("prototype reviews are inert, require the gate's grant and recheck permissions before sending", async (t) => {
  const web = await start({ ...on, EXPLORER_PROTOTYPE: "1" }, { actors: [owner(["begin", "steer"])] });
  t.after(web.close);
  const path = "/runs/kid/actions";
  const headers = { "X-Explorer-Decision": "review" };
  const confirm = { "X-Explorer-Decision": "confirm" };
  const data = await (await fetch(web.origin + "/prototype/decisions?run=kid")).json();
  assert.equal(data.root, "root");
  assert.deepEqual(data.open.map(v => [v.gate.name, v.decisions, v.steer]), [
    ["plan", [], true], ["spec", ["approve", "reject"], true],
  ]);
  const draft = { action: "gate.answer", interaction: "int-spec", decision: "approve" };
  assert.equal((await post(web, path, { ...draft, interaction: "int-plan" }, headers)).status, 403);
  assert.equal((await post(web, path, draft, confirm)).status, 400);
  const { confirmation } = await (await post(web, path, draft, headers)).json();
  assert.equal(confirmation.gate, "phase-0.gate-0");
  web.daemon.world.actors = [owner(["steer"])];
  assert.equal((await post(web, path, confirmation, confirm)).status, 403);
  const note = { action: "steer", note: "Look at <this>\n& review" };
  const review = await (await post(web, path, note, headers)).json();
  assert.deepEqual(review.facts, [["Root run", "root"], ["Note", note.note]]);
  assert.equal((await post(web, path, review.confirmation, headers)).status, 400);
  assert.deepEqual(web.daemon.mutations(), []);
  assert.deepEqual(await (await post(web, path, review.confirmation, confirm)).json(), { accepted: true });
  assert.equal(web.daemon.mutations()[0].args.run_id, "root");
  assert.equal(web.daemon.mutations().length, 1);
});

test("prototype spec offers, pinned quotes and latest-only confirmation respect current grants", async (t) => {
  const history = specHistory();
  history.conductors[0].versions.push(specVersion(3, v2, blob2));
  const web = await start({ ...on, EXPLORER_PROTOTYPE: "1" }, { actors: [owner(["comment", "ready"])] }, [], history);
  t.after(web.close);
  const data = await (await fetch(web.origin + "/prototype/workspace?run=kid")).json();
  assert.deepEqual(data.offers.sort(), ["comment", "ready"]);
  const send = (fields, phase = "review") => post(web, "/runs/kid/actions", fields, { "X-Explorer-Decision": phase });
  const target = { conductor: "kid", blob: blob2, revision: "3" };
  const draft = { ...target, action: "spec.send", comments: JSON.stringify([{ kind: "remark", start: 3, end: 3, text: "Check" }]) };
  const ready = { ...target, action: "spec.ready" };
  for (const fields of [draft, ready]) {
    assert.equal((await send({ ...fields, revision: "2" })).status, 409);
    assert.equal((await send({ ...fields, blob: blob1 })).status, 409);
    assert.equal((await send({ ...fields, blob: blob1, nonce: "a".repeat(32) }, "confirm")).status, 409);
  }
  const review = await (await send(draft)).json();
  assert.match(review.facts.find(([k]) => k === "Version")[1], /revision 3/);
  assert.equal(review.confirmation.revision, "3");
  assert.equal(review.comments[0].quote, "Beta <line> & 'more'.");
  const mark = await (await send(ready)).json();
  web.daemon.world.actors = [owner(["comment"])];
  assert.equal((await send(mark.confirmation, "confirm")).status, 403);
  assert.deepEqual(web.daemon.mutations(), []);
  assert.equal((await send(review.confirmation, "confirm")).status, 200);
  assert.deepEqual(web.daemon.mutations()[0].args.comments, review.comments);
});

test("prototype evaluation history lists only report fields and never launches jobs", async (t) => {
  const dir = await mkdtemp("/tmp/explorer-eval-history-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "workbench.py"), `import sys, json
assert json.load(sys.stdin) == {"op":"list"}
check = {"status":"fail","expected":"completed","actual":"failed","quote":"private"}
job = {"state":"finished","evidence_path":"private","run_ids":{"ordered":"first","parallel":"second"},
       "report":{"status":"incomplete","stages":{"explorer":{"checks":{"walkthrough":{"status":"pass","sha256":"b"*64}}}}}}
print(json.dumps({"runs":[{"id":"result","started_at":"2026-01-01","definition":{"id":"spec","revision":"rev","expected_result":"private"},"report":{"status":"fail","grader_version":1,"stages":{"test":{"status":"fail","checks":{"workflow_status":check}}}}}],"live_jobs":[job,dict(job,state="running"),dict(job,run_ids={})]}))
`);
  const web = await start({ EXPLORER_PROTOTYPE: "1", EXPLORER_EVAL_WORKBENCH: dir, EXPLORER_EVAL_STORE: dir });
  t.after(web.close);
  const path = "/prototype/evaluations";
  const data = await (await fetch(web.origin + path)).json();
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.deepEqual(data.jobs.map(j => [j.canRegrade, j.walkthrough]), [[true, true], [false, false], [false, true]]);
  assert.deepEqual(data.runs[0].stages[0].checks[0], { name: "workflow_status", status: "fail", expected: "completed", actual: "failed" });
  assert.equal((await post(web, path, { op: "run" })).status, 405);
  assert.deepEqual(web.daemon.mutations(), []);
});

test("prototype launches reuse the local eval route and enforce origin and live budget approval", async (t) => {
  const dir = await mkdtemp("/tmp/explorer-eval-launch-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "workbench.py"), `import sys, json
request = json.load(sys.stdin)
if request["op"] == "live_regrade":
    assert request == {"op":"live_regrade","id":"a"*32}
    print(json.dumps({"id":request["id"]}))
    sys.exit()
if request["op"] == "live_start":
    assert request["confirmed"] is True and request["approved_cost_cents"] == 27
else:
    assert request == {"op":"run","revision":"saved"}
print(json.dumps({"id":request["op"]}))
`);
  const web = await start({ EXPLORER_PROTOTYPE: "1", EXPLORER_EVAL_WORKBENCH: dir, EXPLORER_EVAL_STORE: dir });
  t.after(web.close);
  const headers = { "X-Explorer-Evaluation": "launch" };
  const saved = { op: "run", revision: "saved" };
  const live = { op: "live_start", source: "example", profile: "test", revision: "rev", approved_cost_cents: "27" };
  assert.equal((await post(web, "/evals", saved, { ...headers, Origin: "https://example.invalid" })).status, 403);
  assert.equal((await post(web, "/evals", live, headers)).status, 400);
  assert.equal((await post(web, "/evals", { op: "save" }, headers)).status, 404);
  assert.deepEqual(await (await post(web, "/evals", saved, headers)).json(), { id: "run" });
  assert.deepEqual(await (await post(web, "/evals", { ...live, confirmed: "yes" }, headers)).json(), { id: "live_start" });
  const regrade = { op: "live_regrade", id: "a".repeat(32) };
  assert.equal((await post(web, "/evals", { ...regrade, id: "bad" }, headers)).status, 400);
  assert.deepEqual(await (await post(web, "/evals", regrade, headers)).json(), { id: regrade.id });
  assert.equal((await post(web, "/evals", saved)).status, 303);
});

test("inline editing isolates saved results and rejects launches with a save header", async (t) => {
  const dir = await mkdtemp("/tmp/explorer-eval-edit-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "workbench.py"), `import sys, json
request = json.load(sys.stdin)
definition = {"id":"review","kind":"workflow","source":"source","expected_status":"failed","expected_result":{"message":"private"}}
saved = dict(definition, revision="a"*64)
if request == {"op":"list"}:
    print(json.dumps({"sources":["source"],"definitions":[saved],"runs":[]}))
else:
    assert request == {"op":"save","definition":definition}
    print(json.dumps(saved))
`);
  const web = await start({ EXPLORER_PROTOTYPE: "1", EXPLORER_EVAL_WORKBENCH: dir, EXPLORER_EVAL_STORE: dir });
  t.after(web.close);
  const headers = { "X-Explorer-Evaluation": "save" };
  const id = "a".repeat(64);
  const path = web.origin + "/prototype/evaluations";
  const data = await (await fetch(path)).json();
  assert.deepEqual(data.sources, ["source"]);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.equal((await fetch(path + "?edit=" + "b".repeat(64))).status, 404);
  const edit = await fetch(path + "?edit=" + id);
  assert.equal(edit.headers.get("cache-control"), "no-store");
  assert.deepEqual(await edit.json(), { revision:id, expected_result:{message:"private"} });
  const body = { op:"save", id:"review", kind:"workflow", source:"source", expected_status:"failed", expected_result:'{"message":"private"}' };
  assert.equal((await post(web,"/evals",body,{...headers,Origin:"https://other.invalid"})).status,403);
  assert.equal((await post(web,"/evals",{op:"run",revision:id},headers)).status,404);
  assert.equal((await post(web,"/evals",{...body,expected_result:"{"},headers)).status,400);
  assert.deepEqual(await (await post(web,"/evals",body,headers)).json(),{revision:id});
  assert.equal((await post(web,"/evals",body)).status,303);
  assert.deepEqual(web.daemon.mutations(), []);
});
