import { once } from "node:events";
import { createServer } from "node:net";

// A protocol-1 stand-in for `centuriond`: the engine's reads Explorer uses (run.get with interactions, run.list,
// bundle.list), Centurion's read of its actors (`centurion.actor.list`) and its four write operations.
// A mutation needs a request key; the same key with the same arguments replays the first answer and settles nothing again,
// and the same key with other arguments is `conflict`, as the daemon's request ledger does. Every frame it receives after
// `hello` is kept in `seen`, and every action that reached a run in `settled`.
export const centurionOps = ["centurion.actor.list", "centurion.gate.answer", "centurion.steer", "centurion.spec.send", "centurion.spec.ready"];
export const engineOps = ["run.get", "run.list", "bundle.list"];
// The daemon's own operations. A hold lives no longer than its connection; `retire()` takes the steps of
// the engine's Retiring section: the socket file goes, open follows end with `shutdown`, new requests answer `unavailable`
// with `retiring`, and the connections close after the drain.
export const daemonOps = ["daemon.hold", "daemon.release", "daemon.stop", "run.follow"];
// Centurion's workspace reads, served when the state has a workspace entry: `tree(args)` and `file(args)` give
// `{ result }` or `{ error: { code, details } }`, and `watch(args)` gives the same with `events`, the first events of a watch.
// `emit(event)` sends one more event to every open watch, and `endWatches(reason)` ends them.
export const workspaceOps = ["centurion.workspace.tree", "centurion.workspace.file", "centurion.workspace.watch"];

export async function fakeDaemon(path, state) {
  const world = {
    ops: [...engineOps, ...centurionOps, ...(state?.daemon ? daemonOps : []), ...(state?.workspace ? workspaceOps : [])],
    runs: [], interactions: {}, actors: [], ...state,
  };
  const watches = new Set();
  const seen = [];
  const settled = [];
  const ledger = new Map();
  const connections = new Set();
  const holds = [];
  const follows = new Set();
  let going = false;
  let nextHold = 1;
  const server = createServer((socket) => {
    connections.add(socket);
    // A client that leaves while the fake writes to it is EPIPE: the socket closes, and the fake goes on.
    socket.on("error", () => {});
    socket.on("close", () => {
      connections.delete(socket);
      for (let i = holds.length - 1; i >= 0; i--) if (holds[i].socket === socket) holds.splice(i, 1);
    });
    let pending = Buffer.alloc(0);
    const send = (value) => {
      const bytes = Buffer.from(JSON.stringify(value));
      const header = Buffer.alloc(4);
      header.writeUInt32BE(bytes.length);
      socket.write(Buffer.concat([header, bytes]));
    };
    socket.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE()) {
        const end = 4 + pending.readUInt32BE();
        const frame = JSON.parse(pending.subarray(4, end));
        pending = pending.subarray(end);
        if (frame.type === "hello") {
          send({ type: "welcome", protocol: 1, ops: world.ops });
          continue;
        }
        seen.push({ op: frame.op, args: frame.args });
        const reply = (result) => send({ type: "response", id: frame.id, result });
        const fail = (code, details) => send({ type: "response", id: frame.id, error: { code, message: code, ...(details ? { details } : {}) } });
        if (going) {
          fail("unavailable", { reason: "retiring" });
          continue;
        }
        if (!world.ops.includes(frame.op)) {
          fail("unsupported");
          continue;
        }
        if (frame.op === "daemon.hold") {
          const id = "hold-" + nextHold++;
          holds.push({ id, reason: frame.args?.reason, socket });
          state?.onEvent?.({ event: "hold", hold_id: id, reason: frame.args?.reason });
          reply({ hold_id: id });
        } else if (frame.op === "daemon.release") {
          const index = holds.findIndex((hold) => hold.id === frame.args?.hold_id && hold.socket === socket);
          if (index < 0) fail("not_found");
          else {
            holds.splice(index, 1);
            state?.onEvent?.({ event: "release", hold_id: frame.args.hold_id });
            reply({ released: true });
          }
        } else if (frame.op === "daemon.stop") {
          reply({ retiring: true });
          retire();
        } else if (frame.op === "run.follow") {
          // Nothing more happens to the run: the follow stays open until the daemon retires or the client goes.
          follows.add({ socket, id: frame.id });
          state?.onEvent?.({ event: "follow" });
        } else if (frame.op === "centurion.workspace.tree" || frame.op === "centurion.workspace.file") {
          const answer = world.workspace[frame.op.slice("centurion.workspace.".length)](frame.args);
          answer.error ? fail(answer.error.code, answer.error.details) : reply(answer.result);
        } else if (frame.op === "centurion.workspace.watch") {
          const answer = world.workspace.watch(frame.args);
          if (answer.error) fail(answer.error.code, answer.error.details);
          else {
            const watch = { socket, id: frame.id };
            watches.add(watch);
            socket.on("close", () => watches.delete(watch));
            for (const data of answer.events) send({ type: "event", id: frame.id, data });
          }
        } else if (frame.op === "run.get") {
          const run = world.runs.find((r) => r.id === frame.args.run_id);
          run ? reply({ run, activities: [], interactions: world.interactions[run.id] ?? [] }) : fail("not_found");
        } else if (frame.op === "run.list") reply({ runs: world.runs, next: null });
        else if (frame.op === "bundle.list") reply({ bundles: world.bundles ?? [], next: null });
        else if (frame.op === "bundle.get" && world.bundle) {
          const bundle = world.bundle(frame.args);
          if (bundle) reply(bundle);
          else fail("not_found");
        }
        else if (frame.op === "centurion.actor.list") reply({ actors: world.actors });
        else if (frame.op.startsWith("centurion.")) {
          const { request_key: key, ...args } = frame.args ?? {};
          if (typeof key !== "string" || !key) {
            fail("invalid", { reason: "request_key" });
            continue;
          }
          const body = JSON.stringify([frame.op, args]);
          const earlier = ledger.get(key);
          if (earlier) {
            earlier.body === body ? send({ ...earlier.answer, id: frame.id }) : fail("conflict", { reason: "request_key" });
            continue;
          }
          let answer;
          if (frame.op === "centurion.gate.answer") {
            const run = Object.keys(world.interactions).find((id) => world.interactions[id].some((i) => i.id === args.target));
            if (!run) answer = { type: "response", error: { code: "invalid", message: "not pending", details: { reason: "not_pending" } } };
            else {
              world.interactions[run] = world.interactions[run].filter((i) => i.id !== args.target);
              settled.push({ op: frame.op, args });
              answer = { type: "response", result: { answer_id: "answer-" + settled.length, outcome: "answered" } };
            }
          } else if (world.refuse?.[frame.op]) {
            // A refusal centuriond would give, such as stale_version for a batch on an earlier version: nothing settles.
            const { code, reason } = world.refuse[frame.op];
            answer = { type: "response", error: { code, message: reason, details: { reason } } };
          } else if (frame.op === "centurion.spec.send") {
            settled.push({ op: frame.op, args });
            answer = { type: "response", result: { batch_id: "batch-" + settled.length, comments: args.comments?.length, outcome: "answered" } };
          } else if (frame.op === "centurion.spec.ready") {
            settled.push({ op: frame.op, args });
            answer = { type: "response", result: { verdict_id: "verdict-" + settled.length, blob: args.blob, signalled: true } };
          } else {
            settled.push({ op: frame.op, args });
            answer = { type: "response", result: { note_id: "note-" + settled.length, outcome: "queued" } };
          }
          ledger.set(key, { body, answer });
          send({ ...answer, id: frame.id });
        } else socket.destroy();
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  function retire(drainMs = 0) {
    if (going) return Promise.resolve();
    going = true;
    server.close();
    for (const { socket, id } of [...follows, ...watches]) {
      const bytes = Buffer.from(JSON.stringify({ type: "end", id, reason: "shutdown" }));
      const header = Buffer.alloc(4);
      header.writeUInt32BE(bytes.length);
      if (!socket.destroyed) socket.write(Buffer.concat([header, bytes]));
    }
    return new Promise((resolve) => setTimeout(() => {
      for (const socket of connections) socket.destroy();
      resolve();
    }, drainMs));
  }
  const toWatch = ({ socket, id }, value) => {
    const bytes = Buffer.from(JSON.stringify({ ...value, id }));
    const header = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length);
    if (!socket.destroyed) socket.write(Buffer.concat([header, bytes]));
  };
  return {
    world,
    seen,
    watching: () => watches.size,
    emit: (data) => { for (const watch of watches) toWatch(watch, { type: "event", data }); },
    endWatches: (reason) => {
      for (const watch of watches) toWatch(watch, { type: "end", reason, cursor: 0 });
      watches.clear();
    },
    settled,
    holds,
    retire,
    mutations: () => seen.filter((frame) => centurionOps.slice(1).includes(frame.op)),
    close: () => {
      for (const socket of connections) socket.destroy();
      server.close();
    },
  };
}
