// ============================================================================
// NARIUS By Abhinash - shared receipt markup
// One renderer feeds the public QR page and the admin print view, so the
// on-screen bill and the physical bill can never drift apart.
//
// Layout rules learned from 58mm/80mm thermal printers:
//  - the item name always owns a full-width line and may wrap;
//  - the amount column never shrinks, so a right-aligned price cannot clip;
//  - long words break instead of pushing the receipt wider than the paper;
//  - the token and bill number are the two things a customer looks for first.
// ============================================================================

(function () {
  'use strict';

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

  function paymentLabel(method) {
    const map = {
      cash: 'Cash', upi: 'Bank / UPI', card: 'Card', credit: 'Credit / Udhar',
      split: 'Split payment', other: 'Other'
    };
    return map[method] || (method ? method.charAt(0).toUpperCase() + method.slice(1) : 'Cash');
  }

  function orderTypeLabel(type) {
    if (type === 'dine_in') return 'Dine-in';
    if (type === 'takeaway') return 'Takeaway';
    return '';
  }

  function formatToken(value) {
    if (value == null || value === '') return '';
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    return String(n).padStart(3, '0');
  }

  function taxBuckets(items) {
    const buckets = {};
    (items || []).forEach((item) => {
      const rate = Number(item.tax_rate) || 0;
      const amount = Number(item.tax_amount) || 0;
      if (amount > 0) buckets[rate] = (buckets[rate] || 0) + amount;
    });
    return buckets;
  }

  function html(bill, options) {
    const opts = options || {};
    const business = Object.assign({}, bill.business || bill.business_snapshot || {}, opts.business || {});
    const items = bill.items || [];
    const width = Number(opts.width || business.receipt_width || 80) === 58 ? 58 : 80;
    const token = formatToken(bill.token_no || opts.token || '');
    const showQr = business.show_qr !== false && (opts.showQr !== false);
    const orderType = orderTypeLabel(bill.order_type);
    const table = bill.table_no ? 'Table ' + bill.table_no : '';
    const payments = bill.payments || [];
    const paid = payments.filter((p) => p.method !== 'credit')
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const balance = Math.max(0, (Number(bill.total_amount) || 0) - paid);
    const total = Number(bill.total_amount) || 0;
    const discount = Number(bill.discount_amount) || 0;
    const tax = Number(bill.tax_amount) || 0;
    const logo = business.business_logo_url
      ? '<img class="receipt-logo" src="' + esc(business.business_logo_url) + '" alt="' + esc(business.business_name || 'Business logo') + '">'
      : '';

    const itemRows = items.map((item) => {
      const qty = Number(item.quantity) || 0;
      const addons = (item.addons || []).map((a) =>
        '<div class="receipt-addon">+ ' + esc(a.option || a.name) +
        (Number(a.quantity) > 1 ? ' ×' + Number(a.quantity) : '') + '</div>').join('');
      const note = item.note ? '<div class="receipt-item-note">Note: ' + esc(item.note) + '</div>' : '';
      return '<div class="receipt-item">' +
        '<div class="receipt-item-name">' + esc(item.product_name) +
        (item.variant_name ? ' <em>(' + esc(item.variant_name) + ')</em>' : '') + '</div>' +
        '<div class="receipt-item-meta">' + qty + ' × ' + money(item.unit_price) +
        (Number(item.tax_rate) > 0 ? ' · ' + esc(business.tax_name || 'GST') + ' ' + Number(item.tax_rate) + '%' : '') +
        '</div>' +
        '<div class="receipt-item-amount">' + money(item.total) + '</div>' +
        addons + note + '</div>';
    }).join('');

    const buckets = taxBuckets(items);
    const bucketKeys = Object.keys(buckets).sort((a, b) => Number(a) - Number(b));
    const taxLines = bucketKeys.length
      ? bucketKeys.map((rate) => '<div><span>' + esc(business.tax_name || 'GST') + ' ' +
          Number(rate).toFixed(Number(rate) % 1 ? 2 : 0) + '%</span><span>' + money(buckets[rate]) + '</span></div>').join('')
      : (tax > 0 ? '<div><span>' + esc(business.tax_name || 'GST') + '</span><span>' + money(tax) + '</span></div>' : '');

    const paymentLines = payments.length && payments.length > 1
      ? payments.map((p) => '<div class="receipt-pay-line"><span>' + esc(paymentLabel(p.method)) +
          (p.method === 'credit' ? ' (credit)' : '') + '</span><span>' + money(p.amount) + '</span></div>').join('')
      : '';

    const dateText = new Date(bill.created_at || bill.bill_date || Date.now()).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    const metaRows = [];
    metaRows.push(['Date', dateText]);
    if (orderType) metaRows.push(['Order', orderType + (table ? ' · ' + table : '')]);
    if (bill.customer_name && bill.customer_name !== 'Walk-in') metaRows.push(['Customer', bill.customer_name]);
    if (bill.customer_phone) metaRows.push(['Phone', bill.customer_phone]);

    const voidBanner = bill.voided_at
      ? '<div class="receipt-void">CANCELLED BILL</div>'
      : '';

    // Only configured identity is printed. A blank profile must not produce
    // empty headings or stray separators.
    const businessName = String(business.business_name || '').trim();
    const contact = [business.business_phone, business.business_email]
      .map((v) => String(v || '').trim()).filter(Boolean).join(' | ');
    const hasIdentity = Boolean(logo || businessName || business.business_address || contact || business.gst_number);

    const billNo = bill.bill_no != null ? bill.bill_no : bill.bill_number;

    return '<div class="receipt" data-width="' + width + '">' +
      (hasIdentity
        ? '<header class="receipt-head">' + logo +
          (businessName ? '<h1 class="receipt-business">' + esc(businessName) + '</h1>' : '') +
          (business.business_address ? '<p class="receipt-address">' + esc(business.business_address) + '</p>' : '') +
          (contact ? '<p class="receipt-contact">' + esc(contact) + '</p>' : '') +
          (business.gst_number ? '<p class="receipt-contact">GSTIN: ' + esc(business.gst_number) + '</p>' : '') +
          '</header>' +
          '<div class="receipt-rule"></div>'
        : '') +
      voidBanner +
      '<div class="receipt-highlight">' +
      (token
        ? '<div class="receipt-token-block"><span class="receipt-token-label">Token</span>' +
          '<strong class="receipt-token">' + esc(token) + '</strong></div>'
        : '') +
      '<div class="receipt-bill-block"><span class="receipt-bill-label">Bill No.</span>' +
      '<strong class="receipt-bill-no">#' + esc(billNo != null ? billNo : '') + '</strong></div>' +
      '</div>' +
      '<div class="receipt-meta">' + metaRows.map((row) =>
        '<div class="receipt-meta-row"><span class="receipt-meta-key">' + esc(row[0]) + '</span>' +
        '<span class="receipt-meta-value">' + esc(row[1]) + '</span></div>').join('') +
      '</div>' +
      '<div class="receipt-rule"></div>' +
      '<div class="receipt-items">' + (itemRows || '<p class="receipt-empty">No items.</p>') + '</div>' +
      '<div class="receipt-rule"></div>' +
      '<div class="receipt-totals">' +
      '<div><span>Subtotal</span><span>' + money(bill.subtotal) + '</span></div>' +
      taxLines +
      (discount > 0 ? '<div><span>Discount</span><span>-' + money(discount) + '</span></div>' : '') +
      '<div class="receipt-total"><span>Total</span><span>' + money(total) + '</span></div>' +
      '<div><span>Payment</span><span>' + esc(paymentLabel(bill.payment_method)) +
      (bill.payment_status && bill.payment_status !== 'paid' ? ' · ' + esc(bill.payment_status) : '') + '</span></div>' +
      paymentLines +
      (balance > 0.009
        ? '<div><span>Paid</span><span>' + money(paid) + '</span></div>' +
          '<div class="receipt-balance"><span>Balance</span><span>' + money(balance) + '</span></div>'
        : '') +
      '</div>' +
      (bill.notes ? '<div class="receipt-note">Note: ' + esc(bill.notes) + '</div>' : '') +
      (bill.voided_at ? '<div class="receipt-note">Cancelled: ' + esc(bill.void_reason || 'No reason recorded') + '</div>' : '') +
      '<div class="receipt-rule"></div>' +
      (showQr && bill.public_token
        ? '<div class="receipt-qr"><img data-bill-qr alt="QR code to view this bill"><p>Scan to view Bill and Menu</p></div>'
        : '') +
      '<footer class="receipt-footer">Powered via NARIUS By Abhinash</footer>' +
      (Number(bill.version) > 1 ? '<div class="receipt-version">Revised bill · Version ' + Number(bill.version) + '</div>' : '') +
      '</div>';
  }

  function paintQr(container, token) {
    if (!container || !token || !window.NariusQR) return;
    const img = container.querySelector('[data-bill-qr]');
    if (!img) return;
    try {
      const url = new URL('bill.html?token=' + encodeURIComponent(token), location.href).href;
      img.src = window.NariusQR.toDataURL(url, {
        margin: 1,
        size: 560,
        errorCorrectionLevel: 'M',
        color: { dark: '#000000', light: '#FFFFFF' }
      });
    } catch (_) {}
  }

  window.NariusReceipt = { html, paintQr, money, paymentLabel, orderTypeLabel, formatToken };
})();
