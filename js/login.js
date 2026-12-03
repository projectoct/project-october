// ============================================================================
// NARIUS By Abhinash - Authentication (Supabase Auth)
//
// The Admin ID is mapped to a Supabase Auth email internally:
//   abhinash  ->  abhinash@narius.local
// Passwords are verified server-side by Supabase Auth. No password or hash is
// ever stored in this file, in localStorage, or in the repository.
// ============================================================================

(function () {
  'use strict';

  const ADMIN_EMAIL_DOMAIN = '@narius.local';
  const THEME_KEY = 'narius_theme';
  const LOGIN_ATTEMPTS_KEY = 'narius_login_attempts';
  const MAX_LOGIN_ATTEMPTS = 5;
  const LOCKOUT_MS = 10 * 60 * 1000;

  // ---------------------------------------------------------------- helpers

  function getClient() {
    return window.supabaseClient || window.supabase || null;
  }

  function adminIdToEmail(adminId) {
    const value = String(adminId || '').trim().toLowerCase();
    if (!value) return '';
    if (value.includes('@')) return value;
    return value.replace(/[^a-z0-9._-]/g, '') + ADMIN_EMAIL_DOMAIN;
  }

  function loginMessage(text, kind) {
    const el = document.getElementById('login-message');
    if (!el) return;
    el.textContent = text || '';
    el.className = 'auth-message' + (kind ? ' ' + kind : '');
  }

  function setFormBusy(busy) {
    const btn = document.getElementById('login-btn');
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = busy ? 'Signing in…' : 'Sign In';
  }

  function readLockout() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOGIN_ATTEMPTS_KEY) || '{}');
      return {
        count: Number(raw.count) || 0,
        until: Number(raw.until) || 0
      };
    } catch (_) {
      return { count: 0, until: 0 };
    }
  }

  function writeLockout(state) {
    try {
      localStorage.setItem(LOGIN_ATTEMPTS_KEY, JSON.stringify(state));
    } catch (_) { /* storage may be unavailable */ }
  }

  function clearLockout() {
    try { localStorage.removeItem(LOGIN_ATTEMPTS_KEY); } catch (_) {}
  }

  function friendlyAuthError(error) {
    const message = String((error && error.message) || '');
    const lower = message.toLowerCase();

    if (lower.includes('invalid login credentials')) return 'Invalid ID or password.';
    if (lower.includes('email not confirmed')) return 'This account is not confirmed yet. Contact the administrator.';
    if (lower.includes('too many')) return 'Too many attempts. Please wait a few minutes and try again.';
    if (lower.includes('failed to fetch') || lower.includes('network')) return 'Network error. Check your internet connection.';
    if (lower.includes('database error')) return 'The login service is temporarily unavailable.';
    return message || 'Sign in failed. Please try again.';
  }

  // ------------------------------------------------------------ theme + nav

  const THEME_ICONS =
    '<span class="theme-toggle-sun" aria-hidden="true">' +
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
    '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' +
    '</svg></span>' +
    '<span class="theme-toggle-moon" aria-hidden="true">' +
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>' +
    '</span>';

  function applyTheme(theme) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    document.body.classList.toggle('dark-mode', next === 'dark');
    try { localStorage.setItem(THEME_KEY, next); } catch (_) {}

    document.querySelectorAll('#theme-toggle, #theme-toggle-btn').forEach((btn) => {
      btn.classList.add('theme-toggle');
      if (btn.id === 'theme-toggle' && btn.dataset.themeIcons !== '1') {
        btn.innerHTML = THEME_ICONS;
        btn.dataset.themeIcons = '1';
      }
      btn.setAttribute('aria-pressed', next === 'dark' ? 'true' : 'false');
      btn.setAttribute('title', next === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      btn.setAttribute('aria-label', btn.getAttribute('title'));
    });

    const label = document.getElementById('current-theme');
    if (label) label.textContent = next === 'dark' ? 'Dark Mode' : 'Light Mode';
  }

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  window.toggleTheme = function () {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  };

  window.initTheme = function () {
    applyTheme(currentTheme());
    document.querySelectorAll('#theme-toggle, #theme-toggle-btn').forEach((btn) => {
      if (btn.dataset.themeBound === '1') return;
      btn.dataset.themeBound = '1';
      btn.addEventListener('click', window.toggleTheme);
    });
  };

  function markActiveNav() {
    const page = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    document.querySelectorAll('.sidebar-nav a').forEach((link) => {
      const href = (link.getAttribute('href') || '').toLowerCase();
      if (!link.title) link.title = (link.textContent || '').replace(/\s+/g, ' ').trim();
      if (href === page) link.classList.add('active');
      else if (!link.classList.contains('active')) link.classList.remove('active');
    });
  }

  // Keep every page's sidebar consistent without editing twelve HTML files.
  // Pages that already contain the link are left untouched.
  function injectNav() {
    const nav = document.querySelector('.sidebar-nav');
    if (!nav) return;
    const exists = (href) => Array.from(nav.querySelectorAll('a'))
      .some((a) => (a.getAttribute('href') || '').toLowerCase() === href);
    let anchor = Array.from(nav.querySelectorAll('a'))
      .find((a) => (a.getAttribute('href') || '').toLowerCase() === 'billing.html');
    if (!anchor) return;

    const items = [
      ['orders.html', 'orders', 'Orders'],
      ['kots.html', 'kitchen', 'Kitchen (KOT)']
    ];
    items.forEach(([href, icon, label]) => {
      if (exists(href)) return;
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = href;
      const span = document.createElement('span');
      span.className = 'nav-icon';
      span.setAttribute('data-icon', icon);
      a.appendChild(span);
      a.appendChild(document.createTextNode(' ' + label));
      li.appendChild(a);
      anchor.parentNode.insertBefore(li, anchor.nextSibling);
      anchor = a;
    });
    if (typeof window.nariusHydrateIcons === 'function') window.nariusHydrateIcons(nav);
    if (typeof window.nariusHydrateIcons === 'function') window.nariusHydrateIcons(document);
  }

  function initMobileNav() {
    const sidebar = document.querySelector('.sidebar');
    const toggle = document.getElementById('nav-toggle');
    if (!sidebar || !toggle) return;

    const wrapper = document.querySelector('.app-wrapper');
    const isMobile = () => window.matchMedia('(max-width: 900px)').matches;

    let backdrop = document.querySelector('.overlay-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 'overlay-backdrop';
      document.body.appendChild(backdrop);
    }

    const close = () => {
      sidebar.classList.remove('open');
      backdrop.classList.remove('active');
      toggle.setAttribute('aria-expanded', 'false');
    };

    // Restore the desktop collapse preference.
    try {
      if (localStorage.getItem('narius_sidebar_collapsed') === '1' && !isMobile()) {
        wrapper && wrapper.classList.add('sidebar-collapsed');
      }
    } catch (_) {}

    if (toggle.dataset.bound === '1') return;
    toggle.dataset.bound = '1';

    toggle.addEventListener('click', () => {
      if (isMobile()) {
        const open = sidebar.classList.toggle('open');
        backdrop.classList.toggle('active', open);
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        return;
      }
      const collapsed = wrapper ? wrapper.classList.toggle('sidebar-collapsed') : false;
      sidebar.classList.remove('open');
      backdrop.classList.remove('active');
      try { localStorage.setItem('narius_sidebar_collapsed', collapsed ? '1' : '0'); } catch (_) {}
    });

    backdrop.addEventListener('click', close);
    sidebar.querySelectorAll('a').forEach((a) => a.addEventListener('click', close));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    window.addEventListener('resize', () => { if (!isMobile()) close(); });
  }

  // -------------------------------------------------------------- password

  const EYE_OPEN =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z"/><circle cx="12" cy="12" r="3"/></svg>';

  const EYE_OFF =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a20.6 20.6 0 0 1 5.06-5.94"/>' +
    '<path d="M9.9 4.24A10.9 10.9 0 0 1 12 4c7 0 11 7 11 7a20.6 20.6 0 0 1-3.22 4.31"/>' +
    '<path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

  function initPasswordToggle() {
    const input = document.getElementById('login-password');
    const button = document.getElementById('toggle-password');
    if (!input || !button) return;

    button.innerHTML = EYE_OPEN;
    button.setAttribute('aria-label', 'Show password');
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('title', 'Show password');

    button.addEventListener('click', (event) => {
      event.preventDefault();
      const reveal = input.getAttribute('type') === 'password';

      // Preserve the value and caret across the type switch.
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const value = input.value;

      input.setAttribute('type', reveal ? 'text' : 'password');
      input.value = value;
      try { input.setSelectionRange(start, end); } catch (_) {}

      button.innerHTML = reveal ? EYE_OFF : EYE_OPEN;
      const label = reveal ? 'Hide password' : 'Show password';
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
      button.setAttribute('aria-pressed', reveal ? 'true' : 'false');

      // Keep focus on the field so typing can continue on mobile.
      input.focus({ preventScroll: true });
    });
  }

  // ---------------------------------------------------------------- session

  window.getCurrentUser = function () {
    return window.__nariusUser || null;
  };

  window.getCurrentUserId = function () {
    const user = window.getCurrentUser();
    return user ? user.id : null;
  };

  window.getCurrentUsername = function () {
    const user = window.getCurrentUser();
    return user ? user.username : null;
  };

  function displayNameFor(user) {
    const meta = (user && user.user_metadata) || {};
    return meta.admin_id || meta.username || (user && user.email ? user.email.split('@')[0] : 'User');
  }

  window.login = async function (adminId, password) {
    const client = getClient();
    if (!client) {
      loginMessage('Login service failed to load. Refresh the page.', 'error');
      return false;
    }

    const email = adminIdToEmail(adminId);
    if (!email || !password) {
      loginMessage('Enter your ID and password.', 'error');
      return false;
    }

    const lock = readLockout();
    if (lock.until && Date.now() < lock.until) {
      const minutes = Math.ceil((lock.until - Date.now()) / 60000);
      loginMessage('Too many failed attempts. Try again in ' + minutes + ' minute(s).', 'error');
      return false;
    }

    setFormBusy(true);
    loginMessage('');

    try {
      const { data, error } = await client.auth.signInWithPassword({ email, password });

      if (error) {
        const nextCount = lock.count + 1;
        const until = nextCount >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOCKOUT_MS : 0;
        writeLockout({ count: nextCount, until });
        loginMessage(friendlyAuthError(error), 'error');
        setFormBusy(false);
        return false;
      }

      if (!data || !data.user) {
        loginMessage('Sign in failed. Please try again.', 'error');
        setFormBusy(false);
        return false;
      }

      clearLockout();
      const meta = data.user.user_metadata || {};
      window.__nariusUser = {
        id: data.user.id,
        email: data.user.email,
        username: displayNameFor(data.user),
        role: meta.role || 'owner'
      };

      loginMessage('Signed in. Redirecting…', 'success');
      const params = new URLSearchParams(location.search);
      const next = params.get('next');
      const target = next && /^[\w.-]+\.html$/.test(next) ? next : 'dashboard.html';
      window.location.replace(target);
      return true;
    } catch (err) {
      loginMessage(friendlyAuthError(err), 'error');
      setFormBusy(false);
      return false;
    }
  };

  window.logout = async function () {
    const client = getClient();
    try { if (client) await client.auth.signOut(); } catch (_) {}
    window.__nariusUser = null;
    window.location.replace('index.html');
  };

  window.isLoggedIn = function () {
    return window.getCurrentUser();
  };

  window.requireLogin = async function () {
    const client = getClient();
    if (!client) {
      window.location.replace('index.html');
      return null;
    }

    const { data } = await client.auth.getSession();
    const session = data && data.session;
    if (!session || !session.user) {
      const here = (location.pathname.split('/').pop() || 'dashboard.html');
      window.location.replace('index.html?next=' + encodeURIComponent(here));
      return null;
    }

    const meta = session.user.user_metadata || {};
    window.__nariusUser = {
      id: session.user.id,
      email: session.user.email,
      username: displayNameFor(session.user),
      role: meta.role || 'owner'
    };
    return window.__nariusUser;
  };

  window.redirectIfLoggedIn = async function () {
    const client = getClient();
    if (!client) return false;
    const { data } = await client.auth.getSession();
    if (data && data.session) {
      window.location.replace('dashboard.html');
      return true;
    }
    return false;
  };

  // ----------------------------------------------------------- page wiring

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    const secure = location.protocol === 'https:' ||
      location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!secure) return;

    window.addEventListener('load', () => {
      // Relative path so the app also works when hosted under a sub-path.
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }

  window.initLoginPage = function () {
    window.initTheme();
    initPasswordToggle();
    registerServiceWorker();

    const form = document.getElementById('login-form');
    if (form && form.dataset.bound !== '1') {
      form.dataset.bound = '1';
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        const id = document.getElementById('login-id');
        const password = document.getElementById('login-password');
        window.login(id ? id.value : '', password ? password.value : '');
      });
    }

    // If a session already exists, go straight to the dashboard.
    window.redirectIfLoggedIn();
  };

  window.initProtectedPage = async function () {
    window.initTheme();
    injectNav();
    initMobileNav();
    markActiveNav();
    registerServiceWorker();

    const user = await window.requireLogin();
    if (!user) return null;

    // Refresh connection state and replay any bills queued while offline.
    if (window.db) {
      window.db.updateOfflineStatus();
      window.db.syncOfflineData().catch(() => {});
    }

    const initial = document.getElementById('user-initial');
    if (initial) initial.textContent = (user.username || 'U').charAt(0).toUpperCase();

    const display = document.getElementById('user-display');
    if (display) display.textContent = user.username;

    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn && logoutBtn.dataset.bound !== '1') {
      logoutBtn.dataset.bound = '1';
      logoutBtn.addEventListener('click', (event) => {
        event.preventDefault();
        window.logout();
      });
    }

    const client = getClient();
    if (client && client.auth.onAuthStateChange) {
      client.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') window.location.replace('index.html');
      });
    }

    return user;
  };

  window.adminIdToEmail = adminIdToEmail;
})();
