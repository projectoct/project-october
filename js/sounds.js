// ============================================================================
// NARIUS By Abhinash - POS sound effects
// Two original, locally generated sounds:
//   kot-bell.wav      mechanical counter call bell (Send KOT)
//   bill-printer.wav  warm two-note bill confirmation with a paper-feed tail
//                     (successful bill only)
// Sounds are preloaded, unlocked on the first user gesture for mobile browsers,
// debounced so an accidental double click cannot replay them, and controlled by
// a persisted enable toggle + volume setting.
// ============================================================================

(function () {
  'use strict';

  const KEY = 'narius_sound';
  const DEFAULTS = { enabled: true, volume: 0.8 };
  const FILES = {
    kot: 'assets/sounds/kot-bell.wav',
    bill: 'assets/sounds/bill-printer.wav'
  };
  const DEBOUNCE = { kot: 700, bill: 1400 };

  let settings = readSettings();
  let unlocked = false;
  let audioContext = null;
  const players = {};
  const lastPlayed = { kot: 0, bill: 0 };

  function readSettings() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return { ...DEFAULTS };
      const parsed = JSON.parse(raw);
      return {
        enabled: parsed.enabled !== false,
        volume: Math.min(1, Math.max(0, Number(parsed.volume)))
      };
    } catch (_) {
      return { ...DEFAULTS };
    }
  }

  function saveSettings() {
    try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch (_) {}
    applyVolume();
    document.dispatchEvent(new CustomEvent('narius:sound-settings', { detail: getSettings() }));
  }

  function getSettings() {
    return { enabled: settings.enabled, volume: settings.volume };
  }

  function setEnabled(value) {
    settings.enabled = Boolean(value);
    saveSettings();
  }

  function setVolume(value) {
    const n = Number(value);
    settings.volume = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : DEFAULTS.volume;
    saveSettings();
  }

  function preload() {
    Object.keys(FILES).forEach((name) => {
      try {
        const audio = new Audio(FILES[name]);
        audio.preload = 'auto';
        audio.volume = settings.volume;
        players[name] = audio;
      } catch (_) {}
    });
  }

  function applyVolume() {
    Object.keys(players).forEach((name) => {
      try { players[name].volume = settings.enabled ? settings.volume : 0; } catch (_) {}
    });
  }

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        audioContext = audioContext || new Ctx();
        if (audioContext.state === 'suspended') audioContext.resume().catch(() => {});
      }
    } catch (_) {}
    // Prime each element with a silent play so later programmatic playback is
    // allowed on iOS/Android after the first tap.
    Object.keys(players).forEach((name) => {
      const audio = players[name];
      if (!audio) return;
      const original = audio.volume;
      audio.volume = 0;
      const p = audio.play();
      if (p && p.then) p.then(() => { audio.pause(); audio.currentTime = 0; audio.volume = original; }).catch(() => { audio.volume = original; });
    });
  }

  function play(name) {
    if (!settings.enabled || settings.volume <= 0) return false;
    const now = Date.now();
    if (now - lastPlayed[name] < DEBOUNCE[name]) return false;
    lastPlayed[name] = now;
    const audio = players[name];
    if (!audio) return false;
    try {
      audio.pause();
      audio.currentTime = 0;
      audio.volume = settings.volume;
      const promise = audio.play();
      if (promise && promise.catch) promise.catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }

  function playKotBell() { return play('kot'); }
  function playBillPrinter() { return play('bill'); }

  function test(name) {
    if (!settings.enabled) setEnabled(true);
    const audio = players[name] || players.kot;
    if (!audio) return;
    try {
      audio.pause();
      audio.currentTime = 0;
      audio.volume = settings.volume || 0.8;
      const p = audio.play();
      if (p && p.catch) p.catch(() => {});
    } catch (_) {}
  }

  preload();

  ['pointerdown', 'touchstart', 'keydown'].forEach((eventName) => {
    document.addEventListener(eventName, unlock, { once: true, passive: true });
  });

  window.NariusSounds = {
    getSettings,
    setEnabled,
    setVolume,
    playKotBell,
    playBillPrinter,
    test,
    unlock
  };
})();
