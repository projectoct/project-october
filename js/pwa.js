// ============================================================================
// NARIUS By Abhinash - PWA controller
//
// Three jobs, all optional and failure-safe:
//  1. register the service worker and surface a clear "Update" action;
//  2. offer installation only after the browser says it is installable;
//  3. show an offline strip so a cashier never wonders why a network action
//     is slow. Financial records are never written to the service-worker
//     cache: only the app shell, styles and static scripts are cached.
// ============================================================================

(function () {
  'use strict';

  const DISMISS_KEY = 'narius_install_dismissed';
  const DISMISS_DAYS = 14;
  let deferredPrompt = null;
  let reloadRequested = false;
  let bannerHost = null;

  function standalone() {
    return window.matchMedia && window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
  }

  function dismissedRecently() {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY)) || 0;
      return at && Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
    } catch (_) {
      return false;
    }
  }

  function dismiss() {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (_) {}
    hideBanner();
  }

  function host() {
    if (bannerHost && document.body.contains(bannerHost)) return bannerHost;
    bannerHost = document.createElement('div');
    bannerHost.id = 'narius-pwa-host';
    document.body.appendChild(bannerHost);
    return bannerHost;
  }

  function hideBanner() {
    const root = document.getElementById('narius-pwa-host');
    if (root) root.innerHTML = '';
  }

  function showBanner(kind, title, message, primaryLabel, primaryAction, allowDismiss) {
    const root = host();
    root.innerHTML =
      '<div class="pwa-banner" role="dialog" aria-live="polite" aria-label="' + escape(title) + '">' +
      '<div class="pwa-copy"><strong>' + escape(title) + '</strong><span>' + escape(message) + '</span></div>' +
      '<button class="btn btn-primary btn-small" type="button" data-pwa-primary>' + escape(primaryLabel) + '</button>' +
      (allowDismiss ? '<button class="pwa-close" type="button" data-pwa-dismiss aria-label="Dismiss">×</button>' : '') +
      '</div>';
    const primary = root.querySelector('[data-pwa-primary]');
    if (primary) {
      primary.addEventListener('click', () => {
        Promise.resolve(primaryAction()).catch(() => {});
      });
    }
    root.querySelectorAll('[data-pwa-dismiss]').forEach((button) => {
      button.addEventListener('click', dismiss);
    });
    if (kind === 'offline') root.setAttribute('data-kind', 'offline');
    else root.removeAttribute('data-kind');
  }

  function escape(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // ------------------------------------------------------------- install
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    if (standalone() || dismissedRecently()) return;
    showBanner(
      'install',
      'Install NARIUS',
      'Add the POS to this device for full-screen billing and faster opening.',
      'Install',
      async () => {
        if (!deferredPrompt) return hideBanner();
        const prompt = deferredPrompt;
        deferredPrompt = null;
        hideBanner();
        await prompt.prompt();
        const choice = await prompt.userChoice.catch(() => null);
        if (choice && choice.outcome === 'dismissed') {
          try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (_) {}
        }
      },
      true
    );
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    hideBanner();
  });

  // -------------------------------------------------------------- updates
  function offerUpdate(worker) {
    if (!worker) return;
    showBanner(
      'update',
      'Update ready',
      'A newer version of NARIUS is available. Reload to finish the update.',
      'Reload',
      () => {
        reloadRequested = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
        // Some browsers never fire controllerchange; do not leave the user
        // staring at an unchanged screen.
        setTimeout(() => {
          if (reloadRequested) window.location.reload();
        }, 2500);
      },
      false
    );
  }

  function register() {
    if (!('serviceWorker' in navigator)) return;
    const register = () => {
      navigator.serviceWorker.register('sw.js').then((registration) => {
        if (registration.waiting) offerUpdate(registration.waiting);
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              offerUpdate(installing);
            }
          });
        });
        // Pick up a deploy while the POS stays open all day.
        setInterval(() => registration.update().catch(() => {}), 60 * 60 * 1000);
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') registration.update().catch(() => {});
        });
      }).catch(() => {});
    };
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!reloadRequested) return;
      window.location.reload();
    });
  }

  // -------------------------------------------------------------- offline
  function offlineStrip(offline) {
    if (offline) {
      showBanner(
        'offline',
        'You are offline',
        'Saved bills stay on this device and sync when the connection returns.',
        'Retry',
        () => { if (navigator.onLine) window.location.reload(); },
        true
      );
      return;
    }
    const root = document.getElementById('narius-pwa-host');
    if (root && root.getAttribute('data-kind') === 'offline') root.innerHTML = '';
  }

  function watchConnection() {
    window.addEventListener('offline', () => offlineStrip(true));
    window.addEventListener('online', () => {
      offlineStrip(false);
      // Existing pages have their own status pill; this keeps it accurate.
      document.querySelectorAll('#offline-status').forEach((el) => {
        el.classList.remove('is-offline');
      });
    });
    if (!navigator.onLine) offlineStrip(true);
  }

  register();
  watchConnection();

  window.NariusPWA = {
    isStandalone: standalone,
    canInstall: () => Boolean(deferredPrompt)
  };
})();
