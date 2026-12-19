export function backend(base) {
  return async function load(version, ref, after, status) {
    const params = new URLSearchParams();
    if (version) params.set("version", version);
    if (ref) params.set("ref", ref);
    if (after) params.set("after", after);
    if (status && status !== "All")
      params.set("status", status.toLowerCase().replaceAll(" ", "_"));
    const response = await fetch(
      base + "prototype/data" + (params.size ? "?" + params : ""),
      { cache: "no-store", signal: AbortSignal.timeout(15000) },
    );
    if (!response.ok) throw Error("Explorer " + response.status);
    return response.json();
  };
}
