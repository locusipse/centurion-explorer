// Specialist pages keep their native links, downloads and event streams in
// light DOM. The shared workspace grid and its controls live in shadow DOM.
const host = document.getElementById("tools")!;
const root = host.shadowRoot!;
const nav = root.getElementById("nav")!;
const toggle = root.querySelector<HTMLButtonElement>("#bar button")!;
const compact = matchMedia("(max-width: 919px)");
function collapse(hidden: boolean) {
  root.getElementById("app")!.classList.toggle("hide-nav", hidden);
  nav.hidden = hidden;
  toggle.setAttribute("aria-expanded", String(!hidden));
}
collapse(compact.matches);
compact.addEventListener("change", () => collapse(compact.matches));
toggle.onclick = () => collapse(!nav.hidden);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && compact.matches && !nav.hidden) {
    collapse(true);
    toggle.focus();
  }
});
const run = /^\/runs\/([^/]+)/.exec(location.pathname);
if (run) {
  const link = document.querySelector<HTMLAnchorElement>("#context")!;
  link.href = "/#" + new URLSearchParams({ ref: decodeURIComponent(run[1]) });
  link.hidden = false;
}
export {};
