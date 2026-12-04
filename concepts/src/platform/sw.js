// Pages come from the network so every load runs the newest build, falling back to the cached
// shell when offline or slow; hashed assets and media are cache-first; video streams.
// The previous build's shell is kept, so a page still running it can lazy-load its own chunks.
/* global self, caches */
const SHELL = __SHELL__;
const SHELL_CACHE = `shell-${__VERSION__}`;
const MEDIA_CACHE = "media";
/** How long a page load waits for the network before using the cached shell. */
const NAVIGATION_TIMEOUT_MS = 3000;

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

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  const hit = (await cache.match(request)) ?? (await caches.match(request));
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  const cached = async () =>
    (await (await caches.open(SHELL_CACHE)).match("/")) ?? (await caches.match("/"));
  const network = fetch(request).then((response) => (response.ok ? response : Promise.reject()));
  const timeout = new Promise((resolve) => setTimeout(resolve, NAVIGATION_TIMEOUT_MS));
  try {
    return (await Promise.race([network, timeout])) ?? (await cached()) ?? (await network);
  } catch {
    return (await cached()) ?? Response.error();
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith(".mp4")) return;
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
  } else if (url.pathname.startsWith("/generated/media/")) {
    event.respondWith(cacheFirst(MEDIA_CACHE, request));
  } else {
    event.respondWith(cacheFirst(SHELL_CACHE, request));
  }
});
