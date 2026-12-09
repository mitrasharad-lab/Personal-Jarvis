// Minimal service worker so Jarvis can be installed as an app on phone and laptop.
// Everything goes to the network first (your data lives on the server, and new versions
// must show up at once); the cache is only a fallback so the app still opens offline.
const SHELL = "jarvis-shell-v6";
const ASSETS = ["/static/style.css", "/static/app.js", "/static/icon.svg", "/static/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(ASSETS)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
const save = (req, res) => { if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(req, copy)); } return res; };
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith("/static/")) return;
  // The 3D face and its libraries are big: show the cached copy at once and refresh it in the background.
  if (url.pathname.startsWith("/static/avatar/") || url.pathname.startsWith("/static/vendor/")) {
    e.respondWith(caches.match(e.request).then((hit) => {
      const fresh = fetch(e.request).then((res) => save(e.request, res));
      if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
      return fresh;
    }));
    return;
  }
  // Everything else: always ask the server (bypassing the browser cache), fall back to the cache offline.
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then((res) => save(e.request, res)).catch(() => caches.match(e.request)));
});
