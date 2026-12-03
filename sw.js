// ============================================================================
// NARIUS By Abhinash - Service worker
// Network-first for pages and app code so deploys are picked up immediately;
// cache only as an offline fallback.
// ============================================================================

const CACHE_NAME = 'narius-v8';
const CORE = [
  './',
  './index.html',
  './dashboard.html',
  './billing.html',
  './orders.html',
  './kots.html',
  './sales.html',
  './analytics.html',
  './products.html',
  './customers.html',
  './inventory.html',
  './settings.html',
  './business-profile.html',
  './bill.html',
  './css/style.css',
  './js/supabase-client.js',
  './js/login.js',
  './js/icons.js',
  './js/db.js',
  './js/billing.js',
  './js/dashboard.js',
  './js/bill-view.js',
  './js/pdf-generator.js',
  './js/receipt.js',
  './js/print.js',
  './js/orders.js',
  './js/kots.js',
  './js/whatsapp.js',
  './js/pages.js',
  './js/qrcode.min.js',
  './js/qr.js',
  './manifest.json',
  './favicon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(CORE.map((url) => cache.add(url).catch(() => null)))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept Supabase, CDN or any cross-origin API traffic.
  if (url.origin !== self.location.origin) return;

  // Network-first for documents and code; fall back to cache when offline.
  const networkFirst = request.mode === 'navigate' ||
    /\.(?:html|js|css|json)$/.test(url.pathname);

  if (networkFirst) {
    event.respondWith(
      // Bypass the browser HTTP cache as well, so a deploy is picked up on the
      // next load instead of after the previous response expires.
      fetch(request, { cache: 'no-store' })
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          if (request.mode === 'navigate') {
            const shell = await caches.match('./index.html');
            if (shell) return shell;
          }
          return new Response('Offline', { status: 503, statusText: 'Offline' });
        })
    );
    return;
  }

  // Cache-first for images/icons/fonts.
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      }).catch(() => new Response('', { status: 504 }));
    })
  );
});
