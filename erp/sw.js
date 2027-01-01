// Systems.LK ERP - Strictly Network-Only Pass-Through Service Worker
// Does NOT cache HTML/JS/CSS assets so live updates always load immediately.

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  // Pure network pass-through — never serve stale cached JS/HTML.
  if (event.request.method !== "GET") return;
  event.respondWith(fetch(event.request));
});
