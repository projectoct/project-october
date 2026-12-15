// ============================================================================
// NARIUS By Abhinash - Service worker
// Network-first for pages and app code so deploys are picked up immediately;
// cache only as an offline fallback.
//
// Privacy: the service worker never caches Supabase responses, bills, customer
// records or any authenticated API traffic. Only the static app shell lives in
// this cache, so a lost phone cannot expose financial data from Cache Storage.
// ============================================================================

const CACHE_NAME = 'narius-v31';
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
  './customer-details.html',
  './inventory.html',
  './expenses.html',
  './settings.html',
  './business-profile.html',
  './invoice-customization.html',
  './backup.html',
  './bill.html',
  './css/style.css',
  './js/supabase-client.js',
  './js/login.js',
  './js/icons.js',
  './js/sync-queue.js',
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
  './js/product-picker.js',
  './js/pages.js',
  './js/export.js',
  './js/sounds.js',
  './js/sticky-note.js',
  './js/calculator.js',
  './js/pwa.js',
  './js/qrcode.min.js',
  './js/qr.js',
  './manifest.json',
  './favicon.ico',
  './favicon.svg',
  './assets/icons/favicon-32.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-maskable-512.png',
  './assets/icons/apple-touch-icon.png',
  './assets/fonts/Mukta-Regular.ttf',
  './assets/fonts/Mukta-Bold.ttf',
  './assets/fonts/OpenSauceSans-Regular.woff',
  './assets/fonts/OpenSauceSans-SemiBold.woff',
  './assets/fonts/OpenSauceSans-Bold.woff',
  './assets/fonts/OpenSauceSans-ExtraBold.woff',
  './assets/sounds/kot-bell.wav',
  './assets/sounds/bill-printer.wav',
  './assets/brand/narius-logo.png',
  './assets/brand/narius-logo-white.png'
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

// The PWA controller asks a waiting worker to take over after the cashier
// accepts the update.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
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

  // Cache-first for images/icons/sounds/fonts.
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

