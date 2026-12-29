// Rancob Web Service Worker: true offline app-shell & static asset caching.
// Strictly caches ONLY same-origin GET assets so Supabase Auth/REST traffic
// always goes directly to the network and is never cached.

const CACHE_NAME = 'rancob-web-v4';

const PRECACHE = [
  './app/',
  './app/index.html',
  './app/app.css',
  './app/core.js',
  './app/js/main.js',
  './app/js/views.js',
  './app/js/model.js',
  './app/js/productivity.js',
  './app/js/store.js',
  './app/js/dom.js',
  './app/js/i18n.js',
  './app/js/cloud-format.js',
  './app/js/cloud-sync.js',
  './app/js/pro-status.js',
  './app/fonts/ibm-plex-sans-400.woff2',
  './app/fonts/ibm-plex-sans-500.woff2',
  './app/fonts/ibm-plex-sans-600.woff2',
  './app/fonts/ibm-plex-sans-700.woff2',
  './app/fonts/ibm-plex-mono-400.woff2',
  './app/fonts/ibm-plex-mono-500.woff2',
  './app/fonts/ibm-plex-mono-600.woff2',
  './shared/session.js',
  './akun/config.js',
  './style.css',
  './favicon.png',
  './manifest.webmanifest',
  './img/icon-192.png',
  './img/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: network-first, falling back to cached page or app shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (cached) return cached;
          if (url.pathname.startsWith('/app')) {
            return caches.match('./app/index.html');
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        }),
    );
    return;
  }

  // Same-origin static assets: stale-while-revalidate.
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || networkFetch;
    }),
  );
});
