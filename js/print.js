// ============================================================================
// NARIUS By Abhinash - thermal print helpers
//
// Browsers cannot silently choose a physical printer. The reliable method is
// the browser print dialog with "Save as PDF" or an installed 58/80mm driver.
// Every ticket is printed through a hidden same-origin iframe, so no popup
// blocker interferes and the main page is never printed by accident.
//
// KOT rules: kitchen only. No business name, logo, prices, tax, discount,
// payment or NARIUS credit. Compact header, one large token, no metadata
// footer. A reprint marker appears only when the ticket is actually a reprint.
// Bill rules: customer receipt, optional business identity, mandatory footer.
//
// Paper safety: every sheet keeps at least 3mm of blank paper on each side,
// long words wrap instead of widening the page, and the amount column never
// shrinks, so a right-aligned price can never be clipped by the print head.
// ============================================================================

(function () {
  'use strict';

  const locks = new Set();
  const FOOTER = 'Powered via NARIUS By Abhinash';

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(value) {
    const n = Number(value) || 0;
    return (n < 0 ? '-₹' : '₹') + Math.abs(n).toFixed(2);
  }

  function formatToken(value) {
    if (value == null || value === '') return '';
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    return String(n).padStart(3, '0');
  }

  function orderTypeLabel(type) {
    if (type === 'dine_in') return 'DINE-IN';
    if (type === 'takeaway') return 'TAKEAWAY';
    return '';
  }

  function dateTime(value) {
    return new Date(value || Date.now()).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  function shortDateTime(value) {
    return new Date(value || Date.now()).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
  }

  // ------------------------------------------------------------------- KOT

  function kotHtml(kot, profile, options) {
    const opts = options || {};
    const width = Number(opts.width) === 58 ? 58 : 80;
    const items = kot.items || [];
    const reprint = !!opts.reprint || Number(kot.print_count) > 0;
    const additional = Number(kot.batch_no) > 1;
    const token = formatToken(kot.token_no);
    const type = orderTypeLabel(kot.order_type);
    const table = kot.table_no ? 'TABLE ' + esc(kot.table_no) : '';

    const rows = items.map((item) => {
      const qty = Number(item.quantity != null ? item.quantity : item.qty) || 0;
      const variant = item.variant_name
        ? '<span class="kot-variant">' + esc(item.variant_name) + '</span>'
        : '';
      const addons = (item.addons || []).map((a) =>
        '<div class="kot-addon">+ ' + esc(a.option || a.name) + '</div>').join('');
      const note = item.note
        ? '<div class="kot-note">' + esc(item.note) + '</div>'
        : '';
      return '<div class="kot-item">' +
        '<div class="kot-qty">' + qty + '×</div>' +
        '<div class="kot-name">' + esc(item.product_name || item.name) + variant + '</div>' +
        addons + note + '</div>';
    }).join('');

    const typeLine = type
      ? '<div class="kot-type">' + type + (table ? ' · <small>' + table + '</small>' : '') + '</div>'
      : (table ? '<div class="kot-type"><small>' + table + '</small></div>' : '');

    return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<title>KOT ' + esc(kot.kot_no) + '</title>' +
      '<style>' + kotCss(width) + '</style></head><body>' +
      '<div class="kot">' +
      '<div class="kot-top"><div class="kot-heading">' +
      '<div class="kot-title"><span>KOT</span>#' + esc(kot.kot_no) + '</div>' +
      ((reprint || additional)
        ? '<div class="kot-flags">' + (reprint ? '<span class="kot-flag">REPRINT</span>' : '') +
          (additional ? '<span class="kot-flag">ADDITIONAL</span>' : '') + '</div>'
        : '') +
      '</div><div class="kot-time">' + shortDateTime(kot.created_at) +
      (additional ? '<br>Batch ' + Number(kot.batch_no) : '') + '</div></div>' +
      (token ? '<div class="kot-token"><span class="kot-token-label">Token</span>' +
        '<span class="kot-token-value">' + esc(token) + '</span></div>' : '') +
      typeLine +
      (kot.customer_name
        ? '<div class="kot-customer">' + esc(kot.customer_name) + '</div>'
        : '') +
      '<div class="kot-items">' + (rows || '<div class="kot-item"><div class="kot-name">No items</div></div>') + '</div>' +
      (kot.notes ? '<div class="kot-notes"><strong>Kitchen note</strong>' + esc(kot.notes) + '</div>' : '') +
      '</div></body></html>';
  }

  function kotCss(width) {
    const is58 = width === 58;
    const pad = is58 ? '2.6mm 3mm 3mm' : '3mm 3.5mm 4mm';
    return '@page{size:' + width + 'mm auto;margin:0}' +
      '*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'html,body{margin:0;padding:0;background:#fff;color:#000}' +
      'body{width:' + width + 'mm;font-family:Arial,Helvetica,sans-serif}' +
      '.kot{width:' + width + 'mm;padding:' + pad + ';font-size:' + (is58 ? '10.5px' : '12px') + ';line-height:1.28;overflow-wrap:anywhere}' +
      '.kot-top{display:flex;justify-content:space-between;align-items:flex-start;gap:3mm;border-bottom:2px solid #000;padding-bottom:1.4mm}' +
      '.kot-heading{min-width:0}' +
      '.kot-title{font-size:' + (is58 ? '15px' : '18px') + ';font-weight:800;line-height:1.1;letter-spacing:.3px;white-space:nowrap}' +
      '.kot-title span{font-size:' + (is58 ? '9px' : '10.5px') + ';letter-spacing:1.2px;margin-right:1mm}' +
      '.kot-flags{display:flex;flex-wrap:wrap;gap:1.2mm;margin-top:.8mm}' +
      '.kot-flag{border:1.4px solid #000;font-size:' + (is58 ? '8px' : '8.5px') + ';font-weight:800;letter-spacing:.6px;padding:.4mm 1.4mm}' +
      '.kot-time{font-size:' + (is58 ? '8.8px' : '9.5px') + ';text-align:right;line-height:1.35;white-space:nowrap}' +
      '.kot-token{display:flex;align-items:baseline;justify-content:space-between;gap:3mm;border:2px solid #000;margin:1.8mm 0 1.4mm;padding:1mm 2mm}' +
      '.kot-token-label{font-size:' + (is58 ? '8px' : '9px') + ';letter-spacing:1.6px;text-transform:uppercase;font-weight:700}' +
      '.kot-token-value{font-size:' + (is58 ? '23px' : '28px') + ';font-weight:800;line-height:1;letter-spacing:1px;font-variant-numeric:tabular-nums}' +
      '.kot-type{font-size:' + (is58 ? '12px' : '14px') + ';font-weight:800;letter-spacing:.6px;margin:0 0 1.2mm;line-height:1.2}' +
      '.kot-type small{font-size:' + (is58 ? '10px' : '11px') + ';font-weight:700;letter-spacing:.3px}' +
      '.kot-customer{font-size:' + (is58 ? '9.5px' : '10.5px') + ';margin:0 0 1.2mm;font-weight:600}' +
      '.kot-items{border-top:2px solid #000;border-bottom:2px solid #000;margin:0 0 2mm}' +
      '.kot-item{display:grid;grid-template-columns:' + (is58 ? '9mm' : '11mm') + ' minmax(0,1fr);column-gap:' +
      (is58 ? '2mm' : '2.5mm') + ';padding:' + (is58 ? '1.3mm' : '1.6mm') + ' 0;border-bottom:1px dashed #999;break-inside:avoid}' +
      '.kot-item:last-child{border-bottom:0}' +
      '.kot-qty{font-size:' + (is58 ? '17px' : '20px') + ';font-weight:800;line-height:1.05;font-variant-numeric:tabular-nums}' +
      '.kot-name{font-size:' + (is58 ? '12px' : '14px') + ';font-weight:800;line-height:1.25;overflow-wrap:anywhere}' +
      '.kot-variant{display:inline-block;border:1.2px solid #000;padding:0 1mm;margin-left:1mm;font-size:' + (is58 ? '8.5px' : '9px') + ';font-weight:700;vertical-align:1px}' +
      '.kot-addon{grid-column:2;font-size:' + (is58 ? '10px' : '11px') + ';font-weight:600;line-height:1.3;margin-top:.3mm}' +
      '.kot-note{grid-column:2;font-size:' + (is58 ? '10px' : '11px') + ';font-weight:800;line-height:1.3;border-left:2px solid #000;padding-left:1.5mm;margin-top:.6mm}' +
      '.kot-notes{border:1.5px solid #000;padding:1.4mm;font-size:' + (is58 ? '9.5px' : '10.5px') + ';line-height:1.35;margin-top:1.5mm}' +
      '.kot-notes strong{display:block;font-size:8.5px;letter-spacing:.8px;text-transform:uppercase;margin-bottom:.4mm}' +
      '@media print{body{width:' + width + 'mm}.kot{width:' + width + 'mm}}';
  }

  // ---------------------------------------------------------------- receipt

  function receiptCss(width) {
    const is58 = width === 58;
    return '@page{size:' + width + 'mm auto;margin:0}' +
      '*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'html,body{margin:0;padding:0;background:#fff;color:#000}' +
      'body{width:' + width + 'mm;font-family:Arial,Helvetica,sans-serif}' +
      '.receipt{width:' + width + 'mm;padding:' + (is58 ? '3.2mm 3.5mm 3.5mm' : '3.6mm 4mm 4mm') + ';' +
      'font-size:' + (is58 ? '9.5px' : '10.6px') + ';line-height:1.38;overflow-wrap:anywhere}' +
      '.receipt-head{text-align:center}' +
      '.receipt-logo{display:block;width:auto;height:auto;max-width:' + (is58 ? '34mm' : '52mm') + ';max-height:' +
      (is58 ? '17mm' : '22mm') + ';margin:0 auto 1.8mm;object-fit:contain}' +
      '.receipt-business{font-size:' + (is58 ? '14px' : '17px') + ';font-weight:800;line-height:1.15;letter-spacing:.1px;margin:0 0 1mm}' +
      '.receipt-address,.receipt-contact{margin:0;font-size:' + (is58 ? '8.4px' : '9.2px') + ';line-height:1.35;color:#222}' +
      '.receipt-rule{border-top:1px dashed #777;margin:2.2mm 0}' +
      '.receipt-highlight{display:flex;align-items:stretch;gap:' + (is58 ? '1.6mm' : '2mm') + ';margin:1mm 0 1.6mm}' +
      '.receipt-token-block{display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'border:2px solid #000;padding:1mm 2.4mm;min-width:' + (is58 ? '16mm' : '18mm') + '}' +
      '.receipt-token-label{font-size:8px;letter-spacing:1.2px;text-transform:uppercase;font-weight:700}' +
      '.receipt-token{font-size:' + (is58 ? '21px' : '24px') + ';line-height:1.05;font-weight:800;letter-spacing:.5px;font-variant-numeric:tabular-nums}' +
      '.receipt-bill-block{flex:1;display:flex;flex-direction:column;align-items:flex-end;justify-content:center;text-align:right;min-width:0}' +
      '.receipt-bill-label{font-size:8.4px;letter-spacing:1px;text-transform:uppercase;font-weight:700;color:#333}' +
      '.receipt-bill-no{font-size:' + (is58 ? '15px' : '17px') + ';line-height:1.15;font-weight:800}' +
      '.receipt-meta{display:flex;flex-direction:column;gap:.7mm}' +
      '.receipt-meta-row{display:flex;justify-content:space-between;gap:3mm;font-size:' + (is58 ? '9px' : '9.8px') + '}' +
      '.receipt-meta-key{color:#333;white-space:nowrap}' +
      '.receipt-meta-value{text-align:right;font-weight:600;min-width:0}' +
      '.receipt-items{display:flex;flex-direction:column}' +
      '.receipt-item{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:3mm;padding:1.5mm 0;border-bottom:1px dotted #bbb}' +
      '.receipt-item:last-child{border-bottom:0}' +
      '.receipt-item-name{grid-column:1/-1;font-size:' + (is58 ? '9.6px' : '10.6px') + ';font-weight:700;line-height:1.3;overflow-wrap:anywhere}' +
      '.receipt-item-name em{font-style:normal;font-weight:500;color:#333}' +
      '.receipt-item-meta{grid-column:1;font-size:' + (is58 ? '8.4px' : '9.2px') + ';color:#333;align-self:end;font-variant-numeric:tabular-nums}' +
      '.receipt-item-amount{grid-column:2;font-size:' + (is58 ? '9.6px' : '10.4px') + ';font-weight:700;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums;align-self:end}' +
      '.receipt-addon{grid-column:1/-1;font-size:' + (is58 ? '8.2px' : '8.8px') + ';color:#333;padding-left:2.5mm;line-height:1.3}' +
      '.receipt-item-note{grid-column:1/-1;font-size:' + (is58 ? '8.2px' : '8.8px') + ';color:#222;padding-left:2.5mm;font-weight:600;line-height:1.3}' +
      '.receipt-totals{display:flex;flex-direction:column;gap:.8mm;font-size:' + (is58 ? '9px' : '9.8px') + '}' +
      '.receipt-totals>div{display:flex;justify-content:space-between;gap:3mm}' +
      '.receipt-totals>div>span:last-child{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}' +
      '.receipt-total{font-size:' + (is58 ? '12px' : '14px') + ';font-weight:800;border-top:1.4px solid #000;padding-top:1.2mm;margin-top:.8mm}' +
      '.receipt-pay-line{padding-left:3mm;font-size:' + (is58 ? '8.4px' : '9.2px') + ';color:#222}' +
      '.receipt-balance{font-weight:800}' +
      '.receipt-void{border:2px solid #000;text-align:center;font-weight:800;letter-spacing:1px;padding:1.4mm;margin:2mm 0;font-size:11px}' +
      '.receipt-note{border:1px solid #000;padding:1.6mm;margin:2mm 0;font-size:' + (is58 ? '8.2px' : '8.8px') + ';line-height:1.35}' +
      '.receipt-version{text-align:center;font-size:7.4px;color:#555;margin-top:.8mm}' +
      '.receipt-qr{text-align:center;margin-top:2mm;break-inside:avoid}' +
      '.receipt-qr img{display:block;width:' + (is58 ? '20mm' : '24mm') + ';height:' +
      (is58 ? '20mm' : '24mm') + ';margin:0 auto;image-rendering:pixelated}' +
      '.receipt-qr p{margin:.8mm 0 0;font-size:7.8px;color:#333}' +
      '.receipt-footer{margin-top:2.4mm;text-align:center;font-size:7.6px;color:#666}' +
      '.receipt-empty{font-size:' + (is58 ? '8.6px' : '9.2px') + ';color:#444;margin:0}' +
      '@media print{body{width:' + width + 'mm}.receipt{width:' + width + 'mm;box-shadow:none}}';
  }

  function receiptHtml(bill, profile, options) {
    const opts = options || {};
    if (!window.NariusReceipt || typeof window.NariusReceipt.html !== 'function') return '';
    const width = Number(opts.width || (profile && profile.receipt_width) || 80) === 58 ? 58 : 80;
    const business = Object.assign({}, bill.business_snapshot || bill.business || {});
    if (profile) {
      if (profile.business_name) business.business_name = profile.business_name;
      if (profile.business_address) business.business_address = profile.business_address;
      if (profile.business_phone) business.business_phone = profile.business_phone;
      if (profile.business_email) business.business_email = profile.business_email;
      if (profile.gst_number) business.gst_number = profile.gst_number;
      if (profile.business_logo_url) business.business_logo_url = profile.business_logo_url;
      if (profile.tax_name) business.tax_name = profile.tax_name;
      if (profile.receipt_width) business.receipt_width = profile.receipt_width;
      if (profile.show_qr != null) business.show_qr = profile.show_qr;
    }
    business.bill_footer = FOOTER;
    const body = window.NariusReceipt.html(
      Object.assign({}, bill, { business }),
      { width, token: bill.public_token || opts.token }
    );
    return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<title>Bill ' + esc(bill.bill_no) + '</title>' +
      '<style>' + receiptCss(width) + '</style></head><body>' + body + '</body></html>';
  }

  function printReceipt(bill, profile, options) {
    if (!bill) return false;
    const html = receiptHtml(bill, profile, options);
    if (!html) return false;
    return printThroughIframe(html, 'bill-' + (bill.id || bill.bill_no), (doc) => {
      // Paint the QR inside the iframe before printing.
      const token = bill.public_token;
      if (token && window.NariusReceipt && window.NariusReceipt.paintQr) {
        try { window.NariusReceipt.paintQr(doc.querySelector('.receipt'), token); } catch (_) {}
      }
    });
  }

  // ---------------------------------------------------------------- iframe

  function printThroughIframe(html, key, beforePrint) {
    const lockKey = String(key || 'print');
    if (locks.has(lockKey)) return false;
    locks.add(lockKey);
    setTimeout(() => locks.delete(lockKey), 2500);

    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(frame);

    const doc = frame.contentWindow.document;
    doc.open();
    doc.write(html);
    doc.close();

    if (typeof beforePrint === 'function') {
      try { beforePrint(doc); } catch (_) {}
    }

    const cleanup = () => {
      setTimeout(() => { try { frame.remove(); } catch (_) {} }, 1400);
    };

    const fire = () => {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (_) {}
      cleanup();
    };

    // Wait for fonts and images (logo + QR) so a printed bill never loses
    // either of them.
    const images = Array.from(doc.images || []);
    const imagesReady = Promise.all(images.map((img) => {
      if (img.complete && img.naturalWidth) return Promise.resolve();
      return new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 3500);
      });
    }));

    const fontsReady = (doc.fonts && doc.fonts.ready) ? doc.fonts.ready.catch(() => {}) : Promise.resolve();
    Promise.all([fontsReady, imagesReady]).then(() => setTimeout(fire, 140));
    return true;
  }

  function printKot(kot, profile, options) {
    const opts = options || {};
    const html = kotHtml(kot, profile, { width: opts.width || 80, reprint: opts.reprint });
    return printThroughIframe(html, 'kot-' + (kot.id || kot.kot_no));
  }

  window.NariusPrint = {
    kotHtml,
    printKot,
    receiptHtml,
    printReceipt,
    formatToken,
    money
  };
})();
