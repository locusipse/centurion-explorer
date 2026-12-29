import { Box, FileCode2, FileJson, ArrowRight } from "lucide-react";
import { Code } from "./code.js";
import { layout, listing } from "./pages.js";
import { query, EngineError, type RunPage } from "./engine.js";

interface Bundle {
  name: string;
  version: number;
  published: boolean;
  input_contract: unknown;
  definition_id?: string;
}
export interface BundleSource extends Bundle {
  source: string;
  sha256: string;
  modules: string[];
  /** The stored manifest; null for a bundle installed in the earlier form, absent from a daemon that does not give it. */
  manifest?: Record<string, unknown> | null;
  lua_version: string;
  engine_version: string;
}
export async function catalog(socket: string, scope: string) {
  try {
    return (
      await query<{ bundles: Bundle[] }>(socket, scope, "bundle.list", {})
    ).bundles;
  } catch (error) {
    if (error instanceof EngineError && error.code === "unsupported")
      return null;
    throw error;
  }
}
export async function definitionNames(socket: string, scope: string) {
  // Catalog enrichment is optional. Run history has its own authorization and availability.
  const bundles = await catalog(socket, scope).catch(() => null);
  return new Map(
    bundles?.flatMap((b) =>
      b.definition_id
        ? [[b.definition_id, b.name + " @" + b.version] as const]
        : [],
    ),
  );
}
export const bundleUrl = (b: Pick<Bundle, "name" | "version">) =>
  "/bundles/" + encodeURIComponent(b.name) + "/" + b.version;
export async function bundleRunHistory(
  socket: string, scope: string, name: string, version: number, status: string, after: string | null,
) {
  const bundles = await catalog(socket, scope);
  const bundle = bundles?.find(b => b.name === name && b.version === version);
  if (!bundle?.definition_id) throw new EngineError("not_found", "Bundle unavailable");

  const runs: RunPage["runs"] = [];
  let cursor = after;
  // Sparse matches can span many daemon pages. Return the continuation after five reads.
  for (let batch = 0; batch < 5; batch++) {
    const page: RunPage = await query(socket, scope, "run.list", {
      status, limit: 50 - runs.length, ...(cursor ? { after: cursor } : {}),
    });
    runs.push(...page.runs.filter(run => run.definition_id === bundle.definition_id));
    cursor = page.next;
    if (!cursor || runs.length === 50) break;
  }

  const label = name + " @" + version;
  return listing({ runs, next: cursor }, status, new Map([[bundle.definition_id, label]]),
    { label, href: bundleUrl(bundle) });
}

export function bundleList(bundles: Bundle[] | null) {
  return layout(
    "Workflow bundles",
    <>
      <h1>Workflow bundles</h1>
      <div className="section-line">
        <h2>Installed versions</h2>
        {bundles && <span>{bundles.length} available</span>}
      </div>
      {bundles?.length ? (
        <div className="bundle-list">
          {bundles.map((b) => (
            <a key={bundleUrl(b)} href={bundleUrl(b)}>
              <Box className="bundle-symbol" size={23} />
              <span>
                <strong>{b.name}</strong>
                <small>Version {b.version}</small>
              </span>
              <span className="bundle-state">
                {b.published ? "Published" : "Installed"}
              </span>
              <ArrowRight size={17} />
            </a>
          ))}
        </div>
      ) : (
        <p>
          {bundles
            ? "No installed bundles are visible to this scope."
            : "This daemon does not provide a bundle catalog."}
        </p>
      )}
    </>,
    "bundles",
  );
}
export async function bundleFile(
  socket: string,
  scope: string,
  name: string,
  version: number,
  file: string,
  module: string | null,
) {
  if (
    !["entry", "module", "contract", "manifest", "metadata"].includes(file) ||
    (file === "module" ? !module : module !== null)
  )
    throw new EngineError("not_found", "Unknown bundle file");
  let b: Bundle, frozen: BundleSource | undefined;
  try {
    frozen = await query<BundleSource>(socket, scope, "bundle.get", {
      name,
      version,
      ...(module ? { module } : {}),
    });
    b = frozen;
  } catch (error) {
    if (!(error instanceof EngineError && error.code === "unsupported"))
      throw error;
    const visible = (await catalog(socket, scope))?.find(
      (item) => item.name === name && item.version === version,
    );
    if (!visible || module)
      throw new EngineError("not_found", "Bundle unavailable");
    b = visible;
  }
  const files = [
    { id: "entry", label: "Entry script", language: "Lua" },
    ...(frozen?.modules ?? []).map((m) => ({
      id: "module",
      module: m,
      label: m,
      language: "Lua",
    })),
    { id: "contract", label: "Input contract", language: "JSON" },
    ...(frozen?.manifest ? [{ id: "manifest", label: "Manifest", language: "JSON" }] : []),
    { id: "metadata", label: "Bundle metadata", language: "JSON" },
  ];
  // A link to the manifest of a bundle that has none shows its input contract.
  if (file === "manifest" && !frozen?.manifest) file = "contract";
  const selected = files.find(
    (f) => f.id === file && (!module || ("module" in f && f.module === module)),
  );
  if (!selected) throw new EngineError("not_found", "Unknown bundle file");
  const metadata = {
    name: b.name,
    version: b.version,
    published: b.published,
    definition_id: b.definition_id,
    lua_version: frozen?.lua_version,
    engine_version: frozen?.engine_version,
  };
  const source =
    file === "metadata"
      ? JSON.stringify(metadata, null, 2)
      : file === "contract"
        ? JSON.stringify(b.input_contract, null, 2)
        : file === "manifest"
          ? JSON.stringify(frozen?.manifest, null, 2)
          : frozen?.source;
  return { metadata, files, selected, source, digest: selected.language === "Lua" ? frozen?.sha256 : undefined, available: !!frozen };
}

export async function bundlePage(
  socket: string,
  scope: string,
  name: string,
  version: number,
  file: string,
  module: string | null,
) {
  const { metadata: b, files, selected, source, digest, available } =
    await bundleFile(socket, scope, name, version, file, module);
  return layout(
    b.name,
    <>
      <a href="/bundles">← Workflow bundles</a>
      <h1>{b.name}</h1>
      <p>
        Version {b.version} · {b.published ? "Published" : "Installed"}
        {b.definition_id && <> · <a href={bundleUrl(b) + "/runs"}>View runs</a></>}
      </p>
      {available && <p><a href={bundleUrl(b) + "/compare"}>Compare versions →</a></p>}
      <div className="bundle-browser">
        <nav aria-label="Bundle contents">
          <h2>Contents</h2>
          {files.map((f) => {
            const href =
              bundleUrl(b) +
              "?" +
              new URLSearchParams({
                file: f.id,
                ...("module" in f ? { module: String(f.module) } : {}),
              });
            const Icon = f.language === "Lua" ? FileCode2 : FileJson;
            return (
              <a
                key={href}
                href={href}
                aria-current={f === selected ? "page" : undefined}
              >
                <Icon size={17} />
                {f.label}
              </a>
            );
          })}
        </nav>
        <section className="file-pane">
          <div className="section-line">
            <h2>{selected.label}</h2>
            <span>{selected.language}</span>
          </div>
          {source === undefined ? (
            <p>
              Source inspection requires a daemon with bundle.get support. The
              installed input contract is available in Contents.
            </p>
          ) : (
            <Code
              source={source}
              language={selected.language === "Lua" ? "lua" : "json"}
            />
          )}
          {digest && (
            <small className="digest">SHA-256 {digest}</small>
          )}
        </section>
      </div>
    </>,
    "bundles",
  );
}
