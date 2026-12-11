import { originStage, receipt } from "./documents.js";
import { StageDocument } from "./stage-documents.js";
import { Code } from "./code.js";
import { GateCard } from "./gate-card.js";
import type { Gate, Pending } from "./gates.js";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Background,
  Controls,
  MarkerType,
  Position,
  ReactFlow,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./flow.css";
import {
  finalEvents,
  layoutStages,
  recordStage,
  type Stage,
  type StageEvent,
} from "./stages.js";

const mount = document.getElementById("workflow-flow")!;
const runPath = location.pathname.replace(/\/flow$/, "");
const runId = decodeURIComponent(runPath.split("/").at(-1) ?? "");
const pretty = (value: unknown) => <Code source={JSON.stringify(value, null, 2) ?? ""} language="json" />;

interface Call {
  capability: string;
  attempt_id: string;
  capture: string;
  input?: unknown;
  output?: unknown;
  failure?: unknown;
}
function Calls({ activity, sequence }: { activity: string; sequence: number }) {
  const [calls, setCalls] = useState<Call[] | null>();
  useEffect(() => {
    const controller = new AbortController();
    fetch(runPath + "/flow/calls?activity=" + encodeURIComponent(activity), {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw Error();
        const records: Call[] = await res.json();
        if (!controller.signal.aborted) setCalls(records);
      })
      .catch(() => {
        if (!controller.signal.aborted) setCalls(null);
      });
    return () => controller.abort();
  }, [activity, sequence]);
  return (
    <section>
      <h3>Activity calls</h3>
      {calls?.length ? (
        calls.map((call, i) => (
          <details key={i} open={calls.length === 1}>
            <summary>{call.capability}</summary>
            <small>
              Attempt {call.attempt_id} · {call.capture} capture
            </small>
            {["input", "output", "failure"].map(
              (k) =>
                k in call && (
                  <div key={k}>
                    <strong>{k}</strong>
                    {pretty(call[k as keyof Call])}
                  </div>
                ),
            )}
          </details>
        ))
      ) : (
        <p>
          {calls === undefined
            ? "Loading calls…"
            : calls === null
              ? "Calls unavailable."
              : "No calls recorded."}
        </p>
      )}
    </section>
  );
}

function Inspector({ stage, stages, select, close }: {
  stage: Stage; stages: Stage[]; select: (id: string) => void; close: () => void;
}) {
  const runInput = JSON.parse(mount.dataset.input ?? "null");
  const retained = receipt(stage);
  const input =
    stage.input === undefined && stage.first.type === "workflow.started"
      ? runInput
      : stage.input;
  const [pending, setPending] = useState<Pending & { gate?: Gate; offers?: string[] }>();
  const prompt = pending?.prompt;
  const gate = pending?.gate;
  const interaction = stage.first.payload?.interaction_id;
  useEffect(() => {
    if (!interaction) return;
    const controller = new AbortController();
    fetch(runPath + "/flow/interactions", { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const items: (Pending & { gate?: Gate; offers?: string[] })[] = await res.json();
        if (!controller.signal.aborted)
          setPending(items.find((i) => i.id === interaction));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [interaction]);
  return (
    <aside className="stage-inspector" aria-label="Stage details">
      <button aria-label="Close stage details" onClick={close}>
        ×
      </button>
      <small>
        {stage.kind} · {stage.status}
      </small>
      <h2>{stage.name}</h2>
      {retained && <section aria-label="Retained documents">
        <small>Attempt {retained.attempt}</small>
        {(["inputs", "outputs"] as const).map(kind => retained[kind].length > 0 && <section key={kind}>
          <h3>{kind === "inputs" ? "Input documents" : "Output documents"}</h3>
          {retained[kind].map((doc,i) => <StageDocument key={i} doc={doc} select={select}
            origin={kind === "inputs" ? originStage(doc,stage,stages,runInput) : undefined}/>)}
        </section>)}
      </section>}
      {pending && gate && (
        <GateCard gate={gate} interaction={pending} root={mount.dataset.root ?? runId} offers={new Set(pending.offers ?? [])} />
      )}
      {(!retained || input !== undefined) && !(gate && input === undefined) && <><h3>Input</h3>
      {input !== undefined ? (
        pretty(input)
      ) : prompt && !gate ? (
        <p>{prompt}</p>
      ) : (
        <p>No stage input in the recorded events.</p>
      )}</>}
      {stage.activity && (
        <Calls
          key={stage.activity}
          activity={stage.activity}
          sequence={stage.last.sequence}
        />
      )}
      {stage.result !== undefined && (
        <>
          <h3>Result</h3>
          {pretty(stage.result)}
        </>
      )}
      {[
        stage.first,
        ...(stage.first.sequence === stage.last.sequence ? [] : [stage.last]),
      ].map((e) => (
        <section key={e.sequence}>
          <h3>{e.type}</h3>
          <a href={runPath + "#event-" + e.sequence}>Event #{e.sequence}</a>
          {pretty(e.payload)}
        </section>
      ))}
      {stage.activity && (
        <a
          href={
            runPath + "/logs?activity=" + encodeURIComponent(stage.activity)
          }
        >
          View activity calls and captured inputs →
        </a>
      )}
    </aside>
  );
}

function Graph() {
  const model = useRef(new Map<string, Stage>());
  const [stages, setStages] = useState<Stage[]>([]);
  const [selected, select] = useState<string>();
  const [connection, setConnection] = useState("Loading");
  useEffect(() => {
    const stream = new EventSource(runPath + "/events");
    let last = 0,
      target = Infinity,
      runState = "Live",
      terminal = false,
      frame = 0;
    function publish() {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          setStages(Array.from(model.current.values()));
          if (last >= target) setConnection(terminal ? "Finished" : runState);
        });
    }
    stream.addEventListener("snapshot", (e) => {
      target = Number(e.data);
      publish();
    });
    stream.onmessage = (e) => {
      const event: StageEvent = JSON.parse(e.data);
      if (event.sequence <= last) return;
      last = event.sequence;
      if (event.type === "workflow.paused") runState = "Paused";
      if (event.type === "workflow.suspended") runState = "Suspended";
      if (["workflow.resumed", "workflow.running", "workflow.runnable"].includes(event.type)) runState = "Live";
      terminal ||= finalEvents.has(event.type);
      recordStage(model.current, event);
      publish();
    };
    stream.onerror = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (stream.readyState === EventSource.CLOSED) {
        unavailable();
        return;
      }
      setConnection(terminal ? "Finished" : "Reconnecting");
    };
    stream.addEventListener("complete", () => {
      stream.close();
      terminal = true;
      publish();
    });
    function unavailable() {
      stream.close();
      cancelAnimationFrame(frame);
      frame = 0;
      model.current.clear();
      setStages([]);
      setConnection("Unavailable");
    }
    stream.addEventListener("unavailable", unavailable);
    return () => {
      stream.close();
      cancelAnimationFrame(frame);
    };
  }, []);
  const current = stages.find((s) => s.id === selected);
  const layout = layoutStages(stages);
  const nodes: Node[] = layout.map(({ stage: s, position }) => ({
    id: s.id,
    position,
    sourcePosition: Position.Bottom,
    targetPosition: Position.Top,
    className: "stage-card" + (s.id === selected ? " inspected" : ""),
    data: {
      label: (
        <button
          className="stage-button"
          aria-pressed={s.id === selected}
          onClick={() => select(s.id)}
        >
          <small>{s.kind}</small>
          <strong>{s.name}</strong>
          <span
            className={
              s.pending && connection === "Live"
                ? "stage-state pulsing"
                : "stage-state"
            }
          >
            {s.status}
          </span>
        </button>
      ),
    },
  }));
  const edges = layout.flatMap(({ stage, parents }) =>
    parents.map((source) => ({
      id: JSON.stringify([source, stage.id]),
      source,
      target: stage.id,
      markerEnd: { type: MarkerType.ArrowClosed },
    })),
  );
  return (
    <>
      <div className="flow-caption">
        <span>Recorded execution order</span>
        <strong
          role="status"
          className={connection === "Live" ? "stage-state pulsing" : ""}
        >
          {connection}
        </strong>
      </div>
      <div className="flow-layout">
        <div className="flow-canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodesDraggable={false}
            nodesConnectable={false}
            onNodeClick={(_, node) => select(node.id)}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            minZoom={0.1}
            aria-label="Recorded workflow stages"
          >
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        {current && (
          <Inspector
            stages={stages}
            select={select}
            key={current.id}
            stage={current}
            close={() => select(undefined)}
          />
        )}
      </div>
    </>
  );
}
createRoot(mount).render(<Graph />);
