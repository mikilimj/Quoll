/* global self, caches, fetch, URL */
const base = self.registration.scope;
const cacheName = __QUOLL_CACHE_NAME__; // eslint-disable-line no-undef
const files = __QUOLL_FILES__; // eslint-disable-line no-undef
const shell = base;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(files.map((file) => file === "index.html" ? shell : new URL(file, base)))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(`quoll:${base}:`) && key !== cacheName)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "activate") event.waitUntil(self.skipWaiting());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || !request.url.startsWith(base)) return;
  const path = new URL(request.url).pathname.slice(new URL(base).pathname.length);
  if (path === "api" || path.startsWith("api/")) return;
  if (request.mode === "navigate") {
    event.respondWith(caches.open(cacheName).then(async (cache) => (await cache.match(shell, { ignoreVary: true })) || fetch(request)));
  } else if (path.startsWith("assets/") || files.includes(path)) {
    event.respondWith(caches.open(cacheName).then(async (cache) => {
      // Only public build assets use this cache. Their contents do not vary by request header.
      const cached = await cache.match(request, { ignoreVary: true });
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && path.startsWith("assets/")) await cache.put(request, response.clone());
      return response;
    }));
  }
});
