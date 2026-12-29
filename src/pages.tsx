import { LayoutDashboard, History, Layers3, Workflow, ListChecks, PanelLeft } from "lucide-react";
import { Code } from "./code.js";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Detail, RunPage } from "./engine.js";
import { GateCard } from "./gate-card.js";
import type { GatesView } from "./gates.js";

export const statuses = [
  "all",
  "live",
  "pending",
  "runnable",
  "running",
  "waiting_activity",
  "waiting_retry",
  "waiting_user",
  "waiting_children",
  "waiting_timer",
  "waiting_signal",
  "paused",
  "suspended",
  "completed",
  "failed",
  "cancelled",
  "nondeterministic",
];
export const isFinal = (status: string) => ["completed", "failed", "cancelled", "nondeterministic"].includes(status);
const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);
const label = (value: string) => value.replaceAll("_", " ");
function Status({ value }: { value: string }) {
  return (
    <span className="status" data-state={value}>
      {label(value)}
    </span>
  );
}
function Json({ value }: { value: unknown }) {
  return <Code source={JSON.stringify(value, null, 2) ?? ""} language="json" />;
}

export function layout(title: string, body: ReactNode, section: "overview" | "runs" | "bundles" | "evals" = "runs") {
  return (
    "<!doctype html>" +
    renderToStaticMarkup(
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>{title + " · Centurion Explorer"}</title>
          <link rel="stylesheet" href="/workspace-fonts.css" />
          <link rel="stylesheet" href="/style.css" />
        </head>
        <body>
          <a className="skip-nav" href="#workspace">Skip to content</a>
          <div id="tools">
            <template {...{shadowrootmode: "open"}}>
              <link rel="stylesheet" href="/workspace-shell.css" />
              <div id="app" className="hide-ins">
                <aside id="nav" aria-label="Explorer navigation">
                  <div id="brand"><slot name="brand" /></div>
                  <div id="navcontent"><slot name="navigation" /></div>
                </aside>
                <header id="bar">
                  <button className="tool" aria-controls="nav" aria-label="Toggle navigation"><PanelLeft size={17}/></button>
                  <span className="line"/><div className="crumb"><b>{title}</b></div>
                  <span className="space"/><slot name="context"/>
                </header>
                <main role="presentation"><div id="content"><slot /></div></main>
              </div>
            </template>
            <a className="brand" slot="brand" href="/#view=Overview"><span className="logo"><Workflow size={23}/></span><span>Centurion<small>Explorer</small></span></a>
            <nav className="sidebar" slot="navigation" aria-label="Main navigation">
              {([{id:"overview", href:"/#view=Overview", name:"Overview", Icon:LayoutDashboard},
                 {id:"runs", href:"/runs", name:"Run history", Icon:History},
                 {id:"bundles", href:"/#view=Workflows", name:"Workflows", Icon:Layers3},
                 ...(!process.env.EXPLORER_HOSTED_CONFIG &&
                     process.env.EXPLORER_EVAL_WORKBENCH?.startsWith("/") &&
                     process.env.EXPLORER_EVAL_STORE?.startsWith("/")
                   ? [{id:"evals", href:"/#view=Evaluations", name:"Evaluations", Icon:ListChecks}] : [])] as const).map(({id,href,name,Icon}) =>
                <a key={id} href={href} aria-current={section === id ? "page" : undefined}><Icon size={16} aria-hidden="true"/>{name}</a>)}
              <a href="/bundles"><Layers3 size={16} aria-hidden="true"/>Bundle catalog</a>
            </nav>
            <a slot="context" id="context" hidden>Run graph</a>
            <main id="workspace">{body}</main>
          </div>
          <script type="module" src="/workspace-shell.js" />
        </body>
      </html>,
    )
  );
}
export function listing(page: RunPage, status: string, names?: Map<string,string>, bundle?: { label: string; href: string }) {
  const path = bundle ? bundle.href + "/runs" : "/runs";
  return layout(
    bundle ? bundle.label + " runs" : "Runs",
    <>
      {bundle && <a href={bundle.href}>← Bundle source</a>}
      <h1>{bundle ? bundle.label + " runs" : "Workflow runs"}</h1>
      <div className="tools">
        <form action={path}>
          <label>
            Status{" "}
            <select name="status" defaultValue={status}>
              {statuses.map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
          </label>
          <button>Filter</button>
        </form>
        {!bundle && <form action="/runs">
          <label>
            Run ID <input required name="id" placeholder="Exact ID" />
          </label>
          <button>Open run</button>
        </form>}
      </div>
      <RunTable runs={page.runs} names={names} />
      {page.next && (
        <p>
          <a
            href={path + "?" + new URLSearchParams({ status, after: page.next })}
          >
            Older runs →
          </a>
        </p>
      )}
    </>,
  );
}
export function RunTable({runs,names}: {runs: RunPage["runs"]; names?: Map<string,string>}) {
 return runs.length ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Workflow / run ID",
                  "Status",
                  "Created (UTC)",
                  "Updated (UTC)",
                ].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td>
                    <a href={runUrl(r.id)}>
                      {names?.get(r.definition_id) ?? r.definition_id}
                      <small>{r.id}</small>
                    </a>
                  </td>
                  <td>
                    <Status value={r.status} />
                  </td>
                  <td>{r.created_at}</td>
                  <td>{r.updated_at}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No runs on this page.</p>
      );
}
function PendingWork({
  run,
  root,
  activities,
  interactions,
  gates,
  offers,
}: Pick<Detail, "activities" | "interactions"> & { run: string; root: string; gates: GatesView; offers?: ReadonlySet<string> }) {
  const views = gates.state === "ok" ? gates.views : [];
  // A question of this run that waits on a recorded gate is that gate's card; every other question renders as it always did.
  const own = new Map(views.filter((v) => v.interaction && v.gate.run_id === run).map((v) => [v.interaction!.id, v]));
  const others = views.filter((v) => !(v.interaction && v.gate.run_id === run && own.has(v.interaction.id)));
  const failed = gates.state === "error";
  const unreadable = gates.state === "ok" ? gates.unreadable : undefined;
  if (!activities.length && !interactions.length && !others.length && !failed && !unreadable) return null;
  return (
    <section className="pending-work" aria-label="Pending work">
      {interactions.map((item) => {
        const view = own.get(item.id);
        return view ? (
          <GateCard key={item.id} gate={view.gate} interaction={item} root={root} offers={offers} />
        ) : (
          <div key={item.id}>
            <h2>
              {item.type === "approval"
                ? "Awaiting approval"
                : item.type === "choice"
                  ? "Awaiting a choice"
                  : "Awaiting a response"}
            </h2>
            <p>{item.prompt}</p>
            {item.expires_at && <small>Expires {item.expires_at}</small>}
          </div>
        );
      })}
      {others.map(({ gate, interaction }) => (
        <GateCard key={gate.run_id + "/" + gate.key} gate={gate} interaction={interaction} root={root} offers={offers} />
      ))}
      {gates.state === "error" && <p className="gate-error">Gates could not be read from Centurion's store: {gates.message}</p>}
      {unreadable && <p className="gate-error">{unreadable}</p>}
      {activities.map((group, i) => (
        <div key={i}>
          <h2>
            {group.served === false
              ? "Waiting for a worker"
              : "Pending activity"}
          </h2>
          <p>
            <code>{group.type}</code> · {group.activities} pending
          </p>
          {group.served === true && group.served_by === "in_process" && (
            <small>Served by the daemon</small>
          )}
          {group.served === true && group.served_by === "worker" && (
            <small>Served by a remote worker</small>
          )}
        </div>
      ))}
    </section>
  );
}
/** The input's top-level keys and size, so a collapsed input says what it holds. */
export function inputSummary(input: unknown) {
  const size = new TextEncoder().encode(JSON.stringify(input) ?? "").length;
  const bytes = size < 1024 ? size + " bytes" : (size / 1024).toFixed(1) + " KiB";
  if (typeof input !== "object" || input === null || Array.isArray(input)) return "Input (" + bytes + ")";
  const keys = Object.keys(input);
  if (keys.length === 0) return "Input: empty";
  const shown = keys.slice(0, 8).join(", ") + (keys.length > 8 ? ", and " + (keys.length - 8) + " more" : "");
  return "Input: " + shown + " (" + bytes + ")";
}

export function detail({ run, activities, interactions }: Detail, liveTerminals = false, bundle?: { label: string; href: string }, gates: GatesView = { state: "unconfigured" }, offers?: ReadonlySet<string>) {
  return layout(
    run.id,
    <>
      <a href="/runs">← Runs</a>
      <h1>{bundle?.label ?? run.definition_id}</h1>
      <p className="mono">{run.id}</p>
      <p className="run-links">
        {bundle && <a href={bundle.href}>View bundle source →</a>}
        <a href={runUrl(run.id) + "/flow"}>Workflow graph →</a>{" "}
        <a href={runUrl(run.id) + "/logs"}>Activity logs →</a>{" "}
        <a href={runUrl(run.id) + "/workspace"}>Workspace →</a>
        {liveTerminals && <a href={runUrl(run.id) + "/terminals"}>Live terminals →</a>}
      </p>
      {isFinal(run.status) && <form action="/compare" className="tools">
        <input type="hidden" name="left" value={run.id} />
        <label>Compare with run ID <input required name="right" /></label>
        <button>Compare runs</button>
      </form>}
      <section id="overview">
        <Status value={run.status} />
        <PendingWork run={run.id} root={run.root_run_id} activities={activities} interactions={interactions} gates={gates} offers={offers} />
        <dl>
          {bundle && <><dt>Definition ID</dt><dd>{run.definition_id}</dd></>}
          <dt>Created</dt>
          <dd>{run.created_at}</dd>
          <dt>Updated</dt>
          <dd>{run.updated_at}</dd>
          {run.parent_run_id && (
            <>
              <dt>Parent</dt>
              <dd>
                <a href={runUrl(run.parent_run_id)}>{run.parent_run_id}</a>
              </dd>
            </>
          )}
          {run.root_run_id !== run.id && (
            <>
              <dt>Root</dt>
              <dd>
                <a href={runUrl(run.root_run_id)}>{run.root_run_id}</a>
              </dd>
            </>
          )}
        </dl>
        {Object.entries({
          Input: run.input,
          Result: run.result,
          Error: run.error,
          "Pending activities": activities,
          "Pending interactions": interactions,
        }).map(([key, value]) => (
          <details key={key}>
            <summary>{key === "Input" ? inputSummary(value) : key}</summary>
            <Json value={value} />
          </details>
        ))}
      </section>
      {!isFinal(run.status) && (
        <section id="running-now" aria-labelledby="running-now-title" hidden>
          <h2 id="running-now-title">Running now</h2>
          <ul id="running-now-rows" />
        </section>
      )}
      {!isFinal(run.status) && (
        <section id="turns" aria-labelledby="turns-title">
          <h2 id="turns-title">Streaming model turns</h2>
          <p id="turns-state" role="status">
            Reading…
          </p>
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Activity</th>
                <th>Model</th>
                <th>Output tokens</th>
                <th>Writing</th>
                <th>Running for</th>
                <th>Last event</th>
              </tr>
            </thead>
            <tbody id="turns-rows" />
          </table>
          <script type="module" src="/turn-progress.js" />
        </section>
      )}
      <section aria-labelledby="history-title">
        <h2 id="history-title">Event history</h2>
        <p id="connection" role="status">
          Connecting…
        </p>
        <label>
          Filter events{" "}
          <input id="event-filter" placeholder="Type, activity or command" />
        </label>
        <div id="events" tabIndex={0} aria-label="Workflow events" />
        <nav aria-label="Event pages">
          <button id="older" disabled>
            Older events
          </button>
          <button id="newer" disabled>
            Newer events
          </button>
          <button id="latest" disabled>
            Latest events
          </button>
        </nav>
      </section>
      <script type="module" src="/history.js" />
    </>,
  );
}
