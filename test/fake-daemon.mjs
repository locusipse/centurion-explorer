import { once } from "node:events";
import { createServer } from "node:net";

// A protocol-1 stand-in for `centuriond`: the engine's reads Explorer uses (run.get with interactions, run.list,
// bundle.list), Centurion's read of its actors (`centurion.actor.list`) and its four write operations (Centurion ADR-0102).
// A mutation needs a request key; the same key with the same arguments replays the first answer and settles nothing again,
// and the same key with other arguments is `conflict`, as the daemon's request ledger does. Every frame it receives after
// `hello` is kept in `seen`, and every action that reached a run in `settled`.
export const centurionOps = ["centurion.actor.list", "centurion.gate.answer", "centurion.steer", "centurion.spec.send", "centurion.spec.ready"];
export const engineOps = ["run.get", "run.list", "bundle.list"];

export async function fakeDaemon(path, state) {
  const world = { ops: [...engineOps, ...centurionOps], runs: [], interactions: {}, actors: [], ...state };
  const seen = [];
  const settled = [];
  const ledger = new Map();
  const connections = new Set();
  const server = createServer((socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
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
        if (!world.ops.includes(frame.op)) {
          fail("unsupported");
          continue;
        }
        if (frame.op === "run.get") {
          const run = world.runs.find((r) => r.id === frame.args.run_id);
          run ? reply({ run, activities: [], interactions: world.interactions[run.id] ?? [] }) : fail("not_found");
        } else if (frame.op === "run.list") reply({ runs: world.runs, next: null });
        else if (frame.op === "bundle.list") reply({ bundles: [], next: null });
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
  return {
    world,
    seen,
    settled,
    mutations: () => seen.filter((frame) => centurionOps.slice(1).includes(frame.op)),
    close: () => {
      for (const socket of connections) socket.destroy();
      server.close();
    },
  };
}
