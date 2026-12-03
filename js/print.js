// ============================================================================
// NARIUS By Abhinash - thermal print helpers
//
// Browsers cannot silently choose a physical printer. The reliable method is
// the browser print dialog with "Save as PDF" or an installed 58/80mm driver.
// Every ticket is printed through a hidden same-origin iframe, so no popup
// blocker interferes and the main page is never printed by accident.
//
// KOT rules: kitchen only. No business name, logo, prices, tax, discount,
// payment or NARIUS credit. Large token and large quantities.
// Bill rules: customer receipt, optional business identity, mandatory footer.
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

  // ------------------------------------------------------------------- KOT

  function kotHtml(kot, profile, options) {
    const opts = options || {};
    const width = Number(opts.width) === 58 ? 58 : 80;
    const items = kot.items || [];
    const reprint = !!opts.reprint || Number(kot.print_count) > 0;
    const additional = Number(kot.batch_no) > 1;
    const token = formatToken(kot.token_no);

    const rows = items.map((item) => {
      const qty = Number(item.quantity != null ? item.quantity : item.qty) || 0;
      const variant = item.variant_name
        ? '<span class="variant">' + esc(item.variant_name) + '</span>'
        : '';
      const addons = (item.addons || []).map((a) =>
        '<div class="addon">+ ' + esc(a.option || a.name) + '</div>').join('');
      const note = item.note
        ? '<div class="item-note">' + esc(item.note) + '</div>'
        : '';
      return '<div class="item">' +
        '<div class="item-row"><span class="qty">' + qty + '×</span>' +
        '<span class="name">' + esc(item.product_name || item.name) + variant + '</span></div>' +
        addons + note + '</div>';
    }).join('');

    return '<!DOCTYPE html><html><head><meta charset="utf-8">' +
      '<title>KOT ' + esc(kot.kot_no) + '</title>' +
      '<style>' +
      '@page{size:' + width + 'mm auto;margin:0}' +
      '*{box-sizing:border-box}' +
      'html,body{margin:0;padding:0;background:#fff;color:#000;font-family:"Segoe UI",Arial,sans-serif}' +
      'body{width:' + width + 'mm;padding:' + (width === 58 ? '4mm' : '5mm') + '}' +
      '.top{display:flex;justify-content:space-between;align-items:flex-start;gap:3mm;border-bottom:2px solid #000;padding-bottom:2mm}' +
      '.kot-label{font-size:11px;letter-spacing:1.4px;text-transform:uppercase;font-weight:700}' +
      '.kot-no{font-size:20px;font-weight:800;line-height:1.1;margin-top:0.5mm}' +
      '.kot-time{font-size:11px;text-align:right;line-height:1.4;white-space:nowrap}' +
      '.token{border:3px solid #000;margin:3mm 0;padding:2mm;text-align:center}' +
      '.token-label{font-size:11px;letter-spacing:2px;text-transform:uppercase;font-weight:700}' +
      '.token-value{font-size:46px;line-height:1;font-weight:800;letter-spacing:2px;margin-top:0.6mm}' +
      '.flags{display:flex;gap:2mm;flex-wrap:wrap;margin:1mm 0}' +
      '.flag{border:1.6px solid #000;padding:0.8mm 2mm;font-size:11px;font-weight:800;letter-spacing:0.5px}' +
      '.type{margin:2.2mm 0;border:2px solid #000;padding:2mm;text-align:center;font-size:20px;font-weight:800;letter-spacing:1px}' +
      '.type small{display:block;font-size:15px;font-weight:700;letter-spacing:0;margin-top:0.6mm}' +
      '.meta{display:flex;justify-content:space-between;gap:3mm;font-size:12px;margin:1mm 0}' +
      '.meta strong{font-size:13px}' +
      '.items{border-top:2px solid #000;border-bottom:2px solid #000;padding:1mm 0;margin:2mm 0}' +
      '.item{padding:2.2mm 0;border-bottom:1px dashed #999}' +
      '.item:last-child{border-bottom:0}' +
      '.item-row{display:flex;gap:3mm;align-items:baseline}' +
      '.qty{font-size:26px;font-weight:800;min-width:13mm;line-height:1}' +
      '.name{font-size:17px;font-weight:800;line-height:1.25;flex:1}' +
      '.variant{display:inline-block;border:1.4px solid #000;padding:0 1.4mm;margin-left:1.4mm;font-size:12px;font-weight:700;vertical-align:middle}' +
      '.addon{font-size:14px;margin-left:16mm;margin-top:0.6mm;font-weight:600}' +
      '.item-note{font-size:14px;margin-left:16mm;margin-top:1mm;border-left:3px solid #000;padding-left:2mm;font-weight:800}' +
      '.note{border:2px solid #000;padding:2mm;font-size:13px;margin:2mm 0;line-height:1.35}' +
      '.note strong{display:block;font-size:11px;letter-spacing:0.8px;text-transform:uppercase;margin-bottom:0.6mm}' +
      '.foot{text-align:center;font-size:11px;font-weight:700;margin-top:2.4mm;letter-spacing:0.5px}' +
      '</style></head><body>' +
      '<div class="top"><div><div class="kot-label">Kitchen Order</div>' +
      '<div class="kot-no">KOT #' + esc(kot.kot_no) + '</div></div>' +
      '<div class="kot-time">' + dateTime(kot.created_at) +
      (Number(kot.batch_no) > 1 ? '<br>Batch ' + Number(kot.batch_no) : '') + '</div></div>' +
      (token ? '<div class="token"><div class="token-label">Token</div>' +
        '<div class="token-value">' + esc(token) + '</div></div>' : '') +
      ((reprint || additional)
        ? '<div class="flags">' + (reprint ? '<span class="flag">REPRINT</span>' : '') +
          (additional ? '<span class="flag">ADDITIONAL ITEMS</span>' : '') + '</div>'
        : '') +
      (orderTypeLabel(kot.order_type)
        ? '<div class="type">' + orderTypeLabel(kot.order_type) +
          (kot.table_no ? '<small>TABLE ' + esc(kot.table_no) + '</small>' : '') + '</div>'
        : '') +
      (kot.customer_name
        ? '<div class="meta"><span>Customer</span><span><strong>' + esc(kot.customer_name) + '</strong></span></div>'
        : '') +
      '<div class="items">' + (rows || '<div class="item"><span class="name">No items</span></div>') + '</div>' +
      (kot.notes ? '<div class="note"><strong>Kitchen note</strong>' + esc(kot.notes) + '</div>' : '') +
      '<div class="foot">' + (reprint ? 'REPRINT · ' : '') + 'KOT #' + esc(kot.kot_no) +
      ' · ' + esc(String(kot.status || 'new').toUpperCase()) + '</div>' +
      '</body></html>';
  }

  // ---------------------------------------------------------------- receipt

  function receiptCss(width) {
    const pad = width === 58 ? '4mm' : '5mm';
    const base = width === 58 ? '9px' : '9.6px';
    const small = width === 58 ? '8px' : '8.6px';
    return '@page{size:' + width + 'mm auto;margin:0}' +
      '*{box-sizing:border-box}' +
      'html,body{margin:0;padding:0;background:#fff;color:#000;' +
      'font-family:"Segoe UI",Arial,sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}' +
      'body{width:' + width + 'mm}' +
      '.receipt{width:' + width + 'mm;padding:' + pad + ';font-size:' + base + ';line-height:1.35}' +
      '.receipt-head{text-align:center}' +
      '.receipt-logo{display:block;max-width:60%;max-height:18mm;margin:0 auto 2mm;object-fit:contain}' +
      '.receipt-business{font-size:' + (width === 58 ? '15px' : '16px') + ';font-weight:800;letter-spacing:0.2px;margin:0 0 1mm}' +
      '.receipt-address,.receipt-contact{margin:0;font-size:' + small + ';color:#333;line-height:1.35}' +
      '.receipt-rule{border-top:1px dashed #666;margin:2.2mm 0}' +
      '.receipt-meta{display:flex;flex-direction:column;gap:0.6mm}' +
      '.receipt-meta-row{display:flex;justify-content:space-between;gap:6px;font-size:' + base + '}' +
      '.receipt-meta-row span:last-child{text-align:right}' +
      '.receipt-items{display:flex;flex-direction:column;gap:1.6mm}' +
      '.receipt-item-head{display:flex;justify-content:space-between;gap:6px;align-items:baseline}' +
      '.receipt-item-name{font-weight:700;font-size:' + base + '}' +
      '.receipt-item-name em{font-style:normal;font-weight:500;color:#333}' +
      '.receipt-item-amount{font-weight:700;white-space:nowrap}' +
      '.receipt-item-meta{font-size:' + small + ';color:#444}' +
      '.receipt-addon{font-size:' + small + ';color:#444;padding-left:2mm}' +
      '.receipt-item-note{font-size:' + small + ';color:#444;padding-left:2mm}' +
      '.receipt-totals{display:flex;flex-direction:column;gap:0.7mm;font-size:' + base + '}' +
      '.receipt-totals>div{display:flex;justify-content:space-between;gap:8px}' +
      '.receipt-total{font-size:' + (width === 58 ? '13px' : '14px') + ';font-weight:800;border-top:1px solid #000;padding-top:1mm;margin-top:0.6mm}' +
      '.receipt-pay-line{padding-left:3mm;color:#333;font-size:' + small + '}' +
      '.receipt-balance{font-weight:800}' +
      '.receipt-void{border:2px solid #000;text-align:center;font-weight:800;letter-spacing:1px;padding:1.4mm;margin:2mm 0;font-size:12px}' +
      '.receipt-note{border:1px solid #000;padding:1.6mm;margin:2mm 0;font-size:' + small + ';line-height:1.35}' +
      '.receipt-version{text-align:center;font-size:7.4px;color:#555;margin-top:0.8mm}' +
      '.receipt-qr{text-align:center;margin-top:2mm}' +
      '.receipt-qr img{display:block;width:' + (width === 58 ? '21mm' : '26mm') + ';height:' +
      (width === 58 ? '21mm' : '26mm') + ';margin:0 auto;image-rendering:pixelated}' +
      '.receipt-qr p{margin:0.8mm 0 0;font-size:7.8px;color:#333}' +
      '.receipt-footer{margin-top:2.4mm;text-align:center;font-size:7.6px;color:#666}' +
      '.receipt-empty{font-size:' + small + ';color:#444;margin:0}' +
      '.receipt[data-width="58"] .receipt-addon,' +
      '.receipt[data-width="58"] .receipt-item-note{padding-left:1.5mm}' +
      '@media print{body{width:' + width + 'mm}.receipt{width:' + width + 'mm}}';
  }

  function receiptHtml(bill, profile, options) {
    const opts = options || {};
    if (!window.NariusReceipt || typeof window.NariusReceipt.html !== 'function') return '';
    const width = Number(opts.width) === 58 ? 58 : 80;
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
