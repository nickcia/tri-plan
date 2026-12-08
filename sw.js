// Offline: every file the app needs is cached on install; pages are served from the cache and refreshed in the
// background, so a new version shows on the launch after it's published. Bump VERSION when files change.
const VERSION = "tri-v2";
const FILES = ["./", "index.html", "style.css", "app.js", "plan.js", "engine/plan-engine.js", "engine/plan-engine.wasm",
  "manifest.webmanifest", "fonts/Inter-Variable.woff2", "fonts/GeistMono-Medium.woff2",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit ?? fresh;
  }));
});
