// ============================================================================
// NARIUS By Abhinash - QR helper
// Renders a PNG data URL from the vendored qrcode-generator library so the
// same image works in <img> tags and in jsPDF (which does not accept GIF).
// ============================================================================

(function () {
  'use strict';

  function toDataURL(text, options) {
    if (typeof window.qrcode !== 'function') {
      throw new Error('QR library is not loaded.');
    }
    const opts = options || {};
    const level = opts.errorCorrectionLevel || 'M';
    const target = Math.max(80, Number(opts.size || opts.width) || 420);
    const margin = opts.margin == null ? 4 : Math.max(0, Number(opts.margin) || 0);

    const qr = window.qrcode(0, level);
    qr.addData(String(text));
    qr.make();

    const count = qr.getModuleCount();
    const cell = Math.max(1, Math.floor(target / (count + margin * 2)));
    const size = cell * (count + margin * 2);

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = (opts.color && opts.color.light) || '#FFFFFF';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = (opts.color && opts.color.dark) || '#000000';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) {
          ctx.fillRect((col + margin) * cell, (row + margin) * cell, cell, cell);
        }
      }
    }
    return canvas.toDataURL('image/png');
  }

  window.NariusQR = { toDataURL };
})();
