// Page side of the service worker: registration, telling the app once a newer build's worker takes
// control so the person chooses when to reload, at most one reload a minute for route chunks a newer
// deploy removed, and clearing notices once the app is seen.
import { api } from "../api/client.ts";

const RELOAD_SPACING_MS = 60_000;
const RELOADED_AT = "studio-chunk-reload";

let updateReady = false;
const updateListeners = new Set<() => void>();

/** Whether a reload for a missing chunk may happen now, at most once a minute. */
export function mayReload(now: number, last: number | undefined) {
  return last === undefined || now - last >= RELOAD_SPACING_MS;
}

/**
 * Call when a route chunk fails to load, as one a newer deploy removed does; reloading picks up
 * the new build. Returns whether the page reloads.
 */
export function reloadForChunk() {
  const last = Number(sessionStorage.getItem(RELOADED_AT)) || undefined;
  if (!mayReload(Date.now(), last)) return false;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  location.reload();
  return true;
}

async function clearAttention(registration: ServiceWorkerRegistration) {
  if (document.visibilityState !== "visible") return;
  for (const note of await registration.getNotifications()) note.close();
  await navigator.clearAppBadge?.().catch(() => {});
  // Studio counts unseen finished jobs for the next notification's badge.
  await api.request("POST /api/push/seen").catch(() => {});
}

let settle!: (registration: ServiceWorkerRegistration | undefined) => void;

/** This page's worker registration; undefined in development, without support or on failure. */
export const workerRegistration = new Promise<ServiceWorkerRegistration | undefined>((resolve) => {
  settle = resolve;
});

async function runsNewestBundle() {
  const entry = document.querySelector("script[type=module][src]")?.getAttribute("src");
  const shell = await fetch("/", { cache: "no-store" }).then(
    (r) => r.text(),
    () => "",
  );
  return !!entry && shell.includes(entry);
}

export async function registerServiceWorker() {
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator))
    return settle(undefined);
  // The first worker to take control is this build's own; any later one is a newer build.
  let controlled = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener("controllerchange", async () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    // A page the old worker served from the network already runs the newest bundle.
    if (await runsNewestBundle()) return;
    updateReady = true;
    updateListeners.forEach((listener) => listener());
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

/** Calls `listener` once a newer build has taken control, now if it already has; returns its cleanup. */
export function onUpdateReady(listener: () => void) {
  if (updateReady) listener();
  updateListeners.add(listener);
  return () => void updateListeners.delete(listener);
}
