import { diffArrays } from "diff";
import { Fragment } from "react";
import { bundleUrl, catalog, type BundleSource } from "./bundles.js";
import { EngineError, query } from "./engine.js";
import { layout } from "./pages.js";
import { highlighted } from "./syntax.js";

type Mode = "split" | "unified";
type Line = { number: number; text: string; sign: "" | "+" | "−" };
type Row = { left?: Line; right?: Line };
type FileState = "Changed" | "Added" | "Removed" | "Unchanged";

// Keep line terminators in the comparison so a missing final newline remains visible.
function lines(source: string) {
  return source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}
function rowsFor(before: string, after: string, mode: Mode): Row[] | undefined {
  if (before.length + after.length > 512 * 1024) return;
  const a = lines(before),
    b = lines(after);
  if (a.length + b.length > 8000) return;
  const changes = diffArrays(a, b, { timeout: 100, maxEditLength: 1500 });
  if (!changes) return;
  const rows: Row[] = [];
  let left = 0,
    right = 0;
  let deletes: Line[] = [],
    adds: Line[] = [];
  function flush() {
    if (mode === "unified") {
      for (const line of deletes) rows.push({ left: line });
      for (const line of adds) rows.push({ right: line });
    } else {
      for (let i = 0; i < Math.max(deletes.length, adds.length); i++)
        rows.push({ left: deletes[i], right: adds[i] });
    }
    deletes = [];
    adds = [];
  }
  for (const change of changes) {
    if (!change.added && !change.removed) flush();
    for (const text of change.value) {
      if (change.added) adds.push({ number: ++right, sign: "+", text });
      else if (change.removed)
        deletes.push({ number: ++left, sign: "−", text });
      else
        rows.push({
          left: { number: ++left, text, sign: "" },
          right: { number: ++right, text, sign: "" },
        });
    }
  }
  flush();
  return rows;
}
function canonicalContract(contract: unknown) {
  return JSON.stringify(
    contract,
    (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, value[key]]),
          )
        : value,
    2,
  );
}

function Content({
  line,
  language,
}: {
  line?: Line;
  language: "lua" | "json";
}) {
  if (!line) return <td />;
  const source = line.text.replace(/\n$/, "");
  const markup = highlighted(source, language);
  return (
    <td
      className={
        "diff-code " + (line.sign === "+" ? "add" : line.sign ? "del" : "")
      }
    >
      <span className="diff-sign">{line.sign}</span>
      {markup === undefined ? (
        <code>{source}</code>
      ) : (
        <code dangerouslySetInnerHTML={{ __html: markup }} />
      )}
      {!line.text.endsWith("\n") && <small> ⏎ No final newline</small>}
    </td>
  );
}

export async function comparisonData(
  socket: string,
  scope: string,
  name: string,
  version: number,
  params: URLSearchParams,
) {
  const versions = ((await catalog(socket, scope)) ?? [])
    .filter((b) => b.name === name)
    .map((b) => b.version)
    .sort((a, b) => a - b);
  const index = versions.indexOf(version);
  const missing = () =>
    new EngineError("not_found", "Bundle or file unavailable");
  if (index < 0) throw missing();
  const left = Number(params.get("left") ?? versions[Math.max(0, index - 1)]);
  const right = Number(
    params.get("right") ?? (index === 0 ? (versions[1] ?? version) : version),
  );
  if (!versions.includes(left) || !versions.includes(right)) throw missing();
  if (versions.length < 2) return null;
  const mode = params.get("view") ?? "split";
  if (mode !== "split" && mode !== "unified") throw missing();
  const selected = params.get("file") ?? "entry";
  const read = (version: number, module?: string) =>
    query<BundleSource>(socket, scope, "bundle.get", { name, version, module });
  const [a, b] = await Promise.all([read(left), read(right)]);
  const contracts = [
    canonicalContract(a.input_contract),
    canonicalContract(b.input_contract),
  ];
  const state = (same: boolean): FileState => (same ? "Unchanged" : "Changed");
  const files: { id: string; label: string; status: FileState }[] = [
    {
      id: "entry",
      label: "Entry script",
      status: state(a.sha256 === b.sha256),
    },
    {
      id: "contract",
      label: "Input contract",
      status: state(contracts[0] === contracts[1]),
    },
  ];
  let before = selected === "contract" ? contracts[0] : a.source;
  let after = selected === "contract" ? contracts[1] : b.source;
  const oldModules = new Set(a.modules),
    newModules = new Set(b.modules);
  for (const module of [...new Set([...a.modules, ...b.modules])].sort()) {
    const id = "module:" + module;
    const old = oldModules.has(module),
      current = newModules.has(module);
    let status: FileState = old ? "Removed" : "Added";
    if ((old && current) || selected === id) {
      const [first, second] = await Promise.all([
        old ? read(left, module) : undefined,
        current ? read(right, module) : undefined,
      ]);
      if (first && second) status = state(first.sha256 === second.sha256);
      if (selected === id) {
        before = first?.source ?? "";
        after = second?.source ?? "";
      }
    }
    files.push({ id, label: module, status });
  }
  const file = files.find((f) => f.id === selected);
  if (!file) throw missing();
  const rows = rowsFor(before, after, mode);
  const language = selected === "contract" ? "json" : "lua";
  return { versions, left, right, mode, selected, files, file, rows, language } as const;
}

export async function bundleComparison(
  socket: string,
  scope: string,
  name: string,
  version: number,
  params: URLSearchParams,
) {
  const home = bundleUrl({ name, version });
  const data = await comparisonData(socket, scope, name, version, params);
  if (!data)
    return layout(
      "Compare versions",
      <>
        <a href={home}>← Bundle source</a>
        <h1>{name}</h1>
        <p>A second visible version is needed for comparison.</p>
      </>,
      "bundles",
    );
  const { versions, left, right, mode, selected, files, file, rows, language } = data;
  const url = (file: string, view: Mode) =>
    home +
    "/compare?" +
    new URLSearchParams({
      left: String(left),
      right: String(right),
      file,
      view,
    });
  function sourceLink(version: number) {
    const target = bundleUrl({ name, version });
    if (selected.startsWith("module:"))
      return (
        target +
        "?" +
        new URLSearchParams({ file: "module", module: selected.slice(7) })
      );
    return target + "?file=" + selected;
  }
  return layout(
    "Compare " + name,
    <>
      <a href={home}>← Bundle source</a>
      <h1>Compare versions</h1>
      <p>{name}</p>
      <form className="tools diff-versions" action={home + "/compare"}>
        {(["left", "right"] as const).map((side, i) => (
          <label key={side}>
            {i ? "Compare" : "Base"} version{" "}
            <select name={side} defaultValue={i ? right : left}>
              {versions.map((v) => (
                <option key={v} value={v}>
                  v{v}
                </option>
              ))}
            </select>
          </label>
        ))}
        <input type="hidden" name="view" value={mode} />
        <button>Compare</button>
      </form>
      <p className="run-links">
        {[left, right].map((v, i) => (
          <a key={i} href={bundleUrl({ name, version: v }) + "/runs"}>
            Runs for v{v}
          </a>
        ))}
      </p>
      <div className="bundle-browser diff-browser">
        <nav aria-label="Compared files">
          <h2>Files</h2>
          {files.map((f) => (
            <a
              key={f.id}
              href={url(f.id, mode)}
              aria-current={f.id === selected ? "page" : undefined}
            >
              <span>
                {f.label}
                <small className="diff-state">{f.status}</small>
              </span>
            </a>
          ))}
        </nav>
        <section className="file-pane">
          <div className="section-line">
            <h2>{file.label}</h2>
            <div className="diff-toggle">
              {(["split", "unified"] as const).map((v) => (
                <a
                  key={v}
                  aria-current={mode === v ? "page" : undefined}
                  href={url(selected, v)}
                >
                  {v === "split" ? "Side by side" : "Unified"}
                </a>
              ))}
            </div>
          </div>
          {!rows ? (
            <p>
              This file exceeds the line comparison limit.{" "}
              {file.status !== "Added" && (
                <a href={sourceLink(left)}>Open v{left} source</a>
              )}{" "}
              {file.status !== "Removed" && (
                <a href={sourceLink(right)}>Open v{right} source</a>
              )}
            </p>
          ) : !rows.length ? (
            <p>Empty file.</p>
          ) : (
            <div className="diff-scroll">
              <table className="line-diff">
                <colgroup>
                  {mode === "split" ? (
                    <>
                      <col className="number-col" />
                      <col />
                      <col className="number-col" />
                      <col />
                    </>
                  ) : (
                    <>
                      <col className="number-col" />
                      <col className="number-col" />
                      <col />
                    </>
                  )}
                </colgroup>
                <thead>
                  <tr>
                    {mode === "split" ? (
                      <>
                        <th colSpan={2}>Base · v{left}</th>
                        <th colSpan={2}>Compare · v{right}</th>
                      </>
                    ) : (
                      <>
                        <th>v{left}</th>
                        <th>v{right}</th>
                        <th>Unified diff</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      {mode === "split" ? (
                        [r.left, r.right].map((line, j) => (
                          <Fragment key={j}>
                            <td className="line-no">{line?.number}</td>
                            <Content line={line} language={language} />
                          </Fragment>
                        ))
                      ) : (
                        <>
                          <td className="line-no">{r.left?.number}</td>
                          <td className="line-no">{r.right?.number}</td>
                          <Content
                            line={r.right ?? r.left}
                            language={language}
                          />
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>,
    "bundles",
  );
}
