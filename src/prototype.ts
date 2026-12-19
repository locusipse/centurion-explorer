import { query, messages, type Run, type RunPage } from "./engine.js";
import { catalog, type BundleSource } from "./bundles.js";
import { recordStage, layoutStages, type Stage, type StageEvent } from "./stages.js";

type Source = { socket: string; scope: string };
type Call = { capability: string; capture: string; input?: Record<string, unknown> };
const cache = new Map<string, Awaited<ReturnType<typeof project>>>();

async function project({socket, scope}: Source, run: Run, bundle: {name:string;version:unknown}|undefined) {
  const stages = new Map<string, Stage>();
  const events = [];
  let title=bundle?.name || run.definition_id;
  const signal = AbortSignal.timeout(8000);
  for await (const msg of messages(socket, scope, "run.follow",
    { run_id:run.id, after_sequence:0, until_settled:true }, signal)) {
    if (msg.type === "end") break;
    if (msg.type !== "event") continue;
    const e = msg.data as StageEvent & {created_at:string};
    const wf=e.payload?.workflow as {name?:string}|undefined;
    if(e.type==="workflow.started" && wf?.name) title=wf.name;
    recordStage(stages,e);
    events.push({seq:e.sequence,kind:e.type,key:e.command_key,at:Date.parse(e.created_at)});
    if (e.sequence >= run.last_event_sequence) break;
  }
  if (!stages.size || events.length !== run.last_event_sequence) throw Error("Incomplete history");
  const lua = bundle ? (await query<BundleSource>(socket,scope,"bundle.get",
    {name:bundle.name,version:bundle.version})).source : "";
  const edges = [];
  const nodes = [];
  for (const {stage:t,position,parents} of layoutStages([...stages.values()])) {
    for (const from of parents) edges.push({from,to:t.id});
    const first=t.first.sequence, last=t.last.sequence;
    let input;
    if (t.activity) {
      const {calls} = await query<{calls:Call[]}>(socket,scope,"run.effects",
        {run_id:run.id,activity_id:t.activity});
      const data = calls.find(c=>c.capture==="full" && c.capability==="agent.run")?.input;
      if (data && typeof data.prompt==="string") {
        const {prompt,vendor,model,effort}=data;
        input={prompt,vendor,model,effort};
      }
    } else if (t.id==="workflow.started" && run.input!=null) {
      input={prompt:typeof run.input==="string"?run.input:JSON.stringify(run.input,null,2)};
    }
    const failure=t.last.payload?.error as {code?:string;message?:string}|undefined;
    const error=failure && typeof failure.message==="string" ? {code:failure.code,message:failure.message}:undefined;
    const group=t.kind==="children" ? {count:t.first.payload?.item_count,completed:t.last.payload?.succeeded,failed:t.last.payload?.failed}:undefined;
    nodes.push({error,group,id:t.id,kind:t.kind,name:t.name,label:t.name,status:t.status,first,last,
      x:position.x,y:position.y,time:events[last-1].at-events[first-1].at,input});
  }
  return {source:run.id,title,product:"Explorer",
    status:run.status[0].toUpperCase()+run.status.slice(1).replaceAll("_"," "),events,nodes,edges,lua,
    initial:(nodes.find(n=>n.input?.model)??nodes[0]).id};
}

export async function liveRuns(src:Source, version:string|null) {
  const {socket,scope}=src;
  const {runs}=await query<RunPage>(socket,scope,"run.list",{status:"all",limit:50});
  const roots=runs.filter(r=>!r.parent_run_id && r.last_event_sequence>0);
  const keys=roots.map(r=>[r.id,r.last_event_sequence,r.status,r.updated_at].join("/"));
  const revision=keys.join(",");
  if (revision===version) return {revision};
  const bundles=await catalog(socket,scope);
  for (const key of cache.keys()) if (!keys.includes(key)) cache.delete(key);
  const data=[];
  for (const [i,r] of roots.entries()) {
    const item=cache.get(keys[i])??await project(src,r,bundles?.find(b=>b.definition_id===r.definition_id));
    if (["completed","failed","cancelled"].includes(r.status)) cache.set(keys[i],item);
    data.push({...item,revision:keys[i]});
  }
  return {revision,data};
}
