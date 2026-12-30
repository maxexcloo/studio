// Page side of the service worker: registration, telling the app once a newer build's worker takes
// control so the person chooses when to reload, reloading onto the newest build (at most once a
// minute by itself, for route chunks a newer deploy removed) and clearing notices once the app is seen.
import { api } from "../api/client.ts";
import { reload } from "../lib/saved/account.ts";

const RELOAD_SPACING_MS = 60_000;
const RELOADED_AT = "studio-chunk-reload";
/** The bundle a page ran when it reloaded to update, and the last bundle whose worker was cleared. */
const UPDATED_FROM = "studio-updated-from";
const RESET_FROM = "studio-reset-from";
/** How long an update waits for a newer worker to take over before it reloads anyway. */
const ACTIVATION_TIMEOUT_MS = 10_000;
/** How long Studio has to answer before a failed chunk is a lost connection. */
const ANSWER_TIMEOUT_MS = 5000;

let updateReady = false;
const updateListeners = new Set<() => void>();

/** Whether a reload for a missing chunk may happen now, at most once a minute. */
export function mayReload(now: number, last: number | undefined) {
  return last === undefined || now - last >= RELOAD_SPACING_MS;
}

/** When the page last began to leave, which fails the chunks it was still loading. */
let leftAt = -Infinity;

const leaving = () => performance.now() - leftAt < 5000;

let asking: Promise<boolean> | undefined;
/** Whether Studio, or a sign-in proxy before it, answers; files lost together ask once. */
const answers = () =>
  (asking ??= fetch("/", {
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
  })
    .then(
      (r) => r.status < 500,
      () => false,
    )
    .finally(() => (asking = undefined)));

/**
 * Call when a route chunk fails to load, as one a newer deploy removed does, and any does while the
 * connection is down. Reloading brings it back, onto the new build, but only once Studio answers: until
 * then a reload would leave Studio for the browser's error page. Says what to offer meanwhile: `retry`
 * without an answer, `update` within a minute of the last reload, and nothing as the page reloads, is
 * already leaving (a reload then would take it back from where it was going) or no longer `shown` the
 * failure.
 */
export async function reloadForChunk(shown: () => boolean) {
  if (leaving()) return undefined;
  const answered = await answers();
  if (leaving() || !shown()) return undefined;
  if (!answered) return "retry";
  const last = Number(sessionStorage.getItem(RELOADED_AT)) || undefined;
  if (!mayReload(Date.now(), last)) return "update";
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  void update();
  return undefined;
}

const runningBundle = () =>
  document.querySelector("script[type=module][src]")?.getAttribute("src") ?? "";

/** Settles once `worker` is active or has failed, or after the timeout. */
function activated(worker: ServiceWorker | null) {
  if (!worker) return Promise.resolve();
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ACTIVATION_TIMEOUT_MS);
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated" || worker.state === "redundant") resolve();
    });
  });
}

/**
 * Reloads onto the newest build. The old worker answers pages from its own cached shell, so a newer
 * one is fetched and given the chance to take over first; the next load checks that it did.
 */
export async function update() {
  sessionStorage.setItem(UPDATED_FROM, runningBundle());
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
  if (registration) {
    await registration.update().catch(() => {});
    await activated(registration.installing ?? registration.waiting);
  }
  reload();
}

/**
 * Whether a page that reloaded to update but still runs the bundle it left, while Studio serves
 * another, clears its worker and caches and reloads: at most once per bundle, so it never loops.
 */
export function mustReset(
  left: string | null,
  running: string,
  reset: string | null,
  newest: boolean,
) {
  return left === running && reset !== running && !newest;
}

/** Clears the worker and its caches and reloads, when `mustReset`; returns whether it did. */
async function landUpdate() {
  const left = sessionStorage.getItem(UPDATED_FROM);
  sessionStorage.removeItem(UPDATED_FROM);
  const running = runningBundle();
  const reset = sessionStorage.getItem(RESET_FROM);
  // Only a page still on the bundle it left asks Studio which bundle it serves.
  if (left !== running || !mustReset(left, running, reset, await runsNewestBundle())) return false;
  sessionStorage.setItem(RESET_FROM, running);
  for (const registration of await navigator.serviceWorker.getRegistrations())
    await registration.unregister();
  for (const name of await caches.keys()) await caches.delete(name);
  reload();
  return true;
}

/**
 * Whether `error` is a code chunk failing to load, as one a newer deploy removed does: Chromium,
 * WebKit and Firefox each word it their own way.
 */
// A chunk a newer deploy removed rejects its import (or its preloaded CSS), which a boundary turns
// into a reload through `recovery`; preventing Vite's preloadError instead resolves it to nothing.
export const chunkFailed = (error: unknown) =>
  (error instanceof TypeError &&
    /dynamically imported module|module script failed/i.test(error.message)) ||
  (error instanceof Error && error.message.startsWith("Unable to preload CSS"));

async function clearAttention(
  registration: ServiceWorkerRegistration,
  push: () => Promise<boolean>,
) {
  if (document.visibilityState !== "visible") return;
  for (const note of await registration.getNotifications()) note.close();
  await navigator.clearAppBadge?.().catch(() => {});
  // Push counts unseen finished jobs for the next notification's badge.
  if (await push()) await api.request("POST /api/plugins/push/seen").catch(() => {});
}

/** Whether the page runs the bundle Studio serves now; unknown, as offline, counts as yes. */
async function runsNewestBundle() {
  const shell = await fetch("/", { cache: "no-store" }).then(
    (r) => (r.ok ? r.text() : undefined),
    () => undefined,
  );
  return shell === undefined || shell.includes(runningBundle());
}

/** push says whether the Push plugin runs for this account. */
export async function registerServiceWorker(push: () => Promise<boolean>) {
  addEventListener("beforeunload", () => (leftAt = performance.now()));
  if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
  if (await landUpdate()) return;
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
  if (!registration) return;
  void clearAttention(registration, push);
  // Browsers check for a new worker on navigation, which an app that stays open never makes.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void registration.update().catch(() => {});
    void clearAttention(registration, push);
  });
}

/** Calls `listener` once a newer build has taken control, now if it already has; returns its cleanup. */
export function onUpdateReady(listener: () => void) {
  if (updateReady) listener();
  updateListeners.add(listener);
  return () => void updateListeners.delete(listener);
}
