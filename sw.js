/* Time Study Field App — sw.js (service worker) — v1.0.0 · 2026-12-22
   Saves the app files on the phone so it opens with no signal.
   Change VERSION on every release so phones pick up the update.
   v0.2 note: uses its own cache name ("tsf2-") and only reads from it, so the
   archived v0.1 copy in /v1/ (cache "tsfa-0.1.0") keeps working side by side.
   v0.3 / v1.0 note: same "tsf2-" prefix, so installing a new version removes the older app cache (data is not in the cache). */
const VERSION = '1.0.0';
const PREFIX = 'tsf2-';
const CACHE = PREFIX + VERSION;
const FILES = [
  './', './index.html', './styles.css', './app.js', './core.js', './xlsx-lite.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png',
];
const V1_DIR = new URL('./v1/', self.location).href;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      const keys = await caches.keys();
      // remove older v0.2+ caches
      await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
      // the old v0.1 cache is shared with the /v1/ archive: remove only the old root files from it
      if (keys.includes('tsfa-0.1.0')) {
        const old = await caches.open('tsfa-0.1.0');
        const reqs = await old.keys();
        await Promise.all(reqs.filter((r) => !r.url.startsWith(V1_DIR)).map((r) => old.delete(r)));
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

// Offline first: answer from THIS version's saved copy, fall back to the network.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.url.startsWith(V1_DIR)) return; // the archived v0.1 copy looks after itself
  e.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(req, { ignoreSearch: true }).then((hit) => {
        if (hit) return hit;
        return fetch(req)
          .then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          })
          .catch(() => (req.mode === 'navigate' ? cache.match('./index.html') : undefined));
      })
    )
  );
});
