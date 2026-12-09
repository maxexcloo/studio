import { createSignal } from "solid-js";

/** A newer build's worker has taken control; the banner offers a reload, which never happens by itself. */
export const [updateReady, setUpdateReady] = createSignal(
  new URLSearchParams(location.search).has("update"),
);

const RELOADED_AT = "studio-chunk-reload";

/** The React build's worker (scope /) serves push and the app badge; its routing leaves /next to the network. */
export function registerWorker() {
  // A route chunk a newer deploy removed fails to load; reload for the new build at most once a minute.
  window.addEventListener("vite:preloadError", (e) => {
    const last = Number(sessionStorage.getItem(RELOADED_AT)) || 0;
    if (Date.now() - last < 60_000) return;
    e.preventDefault();
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    location.reload();
  });
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  // The first worker to take control is this build's own; any later one is a newer build.
  let controlled = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (controlled) setUpdateReady(true);
    controlled = true;
  });
  void navigator.serviceWorker.register("/sw.js").catch(() => {});
}
