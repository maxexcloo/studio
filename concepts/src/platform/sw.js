// Cache-first app shell for instant start; media cached on first use; video streams from the network.
// The previous build's shell is kept, so a page still running it can lazy-load its own chunks.
/* global self, caches */
const SHELL = __SHELL__;
const SHELL_CACHE = `shell-${__VERSION__}`;
const MEDIA_CACHE = "media";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        const stale = keys
          .filter((key) => key.startsWith("shell-"))
          .toSorted()
          .reverse()
          .slice(2);
        return Promise.all(stale.map((key) => caches.delete(key)));
      })
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(cacheName, request, key = request) {
  const cache = await caches.open(cacheName);
  const hit = (await cache.match(key)) ?? (await caches.match(key));
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(key, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith(".mp4")) return;
  if (request.mode === "navigate") {
    event.respondWith(cacheFirst(SHELL_CACHE, request, "/"));
  } else if (url.pathname.startsWith("/generated/media/")) {
    event.respondWith(cacheFirst(MEDIA_CACHE, request));
  } else {
    event.respondWith(cacheFirst(SHELL_CACHE, request));
  }
});
