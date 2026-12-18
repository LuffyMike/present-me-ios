// Caches the app so it opens instantly and works offline.
// Bump CACHE_NUMBER whenever the app's files change.
const CACHE_NUMBER = 8;
const VERSION = "pm-ios-" + CACHE_NUMBER;
const FILES = [
  "./", "index.html", "style.css", "deck.js", "app.js", "manifest.webmanifest",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((k) => /^pm-ios-\d+$/.test(k) && Number(k.slice("pm-ios-".length)) < CACHE_NUMBER)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Network first (so updates arrive), falling back to the cache when offline.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // Only a good same-site answer may replace the offline copy; a
        // passing 404/503 must not overwrite a working file.
        if (res.ok && res.type === "basic") {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(async () => {
        const cache = await caches.open(VERSION);
        return (await cache.match(e.request)) || cache.match("index.html");
      })
  );
});
