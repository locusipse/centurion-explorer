// The daemon owns the idle timeout. Stop generating traffic shortly after
// input stops, so the browser doesn't add another full cooldown.
const quietMs = 5000;
const listeners = new Set<(active: boolean) => void>();
let deadline = Date.now() + quietMs;
let away = false;
let timer: number | undefined;
export function active() {
  return !away && !document.hidden && Date.now() < deadline;
}
let running = false;
function update() {
  const next = active();
  if (next === running) return;
  running = next;
  for (const notify of [...listeners]) notify(next);
}
function check() {
  timer = undefined;
  update();
  if (active()) timer = window.setTimeout(check, deadline - Date.now());
}
function interact() {
  if (away || document.hidden) return;
  deadline = Date.now() + quietMs;
  if (timer === undefined) timer = window.setTimeout(check, quietMs);
  update();
}
if (typeof window !== "undefined") {
  for (const type of ["pointerdown", "pointermove", "wheel", "keydown", "touchmove", "click", "popstate"])
    window.addEventListener(type, (event) => {
      if (event.isTrusted) interact();
    }, { capture: true, passive: true });
  window.addEventListener("focus", interact);
  window.addEventListener("pagehide", () => { away = true; update(); });
  window.addEventListener("pageshow", () => { away = false; interact(); });
  document.addEventListener("visibilitychange", () => document.hidden ? update() : interact());
  check();
}

export function onActivityChange(listener: (active: boolean) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Retain one pending read while paused. A finished poll chain stays finished.
export function scheduleRead(read: () => void, delay: number) {
  let timeout: number | undefined;
  const unsubscribe = onActivityChange((ready) => {
    window.clearTimeout(timeout);
    if (ready) run();
  });
  function run() {
    if (!active()) return;
    unsubscribe();
    read();
  }
  if (active()) timeout = window.setTimeout(run, delay);
  return () => {
    window.clearTimeout(timeout);
    unsubscribe();
  };
}
