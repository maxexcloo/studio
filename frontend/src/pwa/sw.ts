// Studio's service worker: the cached shell for every page, cache-first hashed assets, Web Push and
// the app badge. Browsers check for a new worker on each navigation; a new build takes over at once,
// the page offers a reload and its shell serves the next navigation.
import type { PushNotification } from "../api/types.gen.ts";
import { isShellClient, strategy } from "./routing.ts";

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

/** Pages open from the cached shell at once, whatever the network; the network only without one. */
async function shell(request: Request) {
  return (await (await caches.open(CACHE)).match("/")) ?? fetch(request);
}

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  const how = strategy(request, sw.location.origin);
  if (how === "asset") event.respondWith(cacheFirst(request));
  if (how === "navigation") event.respondWith(shell(request));
});

/** The badge, and each open Studio's tab title (`features/shell/away.ts`), count the notifications still waiting in the system tray. */
async function updateBadge() {
  const count = (await sw.registration.getNotifications()).length;
  for (const client of await sw.clients.matchAll({ includeUncontrolled: true, type: "window" }))
    client.postMessage({ waiting: count });
  await (count ? sw.navigator.setAppBadge?.(count) : sw.navigator.clearAppBadge?.())?.catch(
    () => {},
  );
}

sw.addEventListener("push", (event) => {
  const note = event.data?.json() as PushNotification | undefined;
  if (!note) return;
  const icon = note.thumbnailUrl && new URL(note.thumbnailUrl, sw.location.origin).href;
  const shown = sw.registration.showNotification(note.title, {
    body: note.body,
    data: note.url,
    ...(icon ? { icon } : {}),
    ...(note.tag ? { tag: note.tag } : {}),
  });
  event.waitUntil(shown.then(updateBadge));
});

sw.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(String(event.notification.data), sw.location.origin).href;
  const open = async () => {
    // An open Studio shell routes there itself (`features/shell/app.tsx`) rather than reloading.
    const clients = await sw.clients.matchAll({ includeUncontrolled: true, type: "window" });
    const client = clients.find((c) => isShellClient(c.url, sw.location.origin));
    if (client) {
      client.postMessage({ open: url });
      await client.focus().catch(() => {});
    } else await sw.clients.openWindow(url);
    await updateBadge();
  };
  event.waitUntil(open());
});
