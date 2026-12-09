import { layout } from "./pages.js";
import type { Entry, WorkspaceView } from "./workspace-data.js";

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);
const pageUrl = (view: { run: string }) => runUrl(view.run) + "/workspace";
const selectUrl = (view: { run: string }, entry: Entry) =>
  pageUrl(view) + "?" + new URLSearchParams({ run: entry.run, call: String(entry.call) });

const statusNames: Record<string, string> = {
  A: "Added",
  M: "Modified",
  D: "Deleted",
  T: "Type changed",
  "?": "Untracked",
};

const errorText: Record<string, string> = {
  no_worktree: "No agent had run when this snapshot was taken, so the run had no worktree to read.",
  git_failed: "Git could not read the run's worktree, so this snapshot holds no files or diff.",
};

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
const named = (entry: Entry) => (entry.label ? entry.label : "(no label)");

/** Which entry to show: the one the query names, else the latest. */
export function select(entries: Entry[], run: string | null, call: string | null) {
  if (run !== null && call !== null && /^[1-9]\d*$/.test(call)) {
    const found = entries.find((entry) => entry.run === run && String(entry.call) === call);
    if (found) return found;
  }
  return entries.at(-1);
}

function Diff({ text }: { text: string }) {
  if (!text) return <p>The diff is empty.</p>;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return (
    <pre className="workspace-diff" tabIndex={0} aria-label="Diff">
      {lines.map((line, i) => (
        <span
          key={i}
          className={
            line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")
              ? "diff-head"
              : line.startsWith("@@")
                ? "diff-hunk"
                : line.startsWith("+")
                  ? "diff-add"
                  : line.startsWith("-")
                    ? "diff-del"
                    : undefined
          }
        >
          {line + "\n"}
        </span>
      ))}
    </pre>
  );
}

function Shown({ entry, view }: { entry: Entry; view: WorkspaceView }) {
  return (
    <section aria-labelledby="snapshot-title">
      <h2 id="snapshot-title">{named(entry)}</h2>
      <dl>
        <dt>Recorded</dt>
        <dd>{when(entry.at)}</dd>
        <dt>Run</dt>
        <dd>
          <a href={runUrl(entry.run)}>{entry.run}</a>
          {entry.run !== view.root && " (child run)"}
        </dd>
        <dt>Call</dt>
        <dd>
          <a href={runUrl(entry.run) + "/logs#call-" + entry.call}>#{entry.call}</a>
        </dd>
        {entry.kind === "snapshot" && (
          <>
            <dt>Base commit</dt>
            <dd className="mono">{entry.snapshot.base_commit}</dd>
            <dt>Head</dt>
            <dd className="mono">{entry.snapshot.head}</dd>
          </>
        )}
      </dl>
      {entry.kind === "snapshot" ? (
        <>
          {entry.snapshot.truncated && (
            <p role="note" className="workspace-note">
              This snapshot was cut at a size limit. The file list or the diff is incomplete.
            </p>
          )}
          {entry.snapshot.files.length ? (
            <div className="scroll">
              <table aria-label="Changed files">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Path</th>
                    <th>Added</th>
                    <th>Removed</th>
                  </tr>
                </thead>
                <tbody>
                  {entry.snapshot.files.map((file, i) => (
                    <tr key={i}>
                      <td>{statusNames[file.status] ?? file.status}</td>
                      <td className="mono">
                        {file.path}
                        {file.path_truncated && " (path cut)"}
                      </td>
                      <td>{file.added}</td>
                      <td>{file.removed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p>No files differ from the base commit in this snapshot.</p>
          )}
          <h3>Diff</h3>
          <Diff text={entry.snapshot.diff} />
        </>
      ) : entry.kind === "error" ? (
        <p role="note" className="workspace-note">
          {errorText[entry.code] ?? "The capability reported an error and recorded no snapshot."}{" "}
          <small>
            Error: <code>{entry.code}</code>
          </small>
        </p>
      ) : entry.kind === "withheld" ? (
        <p role="note" className="workspace-note">
          The snapshot is not shown. {entry.reason}.
        </p>
      ) : entry.kind === "unfinished" ? (
        <p role="note" className="workspace-note">
          This call has not finished (state: {entry.state}), so it recorded no snapshot.
        </p>
      ) : (
        <p role="note" className="workspace-note">
          The recorded output is not a workspace snapshot of the shape Centurion defines, so Explorer does not show it.
        </p>
      )}
    </section>
  );
}

function Earlier({ entries, shown, view }: { entries: Entry[]; shown: Entry; view: WorkspaceView }) {
  const others = entries.filter((entry) => entry !== shown).reverse();
  if (!others.length) return null;
  return (
    <section aria-labelledby="earlier-title">
      <h2 id="earlier-title">Other snapshots</h2>
      <ul>
        {others.map((entry) => (
          <li key={entry.run + "/" + entry.call}>
            <a href={selectUrl(view, entry)}>{named(entry)}</a>{" "}
            <small>
              {when(entry.at)}
              {entry.run !== view.root && " · child run " + entry.run}
              {entry.kind === "snapshot"
                ? " · " + entry.snapshot.files.length + (entry.snapshot.files.length === 1 ? " file" : " files")
                : entry.kind === "error"
                  ? " · error " + entry.code
                  : " · no snapshot"}
            </small>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A run's workspace: the snapshots its `workspace.changes` calls recorded. Reads nothing from disk. */
export function workspacePage(view: WorkspaceView, chosen: Entry | undefined, unsupported = false) {
  return layout(
    "Workspace",
    <>
      <a href={runUrl(view.run)}>← Run overview</a>
      <h1>Workspace</h1>
      <p className="mono">{view.run}</p>
      {view.root !== view.run && (
        <p>
          Part of the run tree of <a href={runUrl(view.root)}>{view.root}</a>.
        </p>
      )}
      <p>
        This is what the run's last workspace snapshots recorded, not a live view of its files. Text in a snapshot comes
        from the agent's files and may be untrusted.
      </p>
      {view.incomplete && (
        <p role="note" className="workspace-note">
          The run list was too long to search to its end, so snapshots from some child runs may be missing.
        </p>
      )}
      {unsupported ? (
        <p>This daemon does not serve the effect log, so no snapshot can be shown.</p>
      ) : chosen ? (
        <>
          <Shown entry={chosen} view={view} />
          <Earlier entries={view.entries} shown={chosen} view={view} />
        </>
      ) : (
        <section>
          <h2>No snapshot recorded yet</h2>
          <p>
            No call to <code>workspace.changes</code> has been recorded in this run tree. A workflow records one with{" "}
            <code>wf.changes</code>, before each gate. Specs and the plan appear here as changed files once the delivery
            conductor writes them.
          </p>
        </section>
      )}
    </>,
  );
}
