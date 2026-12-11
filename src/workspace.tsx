import { layout } from "./pages.js";
import { annotateCommands } from "./gates.js";
import { conductorView, specLines, type ConductorView, type Pinned, type SpecRead, type SpecVersion } from "./spec-data.js";
import { groupByWriter, type Entry, type WorkspaceView } from "./workspace-data.js";
import { atQuery, type At, type FileRead, type LiveTree, type TreeRead, type VersionTree, type WorkspaceFile } from "./workspace-live.js";

const runUrl = (id: string) => "/runs/" + encodeURIComponent(id);
const pageUrl = (view: { run: string }) => runUrl(view.run) + "/workspace";
const selectUrl = (view: { run: string }, entry: Entry) =>
  pageUrl(view) + "?" + new URLSearchParams({ run: entry.run, key: entry.key });

const statusNames: Record<string, string> = {
  A: "Added",
  M: "Modified",
  D: "Deleted",
  T: "Type changed",
  "?": "Untracked",
};

const when = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
const named = (entry: Entry) => (entry.label ? entry.label : "(no label)");

/** Which entry to show: the one the query names, matched against the entries read, else the latest. */
export function select(entries: Entry[], run: string | null, key: string | null) {
  if (run !== null && key !== null) {
    const found = entries.find((entry) => entry.run === run && entry.key === key);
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
  const { snapshot } = entry;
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
        <dt>Key</dt>
        <dd className="mono">{entry.key}</dd>
        <dt>Base commit</dt>
        <dd className="mono">{snapshot.base_commit}</dd>
        <dt>Head</dt>
        <dd className="mono">{snapshot.head}</dd>
        <dt>Digest</dt>
        <dd className="mono">{entry.sha256}</dd>
      </dl>
      {snapshot.truncated && (
        <p role="note" className="workspace-note">
          This snapshot was cut at a size limit. The file list or the diff is incomplete.
        </p>
      )}
      {snapshot.files.length ? (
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
              {snapshot.files.map((file, i) => (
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
      <Diff text={snapshot.diff} />
    </section>
  );
}

function Earlier({ entries, shown, view }: { entries: Entry[]; shown: Entry; view: WorkspaceView }) {
  const others = entries.filter((entry) => entry !== shown);
  if (!others.length) return null;
  // The snapshots are grouped by the run that took them, the group of the newest first and each group newest first.
  const groups = groupByWriter(others)
    .map((group) => ({ run: group.run, entries: [...group.entries].reverse() }))
    .sort((a, b) => b.entries[0].at - a.entries[0].at);
  const several = groups.length > 1;
  return (
    <section aria-labelledby="earlier-title">
      <h2 id="earlier-title">Other snapshots</h2>
      {groups.map((group) => (
        <div key={group.run} data-writer={group.run}>
          {several && (
            <h3>
              {group.run === view.root ? "Run " : "Child run "}
              <a href={runUrl(group.run)} className="mono">{group.run}</a>
            </h3>
          )}
          <ul>
            {group.entries.map((entry) => (
              <li key={entry.run + "/" + entry.key}>
                <a href={selectUrl(view, entry)}>{named(entry)}</a>{" "}
                <small>
                  {when(entry.at)}
                  {entry.run !== view.root && !several && " · child run " + entry.run}
                  {" · " + entry.snapshot.files.length + (entry.snapshot.files.length === 1 ? " file" : " files")}
                </small>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

const kindNames: Record<string, string> = { delete: "Delete", insert: "Insert", replace: "Replace", remark: "Remark" };
const verdictNames: Record<string, string> = { applied: "Applied", declined: "Declined", answered: "Answered" };

const rangeText = (lines: { start: number; end: number }) =>
  lines.start === lines.end ? "line " + lines.start : "lines " + lines.start + " to " + lines.end;

/** One comment with the answer it got. Every text in it was written by a person or an agent and renders as text. */
function Comment({ pin, stale }: { pin: Pinned; stale: boolean }) {
  const { comment } = pin;
  const { answer } = comment;
  return (
    <li className="spec-comment" data-comment={comment.id} data-kind={comment.kind} data-verdict={answer?.verdict}>
      <p>
        <strong>{kindNames[comment.kind]}</strong> on {rangeText(comment.lines)}
        {comment.requirement_id && (
          <>
            {" "}
            about <span className="mono">{comment.requirement_id}</span>
          </>
        )}{" "}
        <small>
          comment <span className="mono">{comment.id}</span>
        </small>
      </p>
      <pre className="spec-text spec-quote" aria-label="Quote">{comment.quote}</pre>
      {comment.text && <p className="spec-text">{comment.text}</p>}
      {comment.replacement !== undefined && (
        <>
          <p>Proposed replacement:</p>
          <pre className="spec-text spec-replacement" aria-label="Replacement">{comment.replacement}</pre>
        </>
      )}
      {answer ? (
        <p className="spec-text spec-answer">
          <strong>{verdictNames[answer.verdict]}</strong> in revision {answer.revision}. {answer.text}
        </p>
      ) : (
        <p role="note" className="workspace-note">Not answered yet.</p>
      )}
      {pin.pinnedRevision === undefined ? (
        <p role="note" className="workspace-note">
          This comment is pinned to a version of the spec that the store does not hold, so its lines cannot be checked.
        </p>
      ) : (
        stale && (
          <p role="note" className="workspace-note">
            Stale pin: this comment was made on revision {pin.pinnedRevision}, an earlier version than the one shown. Its
            line numbers are not the lines above.
          </p>
        )
      )}
      {pin.quoteHolds === false && (
        <p role="note" className="workspace-note">
          The quote is not the text of those lines in the version the comment names.
        </p>
      )}
    </li>
  );
}

function Batch({ held }: { held: ConductorView["batches"][number] }) {
  const { batch } = held;
  return (
    <li className="spec-revision" data-batch={batch.batch_id}>
      <h4>
        Batch <small className="mono">{batch.batch_id}</small>
      </h4>
      <p>
        {batch.comments.length} {batch.comments.length === 1 ? "comment" : "comments"} from{" "}
        <span className="mono">{batch.by_claimed}</span> ({batch.actor_kind}, as claimed; Centurion does not check it) on
        revision {held.comments[0]?.pinnedRevision ?? "?"}, sent {when(batch.sent_at_ms)}.
        {!held.answered && " The revision loop has not answered it."}
      </p>
      <ul className="spec-comments">
        {held.comments.map((pin) => (
          <Comment key={pin.comment.id} pin={pin} stale={pin.older} />
        ))}
      </ul>
    </li>
  );
}

/**
 * Drafting a batch on the latest version (Explorer ADR 0001 section 7), offered with the `comment` grant. The form is shown by
 * `/spec-drafts.js`, which keeps each draft in the tab's sessionStorage with the version it was made on (conductor run,
 * revision, blob) and lists them; nothing leaves the browser until the person opens the review page and confirms the batch.
 * A draft on an earlier version is flagged stale and can only be discarded.
 */
function Drafts({ held, latest, run, root }: { held: ConductorView; latest: SpecVersion; run: string; root: string }) {
  return (
    <section className="spec-drafts" aria-label="Draft comments" data-drafts="" data-root={root} data-conductor={held.conductor_run_id}
      data-revision={latest.revision} data-blob={latest.blob} data-lines={latest.lines}>
      <h4>Draft comments</h4>
      <p className="spec-drafts-noscript">Drafting comments needs JavaScript: the drafts stay in this tab until you send them.</p>
      <form className="spec-draft" hidden>
        <p>
          A draft stays in this tab, on revision {latest.revision}, until you send the batch. Closing the tab discards it.
        </p>
        <label>
          Kind{" "}
          <select name="kind">
            <option value="remark">Remark</option>
            <option value="replace">Replace</option>
            <option value="insert">Insert</option>
            <option value="delete">Delete</option>
          </select>
        </label>
        <label>
          First line <input type="number" name="start" min={1} max={latest.lines} required />
        </label>
        <label>
          Last line <input type="number" name="end" min={1} max={latest.lines} />
        </label>
        <label>
          Comment <textarea name="text" maxLength={2048} rows={2} />
        </label>
        <label>
          Replacement (insert and replace) <textarea name="replacement" maxLength={4096} rows={2} />
        </label>
        <button type="submit">Add draft</button>
        <p role="status" className="spec-draft-status" />
      </form>
      <ol className="spec-draft-list" />
      <form className="spec-send" method="get" action={runUrl(run) + "/actions"} hidden>
        <input type="hidden" name="action" value="spec.send" />
        <input type="hidden" name="conductor" value={held.conductor_run_id} />
        <input type="hidden" name="blob" value={latest.blob} />
        <input type="hidden" name="comments" value="" />
        <button type="submit">Review and send the batch…</button>
      </form>
    </section>
  );
}

/** Marking the latest version ready (Centurion ADR-0102 section 3), offered with the `ready` grant: the review page confirms. */
function Ready({ held, latest, run }: { held: ConductorView; latest: SpecVersion; run: string }) {
  return (
    <form className="spec-ready" method="get" action={runUrl(run) + "/actions"}>
      <input type="hidden" name="action" value="spec.ready" />
      <input type="hidden" name="conductor" value={held.conductor_run_id} />
      <input type="hidden" name="blob" value={latest.blob} />
      <button type="submit">Mark revision {latest.revision} ready…</button>{" "}
      <small>The spec gate still waits for approve or reject.</small>
    </form>
  );
}

function Conductor({ held, offers, view }: { held: ConductorView; offers: ReadonlySet<string>; view: WorkspaceView }) {
  const { latest } = held;
  // The comments of the latest version appear on their lines. An older batch is listed below, with its stale-pin flag.
  const inline = new Map<number, Pinned[]>();
  for (const batch of held.batches)
    for (const pin of batch.comments)
      if (!pin.older && pin.quoteHolds !== false)
        inline.set(pin.comment.lines.end, [...(inline.get(pin.comment.lines.end) ?? []), pin]);
  return (
    <section aria-label={"Conductor " + held.conductor_run_id} className="spec-conductor" data-conductor={held.conductor_run_id}>
      <h3>
        Conductor <a href={runUrl(held.conductor_run_id)} className="mono">{held.conductor_run_id}</a>
      </h3>
      {latest ? (
        <>
          <dl>
            <dt>Path</dt>
            <dd className="mono">{latest.path}</dd>
            <dt>Version</dt>
            <dd>
              Revision {latest.revision} of {held.versions.length} recorded
            </dd>
            <dt>Blob</dt>
            <dd className="mono">{latest.blob}</dd>
            <dt>Size</dt>
            <dd>
              {latest.bytes} bytes, {latest.lines} {latest.lines === 1 ? "line" : "lines"}
            </dd>
            <dt>Recorded</dt>
            <dd>{when(latest.recorded_at_ms)}</dd>
          </dl>
          <div className="scroll">
            <table className="spec-lines" aria-label="Spec lines">
              <tbody>
                {specLines(latest.text).flatMap((line, i) => {
                  const number = i + 1;
                  return [
                    <tr key={"l" + number} id={"spec-line-" + number}>
                      <td className="spec-number">{number}</td>
                      <td className="mono spec-line">{line}</td>
                    </tr>,
                    ...(inline.get(number) ?? []).map((pin) => (
                      <tr key={"c" + pin.batch.batch_id + "/" + pin.comment.id} className="spec-inline">
                        <td />
                        <td>
                          <ul className="spec-comments">
                            <Comment pin={pin} stale={false} />
                          </ul>
                        </td>
                      </tr>
                    )),
                  ];
                })}
              </tbody>
            </table>
          </div>
          {offers.has("ready") && <Ready held={held} latest={latest} run={view.run} />}
          {offers.has("comment") && <Drafts held={held} latest={latest} run={view.run} root={view.root} />}
        </>
      ) : (
        <p role="note" className="workspace-note">
          The store holds comments for this conductor but no version of the spec, so none is shown.
        </p>
      )}
      {held.batches.length > 0 && (
        <>
          <h4>Comment batches</h4>
          <ul className="spec-revisions">
            {held.batches.map((batch) => (
              <Batch key={batch.batch.batch_id} held={batch} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** The spec record of the root run, read from Centurion's store through `centurion annotate history` (ADR-0092 section 9). */
function Spec({ read, view, offers }: { read: SpecRead; view: WorkspaceView; offers: ReadonlySet<string> }) {
  const held = read.state === "ok" ? read.history.conductors.map(conductorView) : [];
  const drafting = offers.has("comment");
  return (
    <section aria-labelledby="spec-title" className="spec">
      <h2 id="spec-title">Spec</h2>
      {read.state === "unconfigured" ? (
        <p role="note" className="workspace-note">
          Spec data comes from Centurion's store and is not configured: set <code>EXPLORER_CENTURION</code> to the
          Centurion program and <code>EXPLORER_CENTURION_STORE</code> to the store's absolute path.
        </p>
      ) : read.state === "error" ? (
        <p role="note" className="workspace-note">
          The spec record of the root run could not be read from Centurion's store. {read.message}
        </p>
      ) : held.length === 0 ? (
        <p role="note" className="workspace-note">
          Centurion's store holds no spec data for run <span className="mono">{view.root}</span>.
        </p>
      ) : (
        <>
          <p>
            This is what Centurion's store holds of run <span className="mono">{view.root}</span>: each conductor's latest
            version of the spec, and the comments sent on it with their answers. Text in a spec and in comments may be
            untrusted.
          </p>
          <p>
            {drafting
              ? "Draft comments under a version and send them as one batch, or run these where Centurion runs:"
              : "Explorer offers no comment form here. Run these where Centurion runs:"}
          </p>
          <ul className="annotate-commands">
            {annotateCommands(view.root).map(({ label, command }) => (
              <li key={label}>
                {label}
                <pre><code>{command}</code></pre>
              </li>
            ))}
          </ul>
          {held.map((each) => (
            <Conductor key={each.conductor_run_id} held={each} offers={offers} view={view} />
          ))}
          {!drafting && (
            <p>
              Comments are drafted and sent from Explorer only locally, with the action route on (<code>EXPLORER_ACTIONS=1</code>)
              and the <code>comment</code> grant for Explorer's actor.
            </p>
          )}
          {drafting && <script type="module" src="/spec-drafts.js" />}
        </>
      )}
    </section>
  );
}

/** The live part of the page (Explorer ADR 0003): present only when the daemon lists Centurion's workspace operations. */
export interface LivePart {
  /** The tree the daemon gave, live or at the version `at` names. */
  tree: TreeRead;
  at?: At;
}

const fileUrl = (run: string, path: string, at?: At) =>
  runUrl(run) + "/workspace/file?" + new URLSearchParams({ path, ...(at ? { at: atQuery(at) } : {}) });
const versionUrl = (run: string, at?: At) => pageUrl({ run }) + (at ? "?" + new URLSearchParams({ at: atQuery(at) }) : "") + "#files-title";

const liveKinds: Record<string, string> = { file: "File", symlink: "Symbolic link", missing: "Deleted (tracked)" };

/** Why the daemon gave no tree or no file: each refusal is a note on the page (Explorer ADR 0003 section 5). */
export function refusalNote(refused: { code: string; reason?: string; size?: number; message: string }, what: "file" | "tree" = "file") {
  switch (refused.reason) {
    case "path_refused":
      return "This path is refused: it is empty, absolute, longer than 1,024 bytes, holds a NUL, or has a . or .. segment.";
    case "outside_worktree":
      return "This path leads out of the run's worktree, so the daemon does not serve it.";
    case "target_refused":
      return "This path leads to a file the workspace does not show, such as an ignored file or git's own files.";
    case "not_a_file":
      return "This path is not a regular file.";
    case "too_large":
      return "This file is larger than 1 MiB" + (refused.size !== undefined ? " (" + refused.size + " bytes)" : "") + ", and the daemon serves no file that large.";
    case "at":
    case "conductor_required":
      return "The daemon could not open the workspace at this spec version (" + refused.reason + ").";
  }
  if (refused.code === "not_found") return what === "file" ? "This file is not in the workspace." : "The daemon has no workspace for this run.";
  if (refused.code === "refused") return refused.message;
  return "The daemon did not give the " + what + ": " + refused.code + (refused.reason ? " (" + refused.reason + ")" : "") + ".";
}

/** The spec versions the Spec section reads, as links that open the workspace at each one. */
function Versions({ view, at }: { view: WorkspaceView; at?: At }) {
  const spec = view.spec;
  const conductors = spec?.state === "ok" ? spec.history.conductors.filter((each) => each.versions.length > 0) : [];
  if (!conductors.length) return null;
  const several = conductors.length > 1;
  return (
    <nav aria-label="Spec versions" className="workspace-versions">
      <p>Open the workspace as it stood at a recorded spec version, or live:</p>
      <ul>
        <li>{at ? <a href={versionUrl(view.run)}>Live</a> : <strong aria-current="page">Live</strong>}</li>
        {conductors.flatMap((held) =>
          held.versions.map((version) => {
            const here = at?.conductor === held.conductor_run_id && at.revision === version.revision;
            const label = "Revision " + version.revision + (several ? " of conductor " + held.conductor_run_id : "") + ", " + when(version.recorded_at_ms);
            const target = { conductor: held.conductor_run_id, revision: version.revision };
            return (
              <li key={held.conductor_run_id + "/" + version.revision} data-version={atQuery(target)}>
                {here ? <strong aria-current="page">{label}</strong> : <a href={versionUrl(view.run, target)}>{label}</a>}
              </li>
            );
          }),
        )}
      </ul>
    </nav>
  );
}

function LiveFiles({ tree, run }: { tree: LiveTree; run: string }) {
  return (
    <div className="live-tree" data-watch={runUrl(run) + "/workspace/events"} data-files={runUrl(run) + "/workspace/file"} data-state={tree.state}>
      <p role="status" className="live-status">
        {tree.state === "no_worktree" ? "The run has no worktree yet." : "The files of the run's worktree when the page was read."}
      </p>
      {tree.truncated && (
        <p role="note" className="workspace-note">The worktree has more than 10,000 files; the first 10,000 are listed.</p>
      )}
      <div className="scroll">
        <table aria-label="Workspace files">
          <thead>
            <tr>
              <th>Path</th>
              <th>Kind</th>
              <th>Size</th>
              <th>Git</th>
            </tr>
          </thead>
          <tbody className="live-files">
            {tree.files.map((entry) => (
              <tr key={entry.path} data-path={entry.path} data-size={entry.size} data-kind={entry.kind} data-tracked={String(entry.tracked)}
                data-cut={entry.path_truncated ? "" : undefined}>
                <td className="mono">
                  {entry.kind === "missing" || entry.path_truncated ? (
                    entry.path + (entry.path_truncated ? " (path cut)" : "")
                  ) : (
                    <a href={fileUrl(run, entry.path)}>{entry.path}</a>
                  )}
                </td>
                <td>{liveKinds[entry.kind]}</td>
                <td>{entry.kind === "missing" ? "" : entry.size}</td>
                <td>{entry.tracked ? "Tracked" : "Untracked"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="live-empty" hidden={tree.files.length > 0}>No files are listed.</p>
      <script type="module" src="/workspace-watch.js" />
    </div>
  );
}

const baseNotes: Record<VersionTree["base_tree"], string | undefined> = {
  git: undefined,
  not_recorded:
    "The snapshot's base commit is no longer in the repository, so only the spec file and the files the snapshot lists are known.",
  none: "No workspace snapshot was recorded before this version, so only the spec file is known.",
};

function VersionFiles({ tree, run, at }: { tree: VersionTree; run: string; at: At }) {
  return (
    <div className="version-tree" data-at={atQuery(at)}>
      <p>
        The workspace as it stood at revision {tree.at.revision} of <span className="mono">{tree.at.spec_path}</span>, recorded{" "}
        {when(tree.at.recorded_at_ms)} by conductor <a href={runUrl(tree.at.conductor_run_id)} className="mono">{tree.at.conductor_run_id}</a>.
      </p>
      {tree.snapshot ? (
        <p>
          From the snapshot <span className="mono">{tree.snapshot.key}</span> of run{" "}
          <a href={runUrl(tree.snapshot.writer_run_id)} className="mono">{tree.snapshot.writer_run_id}</a>, recorded{" "}
          {when(tree.snapshot.recorded_at_ms)}, on base commit <span className="mono">{tree.snapshot.base_commit}</span>.
          {tree.snapshot.truncated && " It was cut at a size limit, so only the spec file's bytes are recorded."}
        </p>
      ) : null}
      {baseNotes[tree.base_tree] && <p role="note" className="workspace-note">{baseNotes[tree.base_tree]}</p>}
      {tree.truncated && <p role="note" className="workspace-note">More than 10,000 files; the first 10,000 are listed.</p>}
      <div className="scroll">
        <table aria-label="Workspace files at this version">
          <thead>
            <tr>
              <th>Path</th>
              <th>Kind</th>
              <th>Size</th>
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {tree.files.map((entry) => (
              <tr key={entry.path} data-path={entry.path}>
                <td className="mono">
                  {entry.path_truncated ? entry.path + " (path cut)" : <a href={fileUrl(run, entry.path, at)}>{entry.path}</a>}
                  {entry.path === tree.at.spec_path && " (spec)"}
                </td>
                <td>{liveKinds[entry.kind]}</td>
                <td>{entry.size ?? "not recorded"}</td>
                <td>{entry.change === null ? "" : statusNames[entry.change] ?? entry.change}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** The live tree, or the tree at a spec version, read from `centuriond` (Explorer ADR 0003). Reads nothing from disk. */
function Files({ live, view }: { live: LivePart; view: WorkspaceView }) {
  const { tree, at } = live;
  return (
    <section aria-labelledby="files-title" className="workspace-files">
      <h2 id="files-title">{at ? "Files at revision " + at.revision : "Files"}</h2>
      <p>
        Read from the daemon, which confines every path to the run tree's worktree and shows no ignored file. Paths and contents
        come from an agent's files and may be untrusted.
      </p>
      <Versions view={view} at={at} />
      {tree.state === "refused" ? (
        <p role="note" className="workspace-note">{refusalNote(tree, "tree")}</p>
      ) : tree.tree.state === "at_version" ? (
        at ? <VersionFiles tree={tree.tree} run={view.run} at={at} /> : null
      ) : (
        <LiveFiles tree={tree.tree} run={view.run} />
      )}
    </section>
  );
}

const fileNotes: Record<string, string> = {
  not_recorded:
    "Not recorded: the snapshot for this version was cut at a size limit, the change is not in its diff, or the commit it needs is gone, so these bytes are not known.",
  no_snapshot: "No snapshot: no workspace snapshot was recorded before this version, so only the spec file's bytes are known.",
};

function Contents({ file }: { file: Extract<WorkspaceFile, { bytes: number }> }) {
  return (
    <>
      <dl>
        <dt>Size</dt>
        <dd>{file.bytes} bytes</dd>
        <dt>SHA-256</dt>
        <dd className="mono">{file.sha256}</dd>
      </dl>
      {file.encoding === "binary" ? (
        <p role="note" className="workspace-note">This file is not text. Explorer shows its size and digest only.</p>
      ) : (
        <pre className="workspace-file" tabIndex={0} aria-label="Contents">{file.text}</pre>
      )}
    </>
  );
}

/** One file of a run's workspace, live or at a spec version, with the state the daemon gives it. */
export function workspaceFilePage(run: string, path: string, at: At | undefined, read: FileRead) {
  const back = versionUrl(run, at);
  let body;
  if (read.state === "refused") body = <p role="note" className="workspace-note">{refusalNote(read)}</p>;
  else {
    const { file } = read;
    body = (
      <>
        <p className="file-state" data-state={file.state}>
          {file.state === "live"
            ? "Live: the file as it is in the worktree now."
            : file.state === "exact"
              ? file.source === "spec_version"
                ? "Exact: the text of the spec the store recorded for this version."
                : "Exact: the file as git holds it at the snapshot's commit."
              : file.state === "diff_only"
                ? "Diff only: a change that was not committed. The snapshot recorded its diff, not its bytes."
                : fileNotes[file.state]}
        </p>
        {file.path_truncated && <p role="note" className="workspace-note">The path was cut at 1,024 bytes.</p>}
        {"bytes" in file ? <Contents file={file} /> : file.state === "diff_only" ? <Diff text={file.diff} /> : null}
      </>
    );
  }
  return layout(
    "Workspace file",
    <>
      <a href={back}>← Workspace</a>
      <h1>Workspace file</h1>
      <p className="mono workspace-path">{path}</p>
      <p>
        {at ? "At revision " + at.revision + " of conductor " + at.conductor + ". " : ""}Run <a href={runUrl(run)} className="mono">{run}</a>.
        Contents come from an agent's files and may be untrusted.
      </p>
      {body}
    </>,
  );
}

/** A run's workspace: the snapshots Centurion's store holds for its root run, and the spec record. Reads nothing from disk. */
export function workspacePage(view: WorkspaceView, chosen: Entry | undefined, offers: ReadonlySet<string> = new Set(), live?: LivePart) {
  const read = view.snapshots;
  const entries = read.state === "ok" ? read.value : [];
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
      {live && <Files live={live} view={view} />}
      <p>
        {live
          ? "The snapshots below are what Centurion's store recorded of the run tree's workspace."
          : "This is what Centurion's store recorded of the run tree's workspace snapshots, not a live view of its files."}{" "}
        Text in a snapshot comes from the agent's files and may be untrusted.
      </p>
      {view.spec && <Spec read={view.spec} view={view} offers={offers} />}
      {read.state === "unconfigured" ? (
        <section aria-labelledby="snapshots-title">
          <h2 id="snapshots-title">Snapshots</h2>
          <p role="note" className="workspace-note">
            Snapshots come from Centurion's store and are not configured: set <code>EXPLORER_CENTURION</code> to the
            Centurion program and <code>EXPLORER_CENTURION_STORE</code> to the store's absolute path.
          </p>
        </section>
      ) : read.state === "error" ? (
        <section aria-labelledby="snapshots-title">
          <h2 id="snapshots-title">Snapshots</h2>
          <p role="note" className="workspace-note">
            The snapshots of the root run could not be read from Centurion's store. {read.message}
          </p>
        </section>
      ) : chosen ? (
        <>
          <Shown entry={chosen} view={view} />
          <Earlier entries={entries} shown={chosen} view={view} />
        </>
      ) : (
        <section>
          <h2>No snapshot recorded yet</h2>
          <p>
            Centurion's store holds no workspace snapshot for run <span className="mono">{view.root}</span>. A workflow records
            one with <code>wf.changes</code>, before each gate. Specs and the plan appear here as changed files once the
            delivery conductor writes them.
          </p>
        </section>
      )}
    </>,
  );
}
