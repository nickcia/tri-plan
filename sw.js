// Offline: every file the app needs is cached on install; pages are served from the cache and refreshed in the
// background, bypassing the HTTP cache (GitHub Pages keeps files 10 minutes), so a new version shows on the next launch. Bump VERSION when files change.
const VERSION = "tri-v7";
const FILES = ["./", "index.html", "style.css", "app.js", "plan.js","icu.js", "lock.js", "engine/plan-engine.js", "engine/plan-engine.wasm",
  "manifest.webmanifest", "fonts/Inter-Variable.woff2",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.open(VERSION).then(async (cache) => {
    const hit = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request.url, { cache: "no-cache" }).then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit ?? fresh;
  }));
});
