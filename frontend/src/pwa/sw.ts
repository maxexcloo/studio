// Studio's service worker: a network-first shell, cache-first hashed assets, Web Push and the
// app badge. A new build takes over at once and its shell serves the next navigation.
import type { PushNotification } from "../api/types.gen.ts";
import { NAVIGATION_TIMEOUT_MS, networkFirst, strategy } from "./routing.ts";

declare const __SHELL__: string[];
declare const __VERSION__: string;

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = `studio-${__VERSION__}`;

sw.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(__SHELL__)));
  void sw.skipWaiting();
});

sw.addEventListener("activate", (event) => {
  const stale = caches.keys().then((names) => names.filter((name) => name !== CACHE));
  event.waitUntil(
    stale
      .then((names) => Promise.all(names.map((name) => caches.delete(name))))
      .then(() => sw.clients.claim()),
  );
});

async function cacheFirst(request: Request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  const how = strategy(request, sw.location.origin);
  if (how === "asset") event.respondWith(cacheFirst(request));
  if (how === "navigation") {
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, NAVIGATION_TIMEOUT_MS));
    const cached = async () => (await caches.open(CACHE)).match("/");
    event.respondWith(networkFirst(fetch(request), cached, timeout));
  }
});

/** The badge counts the notifications still waiting in the system tray. */
async function updateBadge() {
  const count = (await sw.registration.getNotifications()).length;
  await (count ? sw.navigator.setAppBadge(count) : sw.navigator.clearAppBadge()).catch(() => {});
}

sw.addEventListener("push", (event) => {
  const note = event.data?.json() as PushNotification | undefined;
  if (!note) return;
  const icon = note.thumbnailUrl && new URL(note.thumbnailUrl, sw.location.origin).href;
  const shown = sw.registration.showNotification(note.title, {
    body: note.body,
    data: note.url,
    ...(icon ? { icon } : {}),
  });
  event.waitUntil(shown.then(updateBadge));
});

sw.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(String(event.notification.data), sw.location.origin).href;
  const open = async () => {
    // Only a window this worker controls can be navigated; otherwise open a new one.
    const [client] = await sw.clients.matchAll({ includeUncontrolled: true, type: "window" });
    const opened = await client
      ?.focus()
      .then((focused) => focused.navigate(url))
      .catch(() => null);
    if (!opened) await sw.clients.openWindow(url);
    await updateBadge();
  };
  event.waitUntil(open());
});
