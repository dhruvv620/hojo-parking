/** How often open screens check again on their own. Every check is a line in the Supabase logs. */
export const POLL_MS = 5 * 60_000;

/**
 * Runs `fn` again every `every()` ms, but only while the tab is on screen.
 * Coming back to a hidden tab runs it right away; clicking back into the
 * window runs it if the last run is more than 30 seconds old.
 * Does not do the first run. Returns the function that stops it.
 */
export function poll(fn: () => unknown, every: () => number = () => POLL_MS) {
  let last = Date.now();
  const run = () => { last = Date.now(); fn(); };
  const visible = () => document.visibilityState === "visible";
  // a light tick that only looks at the clock; nothing is sent until it is time
  const t = setInterval(() => { if (visible() && Date.now() - last >= every() - 500) run(); }, 15_000);
  const onVisible = () => { if (visible()) run(); };
  const onFocus = () => { if (visible() && Date.now() - last > 30_000) run(); };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onFocus);
  return () => {
    clearInterval(t);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onFocus);
  };
}
