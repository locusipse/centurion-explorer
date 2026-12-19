export function backend(base) {
  return async function load(version) {
    const response = await fetch(
      base +
        "prototype/data" +
        (version ? "?version=" + encodeURIComponent(version) : ""),
      { cache: "no-store", signal: AbortSignal.timeout(15000) },
    );
    if (!response.ok) throw Error("Explorer " + response.status);
    return response.json();
  };
}
