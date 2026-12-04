import { reloadOnNextNavigation } from "./router";

const RECOVERED = "studio-chunk-reload";
const RECOVER_AFTER_MS = 60_000;

/**
 * Reloads once when code from a replaced build is gone, returning whether it did. At most one
 * reload a minute, so a chunk that stays missing shows its error instead of looping.
 */
export function reloadForNewBuild() {
  if (Date.now() - Number(sessionStorage.getItem(RECOVERED)) < RECOVER_AFTER_MS) return false;
  sessionStorage.setItem(RECOVERED, String(Date.now()));
  location.reload();
  return true;
}

/**
 * Registers the service worker and keeps the page on the newest build: it checks for a new
 * build on start and whenever the app returns to the foreground, and a build that took over
 * swaps in on the next navigation, never mid-gesture or mid-edit. A chunk the server no longer
 * has (an old page after a deploy) reloads the page once instead of leaving it blank.
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD) return;
  window.addEventListener("vite:preloadError", (event) => {
    if (reloadForNewBuild()) event.preventDefault();
  });

  if (!("serviceWorker" in navigator)) return;
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController) reloadOnNextNavigation();
  });
  void navigator.serviceWorker.register("/sw.js").then((registration) => {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void registration.update();
    });
  });
}
