// Page side of the service worker: registration, loading a newer build at the next in-app
// navigation once its worker takes control, at most one reload a minute for route chunks a newer
// deploy removed, and clearing notices once the app is seen.
import { api } from "../api/client.ts";

const RELOAD_SPACING_MS = 60_000;
const RELOADED_AT = "studio-chunk-reload";

let updateReady = false;

/** Whether a reload for a missing chunk may happen now, at most once a minute. */
export function mayReload(now: number, last: number | undefined) {
  return last === undefined || now - last >= RELOAD_SPACING_MS;
}

/**
 * Call from the app's error boundary. A route chunk that a newer deploy removed fails to load as
 * an AsyncRequireError; reloading picks up the new build. Returns whether the page reloads.
 */
export function reloadForChunk(error: Error) {
  const last = Number(sessionStorage.getItem(RELOADED_AT)) || undefined;
  if (error.name !== "AsyncRequireError" || !mayReload(Date.now(), last)) return false;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  location.reload();
  return true;
}

async function clearAttention(registration: ServiceWorkerRegistration) {
  if (document.visibilityState !== "visible") return;
  for (const note of await registration.getNotifications()) note.close();
  await navigator.clearAppBadge?.().catch(() => {});
  // The iPhone app's badge counts the same unseen jobs.
  await api.request("POST /api/push/seen").catch(() => {});
}

let settle!: (registration: ServiceWorkerRegistration | undefined) => void;

/** This page's worker registration; undefined in development, without support or on failure. */
export const workerRegistration = new Promise<ServiceWorkerRegistration | undefined>((resolve) => {
  settle = resolve;
});

export async function registerServiceWorker() {
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator))
    return settle(undefined);
  // The first worker to take control is this build's own; any later one is a newer build.
  let controlled = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    updateReady = true;
  });
  const registration = await navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  settle(registration);
  if (!registration) return;
  void clearAttention(registration);
  // Browsers check for a new worker on navigation, which an app that stays open never makes.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void registration.update().catch(() => {});
    void clearAttention(registration);
  });
}

/**
 * Call after each in-app navigation. Once a newer build's worker has taken control, reloads the
 * page at its new address so that build serves it; otherwise does nothing.
 */
export function reloadForUpdate() {
  if (updateReady) location.reload();
}
