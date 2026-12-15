// ============================================================================
// NARIUS By Abhinash - Page controllers
// Each page sets <body data-page="..."> and this file wires that page.
// ============================================================================

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const client = () => window.supabaseClient;

  const money = (value) => {
    const n = Number(value) || 0;
    return (n < 0 ? '-₹' : '₹') + Math.abs(n).toFixed(2);
  };

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message, kind) {
    let el = $('narius-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'narius-toast';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.className = 'toast show' + (kind ? ' ' + kind : '');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => { el.className = 'toast'; }, 3400);
  }

  function badge(status) {
    const value = String(status || 'pending');
    const cls = value === 'paid' ? 'badge-success'
      : value === 'partial' ? 'badge-warning'
      : value === 'credit' ? 'badge-warning'
      : value === 'offline' ? 'badge-info'
      : 'badge-danger';
    return '<span class="badge ' + cls + '">' + esc(value) + '</span>';
  }

  function table(headers, rows) {
    // Every data table scrolls horizontally on narrow screens instead of
    // squeezing the columns and clipping the row actions.
    return '<div class="table-wrapper"><table class="data-table"><thead><tr>' +
      headers.map((h) => '<th>' + esc(h) + '</th>').join('') +
      '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }

  function empty(message) {
    return '<p class="empty-state">' + esc(message) + '</p>';
  }

  function formError(id, message) {
    const el = $(id);
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
  }

  async function fetchAll(tableName, orderColumn) {
    let query = client().from(tableName).select('*');
    if (orderColumn) query = query.order(orderColumn, { ascending: false });
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  // ------------------------------------------------------------------ sales

  function paymentLabel(method) {
    const map = {
      cash: 'Cash', upi: 'UPI', card: 'Card', credit: 'Credit / Udhar',
      split: 'Split', other: 'Other'
    };
    return map[method] || (method ? String(method).charAt(0).toUpperCase() + String(method).slice(1) : '-');
  }

  function orderTypeText(type) {
    if (type === 'dine_in') return 'Dine-in';
    if (type === 'takeaway') return 'Takeaway';
    return '-';
  }

  function tokenText(value) {
    if (value == null || value === '') return '';
    const n = Number(value);
    return Number.isFinite(n) ? String(Math.trunc(n)).padStart(3, '0') : String(value);
  }

  function dateTime(value) {
    const date = new Date(value || Date.now());
    return date.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  }

  function round2(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  async function salesPage() {
    const container = $('sales-table-container');
    const search = $('sales-search');
    const statusSelect = $('sales-status');
    const paymentSelect = $('sales-payment');
    const orderTypeSelect = $('sales-order-type');
    const printSelect = $('sales-print-status');
    const presetSelect = $('sales-date-preset');
    const customRange = $('sales-custom-range');
    const fromInput = $('sales-from');
    const toInput = $('sales-to');
    const countLabel = $('sales-count');
    const pageLabel = $('sales-page');
    const prev = $('sales-prev');
    const next = $('sales-next');

    let page = 1;
    const pageSize = 25;
    let total = 0;
    let rows = [];
    let searchTimer = null;
    let loading = false;

    const startOfDay = (date) => {
      const copy = new Date(date);
      copy.setHours(0, 0, 0, 0);
      return copy;
    };

    // Resolve the chosen preset to a [start, end) UTC window. "All time"
    // returns no bounds so the query stays unbounded.
    function rangeForFilters() {
      const preset = presetSelect ? presetSelect.value : 'all';
      const now = new Date();
      const today = startOfDay(now);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      let start = null;
      let end = null;

      if (preset === 'today') {
        start = today;
        end = tomorrow;
      } else if (preset === 'yesterday') {
        start = new Date(today);
        start.setDate(start.getDate() - 1);
        end = today;
      } else if (preset === 'last7') {
        start = new Date(today);
        start.setDate(start.getDate() - 6);
        end = tomorrow;
      } else if (preset === 'month') {
        start = new Date(now.getFullYear(), now.getMonth(), 1);
        end = tomorrow;
      } else if (preset === 'last_month') {
        start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        end = new Date(now.getFullYear(), now.getMonth(), 1);
      } else if (preset === 'custom') {
        const from = fromInput && fromInput.value ? new Date(fromInput.value + 'T00:00:00') : null;
        const to = toInput && toInput.value ? new Date(toInput.value + 'T00:00:00') : null;
        if (from && !isNaN(from)) start = startOfDay(from);
        if (to && !isNaN(to)) {
          end = startOfDay(to);
          end.setDate(end.getDate() + 1);
        }
      }

      return {
        startIso: start ? start.toISOString() : null,
        endIso: end ? end.toISOString() : null
      };
    }

    function syncCustomRange() {
      if (!customRange) return;
      customRange.hidden = !(presetSelect && presetSelect.value === 'custom');
    }
    syncCustomRange();

    const withBill = async (id, callback) => {
      try {
        const bill = await window.db.getBillFull(id);
        if (!bill) throw new Error('Bill not found.');
        await callback(bill);
      } catch (error) {
        toast('Could not load bill: ' + error.message, 'error');
      }
    };

    // ---------------------------------------------------- print status + reprint
    const PRINT_LABELS = {
      unprinted: 'Unprinted',
      saved: 'Saved · unprinted',
      requested: 'Print requested',
      printed: 'Printed'
    };

    function printBadge(status) {
      const value = status || 'unprinted';
      const cls = value === 'printed' ? 'badge-success'
        : value === 'requested' ? 'badge-warning'
        : value === 'saved' ? 'badge-info'
        : 'badge-completed';
      return '<span class="badge ' + cls + '">' + esc(PRINT_LABELS[value] || value) + '</span>';
    }

    function setPrintStatus(billId, status) {
      return window.db.setBillPrintStatus(billId, status).then((result) => {
        // Keep the local row honest without waiting for a full reload.
        const row = rows.find((item) => item.id === billId);
        if (row) row.print_status = status;
        return result;
      });
    }

    // The size picker preview is the print document itself, rendered inside an
    // iframe, so the cashier sees exactly what the thermal printer will get.
    function receiptPreviewHtml(bill, width, printProfile) {
      return receiptPrintHtmlWithQr(bill, width, printProfile);
    }

    // Build a standalone receipt document with the bill QR already inlined, so
    // the print-preview window never shows a blank QR placeholder.
    function receiptPrintHtmlWithQr(bill, width, printProfile) {
      if (!window.NariusPrint || typeof window.NariusPrint.receiptHtmlWithQr !== 'function') return '';
      return window.NariusPrint.receiptHtmlWithQr(bill, printProfile || null, { width });
    }

    // Reprints follow the latest saved design, not the design frozen when the
    // bill was first created. Only the design fields are overridden; the bill's
    // own saved business identity, numbers and totals stay untouched.
    function savedDesignProfile(profile) {
      if (!profile || !profile.receipt_design) return null;
      return { receipt_design: profile.receipt_design, receipt_width: profile.receipt_width };
    }

    // Reprinting an existing sale opens a size picker first. It re-renders the
    // saved bill at 58mm or 80mm; it never creates a sale, payment or stock move.
    async function reprintBill(bill) {
      if (!window.NariusPrint || typeof window.NariusPrint.printReceipt !== 'function') {
        return toast('The print module did not load. Reload the page and try again.', 'error');
      }
      let savedProfile = null;
      try { savedProfile = await window.db.getBusinessProfile(); } catch (_) {}
      const printProfile = savedDesignProfile(savedProfile);
      const savedWidth = Number(printProfile && printProfile.receipt_width);
      let width = Number(
        savedWidth === 58 || savedWidth === 80
          ? savedWidth
          : (bill.business_snapshot && bill.business_snapshot.receipt_width)
      ) === 58 ? 58 : 80;
      const number = bill.bill_no != null ? bill.bill_no : bill.bill_number;
      const token = tokenText(bill.token_no);

      openModal(
        '<div class="modal-head"><div><h2>Select Receipt Size</h2><p>Bill No. ' + esc(number) +
        (token ? ' · Token ' + esc(token) : '') +
        ' · reprinting keeps the original numbers and never creates a new sale.</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        '<div class="reprint-sizes" role="radiogroup" aria-label="Receipt size">' +
        '<button type="button" class="reprint-size' + (width === 80 ? ' selected' : '') + '" data-size="80" role="radio" aria-checked="' + (width === 80) + '">' +
        '<strong>80mm</strong><span>Thermal Printer</span><small>Standard counter receipt</small></button>' +
        '<button type="button" class="reprint-size' + (width === 58 ? ' selected' : '') + '" data-size="58" role="radio" aria-checked="' + (width === 58) + '">' +
        '<strong>58mm</strong><span>Thermal Printer</span><small>Compact handheld receipt</small></button>' +
        '</div>' +
        '<div class="reprint-preview-wrap">' +
        '<div class="reprint-preview-label"><span>Preview</span><span id="reprint-preview-size">' + width + 'mm</span></div>' +
        '<div class="reprint-preview" id="reprint-preview"></div></div>' +
        '<p class="reprint-hint">Print opens the browser preview where you can choose the 58mm or 80mm printer. The bill data, Bill No. and Token stay exactly as saved.</p>' +
        '<p class="form-error" id="reprint-error" hidden></p>' +
        '<div class="modal-foot reprint-foot">' +
        '<button type="button" class="btn btn-ghost" data-modal-close>Cancel</button>' +
        '<button type="button" class="btn btn-outline" id="reprint-pdf">Download PDF</button>' +
        '<button type="button" class="btn btn-outline" id="reprint-open">Print Preview</button>' +
        '<button type="button" class="btn btn-primary" id="reprint-print">Print</button>' +
        '</div>',
        {
          after: () => {
            const preview = $('reprint-preview');
            const sizeLabel = $('reprint-preview-size');
            const setPreview = () => {
              if (!preview) return;
              const doc = receiptPreviewHtml(bill, width, printProfile);
              if (!doc) {
                preview.innerHTML = '<p class="empty-state">Could not build the preview.</p>';
                return;
              }
              const frame = document.createElement('iframe');
              frame.className = 'reprint-frame';
              frame.title = 'Receipt preview at ' + width + 'mm';
              frame.setAttribute('scrolling', 'no');
              frame.style.width = width + 'mm';
              frame.style.height = Math.round(width * 5.6) + 'px';
              const fit = () => {
                try {
                  const inner = frame.contentDocument;
                  if (!inner || !inner.body) return;
                  const height = Math.max(inner.body.scrollHeight, inner.documentElement.scrollHeight);
                  if (height > 0) frame.style.height = Math.ceil(height) + 'px';
                } catch (_) {}
              };
              frame.addEventListener('load', () => {
                fit();
                try {
                  const inner = frame.contentDocument;
                  inner.querySelectorAll('img').forEach((img) => {
                    if (!img.complete) img.addEventListener('load', fit);
                  });
                  if (inner.fonts && inner.fonts.ready) inner.fonts.ready.then(fit).catch(() => {});
                } catch (_) {}
              });
              frame.srcdoc = doc;
              preview.innerHTML = '';
              preview.appendChild(frame);
              preview.dataset.width = String(width);
              if (sizeLabel) sizeLabel.textContent = width + 'mm';
              // Scroll anchoring can jump the preview to the QR when the logo
              // or QR image finishes loading. Keep the receipt top visible.
              preview.scrollTop = 0;
            };
            document.querySelectorAll('.reprint-size').forEach((button) => {
              button.addEventListener('click', () => {
                width = Number(button.dataset.size) === 58 ? 58 : 80;
                document.querySelectorAll('.reprint-size').forEach((el) => {
                  const on = el === button;
                  el.classList.toggle('selected', on);
                  el.setAttribute('aria-checked', on ? 'true' : 'false');
                });
                setPreview();
              });
            });
            setPreview();
            const card = document.querySelector('.modal-card');
            if (card) card.scrollTop = 0;

            $('reprint-open')?.addEventListener('click', () => {
              const html = receiptPrintHtmlWithQr(bill, width, printProfile);
              if (!html) return toast('Could not build the preview.', 'error');
              let win = null;
              try {
                const blob = new Blob([html], { type: 'text/html' });
                const url = URL.createObjectURL(blob);
                win = window.open(url, '_blank');
                setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 60000);
              } catch (_) {
                win = null;
              }
              if (!win) toast('Allow pop-ups to open the full print preview, or use Print.', 'info');
            });

            $('reprint-pdf')?.addEventListener('click', async (event) => {
              if (typeof window.generatePDFInvoice !== 'function') {
                return toast('PDF library did not load. Check your connection and reload.', 'error');
              }
              const button = event.currentTarget;
              button.disabled = true;
              button.textContent = 'Preparing…';
              try {
                await window.generatePDFInvoice(bill, { width });
              } catch (error) {
                toast('Could not create PDF: ' + error.message, 'error');
              } finally {
                button.disabled = false;
                button.textContent = 'Download PDF';
              }
            });

            $('reprint-print')?.addEventListener('click', async () => {
              const button = $('reprint-print');
              if (button) { button.disabled = true; button.textContent = 'Opening…'; }
              try {
                await setPrintStatus(bill.id, 'requested');
              } catch (_) {}
              const started = window.NariusPrint.printReceipt(bill, printProfile, {
                width,
                onPrinted: async () => {
                  try {
                    await setPrintStatus(bill.id, 'printed');
                  } catch (_) {}
                  await load();
                }
              });
              if (!started) {
                if (button) { button.disabled = false; button.textContent = 'Print'; }
                return toast('Another print is already open. Try again in a moment.', 'info');
              }
              closeModal();
              await load();
            });
          }
        }
      );
    }

    // ---------------------------------------------------------- audit log
    async function openHistory(bill) {
      openModal(
        '<div class="modal-head"><div><h2>Bill history</h2><p>Bill No. ' +
        esc(bill.bill_no != null ? bill.bill_no : bill.bill_number) + ' · version ' + (bill.version || 1) + '</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        '<div id="audit-list"><p class="empty-state">Loading…</p></div>' +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" data-modal-close>Close</button></div>',
        {
          after: async () => {
            const list = $('audit-list');
            try {
              const audits = await window.db.getBillAudits(bill.id);
              if (!audits.length) {
                list.innerHTML = '<p class="empty-state">This bill has not been edited or cancelled.</p>';
                return;
              }
              list.innerHTML = audits.map((audit) => {
                const action = audit.action === 'void' ? 'Cancelled' : 'Edited';
                const before = Number(audit.old_data && audit.old_data.total_amount) || 0;
                const after = Number(audit.new_data && audit.new_data.total_amount) || 0;
                const performer = audit.user_id && window.getCurrentUser && window.getCurrentUser() &&
                  audit.user_id === window.getCurrentUser().id
                  ? (window.getCurrentUsername ? window.getCurrentUsername() : 'You')
                  : 'Owner';

                // Summarise the item-level change so the audit trail is readable
                // without opening the raw JSON.
                const itemKey = (item) => String(item.product_name || item.name || 'Item') +
                  '|' + String(item.variant_name || '');
                const beforeMap = {};
                const afterMap = {};
                ((audit.old_data && audit.old_data.items) || []).forEach((item) => {
                  const key = itemKey(item);
                  beforeMap[key] = beforeMap[key] || { name: String(item.product_name || item.name || 'Item'), qty: 0 };
                  beforeMap[key].qty += Number(item.quantity) || 0;
                });
                ((audit.new_data && audit.new_data.items) || []).forEach((item) => {
                  const key = itemKey(item);
                  afterMap[key] = afterMap[key] || { name: String(item.product_name || item.name || 'Item'), qty: 0 };
                  afterMap[key].qty += Number(item.quantity) || 0;
                });
                const changes = [];
                Object.keys(beforeMap).forEach((key) => {
                  const b = beforeMap[key];
                  const a = afterMap[key];
                  if (!a) changes.push('Removed ' + b.name + ' ×' + b.qty);
                  else if (a.qty !== b.qty) changes.push(b.name + ' ×' + b.qty + ' → ×' + a.qty);
                });
                Object.keys(afterMap).forEach((key) => {
                  if (!beforeMap[key]) changes.push('Added ' + afterMap[key].name + ' ×' + afterMap[key].qty);
                });

                return '<div class="audit-row">' +
                  '<div class="audit-head"><strong class="badge ' + (audit.action === 'void' ? 'badge-danger' : 'badge-warning') + '">' +
                  esc(action) + '</strong><span class="text-muted">' + dateTime(audit.created_at) + '</span></div>' +
                  '<p>' + (audit.reason ? 'Reason: ' + esc(audit.reason) : 'No reason recorded') + '</p>' +
                  (changes.length
                    ? '<p class="text-muted">' + changes.slice(0, 6).map(esc).join(' · ') +
                      (changes.length > 6 ? ' · +' + (changes.length - 6) + ' more' : '') + '</p>'
                    : '') +
                  '<p class="text-muted">Total ' + money(before) + ' → ' + money(after) + ' · by ' + esc(performer) + '</p>' +
                  '</div>';
              }).join('');
            } catch (error) {
              list.innerHTML = '<p class="empty-state">Could not load history: ' + esc(error.message) + '</p>';
            }
          }
        }
      );
    }

    // -------------------------------------------------------------- editing
    async function openEdit(bill) {
      if (bill.voided_at) return toast('A cancelled bill cannot be edited.', 'error');
      if (!window.NariusBillEditor) {
        return toast('The bill editor did not load. Reload the page and try again.', 'error');
      }
      let full;
      let catalog = null;
      let profile = null;
      try {
        full = await window.db.getBillFull(bill.id);
      } catch (error) {
        return toast('Could not load bill: ' + error.message, 'error');
      }
      try {
        catalog = await window.db.getCatalog();
      } catch (_) {
        catalog = { products: [], categories: [] };
      }
      try {
        profile = await window.db.getBusinessProfile();
      } catch (_) {
        profile = null;
      }

      window.NariusBillEditor._toast = toast;
      window.NariusBillEditor.open({
        bill: full,
        catalog,
        profile: profile || {},
        onSaved: async (updated) => {
          toast('Bill No. ' + (bill.bill_no != null ? bill.bill_no : bill.bill_number) + ' updated.', 'success');
          await load();
          if (updated) reprintBill(updated);
        }
      });
    }

    // --------------------------------------------------------------- voiding
    function openVoid(bill) {
      const paid = (bill.payments || [])
        .filter((p) => p.method !== 'credit')
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      openModal(
        '<div class="modal-head"><div><h2>Cancel bill</h2><p>Bill No. ' +
        esc(bill.bill_no != null ? bill.bill_no : bill.bill_number) + ' · ' + money(bill.total_amount) + '</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        '<div class="danger-panel">' +
        '<p>The bill is kept in history as <strong>cancelled</strong>. It will be removed from revenue and analytics, stock is returned, and the customer total is reversed.</p>' +
        '</div>' +
        '<div class="field"><label for="void-reason">Reason for cancellation <span class="required">Required</span></label>' +
        '<input type="text" id="void-reason" maxlength="160" placeholder="e.g. customer cancelled the order"></div>' +
        '<div class="field"><label for="void-refund">Refund amount (₹)</label>' +
        '<input type="number" id="void-refund" min="0" step="0.01" value="' + round2(paid) + '"></div>' +
        '<p class="form-error" id="void-error" hidden></p>' +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" data-modal-close>Keep bill</button>' +
        '<button type="button" class="btn btn-danger" id="void-save">Cancel bill</button></div>',
        {
          after: () => {
            $('void-save')?.addEventListener('click', async () => {
              const reason = ($('void-reason')?.value || '').trim();
              if (!reason) return formError('void-error', 'A cancellation reason is required.');
              const refund = Math.max(0, Number($('void-refund')?.value) || 0);
              const button = $('void-save');
              button.disabled = true;
              button.textContent = 'Cancelling…';
              try {
                await window.db.voidBill(bill.id, reason, refund);
                closeModal();
                toast('Bill No. ' + (bill.bill_no != null ? bill.bill_no : bill.bill_number) + ' cancelled.', 'success');
                await load();
              } catch (error) {
                formError('void-error', error.message || 'Could not cancel the bill.');
                button.disabled = false;
                button.textContent = 'Cancel bill';
              }
            });
          }
        }
      );
    }

    // ---------------------------------------------------------------- list
    function renderRows() {
      if (!container) return;
      if (!rows.length) {
        container.innerHTML = empty(total ? 'No bills match these filters.' : 'No sales found.');
        return;
      }

      container.innerHTML = table(
        ['Bill', 'Token', 'Date', 'Customer', 'Order', 'Amount', 'Payment', 'Bill status', 'Print status', ''],
        rows.map((bill) => {
          const number = bill.bill_no != null ? bill.bill_no : bill.bill_number;
          const token = tokenText(bill.token_no);
          const printed = (bill.print_status || 'unprinted') === 'printed';
          const actions = '<div class="row-actions">' +
            (bill.public_token
              ? '<a class="btn btn-outline btn-small" href="bill.html?token=' + encodeURIComponent(bill.public_token) + '" target="_blank" rel="noopener">View</a>'
              : '') +
            '<button class="btn btn-outline btn-small" data-pdf="' + esc(bill.id) + '">PDF</button>' +
            '<button class="btn btn-outline btn-small" data-reprint="' + esc(bill.id) + '">' + (printed ? 'Reprint' : 'Print') + '</button>' +
            (bill.voided_at ? '' : '<button class="btn btn-outline btn-small" data-edit="' + esc(bill.id) + '">Edit</button>') +
            '<button class="btn btn-ghost btn-smallall" data-history="' + esc(bill.id) + '">History</button>' +
            (bill.voided_at ? '' : '<button class="btn btn-danger btn-small" data-void="' + esc(bill.id) + '">Cancel</button>') +
            '</div>';
          const orderText = orderTypeText(bill.order_type) + (bill.table_no ? ' · T' + bill.table_no : '');
          return '<tr class="' + (bill.voided_at ? 'row-voided' : '') + '">' +
            '<td><strong>#' + esc(number) + '</strong>' +
            (Number(bill.version) > 1 ? '<br><span class="text-muted">v' + Number(bill.version) + '</span>' : '') + '</td>' +
            '<td>' + (token ? '<span class="token-badge">' + esc(token) + '</span>' : '<span class="text-muted">—</span>') + '</td>' +
            '<td>' + dateTime(bill.created_at || bill.bill_date) + '</td>' +
            '<td>' + esc(bill.customer_name || 'Walk-in') +
            (bill.customer_phone ? '<br><span class="text-muted">' + esc(bill.customer_phone) + '</span>' : '') + '</td>' +
            '<td>' + esc(orderText) + '</td>' +
            '<td>' + money(bill.total_amount) + '</td>' +
            '<td>' + esc(paymentLabel(bill.payment_method)) + '</td>' +
            '<td>' + (bill.voided_at
              ? '<span class="badge badge-danger">Cancelled</span>'
              : badge(bill.payment_status)) + '</td>' +
            '<td>' + printBadge(bill.print_status) + '</td>' +
            '<td>' + actions + '</td>' +
            '</tr>';
        })
      );

      container.querySelectorAll('[data-pdf]').forEach((button) => {
        button.addEventListener('click', () => withBill(button.dataset.pdf, async (bill) => {
          if (typeof window.generatePDFInvoice !== 'function') {
            return toast('PDF library did not load. Check your connection and reload.', 'error');
          }
          try {
            await window.generatePDFInvoice(bill, {
              width: Number(bill.business_snapshot && bill.business_snapshot.receipt_width) || 80
            });
          } catch (error) {
            toast('Could not create PDF: ' + error.message, 'error');
          }
        }));
      });
      container.querySelectorAll('[data-reprint]').forEach((button) => {
        button.addEventListener('click', () => withBill(button.dataset.reprint, reprintBill));
      });
      container.querySelectorAll('[data-edit]').forEach((button) => {
        button.addEventListener('click', () => withBill(button.dataset.edit, openEdit));
      });
      container.querySelectorAll('[data-void]').forEach((button) => {
        button.addEventListener('click', () => withBill(button.dataset.void, openVoid));
      });
      container.querySelectorAll('[data-history]').forEach((button) => {
        button.addEventListener('click', () => withBill(button.dataset.history, openHistory));
      });
    }

    function renderPager() {
      if (countLabel) countLabel.textContent = total + (total === 1 ? ' bill' : ' bills');
      if (pageLabel) pageLabel.textContent = 'Page ' + page + ' of ' + Math.max(1, Math.ceil(total / pageSize));
      if (prev) prev.disabled = page <= 1;
      if (next) next.disabled = page * pageSize >= total;
    }

    async function load() {
      if (loading) return;
      loading = true;
      if (container) container.innerHTML = empty('Loading…');
      try {
        const range = rangeForFilters();
        const result = await window.db.getBillsPage({
          page,
          pageSize,
          search: search ? search.value : '',
          status: statusSelect ? statusSelect.value : 'active',
          startIso: range.startIso,
          endIso: range.endIso,
          payment: paymentSelect ? paymentSelect.value : '',
          orderType: orderTypeSelect ? orderTypeSelect.value : '',
          printStatus: printSelect ? printSelect.value : ''
        });
        rows = result.rows;
        total = result.total;
        if (!result.rows.length && page > 1) {
          page = Math.max(1, Math.ceil(total / pageSize));
          loading = false;
          return load();
        }
        renderRows();
        renderPager();
      } catch (error) {
        if (container) container.innerHTML = empty('Could not load sales: ' + error.message);
      } finally {
        loading = false;
      }
    }

    const reload = () => {
      page = 1;
      load();
    };

    if (search) {
      search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(reload, 260);
      });
    }
    [statusSelect, paymentSelect, orderTypeSelect, printSelect].forEach((select) => {
      select?.addEventListener('change', reload);
    });
    presetSelect?.addEventListener('change', () => {
      syncCustomRange();
      reload();
    });
    fromInput?.addEventListener('change', reload);
    toInput?.addEventListener('change', reload);
    $('sales-refresh')?.addEventListener('click', load);
    prev?.addEventListener('click', () => {
      if (page > 1) {
        page -= 1;
        load();
      }
    });
    next?.addEventListener('click', () => {
      if (page * pageSize < total) {
        page += 1;
        load();
      }
    });

    await load();

    // Dashboard action links point at this page with ?bill=<id>&action=... so
    // each shortcut opens the same audited modal used by the Sales History rows.
    const params = new URLSearchParams(window.location.search);
    const linkedBillId = params.get('bill');
    const linkedAction = params.get('action');
    if (linkedBillId && linkedAction) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('bill');
        url.searchParams.delete('action');
        const qs = url.searchParams.toString();
        window.history.replaceState({}, '', url.pathname + (qs ? '?' + qs : '') + url.hash);
      } catch (_) {}
      try {
        const bill = await window.db.getBillFull(linkedBillId);
        if (!bill) throw new Error('Bill not found.');
        if (linkedAction === 'edit') await openEdit(bill);
        else if (linkedAction === 'reprint') await reprintBill(bill);
        else if (linkedAction === 'cancel') openVoid(bill);
        else if (linkedAction === 'pdf') {
          if (typeof window.generatePDFInvoice !== 'function') {
            toast('PDF library did not load. Check your connection and reload.', 'error');
          } else {
            await window.generatePDFInvoice(bill, {
              width: Number(bill.business_snapshot && bill.business_snapshot.receipt_width) === 58 ? 58 : 80
            });
          }
        }
      } catch (error) {
        toast('Could not open bill: ' + error.message, 'error');
      }
    }
  }

  // -------------------------------------------------------------- customers

  async function customersPage() {
    const container = $('customers-table-container');
    const form = $('customer-form');
    const searchInput = $('customer-search');
    const countLabel = $('customers-count');
    let customers = [];
    let searchTerm = '';

    const visibleCustomers = () => {
      const term = searchTerm.trim().toLowerCase();
      if (!term) return customers;
      return customers.filter((customer) => {
        const haystack = [customer.name, customer.phone, customer.address, customer.gst_number]
          .filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(term);
      });
    };

    const render = () => {
      if (!container) return;
      const rows = visibleCustomers();
      const total = customers.length;

      if (!total) {
        container.innerHTML = empty('No customers yet. Add your first one above.');
        if (countLabel) countLabel.textContent = '0 customers';
        return;
      }

      if (!rows.length) {
        container.innerHTML = empty('No customers match "' + searchTerm.trim() + '".');
        if (countLabel) countLabel.textContent = '0 of ' + total + ' customers';
        return;
      }

      container.innerHTML = table(
        ['Name', 'Phone', 'Purchases', 'Outstanding', ''],
        rows.map((c) =>
          '<tr>' +
          '<td>' + esc(c.name) + '</td>' +
          '<td>' + esc(c.phone || '-') + '</td>' +
          '<td>' + money(c.total_purchases) + '</td>' +
          '<td>' + money(c.outstanding_balance) + '</td>' +
          '<td class="text-right">' +
          '<a class="btn btn-outline btn-small" href="customer-details.html?id=' + encodeURIComponent(c.id) + '">View</a> ' +
          '<button class="btn btn-danger btn-small" data-delete="' + esc(c.id) + '">Delete</button>' +
          '</td>' +
          '</tr>')
      );

      if (countLabel) {
        countLabel.textContent = searchTerm.trim()
          ? rows.length + ' of ' + total + ' customer' + (total === 1 ? '' : 's')
          : total + ' customer' + (total === 1 ? '' : 's');
      }

      container.querySelectorAll('[data-delete]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!(await confirmAction({
            title: 'Delete customer?',
            message: 'Their bills are kept but unlinked from this customer.',
            confirmLabel: 'Delete customer',
            danger: true
          }))) return;
          try {
            await window.db.updateCustomer(button.dataset.delete, { name: '[deleted]', phone: null });
            toast('Customer removed.', 'success');
            await load();
          } catch (error) {
            toast('Could not delete customer: ' + error.message, 'error');
          }
        });
      });
    };

    const load = async () => {
      customers = await window.db.getCustomers();
      render();
    };

    const exportRows = () => {
      const rows = visibleCustomers().filter((customer) => customer.name !== '[deleted]');
      const header = [
        'Name', 'Phone', 'Address', 'GST number',
        'Total purchases', 'Outstanding balance', 'Registered on'
      ];
      return [header].concat(rows.map((customer) => [
        customer.name || '',
        customer.phone || '',
        customer.address || '',
        customer.gst_number || '',
        Number(customer.total_purchases) || 0,
        Number(customer.outstanding_balance) || 0,
        customer.created_at ? dateTime(customer.created_at) : ''
      ]));
    };

    const downloadCsv = () => {
      if (!window.NariusExport) return toast('Export is not available on this page.', 'error');
      const rows = exportRows();
      if (rows.length <= 1) return toast('No customers to export.', 'error');
      window.NariusExport.downloadCsv(
        'narius-customers-' + window.NariusExport.stamp() + '.csv',
        rows
      );
      toast('Customer CSV downloaded.', 'success');
    };

    const downloadXlsx = () => {
      if (!window.NariusExport) return toast('Export is not available on this page.', 'error');
      const rows = exportRows();
      if (rows.length <= 1) return toast('No customers to export.', 'error');
      try {
        const kind = window.NariusExport.downloadXlsx(
          'narius-customers-' + window.NariusExport.stamp(),
          [{ name: 'Customers', rows, widths: [26, 16, 34, 18, 16, 18, 22] }]
        );
        toast(kind === 'csv'
          ? 'Excel library unavailable - CSV downloaded instead.'
          : 'Customer workbook downloaded.', 'success');
      } catch (error) {
        toast('Export failed: ' + error.message, 'error');
      }
    };

    searchInput?.addEventListener('input', (event) => {
      searchTerm = event.target.value || '';
      render();
    });
    $('export-customers-csv')?.addEventListener('click', downloadCsv);
    $('export-customers-xlsx')?.addEventListener('click', downloadXlsx);

    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = ($('c-name')?.value || '').trim();
      if (!name) return toast('Customer name is required.', 'error');
      try {
        const saved = await window.db.createCustomer({
          name,
          phone: ($('c-phone')?.value || '').trim(),
          address: ($('c-address')?.value || '').trim(),
          gst_number: ($('c-gst')?.value || '').trim()
        });
        form.reset();
        toast(saved && saved.merged
          ? 'Existing customer updated for this phone number.'
          : 'Customer saved.', 'success');
        await load();
      } catch (error) {
        toast('Could not add customer: ' + error.message, 'error');
      }
    });

    await load();
  }

  // --------------------------------------------------------------- products

  async function productsPage() {
    const container = $('products-table-container');
    const form = $('product-form');
    if (!form) return;

    let products = [];
    let categories = [];
    let addonGroups = [];
    let productAddonRows = [];
    let editingId = null;
    let selectedAddonIds = new Set();

    function fillCategorySelect(selectedId) {
      const select = $('p-category');
      if (!select) return;
      select.innerHTML = '<option value="">Select category</option>' +
        categories.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('') +
        '<option value="__new">+ New category</option>';
      if (selectedId) select.value = selectedId;
    }

    function renderAddonGroups() {
      const wrap = $('p-addon-groups');
      if (!wrap) return;
      if (!addonGroups.length) {
        wrap.innerHTML = '<p class="text-muted small">No add-on groups configured. Add them in Settings first.</p>';
        return;
      }
      wrap.innerHTML = addonGroups.map((group) => {
        const checked = selectedAddonIds.has(String(group.id));
        const optionCount = (group.options || []).length;
        const mode = group.selection_type === 'single' ? 'choose one' : 'choose any';
        return '<label class="check-row addon-map-row">' +
          '<input type="checkbox" data-addon-group="' + esc(group.id) + '"' + (checked ? ' checked' : '') + '>' +
          '<span><strong>' + esc(group.name) + '</strong>' +
          '<small>' + optionCount + ' option' + (optionCount === 1 ? '' : 's') + ' · ' + mode + '</small></span>' +
          '</label>';
      }).join('');
      wrap.querySelectorAll('[data-addon-group]').forEach((input) => {
        input.addEventListener('change', () => {
          const id = String(input.dataset.addonGroup);
          if (input.checked) selectedAddonIds.add(id);
          else selectedAddonIds.delete(id);
        });
      });
    }

    function addVariantRow(name, price) {
      const wrap = $('p-variants');
      if (!wrap) return;
      const row = document.createElement('div');
      row.className = 'variant-row';
      row.innerHTML =
        '<input type="text" class="variant-name" placeholder="Size name" maxlength="40" value="' + esc(name || '') + '">' +
        '<input type="number" class="variant-price" placeholder="Price ₹" min="0" step="0.01" inputmode="decimal" value="' + (price != null ? Number(price) : '') + '">' +
        '<button type="button" class="icon-btn danger" data-remove-variant aria-label="Remove variant">' + window.nariusIcon('trash', 15) + '</button>';
      row.querySelector('[data-remove-variant]').addEventListener('click', () => row.remove());
      wrap.appendChild(row);
    }

    function resetForm() {
      form.reset();
      editingId = null;
      selectedAddonIds = new Set();
      form.dataset.id = '';
      $('p-variants').innerHTML = '';
      $('p-variants-wrap').hidden = true;
      $('p-has-variants').checked = false;
      $('p-gst').value = '0';
      $('p-purchase').value = '0';
      $('p-stock').value = '0';
      $('p-min').value = '0';
      $('p-track').checked = false;
      $('product-form-title').textContent = 'Add product';
      $('product-form-note').textContent = 'Available for billing immediately.';
      $('product-submit').textContent = 'Save Product';
      $('product-cancel').hidden = true;
      formError('product-form-error', '');
      fillCategorySelect();
      renderAddonGroups();
    }

    async function load() {
      try {
        [products, categories, addonGroups, productAddonRows] = await Promise.all([
          window.db.getProducts(true),
          window.db.getCategories(),
          window.db.getAddons().catch(() => []),
          window.db.getProductAddons().catch(() => [])
        ]);
      } catch (error) {
        if (container) container.innerHTML = empty('Could not load products: ' + error.message);
        return;
      }
      fillCategorySelect();
      renderAddonGroups();
      if ($('products-summary')) {
        $('products-summary').textContent = products.filter((p) => p.is_active !== false).length +
          ' active · ' + products.length + ' total';
      }
      if (!container) return;
      if (!products.length) {
        container.innerHTML = empty('No products yet. Add your first product above.');
        return;
      }
      const categoryName = (p) => {
        const match = categories.find((c) => c.id === p.category_id);
        return (match && match.name) || 'Uncategorised';
      };
      const addonCount = (productId) =>
        productAddonRows.filter((row) => String(row.product_id) === String(productId)).length;
      container.innerHTML = table(
        ['Product', 'Category', 'Price', 'Variants', 'Add-ons', 'Status', ''],
        products.map((p) => {
          const count = addonCount(p.id);
          return '<tr>' +
            '<td><div class="table-product"><div><strong>' + esc(p.name) + '</strong>' +
            (p.description ? '<small>' + esc(p.description) + '</small>' : '') + '</div></div></td>' +
            '<td>' + esc(categoryName(p)) + '</td>' +
            '<td>' + money(p.selling_price) + '</td>' +
            '<td>' + (p.has_variants ? '<span class="badge badge-info">sizes</span>' : '-') + '</td>' +
            '<td>' + (count ? '<span class="badge">' + count + ' group' + (count === 1 ? '' : 's') + '</span>' : '-') + '</td>' +
            '<td>' + (p.is_active === false ? '<span class="badge badge-danger">inactive</span>' : '<span class="badge badge-success">active</span>') + '</td>' +
            '<td class="text-right">' +
            '<button class="btn btn-outline btn-small" data-pin-product="' + esc(p.id) + '">' + (p.is_pinned ? 'Unpin' : 'Pin') + '</button> ' +
            '<button class="btn btn-outline btn-small" data-edit="' + esc(p.id) + '">Edit</button> ' +
            (p.is_active === false
              ? '<button class="btn btn-outline btn-small" data-restore="' + esc(p.id) + '">Restore</button>'
              : '<button class="btn btn-danger btn-small" data-remove="' + esc(p.id) + '">Deactivate</button>') +
            '</td>' +
            '</tr>';
        })
      );

      const byId = (id) => products.find((p) => String(p.id) === String(id));

      container.querySelectorAll('[data-edit]').forEach((button) => {
        button.addEventListener('click', async () => {
          const product = byId(button.dataset.edit);
          if (!product) return;
          editingId = product.id;
          $('p-name').value = product.name || '';
          $('p-selling').value = product.selling_price || 0;
          $('p-description').value = product.description || '';
          $('p-gst').value = product.gst_rate || 0;
          $('p-sku').value = product.sku || '';
          $('p-purchase').value = product.purchase_price || 0;
          $('p-stock').value = product.stock_quantity || 0;
          $('p-min').value = product.min_stock_level || 0;
          $('p-track').checked = product.track_inventory === true;
          fillCategorySelect(product.category_id);
          $('p-has-variants').checked = Boolean(product.has_variants);
          $('p-variants-wrap').hidden = !product.has_variants;
          $('p-variants').innerHTML = '';
          if (product.has_variants) {
            try {
              const variants = await window.db.getVariants(product.id);
              variants.forEach((v) => addVariantRow(v.name, v.price));
            } catch (_) {}
          }
          try {
            const mappings = await window.db.getProductAddons(product.id);
            selectedAddonIds = new Set(mappings.map((row) => String(row.addon_id)));
          } catch (_) {
            selectedAddonIds = new Set();
          }
          renderAddonGroups();
          $('product-form-title').textContent = 'Edit product';
          $('product-form-note').textContent = 'Changes apply to new bills.';
          $('product-submit').textContent = 'Update Product';
          $('product-cancel').hidden = false;
          form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
      });

      container.querySelectorAll('[data-pin-product]').forEach((button) => {
        button.addEventListener('click', async () => {
          const product = byId(button.dataset.pinProduct);
          if (!product) return;
          const next = !product.is_pinned;
          button.disabled = true;
          try {
            await window.db.updateProduct(product.id, { is_pinned: next });
            toast(next ? 'Product pinned to billing.' : 'Product unpinned.', 'success');
            load();
          } catch (error) {
            button.disabled = false;
            toast('Could not update pin: ' + error.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-remove]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!(await confirmAction({
            title: 'Deactivate product?',
            message: 'It disappears from billing, but existing bills keep its name and price.',
            confirmLabel: 'Deactivate',
            danger: true
          }))) return;
          try {
            await window.db.deleteProduct(button.dataset.remove);
            toast('Product deactivated.', 'success');
            load();
          } catch (error) {
            toast('Could not deactivate: ' + error.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-restore]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            await window.db.updateProduct(button.dataset.restore, { is_active: true });
            toast('Product restored.', 'success');
            load();
          } catch (error) {
            toast('Could not restore: ' + error.message, 'error');
          }
        });
      });
    }

    $('p-category')?.addEventListener('change', async (event) => {
      if (event.target.value !== '__new') return;
      const name = await promptAction({
        title: 'New category',
        message: 'Add a category without leaving the product form.',
        label: 'Category name',
        placeholder: 'e.g. Desserts',
        confirmLabel: 'Add category'
      });
      if (!name || !name.trim()) {
        fillCategorySelect();
        return;
      }
      try {
        const category = await window.db.createCategory(name.trim(), categories.length + 1);
        categories.push(category);
        fillCategorySelect(category.id);
        toast('Category added.', 'success');
      } catch (error) {
        toast('Could not add category: ' + error.message, 'error');
        fillCategorySelect();
      }
    });

    $('p-has-variants')?.addEventListener('change', (event) => {
      $('p-variants-wrap').hidden = !event.target.checked;
      if (event.target.checked && !$('p-variants').children.length) {
        addVariantRow('Single', $('p-selling').value || '');
        addVariantRow('Double', '');
      }
    });

    $('add-variant-row')?.addEventListener('click', () => addVariantRow('', ''));

    $('product-cancel')?.addEventListener('click', resetForm);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      formError('product-form-error', '');

      const name = ($('p-name').value || '').trim();
      const price = Number($('p-selling').value);
      let categoryId = $('p-category').value;
      const hasVariants = $('p-has-variants').checked;

      if (!name) return formError('product-form-error', 'Product name is required.');
      if (!Number.isFinite(price) || price < 0) return formError('product-form-error', 'Enter a valid selling price.');
      if (!categoryId) return formError('product-form-error', 'Choose a category.');

      let variantRows = [];
      if (hasVariants) {
        variantRows = Array.from($('p-variants').querySelectorAll('.variant-row')).map((row) => ({
          name: row.querySelector('.variant-name').value.trim(),
          price: Number(row.querySelector('.variant-price').value)
        })).filter((v) => v.name);
        if (!variantRows.length) return formError('product-form-error', 'Add at least one size with a price.');
        if (variantRows.some((v) => !Number.isFinite(v.price) || v.price < 0)) {
          return formError('product-form-error', 'Every size needs a valid price.');
        }
      }

      const category = categories.find((c) => String(c.id) === String(categoryId));
      const submit = $('product-submit');
      const wasEditing = Boolean(editingId);
      submit.disabled = true;
      submit.textContent = 'Saving…';

      try {
        const payload = {
          name,
          selling_price: price,
          category_id: category ? category.id : null,
          description: ($('p-description').value || '').trim(),
          gst_rate: Number($('p-gst').value) || 0,
          sku: ($('p-sku').value || '').trim(),
          purchase_price: Number($('p-purchase').value) || 0,
          stock_quantity: Number($('p-stock').value) || 0,
          min_stock_level: Number($('p-min').value) || 0,
          track_inventory: $('p-track').checked,
          has_variants: hasVariants,
          is_active: true
        };

        let saved;
        if (editingId) saved = await window.db.updateProduct(editingId, payload);
        else saved = await window.db.createProduct(payload);

        if (hasVariants) await window.db.saveVariants(saved.id, variantRows);
        else if (wasEditing) await window.db.saveVariants(saved.id, []);

        await window.db.saveProductAddons(saved.id, Array.from(selectedAddonIds));

        toast(wasEditing ? 'Product updated.' : 'Product added and ready for billing.', 'success');
        resetForm();
        load();
      } catch (error) {
        formError('product-form-error', 'Could not save product: ' + error.message);
      } finally {
        submit.disabled = false;
        submit.textContent = editingId ? 'Update Product' : 'Save Product';
      }
    });

    await load();
  }

  // -------------------------------------------------------------- inventory

  async function inventoryPage() {
    const container = $('inventory-table-container');

    const load = async () => {
      const products = await window.db.getProducts(true);
      if (!container) return;
      if (!products.length) {
        container.innerHTML = empty('No products yet.');
        return;
      }

      container.innerHTML = table(
        ['Product', 'Tracking', 'Stock', 'Min', 'Status', 'Adjust stock'],
        products.map((p) => {
          const tracked = p.track_inventory === true;
          const stock = Number(p.stock_quantity) || 0;
          const min = Number(p.min_stock_level) || 0;
          const low = tracked && stock <= min;
          return '<tr>' +
            '<td>' + esc(p.name) + '</td>' +
            '<td>' + (tracked
              ? '<span class="badge badge-success">tracked</span>'
              : '<span class="badge badge-info">not tracked</span>') + '</td>' +
            '<td>' + (tracked ? stock : '-') + '</td>' +
            '<td>' + (tracked ? min : '-') + '</td>' +
            '<td>' + (!tracked ? '<span class="text-muted">Not tracked</span>'
              : (low ? '<span class="badge badge-danger">LOW</span>' : '<span class="badge badge-success">OK</span>')) + '</td>' +
            '<td>' +
            (tracked
              ? '<input type="number" class="stock-input" data-stock="' + esc(p.id) + '" placeholder="+/-" step="1" inputmode="numeric"> ' +
                '<button class="btn btn-outline btn-small" data-apply="' + esc(p.id) + '">Apply</button> ' +
                '<button class="btn btn-ghost btn-smallall" data-untrack="' + esc(p.id) + '">Stop</button>'
              : '<button class="btn btn-outline btn-small" data-track="' + esc(p.id) + '">Track stock</button>') +
            '</td>' +
            '</tr>';
        })
      );

      container.querySelectorAll('[data-apply]').forEach((button) => {
        button.addEventListener('click', async () => {
          const input = container.querySelector('[data-stock="' + CSS.escape(button.dataset.apply) + '"]');
          const delta = Number(input?.value) || 0;
          if (!delta) return toast('Enter a positive or negative amount.', 'error');
          try {
            const next = await window.db.adjustStock(button.dataset.apply, delta);
            toast('Stock updated to ' + next + '.', 'success');
            load();
          } catch (error) {
            toast('Could not update stock: ' + error.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-track]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            await window.db.updateProduct(button.dataset.track, { track_inventory: true });
            toast('Stock tracking enabled.', 'success');
            load();
          } catch (error) {
            toast('Could not enable tracking: ' + error.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-untrack]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!(await confirmAction({
            title: 'Stop tracking stock?',
            message: 'Stock counts for this product will no longer update with each sale.',
            confirmLabel: 'Stop tracking',
            danger: true
          }))) return;
          try {
            await window.db.updateProduct(button.dataset.untrack, { track_inventory: false });
            toast('Stock tracking disabled.', 'success');
            load();
          } catch (error) {
            toast('Could not disable tracking: ' + error.message, 'error');
          }
        });
      });
    };

    await load();
  }

  // --------------------------------------------------------------- expenses

  async function expensesPage() {
    const container = $('expenses-table-container');
    const form = $('expense-form');

    const load = async () => {
      const expenses = await window.db.getExpenses();
      if (!container) return;
      if (!expenses.length) {
        container.innerHTML = empty('No expenses recorded.');
        return;
      }
      const total = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
      container.innerHTML = table(
        ['Date', 'Category', 'Description', 'Amount', ''],
        expenses.map((e) =>
          '<tr>' +
          '<td>' + new Date(e.expense_date || e.created_at).toLocaleDateString('en-IN') + '</td>' +
          '<td>' + esc(e.category) + '</td>' +
          '<td>' + esc(e.description || '-') + '</td>' +
          '<td>' + money(e.amount) + '</td>' +
          '<td class="text-right"><button class="btn btn-danger btn-small" data-delete="' + esc(e.id) + '">Delete</button></td>' +
          '</tr>')
      ) + '<p class="mt-2"><strong>Total expenses:</strong> ' + money(total) + '</p>';

      container.querySelectorAll('[data-delete]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!(await confirmAction({
            title: 'Delete expense?',
            message: 'This expense record will be removed from reports.',
            confirmLabel: 'Delete expense',
            danger: true
          }))) return;
          try {
            await window.db.deleteExpense(button.dataset.delete);
            toast('Expense deleted.', 'success');
            load();
          } catch (error) {
            toast('Could not delete expense: ' + error.message, 'error');
          }
        });
      });
    };

    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const category = ($('e-category')?.value || '').trim();
      const amount = Number($('e-amount')?.value) || 0;
      if (!category) return toast('Category is required.', 'error');
      if (amount <= 0) return toast('Amount must be greater than 0.', 'error');

      try {
        const dateValue = $('e-date')?.value;
        await window.db.createExpense({
          category,
          description: ($('e-description')?.value || '').trim(),
          amount,
          expense_date: dateValue ? new Date(dateValue).toISOString() : new Date().toISOString()
        });
        form.reset();
        toast('Expense added.', 'success');
        load();
      } catch (error) {
        toast('Could not add expense: ' + error.message, 'error');
      }
    });

    if ($('e-date')) $('e-date').value = new Date().toISOString().slice(0, 10);
    await load();
  }

  // -------------------------------------------------------------- analytics

  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function startOfMonth(date) {
    const d = new Date(date);
    d.setDate(1);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function addDays(date, days) {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  }

  function addMonths(date, months) {
    const d = new Date(date);
    d.setMonth(d.getMonth() + months);
    return startOfMonth(d);
  }

  function isoDate(date) {
    const d = new Date(date);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  // Phone numbers are the only reliable customer identity in this POS: names
  // are optional and walk-ins are anonymous. Store the same normalised value
  // the billing flow uses (country code and trunk prefix removed) so a
  // customer who returns is counted once, not once per format.
  function normaliseAnalyticsPhone(value) {
    let digits = String(value == null ? '' : value).replace(/\D/g, '');
    if (digits.length > 10 && digits.startsWith('91')) digits = digits.slice(2);
    if (digits.length > 10 && digits.startsWith('0')) digits = digits.slice(1);
    return digits.length >= 7 ? digits : '';
  }

  function formatPercent(value) {
    const n = Math.max(0, Math.min(100, Number(value) || 0));
    const rounded = Math.round(n * 10) / 10;
    return (Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)) + '%';
  }

  function formatCount(value) {
    return (Number(value) || 0).toLocaleString('en-IN');
  }

  // Repeat rate = customers with 2+ completed bills / all identified customers.
  // Cancelled bills are ignored and a blank phone means an anonymous walk-in,
  // which is deliberately excluded from both the numerator and denominator.
  function repeatCustomerStats(bills) {
    const billsByPhone = new Map();
    (bills || []).forEach((bill) => {
      if (bill.voided_at) return;
      const phone = normaliseAnalyticsPhone(bill.customer_phone);
      if (!phone) return;
      billsByPhone.set(phone, (billsByPhone.get(phone) || 0) + 1);
    });
    let repeat = 0;
    billsByPhone.forEach((count) => { if (count >= 2) repeat += 1; });
    const unique = billsByPhone.size;
    return {
      unique,
      repeat,
      oneTime: unique - repeat,
      rate: unique ? (repeat / unique) * 100 : 0
    };
  }

  function shortDate(date) {
    return new Date(date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  }

  function pct(value, max) {
    if (!max) return 0;
    return Math.max(0, Math.min(100, Math.round((Number(value) || 0) / max * 100)));
  }

  function barList(entries, options) {
    const opts = options || {};
    if (!entries.length) return empty(opts.emptyMessage || 'No data for this period.');
    const max = Math.max.apply(null, entries.map((entry) => Math.abs(entry.value)).concat([1]));
    return '<div class="bar-list">' + entries.map((entry) =>
      '<div class="bar-row" tabindex="0" title="' + esc(entry.label + ': ' + money(entry.value)) + '">' +
      '<div class="bar-row-head"><span>' + esc(entry.label) +
      (entry.note ? ' <span class="text-muted">' + esc(entry.note) + '</span>' : '') + '</span>' +
      '<strong>' + esc(entry.display != null ? entry.display : money(entry.value)) + '</strong></div>' +
      '<div class="bar-track"><div class="bar-fill" style="width:' + pct(entry.value, max) + '%"></div></div>' +
      '</div>').join('') + '</div>';
  }

  const CHART_COLORS = [
    'var(--brand-strong)', 'var(--brand)', '#6f9c84', '#d2a04a',
    '#b07a5a', '#7f8fb5', '#b9778d', '#8b9a6d', '#5f8f9c', '#a08bb5'
  ];

  function chartColor(index) {
    return CHART_COLORS[((index % CHART_COLORS.length) + CHART_COLORS.length) % CHART_COLORS.length];
  }

  function shortMoney(value) {
    const n = Number(value) || 0;
    if (Math.abs(n) >= 100000) return '₹' + (n / 100000).toFixed(1) + 'L';
    if (Math.abs(n) >= 1000) return '₹' + (n / 1000).toFixed(1) + 'k';
    return '₹' + Math.round(n);
  }

  function truncate(text, limit) {
    const value = String(text == null ? '' : text);
    return value.length > limit ? value.slice(0, Math.max(1, limit - 1)) + '…' : value;
  }

  // Pie/donut chart rendered with a conic gradient so it inherits the theme
  // palette and needs no chart library.
  function donutChart(entries, options) {
    const opts = options || {};
    const rows = (entries || []).filter((entry) => Number(entry.value) > 0);
    if (!rows.length) return empty(opts.emptyMessage || 'No data for this period.');
    const total = rows.reduce((sum, entry) => sum + (Number(entry.value) || 0), 0);
    let cursor = 0;
    const stops = rows.map((entry, index) => {
      const start = cursor;
      cursor += ((Number(entry.value) || 0) / total) * 100;
      return chartColor(index) + ' ' + start.toFixed(2) + '% ' + cursor.toFixed(2) + '%';
    });
    const ring = 'conic-gradient(' + stops.join(', ') + ')';

    const legend = rows.map((entry, index) => {
      const share = total ? Math.round(((Number(entry.value) || 0) / total) * 100) : 0;
      return '<li class="donut-legend-row">' +
        '<span class="donut-swatch" style="background:' + chartColor(index) + '"></span>' +
        '<span class="donut-legend-copy"><strong>' + esc(entry.label) + '</strong>' +
        (entry.note ? '<small>' + esc(entry.note) + '</small>' : '') + '</span>' +
        '<span class="donut-legend-value">' +
        esc(entry.display != null ? entry.display : shortMoney(entry.value)) +
        '<small>' + share + '%</small></span>' +
        '</li>';
    }).join('');

    return '<div class="donut-wrap">' +
      '<div class="donut" style="background:' + ring + '" role="img" aria-label="' +
      esc(opts.ariaLabel || 'Share breakdown') + '">' +
      '<div class="donut-hole"><strong>' +
      esc(opts.centerValue != null ? opts.centerValue : shortMoney(total)) + '</strong>' +
      '<span>' + esc(opts.centerLabel || 'Total') + '</span></div>' +
      '</div>' +
      '<ul class="donut-legend">' + legend + '</ul>' +
      '</div>';
  }

  // SVG line/area chart for the sales trend.
  function lineChart(points, options) {
    const opts = options || {};
    if (!points.length) return empty(opts.emptyMessage || 'No data for this period.');
    // A narrower viewBox on small screens keeps the tick text legible once the
    // SVG is scaled down to fit the card.
    const narrow = typeof window !== 'undefined' && window.innerWidth < 640;
    const width = narrow ? 480 : 600;
    const height = 240;
    const pad = { top: 18, right: 14, bottom: 30, left: narrow ? 62 : 54 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const max = Math.max.apply(null, points.map((point) => Number(point.value) || 0).concat([1]));
    const stepX = points.length > 1 ? innerW / (points.length - 1) : 0;
    const coords = points.map((point, index) => {
      const x = pad.left + (points.length > 1 ? index * stepX : innerW / 2);
      const y = pad.top + innerH - ((Number(point.value) || 0) / max) * innerH;
      return { x, y, point };
    });
    const line = coords.map((coord, index) =>
      (index ? 'L' : 'M') + coord.x.toFixed(1) + ',' + coord.y.toFixed(1)).join(' ');
    const baseline = (pad.top + innerH).toFixed(1);
    const area = line + ' L' + coords[coords.length - 1].x.toFixed(1) + ',' + baseline +
      ' L' + coords[0].x.toFixed(1) + ',' + baseline + ' Z';

    const grid = [0, 0.25, 0.5, 0.75, 1].map((ratio) => {
      const y = pad.top + innerH - ratio * innerH;
      return '<line x1="' + pad.left + '" y1="' + y.toFixed(1) + '" x2="' + (width - pad.right) +
        '" y2="' + y.toFixed(1) + '" class="chart-grid-line"/>' +
        '<text x="' + (pad.left - 8) + '" y="' + (y + 3.5).toFixed(1) +
        '" class="chart-axis-label" text-anchor="end">' + esc(shortMoney(max * ratio)) + '</text>';
    }).join('');

    const every = Math.max(1, Math.ceil(points.length / (narrow ? 5 : 8)));
    const xLabels = coords.map((coord, index) => (index % every === 0 || index === coords.length - 1)
      ? '<text x="' + coord.x.toFixed(1) + '" y="' + (height - 8) +
        '" class="chart-axis-label" text-anchor="middle">' + esc(coord.point.label) + '</text>'
      : '').join('');

    const dots = coords.map((coord) =>
      '<circle cx="' + coord.x.toFixed(1) + '" cy="' + coord.y.toFixed(1) + '" r="3" class="chart-dot" tabindex="0">' +
      '<title>' + esc(coord.point.title || (coord.point.label + ': ' + money(coord.point.value))) +
      '</title></circle>').join('');

    return '<div class="line-chart-wrap">' +
      '<svg class="line-chart" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' +
      esc(opts.ariaLabel || 'Sales trend line chart') + '">' +
      '<defs><linearGradient id="narius-trend-fill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" style="stop-color:var(--brand);stop-opacity:0.36"/>' +
      '<stop offset="100%" style="stop-color:var(--brand);stop-opacity:0.02"/>' +
      '</linearGradient></defs>' +
      grid +
      '<path class="chart-area" d="' + area + '"/>' +
      '<path class="chart-line" d="' + line + '"/>' +
      dots + xLabels + '</svg>' +
      (opts.footer ? '<div class="line-chart-foot">' + opts.footer + '</div>' : '') +
      '</div>';
  }

  // Vertical bar graph (columns) for grouped categories.
  function columnChart(entries, options) {
    const opts = options || {};
    if (!entries.length) return empty(opts.emptyMessage || 'No data for this period.');
    const max = Math.max.apply(null, entries.map((entry) => Number(entry.value) || 0).concat([1]));
    return '<div class="column-chart" role="img" aria-label="' +
      esc(opts.ariaLabel || 'Category bar chart') + '">' + entries.map((entry) => {
      const value = Number(entry.value) || 0;
      const height = value ? Math.max(6, Math.round((value / max) * 118)) : 2;
      return '<div class="column-col" tabindex="0" title="' + esc(entry.label + ': ' + money(value)) + '">' +
        '<strong>' + esc(entry.display != null ? entry.display : shortMoney(value)) + '</strong>' +
        '<div class="column-bar" style="height:' + height + 'px"></div>' +
        '<span>' + esc(truncate(entry.label, 12)) + '</span></div>';
    }).join('') + '</div>';
  }

  // Horizontal stacked bar for small status breakdowns.
  function stackedBar(segments, options) {
    const opts = options || {};
    const rows = (segments || []).filter((segment) => Number(segment.value) > 0);
    if (!rows.length) return empty(opts.emptyMessage || 'No data for this period.');
    const total = rows.reduce((sum, segment) => sum + (Number(segment.value) || 0), 0);
    const bar = rows.map((segment, index) => {
      const share = ((Number(segment.value) || 0) / total) * 100;
      return '<span class="stacked-segment" style="width:' + share.toFixed(2) + '%;background:' +
        chartColor(index) + '" title="' + esc(segment.label + ': ' + segment.value) + '"></span>';
    }).join('');
    const legend = rows.map((segment, index) =>
      '<li><span class="donut-swatch" style="background:' + chartColor(index) + '"></span>' +
      esc(segment.label) + ' <strong>' + esc(String(segment.value)) + '</strong></li>').join('');
    return '<div class="stacked-chart"><div class="stacked-bar">' + bar + '</div>' +
      '<ul class="stacked-legend">' + legend + '</ul></div>';
  }

  async function analyticsPage() {
    const bounds = await window.db.getBillDateBounds().catch(() => ({ first: null, last: null }));
    const today = startOfDay(new Date());
    const tomorrow = addDays(today, 1);

    const state = {
      preset: 'month',
      start: startOfMonth(today),
      end: tomorrow,
      bills: [],
      data: null,
      loading: false,
      reloadPending: false
    };

    function presetRange(preset) {
      const now = new Date();
      switch (preset) {
        case 'today':
          return { start: startOfDay(now), end: addDays(startOfDay(now), 1), label: 'Today' };
        case 'yesterday': {
          const start = addDays(startOfDay(now), -1);
          return { start, end: addDays(start, 1), label: 'Yesterday' };
        }
        case 'week': {
          const start = startOfDay(now);
          const day = start.getDay();
          start.setDate(start.getDate() - (day === 0 ? 6 : day - 1));
          return { start, end: addDays(startOfDay(now), 1), label: 'This week' };
        }
        case 'month':
          return { start: startOfMonth(now), end: addDays(startOfDay(now), 1), label: 'This month' };
        case 'last3':
          return { start: addMonths(startOfMonth(now), -2), end: addDays(startOfDay(now), 1), label: 'Last 3 months' };
        case 'last6':
          return { start: addMonths(startOfMonth(now), -5), end: addDays(startOfDay(now), 1), label: 'Last 6 months' };
        case 'year':
          return { start: addMonths(startOfMonth(now), -11), end: addDays(startOfDay(now), 1), label: 'Last 1 year' };
        case 'fy': {
          const year = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
          return { start: new Date(year, 3, 1), end: addDays(startOfDay(now), 1), label: 'Financial year ' + year + '–' + String(year + 1).slice(-2) };
        }
        case 'all': {
          const first = bounds.first ? new Date(bounds.first) : startOfMonth(now);
          return { start: startOfDay(first), end: addDays(startOfDay(now), 1), label: 'All time' };
        }
        case 'custom': {
          const start = $('analytics-start')?.value ? new Date($('analytics-start').value + 'T00:00:00') : startOfMonth(now);
          const endInput = $('analytics-end')?.value ? new Date($('analytics-end').value + 'T00:00:00') : new Date();
          return { start: startOfDay(start), end: addDays(startOfDay(endInput), 1), label: 'Custom range' };
        }
        default:
          return { start: startOfMonth(now), end: addDays(startOfDay(now), 1), label: 'This month' };
      }
    }

    function rangeLabel(range) {
      const startText = new Date(range.start).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      const endText = new Date(range.end - 1).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
      return range.label + ' · ' + startText + ' – ' + endText;
    }

    function populateMonths() {
      const select = $('month-select');
      if (!select) return;
      const months = [];
      const seen = new Set();
      const end = addMonths(startOfMonth(today), 1);
      let cursor = startOfMonth(bounds.first ? new Date(bounds.first) : addMonths(today, -11));
      const floor = addMonths(startOfMonth(today), -35);
      if (cursor < floor) cursor = floor;
      while (cursor < end) {
        const key = cursor.getFullYear() + '-' + String(cursor.getMonth() + 1).padStart(2, '0');
        if (!seen.has(key)) {
          seen.add(key);
          months.push({ key, label: cursor.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) });
        }
        cursor = addMonths(cursor, 1);
      }
      months.reverse();
      select.innerHTML = '<option value="">Jump to month</option>' + months.map((m) =>
        '<option value="' + m.key + '">' + esc(m.label) + '</option>').join('');
    }

    function setPresetChips() {
      document.querySelectorAll('#preset-row [data-preset]').forEach((button) => {
        button.classList.toggle('active', button.dataset.preset === state.preset);
      });
      const custom = state.preset === 'custom';
      const startField = $('custom-start-field');
      const endField = $('custom-end-field');
      if (startField) startField.hidden = !custom;
      if (endField) endField.hidden = !custom;
    }

    function statCard(label, value, hint, options) {
      const opts = options || {};
      const icon = opts.icon && typeof window.nariusIcon === 'function'
        ? '<span class="analytics-kpi-icon">' + window.nariusIcon(opts.icon, 20) + '</span>'
        : '';
      const meter = opts.meter != null
        ? '<span class="analytics-kpi-meter" aria-hidden="true"><span style="width:' +
          Math.max(0, Math.min(100, Number(opts.meter) || 0)) + '%"></span></span>'
        : '';
      return '<div class="stat-card analytics-kpi' + (opts.featured ? ' is-featured' : '') + '">' +
        '<div class="analytics-kpi-top">' + icon +
        '<span class="stat-label">' + esc(label) + '</span></div>' +
        '<strong class="stat-value">' + esc(value) + '</strong>' +
        (hint ? '<span class="stat-hint">' + esc(hint) + '</span>' : '') +
        meter + '</div>';
    }

    function miniStat(label, value, hint, tone) {
      return '<div class="analytics-mini' + (tone ? ' is-' + tone : '') + '">' +
        '<span>' + esc(label) + '</span><strong>' + esc(value) + '</strong>' +
        (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div>';
    }

    function renderStats(d) {
      const wrap = $('analytics-stats');
      if (!wrap) return;
      const repeat = d.repeat || { unique: 0, repeat: 0, oneTime: 0, rate: 0 };
      wrap.innerHTML =
        statCard('Net sales', money(d.sales), d.billCount + ' completed bill(s) · cancelled excluded', { icon: 'sales' }) +
        statCard('Customer repeat rate', formatPercent(repeat.rate),
          repeat.unique
            ? repeat.repeat + ' of ' + formatCount(repeat.unique) + ' identified customers returned'
            : 'No identified customers in this period',
          { icon: 'customers', featured: true, meter: repeat.rate }) +
        statCard('Average bill', money(d.average), d.itemCount + ' item(s) sold', { icon: 'analytics' }) +
        statCard('Unique customers', formatCount(repeat.unique), 'Identified by phone number',
          { icon: 'customers' });

      const mini = $('analytics-mini-stats');
      if (mini) {
        mini.innerHTML =
          miniStat('Discounts', money(d.discount), 'Completed bills', 'discount') +
          miniStat('Tax collected', money(d.tax), 'GST / tax', 'tax') +
          miniStat('Refunds', money(d.refund), d.voidCount + ' cancelled bill(s)', 'refund') +
          miniStat('Unbilled orders', money(d.unbilledValue), d.unbilledCount + ' held / saved · not revenue', 'held');
      }
    }

    function renderRepeat(d) {
      const wrap = $('repeat-container');
      if (!wrap) return;
      const repeat = d.repeat || { unique: 0, repeat: 0, oneTime: 0, rate: 0 };
      const note = $('repeat-note');
      if (note) {
        note.textContent = repeat.unique
          ? formatCount(repeat.unique) + ' identified customer(s) in this period'
          : 'No identified customers in this period';
      }
      if (!repeat.unique) {
        wrap.innerHTML = empty(d.billCount
          ? 'No customer phone numbers were captured in this period. Anonymous walk-ins are excluded from repeat-rate maths.'
          : 'No completed bills in this period.');
        return;
      }
      const rate = Math.max(0, Math.min(100, repeat.rate));
      const repeatShare = repeat.unique ? (repeat.repeat / repeat.unique) * 100 : 0;
      wrap.innerHTML = '<div class="repeat-panel">' +
        '<div class="repeat-ring-wrap">' +
        '<div class="repeat-ring" style="--repeat-rate:' + rate.toFixed(2) + '" role="img" aria-label="' +
        esc('Customer repeat rate ' + formatPercent(rate) + ', ' + repeat.repeat + ' of ' + repeat.unique + ' customers') + '">' +
        '<div class="repeat-ring-hole"><strong>' + esc(formatPercent(rate)) + '</strong>' +
        '<span>repeat rate</span></div></div>' +
        '<p class="repeat-ring-caption">' + formatCount(repeat.repeat) + ' repeat · ' +
        formatCount(repeat.oneTime) + ' one-time</p>' +
        '</div>' +
        '<div class="repeat-detail">' +
        '<div class="repeat-metrics">' +
        '<div class="repeat-metric"><span>Unique customers</span><strong>' + formatCount(repeat.unique) + '</strong>' +
        '<small>Normalised phone numbers</small></div>' +
        '<div class="repeat-metric is-repeat"><span>Repeat customers</span><strong>' + formatCount(repeat.repeat) + '</strong>' +
        '<small>2 or more completed bills</small></div>' +
        '<div class="repeat-metric"><span>One-time customers</span><strong>' + formatCount(repeat.oneTime) + '</strong>' +
        '<small>Exactly one completed bill</small></div>' +
        '</div>' +
        '<div class="repeat-split" aria-hidden="true"><span class="repeat-split-fill" style="width:' +
        repeatShare.toFixed(2) + '%"></span></div>' +
        '<p class="repeat-note">Repeat rate = repeat customers ÷ total identified customers. ' +
        'Cancelled bills and anonymous walk-ins (no phone number) are excluded.</p>' +
        '</div></div>';
    }

    function renderTrend(d) {
      const wrap = $('sales-trend-container');
      if (!wrap) return;
      const buckets = {};
      const spanDays = Math.max(1, Math.round((d.range.end - d.range.start) / 86400000));
      const monthly = spanDays > 62;
      d.bills.forEach((bill) => {
        const date = new Date(bill.created_at);
        const key = monthly
          ? date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
          : isoDate(date);
        if (!buckets[key]) buckets[key] = 0;
        buckets[key] += Number(bill.total_amount) || 0;
      });

      const keys = [];
      if (monthly) {
        let cursor = startOfMonth(d.range.start);
        const last = startOfMonth(new Date(d.range.end - 1));
        while (cursor <= last) {
          keys.push(cursor.getFullYear() + '-' + String(cursor.getMonth() + 1).padStart(2, '0'));
          cursor = addMonths(cursor, 1);
        }
      } else {
        let cursor = startOfDay(d.range.start);
        const last = startOfDay(new Date(d.range.end - 1));
        while (cursor <= last) {
          keys.push(isoDate(cursor));
          cursor = addDays(cursor, 1);
        }
      }
      const values = keys.map((key) => buckets[key] || 0);
      const max = Math.max.apply(null, values.concat([1]));
      const note = $('trend-note');
      if (note) note.textContent = monthly ? 'By month' : 'By day';

      if (!d.bills.length) {
        wrap.innerHTML = empty('No completed bills in this period.');
        return;
      }
      wrap.innerHTML = lineChart(keys.map((key, i) => {
        const label = monthly
          ? new Date(key + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
          : shortDate(key + 'T00:00:00');
        return { label, value: values[i], title: label + ': ' + money(values[i]) };
      }), {
        ariaLabel: 'Sales trend, ' + (monthly ? 'by month' : 'by day'),
        footer: '<span>Highest ' + (monthly ? 'month' : 'day') + ': <strong>' + money(max) + '</strong></span>' +
          '<span>Total: <strong>' + money(d.sales) + '</strong></span>'
      });
    }

    function renderPayments(d) {
      const wrap = $('payment-container');
      if (!wrap) return;
      const note = $('split-note');
      if (note) note.textContent = 'Split payments are allocated per method';
      wrap.innerHTML = donutChart(d.payments.map((row) => ({
        label: paymentLabel(row.method),
        value: row.amount,
        display: money(row.amount),
        note: row.count + ' payment(s)'
      })), {
        centerLabel: 'Collected',
        centerValue: shortMoney(d.payments.reduce((sum, row) => sum + (Number(row.amount) || 0), 0)),
        ariaLabel: 'Payment method share',
        emptyMessage: 'No payments in this period.'
      });
    }

    function renderOrderTypes(d) {
      const wrap = $('order-type-container');
      if (!wrap) return;
      const total = d.orderTypes.reduce((sum, row) => sum + row.count, 0);
      if (!total) {
        wrap.innerHTML = empty('No completed bills in this period.');
        return;
      }
      wrap.innerHTML = donutChart(d.orderTypes.map((row) => ({
        label: row.label,
        value: row.amount,
        display: money(row.amount),
        note: row.count + ' bill(s)'
      })), {
        centerLabel: 'Bills · ' + total,
        centerValue: shortMoney(d.sales),
        ariaLabel: 'Dine-in versus takeaway share'
      });
    }

    function renderProducts(d) {
      const wrap = $('top-products-container');
      if (wrap) {
        wrap.innerHTML = barList(d.products.slice(0, 8).map((row) => ({
          label: row.name, value: row.revenue, note: row.qty + ' sold'
        })), { emptyMessage: 'No item sales in this period.' });
      }
      const category = $('category-container');
      if (category) {
        category.innerHTML = columnChart(d.categories.slice(0, 10).map((row) => ({
          label: row.name, value: row.revenue
        })), { emptyMessage: 'No category sales in this period.', ariaLabel: 'Sales by category bar chart' });
      }
    }

    function renderOrders(d) {
      const wrap = $('orders-summary-container');
      if (!wrap) return;
      const statusBar = stackedBar([
        { label: 'New', value: d.kots.new },
        { label: 'Preparing', value: d.kots.preparing },
        { label: 'Ready', value: d.kots.ready }
      ], { emptyMessage: 'No open kitchen tickets.' });
      wrap.innerHTML = '<div class="split-summary">' +
        '<div class="split-row"><span>Orders created</span><strong>' + d.orders.total + '</strong></div>' +
        '<div class="split-row"><span>Finalized with a bill</span><strong>' + d.orders.billed + '</strong></div>' +
        '<div class="split-row"><span>Held / saved (not revenue)</span><strong>' + d.orders.open + '</strong></div>' +
        '<div class="split-row"><span>Value of unbilled orders</span><strong>' + money(d.orders.openValue) + '</strong></div>' +
        '<div class="split-row"><span>Kitchen tickets (KOT)</span><strong>' + d.kots.total + '</strong></div>' +
        '<div class="split-row"><span>Items sent to kitchen</span><strong>' + d.kots.items + '</strong></div>' +
        '</div>' +
        '<h3 class="chart-subtitle">Kitchen ticket status</h3>' + statusBar;
    }

    function renderVoids(d) {
      const wrap = $('voids-container');
      if (!wrap) return;
      const voided = d.voided;
      if (!voided.length) {
        wrap.innerHTML = empty('No cancelled bills in this period.');
        return;
      }
      const refunds = voided.reduce((sum, bill) => sum + (Number(bill.refund_amount) || 0), 0);
      wrap.innerHTML = '<p class="text-muted">' + voided.length + ' cancelled bill(s) · ' +
        money(voided.reduce((sum, bill) => sum + (Number(bill.total_amount) || 0), 0)) +
        ' removed from revenue · ' + money(refunds) + ' refunded.</p>' +
        table(['Bill', 'Cancelled', 'Amount', 'Refund', 'Reason'], voided.slice(0, 30).map((bill) =>
          '<tr><td><strong>#' + esc(bill.bill_no || '') + '</strong></td>' +
          '<td>' + dateTime(bill.voided_at) + '</td>' +
          '<td>' + money(bill.total_amount) + '</td>' +
          '<td>' + money(bill.refund_amount) + '</td>' +
          '<td>' + esc(bill.void_reason || 'No reason recorded') + '</td></tr>'));
    }

    function renderPeakHours(d) {
      const wrap = $('peak-hours-container');
      if (!wrap) return;
      const extras = state.extras || {};
      const hours = Array.isArray(extras.peak_hours) && extras.peak_hours.length
        ? extras.peak_hours
        : null;
      const slots = [];
      const hourTotals = {};
      if (hours) {
        hours.forEach((row) => {
          const hour = Number(row.hour) || 0;
          if (!hourTotals[hour]) hourTotals[hour] = { orders: 0, sales: 0 };
          hourTotals[hour].orders += Number(row.orders) || 0;
          hourTotals[hour].sales += Number(row.sales) || 0;
        });
      } else {
        d.bills.forEach((bill) => {
          const hour = new Date(bill.created_at).getHours();
          if (!hourTotals[hour]) hourTotals[hour] = { orders: 0, sales: 0 };
          hourTotals[hour].orders += 1;
          hourTotals[hour].sales += Number(bill.total_amount) || 0;
        });
      }
      for (let h = 0; h < 24; h += 2) {
        const a = hourTotals[h] || { orders: 0, sales: 0 };
        const b = hourTotals[h + 1] || { orders: 0, sales: 0 };
        slots.push({ hour: h, orders: a.orders + b.orders, sales: a.sales + b.sales });
      }
      if (!slots.some((slot) => slot.orders)) {
        wrap.innerHTML = empty('No completed bills in this period.');
        return;
      }
      const max = Math.max.apply(null, slots.map((slot) => slot.orders).concat([1]));
      const label = (h) => {
        const text = (value) => {
          const v = value % 24;
          const suffix = v >= 12 ? 'PM' : 'AM';
          return (v % 12 || 12) + suffix;
        };
        return text(h) + '–' + text(h + 2);
      };
      const best = slots.slice().sort((a, b) => b.orders - a.orders)[0];
      wrap.innerHTML = '<div class="peak-chart">' + slots.map((slot) => {
        const height = slot.orders ? Math.max(6, Math.round((slot.orders / max) * 130)) : 2;
        return '<div class="peak-col" tabindex="0" title="' + esc(label(slot.hour) + ': ' + slot.orders + ' bill(s), ' + money(slot.sales)) + '">' +
          '<strong>' + (slot.orders || '') + '</strong>' +
          '<div class="peak-bar" style="height:' + height + 'px"></div>' +
          '<span>' + esc(label(slot.hour).replace('AM', '').replace('PM', '')) + '</span></div>';
      }).join('') + '</div>' +
        '<p class="text-muted mt-2">Busiest: <strong>' + esc(label(best.hour)) +
        '</strong> with ' + best.orders + ' bill(s).</p>';
    }

    function renderAov(d) {
      const wrap = $('aov-container');
      if (!wrap) return;
      const extras = state.extras || {};
      const orders = Number(extras.orders != null ? extras.orders : d.billCount) || 0;
      const sales = Number(extras.net_sales != null ? extras.net_sales : d.sales) || 0;
      const aov = orders ? sales / orders : 0;
      wrap.innerHTML = '<div class="split-summary">' +
        '<div class="split-row"><span>Net finalized sales</span><strong>' + money(sales) + '</strong></div>' +
        '<div class="split-row"><span>Eligible finalized orders</span><strong>' + orders + '</strong></div>' +
        '<div class="split-total"><span>Average order value</span><span>' + money(aov) + '</span></div>' +
        '</div><p class="text-muted mt-2">Cancelled bills and unbilled orders are excluded. Split payments count once per order.</p>';
    }

    function renderLeastProducts(d) {
      const wrap = $('least-products-container');
      if (!wrap) return;
      const extras = state.extras || {};
      let rows = Array.isArray(extras.least_products) ? extras.least_products : null;
      if (!rows) {
        const map = {};
        (d.items || []).forEach((item) => {
          const key = item.product_id || item.product_name || 'unknown';
          if (!map[key]) map[key] = { name: item.product_name || 'Item', qty: 0, revenue: 0 };
          map[key].qty += Number(item.quantity) || 0;
          map[key].revenue += Number(item.total) || 0;
        });
        (d.products || []).forEach((product) => {
          if (!map[product.id]) map[product.id] = { name: product.name, qty: 0, revenue: 0 };
        });
        rows = Object.values(map).sort((a, b) => a.qty - b.qty || a.revenue - b.revenue);
      }
      if (!rows.length) {
        wrap.innerHTML = empty('No product sales in this period.');
        return;
      }
      wrap.innerHTML = '<table class="least-table"><thead><tr><th>Product</th><th>Qty sold</th><th>Sales</th></tr></thead><tbody>' +
        rows.slice(0, 12).map((row) => '<tr' + (Number(row.qty) === 0 ? ' class="zero"' : '') + '>' +
          '<td>' + esc(row.name) + '</td>' +
          '<td>' + (Number(row.qty) || 0) + (Number(row.qty) === 0 ? ' <span class="badge">no sales</span>' : '') + '</td>' +
          '<td>' + money(row.revenue) + '</td></tr>').join('') +
        '</tbody></table>';
    }

    async function load() {
      if (state.loading) {
        // A quick second filter click must not be dropped, or the label and the
        // charts can disagree. Remember it and reload once the current fetch
        // finishes.
        state.reloadPending = true;
        return;
      }
      const range = presetRange(state.preset);
      state.range = range;
      state.loading = true;
      formError('analytics-error', '');
      const label = $('analytics-range-label');
      if (label) label.textContent = rangeLabel(range);
      ['analytics-stats', 'analytics-mini-stats', 'repeat-container', 'sales-trend-container', 'payment-container',
        'order-type-container', 'top-products-container', 'category-container', 'orders-summary-container',
        'voids-container', 'peak-hours-container', 'aov-container', 'least-products-container']
        .forEach((id) => {
          const el = $(id);
          if (el) el.innerHTML = empty('Loading…');
        });

      try {
        const bills = await window.db.getBillsForRange(range.start.toISOString(), range.end.toISOString());
        state.bills = bills;
        const active = bills.filter((bill) => !bill.voided_at);
        const ids = active.map((bill) => bill.id);

        const [payments, items, orders, kots, products, categories] = await Promise.all([
          window.db.getPaymentsForBills(ids).catch(() => []),
          window.db.getBillItemsForBills(ids).catch(() => []),
          window.db.getOrdersForRange(range.start.toISOString(), range.end.toISOString()).catch(() => []),
          window.db.getKotsForRange(range.start.toISOString(), range.end.toISOString()).catch(() => []),
          window.db.getProducts(true).catch(() => []),
          window.db.getCategories().catch(() => [])
        ]);

        // Server-side aggregates: peak hours, least sellers and AOV without
        // downloading every item row into the browser. Supabase builders are
        // thenables, not Promises, so they must be awaited inside try/catch.
        let extrasResult = { data: null };
        try {
          extrasResult = await client().rpc('analytics_extras', {
            p_start: range.start.toISOString(),
            p_end: range.end.toISOString()
          });
        } catch (_) {}
        state.extras = extrasResult && extrasResult.data ? extrasResult.data : null;

        const categoryById = {};
        categories.forEach((category) => { categoryById[category.id] = category.name; });
        const productById = {};
        products.forEach((product) => { productById[product.id] = product; });

        const sales = active.reduce((sum, bill) => sum + (Number(bill.total_amount) || 0), 0);
        const tax = active.reduce((sum, bill) => sum + (Number(bill.tax_amount) || 0), 0);
        const discount = active.reduce((sum, bill) => sum + (Number(bill.discount_amount) || 0), 0);
        const itemCount = items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);

        // Payments are the source of truth for method allocation. A split bill
        // writes one row per method, so methods always add up to the bill total
        // and are never double-counted.
        const methodTotals = {};
        payments.forEach((payment) => {
          const method = payment.method || 'other';
          if (!methodTotals[method]) methodTotals[method] = { method, amount: 0, count: 0 };
          methodTotals[method].amount += Number(payment.amount) || 0;
          methodTotals[method].count += 1;
        });

        const orderTypeMap = { dine_in: { label: 'Dine-in', count: 0, amount: 0 }, takeaway: { label: 'Takeaway', count: 0, amount: 0 } };
        active.forEach((bill) => {
          const key = bill.order_type === 'takeaway' ? 'takeaway' : 'dine_in';
          orderTypeMap[key].count += 1;
          orderTypeMap[key].amount += Number(bill.total_amount) || 0;
        });

        const productMap = {};
        const categoryMap = {};
        items.forEach((item) => {
          const key = item.product_id || item.product_name || 'unknown';
          if (!productMap[key]) productMap[key] = { name: item.product_name || 'Item', qty: 0, revenue: 0 };
          productMap[key].qty += Number(item.quantity) || 0;
          productMap[key].revenue += Number(item.total) || 0;

          const product = item.product_id ? productById[item.product_id] : null;
          const categoryName = (product && categoryById[product.category_id]) || 'Uncategorised';
          if (!categoryMap[categoryName]) categoryMap[categoryName] = { name: categoryName, qty: 0, revenue: 0 };
          categoryMap[categoryName].qty += Number(item.quantity) || 0;
          categoryMap[categoryName].revenue += Number(item.total) || 0;
        });

        const openOrders = orders.filter((order) => !order.bill_id && order.status !== 'billed');
        const voided = bills.filter((bill) => bill.voided_at);
        const kotItemCount = kots.reduce((sum, kot) => sum + (kot.items || [])
          .reduce((inner, item) => inner + (Number(item.quantity || item.qty) || 0), 0), 0);

        state.data = {
          range,
          bills: active,
          billCount: active.length,
          sales: round2(sales),
          tax: round2(tax),
          discount: round2(discount),
          average: active.length ? round2(sales / active.length) : 0,
          itemCount,
          items,
          repeat: repeatCustomerStats(active),
          refund: round2(voided.reduce((sum, bill) => sum + (Number(bill.refund_amount) || 0), 0)),
          voidCount: voided.length,
          voided,
          unbilledCount: openOrders.length,
          unbilledValue: round2(openOrders.reduce((sum, order) => sum + (Number(order.total_amount) || 0), 0)),
          payments: Object.values(methodTotals).sort((a, b) => b.amount - a.amount),
          orderTypes: Object.values(orderTypeMap),
          products: Object.values(productMap).sort((a, b) => b.revenue - a.revenue),
          categories: Object.values(categoryMap).sort((a, b) => b.revenue - a.revenue),
          orders: {
            total: orders.length,
            billed: orders.length - openOrders.length,
            open: openOrders.length,
            openValue: openOrders.reduce((sum, order) => sum + (Number(order.total_amount) || 0), 0)
          },
          kots: {
            total: kots.length,
            items: kotItemCount,
            new: kots.filter((k) => k.status === 'new').length,
            preparing: kots.filter((k) => k.status === 'preparing').length,
            ready: kots.filter((k) => k.status === 'ready').length
          }
        };

        renderStats(state.data);
        renderRepeat(state.data);
        renderTrend(state.data);
        renderPayments(state.data);
        renderOrderTypes(state.data);
        renderProducts(state.data);
        renderOrders(state.data);
        renderVoids(state.data);
        renderPeakHours(state.data);
        renderAov(state.data);
        renderLeastProducts(state.data);
      } catch (error) {
        formError('analytics-error', 'Could not load analytics: ' + (error.message || 'unknown error'));
      } finally {
        state.loading = false;
        if (state.reloadPending) {
          state.reloadPending = false;
          load();
        }
      }
    }

    function exportCsv() {
      if (!state.data) return;
      const header = ['Bill No', 'Date', 'Customer', 'Phone', 'Order type', 'Table', 'Subtotal', 'Tax', 'Discount', 'Total', 'Payment', 'Status', 'Void reason'];
      const lines = state.bills.map((bill) => [
        bill.bill_no,
        dateTime(bill.created_at),
        bill.customer_name || 'Walk-in',
        bill.customer_phone || '',
        orderTypeText(bill.order_type),
        bill.table_no || '',
        bill.subtotal,
        bill.tax_amount,
        bill.discount_amount,
        bill.total_amount,
        paymentLabel(bill.payment_method),
        bill.voided_at ? 'Cancelled' : 'Active',
        bill.void_reason || ''
      ]);
      const csv = [header].concat(lines).map((row) => row.map((value) => {
        const text = String(value == null ? '' : value);
        return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
      }).join(',')).join('\r\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'narius-sales-' + isoDate(state.range.start) + '-to-' + isoDate(new Date(state.range.end - 1)) + '.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 4000);
    }

    function exportXlsx() {
      if (!state.data) return;
      const range = state.range;
      const base = 'narius-sales-' + isoDate(range.start) + '-to-' + isoDate(new Date(range.end - 1));
      const salesRows = [['Bill No', 'Date', 'Customer', 'Phone', 'Order type', 'Table', 'Subtotal', 'Tax', 'Discount', 'Total', 'Payment', 'Status', 'Void reason']];
      state.bills.forEach((bill) => {
        salesRows.push([
          bill.bill_no, dateTime(bill.created_at), bill.customer_name || 'Walk-in', bill.customer_phone || '',
          orderTypeText(bill.order_type), bill.table_no || '', Number(bill.subtotal) || 0,
          Number(bill.tax_amount) || 0, Number(bill.discount_amount) || 0, Number(bill.total_amount) || 0,
          paymentLabel(bill.payment_method), bill.voided_at ? 'Cancelled' : 'Active', bill.void_reason || ''
        ]);
      });
      const paymentRows = [['Method', 'Amount', 'Payments']];
      state.data.payments.forEach((row) => paymentRows.push([paymentLabel(row.method), Number(row.amount) || 0, row.count || 0]));
      const productRows = [['Product', 'Quantity sold', 'Sales']];
      state.data.products.forEach((row) => productRows.push([row.name, Number(row.qty) || 0, Number(row.revenue) || 0]));
      const leastRows = [['Product', 'Quantity sold', 'Sales', 'Zero sales']];
      ((state.extras && state.extras.least_products) || []).forEach((row) =>
        leastRows.push([row.name, Number(row.qty) || 0, Number(row.revenue) || 0, Number(row.qty) === 0 ? 'Yes' : 'No']));
      const peakRows = [['Hour', 'Bills', 'Sales']];
      ((state.extras && state.extras.peak_hours) || []).forEach((row) =>
        peakRows.push([String(row.hour).padStart(2, '0') + ':00', Number(row.orders) || 0, Number(row.sales) || 0]));
      const repeat = state.data.repeat || { unique: 0, repeat: 0, oneTime: 0, rate: 0 };
      const repeatRows = [
        ['Metric', 'Value'],
        ['Repeat rate', formatPercent(repeat.rate)],
        ['Unique customers', repeat.unique],
        ['Repeat customers (2+ bills)', repeat.repeat],
        ['One-time customers', repeat.oneTime],
        ['Excluded', 'Cancelled bills and anonymous walk-ins']
      ];
      try {
        const kind = window.NariusExport.downloadXlsx(base, [
          { name: 'Sales', rows: salesRows, widths: [9, 20, 22, 14, 12, 8, 11, 10, 11, 12, 12, 11, 24] },
          { name: 'Payments', rows: paymentRows, widths: [14, 12, 10] },
          { name: 'Products', rows: productRows, widths: [30, 14, 12] },
          { name: 'Repeat rate', rows: repeatRows, widths: [32, 36] },
          { name: 'Peak hours', rows: peakRows, widths: [10, 9, 12] },
          { name: 'Least sellers', rows: leastRows, widths: [30, 14, 12, 10] }
        ]);
        toast(kind === 'csv' ? 'Excel library unavailable - CSV downloaded instead.' : 'Excel workbook downloaded.', 'success');
      } catch (error) {
        toast('Export failed: ' + error.message, 'error');
      }
    }

    document.querySelectorAll('#preset-row [data-preset]').forEach((button) => {
      button.addEventListener('click', () => {
        state.preset = button.dataset.preset;
        if (state.preset === 'custom') {
          const start = $('analytics-start');
          const end = $('analytics-end');
          if (start && !start.value) start.value = isoDate(startOfMonth(today));
          if (end && !end.value) end.value = isoDate(today);
        }
        setPresetChips();
        load();
      });
    });

    $('month-select')?.addEventListener('change', (event) => {
      const value = event.target.value;
      if (!value) return;
      const parts = value.split('-');
      const start = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
      const end = addMonths(start, 1);
      state.preset = 'custom';
      if ($('analytics-start')) $('analytics-start').value = isoDate(start);
      if ($('analytics-end')) $('analytics-end').value = isoDate(new Date(end - 86400000));
      setPresetChips();
      load();
    });

    $('analytics-apply')?.addEventListener('click', () => {
      if (state.preset === 'custom') {
        const start = $('analytics-start')?.value;
        const end = $('analytics-end')?.value;
        if (!start || !end) return formError('analytics-error', 'Choose both a start and end date.');
        if (new Date(start) > new Date(end)) return formError('analytics-error', 'The start date must be before the end date.');
      }
      load();
    });

    $('analytics-export')?.addEventListener('click', exportCsv);
    $('analytics-export-xlsx')?.addEventListener('click', exportXlsx);

    populateMonths();
    if ($('analytics-start')) $('analytics-start').value = isoDate(startOfMonth(today));
    if ($('analytics-end')) $('analytics-end').value = isoDate(today);
    setPresetChips();
    await load();
  }

  // ----------------------------------------------------------------- backup

  async function collectBackup() {
    const [bills, customers, products, expenses, payments, profile, categories, variants, addons, addonOptions, productAddons, orders, kots, audits, billSequences, orderSequences, kotSequences, tokenSequences] = await Promise.all([
      window.db.getBills(),
      window.db.getCustomers(),
      window.db.getProducts(true),
      window.db.getExpenses(),
      fetchAll('payments'),
      window.db.getBusinessProfile().catch(() => null),
      window.db.getCategories().catch(() => []),
      fetchAll('product_variants').catch(() => []),
      window.db.getAddons().catch(() => []),
      fetchAll('addon_options').catch(() => []),
      fetchAll('product_addons').catch(() => []),
      fetchAll('orders').catch(() => []),
      fetchAll('kots').catch(() => []),
      fetchAll('bill_audits').catch(() => []),
      fetchAll('bill_sequences').catch(() => []),
      fetchAll('order_sequences').catch(() => []),
      fetchAll('kot_sequences').catch(() => []),
      fetchAll('token_sequences').catch(() => [])
    ]);
    const [items, itemAddons] = await Promise.all([
      fetchAll('bill_items'),
      fetchAll('bill_item_addons').catch(() => [])
    ]);
    return {
      schema_version: 2,
      exported_at: new Date().toISOString(),
      profile, bills, items, item_addons: itemAddons, payments, customers, products, categories,
      variants, addons, addon_options: addonOptions, product_addons: productAddons, expenses,
      orders, kots, audits, sequences: {
        bill: billSequences, order: orderSequences, kot: kotSequences, token: tokenSequences
      }
    };
  }

  function downloadJson(data, name) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function backupPage() {
    const counts = $('backup-counts');
    const AUTO_KEY = 'narius_auto_backup';

    const gather = async () => collectBackup();

    function renderCounts(data) {
      if (!counts) return;
      counts.innerHTML =
        '<div class="split-summary">' +
        '<div class="split-row"><span>Bills</span><strong>' + data.bills.length + '</strong></div>' +
        '<div class="split-row"><span>Bill items</span><strong>' + data.items.length + '</strong></div>' +
        '<div class="split-row"><span>Customers</span><strong>' + data.customers.length + '</strong></div>' +
        '<div class="split-row"><span>Products</span><strong>' + data.products.length + '</strong></div>' +
        '<div class="split-row"><span>Payments</span><strong>' + data.payments.length + '</strong></div>' +
        '<div class="split-row"><span>Expenses</span><strong>' + data.expenses.length + '</strong></div>' +
        '<div class="split-row"><span>Orders / KOT</span><strong>' + data.orders.length + ' / ' + data.kots.length + '</strong></div>' +
        '</div>';
    }

    try {
      const data = await gather();
      renderCounts(data);
    } catch (error) {
      if (counts) counts.innerHTML = empty('Could not read data: ' + error.message);
    }

    $('export-data')?.addEventListener('click', async () => {
      try {
        const data = await gather();
        downloadJson(data, 'narius-backup-' + new Date().toISOString().slice(0, 10) + '.json');
        toast('Backup downloaded.', 'success');
      } catch (error) {
        toast('Export failed: ' + error.message, 'error');
      }
    });

    $('export-xlsx-all')?.addEventListener('click', async () => {
      try {
        const data = await gather();
        const sales = [['Bill No', 'Date', 'Customer', 'Phone', 'Order type', 'Table', 'Subtotal', 'Tax', 'Discount', 'Total', 'Payment', 'Status']];
        data.bills.forEach((bill) => sales.push([
          bill.bill_no, dateTime(bill.created_at), bill.customer_name || 'Walk-in', bill.customer_phone || '',
          orderTypeText(bill.order_type), bill.table_no || '', Number(bill.subtotal) || 0,
          Number(bill.tax_amount) || 0, Number(bill.discount_amount) || 0, Number(bill.total_amount) || 0,
          paymentLabel(bill.payment_method), bill.voided_at ? 'Cancelled' : 'Active'
        ]));
        const customers = [['Name', 'Phone', 'Email', 'Address', 'GSTIN', 'Total purchases', 'Outstanding']];
        data.customers.forEach((row) => customers.push([
          row.name || '', row.phone || '', row.email || '', row.address || '', row.gst_number || '',
          Number(row.total_purchases) || 0, Number(row.outstanding_balance) || 0
        ]));
        const categoryNames = {};
        (data.categories || []).forEach((row) => { categoryNames[row.id] = row.name; });
        const products = [['Product', 'Category', 'Price', 'GST %', 'Stock', 'Active']];
        data.products.forEach((row) => products.push([
          row.name || '', categoryNames[row.category_id] || '', Number(row.selling_price) || 0,
          Number(row.gst_rate) || 0, Number(row.stock_quantity) || 0, row.is_active === false ? 'No' : 'Yes'
        ]));
        const expenses = [['Date', 'Category', 'Description', 'Amount']];
        data.expenses.forEach((row) => expenses.push([
          row.expense_date || row.created_at || '', row.category || '', row.description || '', Number(row.amount) || 0
        ]));
        const payments = [['Bill No', 'Method', 'Amount', 'Paid at']];
        const billById = {};
        data.bills.forEach((bill) => { billById[bill.id] = bill; });
        data.payments.forEach((row) => payments.push([
          (billById[row.bill_id] && billById[row.bill_id].bill_no) || '', paymentLabel(row.method),
          Number(row.amount) || 0, row.paid_at || row.created_at || ''
        ]));
        window.NariusExport.downloadXlsx('narius-export-' + window.NariusExport.stamp(), [
          { name: 'Sales', rows: sales, widths: [9, 20, 22, 14, 12, 8, 11, 10, 11, 12, 12, 11] },
          { name: 'Customers', rows: customers, widths: [24, 14, 24, 30, 16, 14, 12] },
          { name: 'Products', rows: products, widths: [30, 18, 12, 9, 10, 8] },
          { name: 'Expenses', rows: expenses, widths: [12, 18, 34, 12] },
          { name: 'Payments', rows: payments, widths: [9, 14, 12, 20] }
        ]);
        toast('Excel workbook downloaded.', 'success');
      } catch (error) {
        toast('Excel export failed: ' + error.message, 'error');
      }
    });

    // ------------------------------------------------- automatic backup
    const readAuto = () => {
      try {
        const parsed = JSON.parse(localStorage.getItem(AUTO_KEY) || '{}');
        return { enabled: parsed.enabled === true, last: Number(parsed.last) || 0 };
      } catch (_) {
        return { enabled: false, last: 0 };
      }
    };
    const writeAuto = (value) => {
      try { localStorage.setItem(AUTO_KEY, JSON.stringify(value)); } catch (_) {}
    };
    const auto = readAuto();
    const autoInput = $('auto-backup-input');
    const autoNote = $('auto-backup-note');
    if (autoInput) autoInput.checked = auto.enabled;
    const noteText = () => {
      if (!autoNote) return;
      autoNote.textContent = auto.enabled
        ? (auto.last ? 'Last automatic backup ' + dateTime(auto.last) : 'Enabled · runs when this page opens')
        : 'Off';
    };
    noteText();
    autoInput?.addEventListener('change', () => {
      auto.enabled = autoInput.checked;
      writeAuto(auto);
      noteText();
      toast(auto.enabled ? 'Automatic daily backup enabled.' : 'Automatic backup disabled.', 'success');
    });
    if (auto.enabled && Date.now() - auto.last > 24 * 60 * 60 * 1000) {
      setTimeout(async () => {
        try {
          const data = await gather();
          downloadJson(data, 'narius-auto-backup-' + new Date().toISOString().slice(0, 10) + '.json');
          auto.last = Date.now();
          writeAuto(auto);
          noteText();
          toast('Automatic daily backup downloaded.', 'success');
        } catch (error) {
          toast('Automatic backup failed: ' + error.message, 'error');
        }
      }, 900);
    }

    // -------------------------------------------------------- restore
    let pendingRestore = null;
    const fileInput = $('restore-file');
    const summary = $('restore-summary');
    const restoreBtn = $('restore-btn');

    const validateBackup = (data) => {
      if (!data || typeof data !== 'object') throw new Error('This file is not a NARIUS backup.');
      const required = ['bills', 'items', 'customers', 'products'];
      required.forEach((key) => {
        if (!Array.isArray(data[key])) throw new Error('The backup is missing the "' + key + '" records.');
      });
      if (!data.exported_at && !data.schema_version) {
        throw new Error('The backup has no export date. Choose a file created by NARIUS.');
      }
      return data;
    };

    // Columns removed from the live schema. Older backups may still contain
    // them, so strip them before upserting instead of failing the restore.
    const removedFields = {
      products: ['category', 'image_url'],
      business_profiles: ['invoice_template', 'primary_color', 'kot_mode'],
      bills: ['offline_id']
    };

    const restoreTable = async (table, rows, conflict) => {
      if (!Array.isArray(rows) || !rows.length) return 0;
      const drop = removedFields[table];
      if (drop) {
        rows = rows.map((row) => {
          const copy = { ...row };
          drop.forEach((key) => delete copy[key]);
          return copy;
        });
      }
      let written = 0;
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const query = client().from(table).upsert(chunk, conflict ? { onConflict: conflict } : undefined);
        const { error } = await query;
        if (error) throw new Error(table + ': ' + error.message);
        written += chunk.length;
      }
      return written;
    };

    const restoreBackup = async (data) => {
      // Protect current data first.
      const safety = await gather();
      downloadJson(safety, 'narius-pre-restore-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json');

      const results = {};
      const sequences = data.sequences || {};
      const order = [
        ['categories', data.categories, 'id'],
        ['products', data.products, 'id'],
        ['product_variants', data.variants, 'id'],
        ['addons', data.addons, 'id'],
        ['addon_options', data.addon_options, 'id'],
        ['product_addons', data.product_addons, 'id'],
        ['customers', data.customers, 'id'],
        ['orders', data.orders, 'id'],
        ['kots', data.kots, 'id'],
        ['bills', data.bills, 'id'],
        ['bill_items', data.items, 'id'],
        ['bill_item_addons', data.item_addons || data.bill_item_addons, 'id'],
        ['payments', data.payments, 'id'],
        ['expenses', data.expenses, 'id'],
        ['bill_audits', data.audits, 'id'],
        ['bill_sequences', sequences.bill, 'user_id'],
        ['order_sequences', sequences.order, 'user_id'],
        ['kot_sequences', sequences.kot, 'user_id'],
        ['token_sequences', sequences.token, 'user_id,business_date']
      ];
      if (data.profile) order.unshift(['business_profiles', [data.profile], 'id']);

      const errors = [];
      for (const [table, rows, conflict] of order) {
        try {
          results[table] = await restoreTable(table, rows, conflict);
        } catch (error) {
          errors.push(error.message);
        }
      }

      // Re-align numbering after a merge so new bills cannot collide.
      try { await client().rpc('sync_business_sequences'); } catch (_) {}

      return { results, errors };
    };

    fileInput?.addEventListener('change', async () => {
      pendingRestore = null;
      formError('restore-error', '');
      if (restoreBtn) restoreBtn.disabled = true;
      if (summary) summary.textContent = '';
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = validateBackup(JSON.parse(text));
        pendingRestore = data;
        if (summary) {
          summary.textContent = 'Valid backup · ' + data.bills.length + ' bills · ' + data.items.length +
            ' items · ' + data.customers.length + ' customers · ' + data.products.length + ' products' +
            (data.exported_at ? ' · exported ' + dateTime(data.exported_at) : '');
        }
        if (restoreBtn) restoreBtn.disabled = false;
      } catch (error) {
        formError('restore-error', error.message);
      }
    });

    restoreBtn?.addEventListener('click', async () => {
      if (!pendingRestore) return;
      const phrase = await promptAction({
        title: 'Restore backup',
        message: 'This merges the backup into the current database and downloads a safety copy first. Type RESTORE to continue.',
        label: 'Confirmation',
        placeholder: 'RESTORE',
        confirmLabel: 'Restore',
        maxlength: 20
      });
      if (phrase !== 'RESTORE') return toast('Restore cancelled.', 'info');
      restoreBtn.disabled = true;
      restoreBtn.textContent = 'Restoring…';
      try {
        const { results, errors } = await restoreBackup(pendingRestore);
        const written = Object.keys(results).map((key) => results[key] + ' ' + key).join(', ');
        if (errors.length) {
          formError('restore-error', 'Restore finished with issues: ' + errors.join(' · '));
          toast('Restore finished with ' + errors.length + ' issue(s). Check the message.', 'error');
        } else {
          toast('Restore complete: ' + written, 'success');
          formError('restore-error', '');
          if (summary) summary.textContent = 'Restored ' + written + '.';
        }
        const data = await gather();
        renderCounts(data);
      } catch (error) {
        formError('restore-error', 'Restore failed: ' + error.message);
        toast('Restore failed.', 'error');
      } finally {
        restoreBtn.disabled = false;
        restoreBtn.textContent = 'Restore selected backup';
      }
    });

    const pendingEl = $('pending-count');
    if (pendingEl) pendingEl.textContent = String(await window.db.pendingBillCount());

    $('sync-now')?.addEventListener('click', async () => {
      const result = await window.db.syncOfflineData();
      toast(result.synced ? result.synced + ' bill(s) synced.' : 'Nothing to sync.', 'success');
      if (pendingEl) pendingEl.textContent = String(await window.db.pendingBillCount());
    });
  }

  // --------------------------------------------------------------- settings

  function openModal(html, options) {
    const root = $('modal-root');
    if (!root) return;
    root.innerHTML = '<div class="modal-backdrop" data-modal-close></div>' +
      '<div class="modal-card" role="dialog" aria-modal="true">' + html + '</div>';
    root.hidden = false;
    document.body.classList.add('modal-open');
    root.querySelectorAll('[data-modal-close]').forEach((el) => el.addEventListener('click', closeModal));
    if (options && typeof options.after === 'function') options.after(root);
  }

  function closeModal() {
    const root = $('modal-root');
    if (!root) return;
    root.hidden = true;
    root.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  // Promise-based confirm/prompt built on the app's own modal. These replace
  // the browser's native dialogs, which look out of place and block the page.
  function confirmAction(options) {
    const opts = options || {};
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(value);
      };
      openModal(
        '<div class="modal-head"><div><h2>' + esc(opts.title || 'Please confirm') + '</h2>' +
        (opts.message ? '<p>' + esc(opts.message) + '</p>' : '') + '</div></div>' +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" id="confirm-cancel">' +
        esc(opts.cancelLabel || 'Cancel') + '</button>' +
        '<button type="button" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" id="confirm-ok">' +
        esc(opts.confirmLabel || 'Confirm') + '</button></div>',
        {
          after: (root) => {
            root.querySelector('.modal-backdrop')?.addEventListener('click', () => finish(false));
            root.querySelector('#confirm-cancel')?.addEventListener('click', () => finish(false));
            root.querySelector('#confirm-ok')?.addEventListener('click', () => finish(true));
            root.querySelector('#confirm-ok')?.focus();
          }
        }
      );
    });
  }

  function promptAction(options) {
    const opts = options || {};
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(value);
      };
      openModal(
        '<div class="modal-head"><div><h2>' + esc(opts.title || 'Enter a value') + '</h2>' +
        (opts.message ? '<p>' + esc(opts.message) + '</p>' : '') + '</div></div>' +
        '<div class="field"><label for="prompt-value">' + esc(opts.label || 'Value') + '</label>' +
        '<input type="text" id="prompt-value" maxlength="' + (Number(opts.maxlength) || 120) + '"' +
        ' value="' + esc(opts.value || '') + '" placeholder="' + esc(opts.placeholder || '') + '"></div>' +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" id="prompt-cancel">Cancel</button>' +
        '<button type="button" class="btn btn-primary" id="prompt-ok">' + esc(opts.confirmLabel || 'Save') + '</button></div>',
        {
          after: (root) => {
            const input = root.querySelector('#prompt-value');
            const submit = () => finish(input ? input.value : '');
            root.querySelector('.modal-backdrop')?.addEventListener('click', () => finish(null));
            root.querySelector('#prompt-cancel')?.addEventListener('click', () => finish(null));
            root.querySelector('#prompt-ok')?.addEventListener('click', submit);
            input?.addEventListener('keydown', (event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submit();
              }
            });
            input?.focus();
            input?.select();
          }
        }
      );
    });
  }

  async function settingsPage() {
    // ------------------------------------------------------------ sounds
    const soundApi = window.NariusSounds;
    if (soundApi) {
      const sound = soundApi.getSettings();
      if ($('sound-enabled-input')) $('sound-enabled-input').checked = sound.enabled;
      if ($('sound-volume-input')) $('sound-volume-input').value = String(sound.volume);
      if ($('sound-volume-label')) $('sound-volume-label').textContent = Math.round(sound.volume * 100) + '%';
      $('sound-enabled-input')?.addEventListener('change', (event) => {
        soundApi.setEnabled(event.target.checked);
        toast(event.target.checked ? 'POS sounds enabled.' : 'POS sounds muted.', 'success');
      });
      $('sound-volume-input')?.addEventListener('input', (event) => {
        soundApi.setVolume(event.target.value);
        if ($('sound-volume-label')) $('sound-volume-label').textContent = Math.round(Number(event.target.value) * 100) + '%';
      });
      $('test-kot-sound')?.addEventListener('click', () => soundApi.test('kot'));
      $('test-bill-sound')?.addEventListener('click', () => soundApi.test('bill'));
    }

    $('settings-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await window.db.saveBusinessProfile({
          currency: ($('currency-input')?.value || 'INR').trim(),
          tax_name: ($('tax-name-input')?.value || 'GST').trim(),
          default_tax_rate: Number($('tax-rate-input')?.value) || 0,
          tax_mode: $('tax-mode-input')?.value === 'inclusive' ? 'inclusive' : 'exclusive',
          apply_default_tax: Boolean($('apply-default-tax-input')?.checked)
        });
        toast('Settings saved.', 'success');
      } catch (error) {
        toast('Could not save settings: ' + error.message, 'error');
      }
    });

    $('billing-settings-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        const menuUrl = ($('cafe-menu-url-input')?.value || '').trim();
        if (menuUrl && !/^https?:\/\//i.test(menuUrl)) {
          return toast('Café URL must start with http:// or https://', 'error');
        }
        await window.db.saveBusinessProfile({
          allow_walkin: $('allow-walkin-input').checked,
          // The secure bill QR is compulsory: the setting can never turn it off.
          show_qr: true,
          receipt_width: $('receipt-width-input').value || '80',
          cafe_menu_url: menuUrl || '',
          qr_caption: ($('qr-caption-input')?.value || '').trim() || 'Scan to view Bill and Menu',
          receipt_printer_label: ($('receipt-printer-input')?.value || '').trim(),
          kot_printer_label: ($('kot-printer-input')?.value || '').trim()
        });
        toast('Billing preferences saved. The new QR caption applies to new bills only.', 'success');
      } catch (error) {
        toast('Could not save preferences: ' + error.message, 'error');
      }
    });

    $('password-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const password = $('new-password')?.value || '';
      const confirm = $('confirm-password')?.value || '';
      if (password.length < 8) return toast('Use at least 8 characters.', 'error');
      if (password !== confirm) return toast('Passwords do not match.', 'error');

      try {
        const { error } = await client().auth.updateUser({ password });
        if (error) throw error;
        $('password-form').reset();
        toast('Password updated. Use it next time you sign in.', 'success');
      } catch (error) {
        toast('Could not update password: ' + error.message, 'error');
      }
    });

    $('delete-all-btn')?.addEventListener('click', () => {
      openModal(
        '<div class="modal-head"><div><h2>Delete All Business Data</h2><p>This action is permanent.</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        '<div class="danger-panel">' +
        '<p><strong>The following will be deleted:</strong></p>' +
        '<ul><li>All bills, bill items and payments</li><li>All customers</li><li>All products, categories, variants and add-ons</li><li>All expenses and inventory records</li></ul>' +
        '<p>The admin account, business profile and database structure are kept.</p>' +
        '<p class="danger-strong">This cannot be undone.</p>' +
        '</div>' +
        '<button type="button" class="btn btn-outline btn-block" id="danger-backup">Download a full backup first</button>' +
        '<div class="field mt-2"><label for="delete-confirm-input">Type <strong>DELETE ALL BUSINESS DATA</strong> to confirm</label>' +
        '<input type="text" id="delete-confirm-input" autocomplete="off" spellcheck="false"></div>' +
        '<div class="field"><label for="delete-password">Admin password</label>' +
        '<input type="password" id="delete-password" autocomplete="current-password"></div>' +
        '<p class="form-error" id="delete-error" hidden></p>' +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" data-modal-close>Cancel</button>' +
        '<button type="button" class="btn btn-danger" id="delete-confirm-btn">Delete permanently</button></div>',
        {}
      );

      $('danger-backup')?.addEventListener('click', async () => {
        try {
          const data = await collectBackup();
          downloadJson(data, 'narius-backup-before-delete-' + new Date().toISOString().slice(0, 10) + '.json');
          toast('Backup downloaded. Keep it somewhere safe.', 'success');
        } catch (error) {
          toast('Backup failed: ' + error.message, 'error');
        }
      });

      $('delete-confirm-btn')?.addEventListener('click', async () => {
        const phrase = ($('delete-confirm-input')?.value || '').trim();
        const password = $('delete-password')?.value || '';
        formError('delete-error', '');

        if (phrase !== 'DELETE ALL BUSINESS DATA') {
          return formError('delete-error', 'Type the confirmation phrase exactly as shown.');
        }
        if (!password) return formError('delete-error', 'Enter your admin password.');

        const button = $('delete-confirm-btn');
        button.disabled = true;
        button.textContent = 'Deleting…';

        try {
          const { data: userData, error: userError } = await client().auth.getUser();
          if (userError || !userData || !userData.user) throw new Error('Could not verify the signed-in admin.');
          const { error: authError } = await client().auth.signInWithPassword({
            email: userData.user.email,
            password
          });
          if (authError) throw new Error('Password is incorrect.');

          const result = await window.db.deleteAllBusinessData(phrase);
          const deleted = (result && result.deleted) || {};
          closeModal();
          toast('Business data deleted: ' + Object.keys(deleted).map((k) => deleted[k] + ' ' + k).join(', '), 'success');
          setTimeout(() => { location.href = 'dashboard.html'; }, 1600);
        } catch (error) {
          formError('delete-error', error.message || 'Could not delete data.');
          button.disabled = false;
          button.textContent = 'Delete permanently';
        }
      });
    });

    const profile = await window.db.getBusinessProfile().catch(() => null);
    if (!profile) return;
    const fill = (id, value) => {
      const el = $(id);
      if (el && !el.value) el.value = value;
    };
    fill('currency-input', profile.currency || 'INR');
    fill('tax-name-input', profile.tax_name || 'GST');
    fill('tax-rate-input', profile.default_tax_rate ?? 0);
    if ($('tax-mode-input')) $('tax-mode-input').value = profile.tax_mode === 'inclusive' ? 'inclusive' : 'exclusive';
    if ($('apply-default-tax-input')) $('apply-default-tax-input').checked = profile.apply_default_tax === true;
    if ($('receipt-width-input')) $('receipt-width-input').value = String(profile.receipt_width || '80');
    if ($('allow-walkin-input')) $('allow-walkin-input').checked = profile.allow_walkin !== false;
    if ($('show-qr-input')) $('show-qr-input').checked = true;
    fill('cafe-menu-url-input', profile.cafe_menu_url || '');
    fill('qr-caption-input', profile.qr_caption || 'Scan to view Bill and Menu');
    fill('receipt-printer-input', profile.receipt_printer_label || '');
    fill('kot-printer-input', profile.kot_printer_label || '');

    const themeLabel = $('current-theme');
    if (themeLabel) {
      themeLabel.textContent = document.documentElement.getAttribute('data-theme') === 'dark' ? 'Dark Mode' : 'Light Mode';
    }
  }

  // -------------------------------------------------------- business profile

  async function businessProfilePage() {
    let profile = null;

    const setLogo = (url) => {
      const preview = $('logo-preview');
      if (!preview) return;
      if (url) {
        preview.innerHTML = '<img src="' + esc(url) + '" alt="Business logo">';
        $('logo-remove').hidden = false;
      } else {
        preview.innerHTML = '<span>No logo</span>';
        $('logo-remove').hidden = true;
      }
    };

    $('logo-input')?.addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      const status = $('logo-status');
      try {
        if (status) status.textContent = 'Uploading…';
        const url = await window.db.uploadLogo(file);
        setLogo(url);
        if (profile) profile.business_logo_url = url;
        if (status) status.textContent = 'Logo updated. New bills will use it.';
        toast('Logo uploaded.', 'success');
      } catch (error) {
        if (status) status.textContent = 'PNG, JPG, JPEG or WebP, up to 5 MB.';
        toast('Could not upload logo: ' + error.message, 'error');
      }
    });

    $('logo-remove')?.addEventListener('click', async () => {
      if (!(await confirmAction({
        title: 'Remove business logo?',
        message: 'New bills will print without a logo. Existing bills keep their saved logo.',
        confirmLabel: 'Remove logo',
        danger: true
      }))) return;
      try {
        await window.db.removeLogo();
        setLogo(null);
        if (profile) profile.business_logo_url = null;
        const status = $('logo-status');
        if (status) status.textContent = 'PNG, JPG, JPEG or WebP, up to 5 MB. Used on all new bills.';
        toast('Logo removed.', 'success');
      } catch (error) {
        toast('Could not remove logo: ' + error.message, 'error');
      }
    });

    $('business-profile-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await window.db.saveBusinessProfile({
          business_name: ($('biz-name')?.value || '').trim(),
          business_address: ($('biz-address')?.value || '').trim(),
          business_phone: ($('biz-phone')?.value || '').trim(),
          business_email: ($('biz-email')?.value || '').trim(),
          gst_number: ($('biz-gst')?.value || '').trim(),
          business_city: ($('biz-city')?.value || '').trim(),
          business_state: ($('biz-state')?.value || '').trim(),
          business_pincode: ($('biz-pincode')?.value || '').trim(),
          business_website: ($('biz-website')?.value || '').trim(),
          business_notes: ($('biz-notes')?.value || '').trim(),
          business_timezone: ($('biz-timezone')?.value || 'Asia/Kolkata')
        });
        toast('Business profile saved.', 'success');
      } catch (error) {
        toast('Could not save profile: ' + error.message, 'error');
      }
    });

    profile = await window.db.getBusinessProfile().catch(() => null);
    if (!profile) return;

    const set = (id, value) => {
      const el = $(id);
      if (el) el.value = value || '';
    };
    set('biz-name', profile.business_name);
    set('biz-address', profile.business_address);
    set('biz-phone', profile.business_phone);
    set('biz-email', profile.business_email);
    set('biz-gst', profile.gst_number);
    set('biz-city', profile.business_city);
    set('biz-state', profile.business_state);
    set('biz-pincode', profile.business_pincode);
    set('biz-website', profile.business_website);
    set('biz-notes', profile.business_notes);

    const timezone = $('biz-timezone');
    if (timezone) {
      const value = profile.business_timezone || 'Asia/Kolkata';
      if (!Array.from(timezone.options).some((option) => option.value === value)) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        timezone.appendChild(option);
      }
      timezone.value = value;
    }

    setLogo(profile.business_logo_url);
  }

  // ------------------------------------------------------- customer details

  async function customerDetailsPage() {
    const params = new URLSearchParams(location.search);
    const customerId = params.get('id');
    const heading = $('customer-name-display');
    const container = $('customer-bills-container');

    if (!customerId) {
      if (container) container.innerHTML = empty('No customer selected.');
      return;
    }

    const customer = await window.db.getCustomer(customerId);

    if (!customer) {
      if (heading) heading.textContent = 'Customer not found';
      if (container) container.innerHTML = empty('This customer no longer exists.');
      return;
    }

    if (heading) heading.textContent = customer.name;
    if ($('customer-phone-display')) $('customer-phone-display').textContent = customer.phone || 'No phone';
    if ($('total-purchases')) $('total-purchases').textContent = money(customer.total_purchases);
    if ($('outstanding-balance')) $('outstanding-balance').textContent = money(customer.outstanding_balance);

    let bills = [];
    try {
      bills = await window.db.getBillsByCustomer(customerId, 200);
    } catch (error) {
      if (container) container.innerHTML = empty('Could not load purchase history: ' + error.message);
      return;
    }

    const active = bills.filter((bill) => !bill.voided_at);
    const ids = bills.map((bill) => bill.id).filter(Boolean);
    let items = [];
    try {
      items = ids.length ? await window.db.getBillItemsForBills(ids) : [];
    } catch (_) {
      items = [];
    }
    const itemsByBill = {};
    items.forEach((item) => {
      (itemsByBill[item.bill_id] = itemsByBill[item.bill_id] || []).push(item);
    });

    if ($('customer-bill-count')) $('customer-bill-count').textContent = String(active.length);
    if ($('customer-last-visit')) {
      $('customer-last-visit').textContent = active.length
        ? dateTime(active[0].created_at || active[0].bill_date)
        : 'No visits yet';
    }

    const withFullBill = async (id, callback) => {
      try {
        const bill = await window.db.getBillFull(id);
        if (!bill) throw new Error('Bill not found.');
        await callback(bill);
      } catch (error) {
        toast('Could not load bill: ' + error.message, 'error');
      }
    };

    async function reprint(bill) {
      if (!window.NariusPrint || typeof window.NariusPrint.printReceipt !== 'function') {
        return toast('The print module did not load. Reload the page and try again.', 'error');
      }
      let savedProfile = null;
      try { savedProfile = await window.db.getBusinessProfile(); } catch (_) {}
      const printProfile = savedProfile && savedProfile.receipt_design
        ? { receipt_design: savedProfile.receipt_design, receipt_width: savedProfile.receipt_width }
        : null;
      const savedWidth = Number(printProfile && printProfile.receipt_width);
      const width = Number(
        savedWidth === 58 || savedWidth === 80
          ? savedWidth
          : (bill.business_snapshot && bill.business_snapshot.receipt_width)
      ) === 58 ? 58 : 80;
      try { await window.db.setBillPrintStatus(bill.id, 'requested'); } catch (_) {}
      const started = window.NariusPrint.printReceipt(bill, printProfile, {
        width,
        onPrinted: () => { window.db.setBillPrintStatus(bill.id, 'printed').catch(() => {}); }
      });
      if (!started) toast('Another print is already open. Try again in a moment.', 'info');
      else toast('Receipt sent to the print dialog.', 'success');
    }

    if (!container) return;
    container.innerHTML = bills.length
      ? table(
        ['Bill', 'Token', 'Date', 'Items', 'Amount', 'Payment', 'Status', 'Print', ''],
        bills.map((bill) => {
          const billItems = itemsByBill[bill.id] || [];
          const itemText = billItems.length
            ? billItems.map((item) => esc(item.product_name || 'Item') + ' ×' + (Number(item.quantity) || 1)).join(', ')
            : '<span class="text-muted">No item detail</span>';
          return '<tr class="' + (bill.voided_at ? 'row-voided' : '') + '">' +
            '<td><strong>#' + esc(bill.bill_no != null ? bill.bill_no : bill.bill_number) + '</strong></td>' +
            '<td>' + (bill.token_no != null ? '<span class="token-badge">' + esc(tokenText(bill.token_no)) + '</span>' : '<span class="text-muted">—</span>') + '</td>' +
            '<td>' + dateTime(bill.created_at || bill.bill_date) + '</td>' +
            '<td class="customer-item-cell">' + itemText + '</td>' +
            '<td>' + money(bill.total_amount) + '</td>' +
            '<td>' + esc(paymentLabel(bill.payment_method)) + '</td>' +
            '<td>' + (bill.voided_at ? '<span class="badge badge-danger">Cancelled</span>' : badge(bill.payment_status)) + '</td>' +
            '<td>' + printBadgeLocal(bill.print_status) + '</td>' +
            '<td class="text-right"><div class="row-actions">' +
            (bill.public_token
              ? '<a class="btn btn-outline btn-small" href="bill.html?token=' + encodeURIComponent(bill.public_token) + '" target="_blank" rel="noopener">View</a>'
              : '') +
            '<button class="btn btn-outline btn-small" data-cust-pdf="' + esc(bill.id) + '">PDF</button>' +
            '<button class="btn btn-outline btn-small" data-cust-reprint="' + esc(bill.id) + '">' +
            ((bill.print_status || '') === 'printed' ? 'Reprint' : 'Print') + '</button>' +
            '</div></td></tr>';
        })
      )
      : empty('No bills for this customer yet.');

    container.querySelectorAll('[data-cust-pdf]').forEach((button) => {
      button.addEventListener('click', () => withFullBill(button.dataset.custPdf, async (bill) => {
        if (typeof window.generatePDFInvoice !== 'function') {
          return toast('PDF library did not load. Check your connection and reload.', 'error');
        }
        try {
          await window.generatePDFInvoice(bill, {
            width: Number(bill.business_snapshot && bill.business_snapshot.receipt_width) || 80
          });
        } catch (error) {
          toast('Could not create PDF: ' + error.message, 'error');
        }
      }));
    });

    container.querySelectorAll('[data-cust-reprint]').forEach((button) => {
      button.addEventListener('click', () => withFullBill(button.dataset.custReprint, reprint));
    });
  }

  function printBadgeLocal(status) {
    const value = status || 'unprinted';
    const labels = {
      unprinted: 'Unprinted',
      saved: 'Saved · unprinted',
      requested: 'Print requested',
      printed: 'Printed'
    };
    const cls = value === 'printed' ? 'badge-success'
      : value === 'requested' ? 'badge-warning'
      : value === 'saved' ? 'badge-info'
      : 'badge-completed';
    return '<span class="badge ' + cls + '">' + esc(labels[value] || value) + '</span>';
  }

  // --------------------------------------------------------------- invoice

  async function invoicePage() {
    const previewBox = $('rd-preview');
    const orderList = $('rd-order');
    const labelGrid = $('rd-label-grid');
    const selectionBox = $('rd-selection');
    const selectionName = $('rd-selection-name');
    const deselectBtn = $('rd-deselect');
    const statusEl = $('rd-status');
    const noteEl = $('rd-preview-note');
    const sizeEl = $('rd-preview-size');

    if (!previewBox || !orderList) return;
    if (!window.NariusReceipt || !window.NariusPrint) {
      previewBox.innerHTML = '<p class="empty-state">The print module did not load. Reload the page and try again.</p>';
      return;
    }

    const N = window.NariusReceipt;
    const normalize = N.normalizeDesign;
    const STORAGE_KEY = 'narius_receipt_design';
    const PX_PER_MM = 96 / 25.4;
    const OFFSET_LIMIT = 10;
    const SIZE_MIN = 0.8;
    const SIZE_MAX = 1.3;
    const SPACE_MIN = 0.75;
    const SPACE_MAX = 1.35;
    const PREVIEW_NAME = 'Preview Guest';
    const PREVIEW_PHONE = '+91 90000 00000';

    const BLOCKS = {
      logo: { name: 'Logo', labels: [], align: 'logo_align', toggles: ['logo'] },
      head: { name: 'Token & bill number', labels: ['token', 'bill_no'], align: '', toggles: [] },
      meta: { name: 'Bill details', labels: ['date', 'customer', 'order', 'phone'], align: 'meta_align', toggles: ['date', 'customer', 'order', 'phone'] },
      items: { name: 'Items', labels: ['item', 'qty', 'price'], align: '', toggles: ['item_head'] },
      totals: { name: 'Subtotal & tax', labels: ['subtotal'], align: '', toggles: ['subtotal'] },
      total: { name: 'Total', labels: ['total'], align: '', toggles: [] },
      payment: { name: 'Payment', labels: ['payment'], align: 'payment_align', toggles: ['payment'] },
      qr: { name: 'QR code', labels: ['qr_caption'], align: 'qr_align', toggles: [] },
      footer: { name: 'Footer', labels: ['footer'], align: 'footer_align', toggles: ['footer'] }
    };

    const BLOCK_SHOW = {
      logo: ['logo'],
      meta: ['date', 'customer', 'order', 'phone'],
      items: ['item_head'],
      totals: ['subtotal'],
      payment: ['payment'],
      footer: ['footer']
    };

    const BLOCK_LABEL = {
      token: 'Token',
      bill_no: 'Bill number',
      date: 'Date',
      customer: 'Customer',
      order: 'Order type',
      phone: 'Phone',
      item: 'Item column',
      qty: 'Qty column',
      price: 'Price column',
      subtotal: 'Subtotal',
      total: 'Total',
      payment: 'Payment',
      qr_caption: 'QR caption',
      footer: 'Footer'
    };

    const LABELS = {
      token: 'Token label',
      bill_no: 'Bill number label',
      date: 'Date label',
      customer: 'Customer label',
      order: 'Order label',
      phone: 'Phone label',
      item: 'Item column',
      qty: 'Qty column',
      price: 'Price column',
      subtotal: 'Subtotal label',
      total: 'Total label',
      payment: 'Payment label',
      qr_caption: 'QR caption',
      footer: 'Footer text'
    };

    const TOGGLES = {
      logo: 'Show logo',
      date: 'Show date',
      customer: 'Show customer',
      order: 'Show order type',
      phone: 'Show phone',
      item_head: 'Show item headings',
      subtotal: 'Show subtotal',
      payment: 'Show payment line',
      footer: 'Show footer'
    };

    let profile = null;
    let bill = null;
    let width = 80;
    let design = normalize(null);
    let showingDemo = false;
    let showingSampleCustomer = false;
    let selectedKey = null;
    let previewTimer = null;
    let dragState = null;
    let layerDragKey = null;

    function setStatus(message, isError) {
      if (!statusEl) return;
      statusEl.textContent = message || '';
      statusEl.classList.toggle('is-error', Boolean(isError));
    }

    function currentDoc() {
      const frame = previewBox.querySelector('iframe');
      return frame && frame.contentDocument;
    }

    function offsetFor(key) {
      return design.offsets[key] || { x: 0, y: 0 };
    }

    function clampOffset(value) {
      const n = Number(value) || 0;
      return Math.round(Math.min(OFFSET_LIMIT, Math.max(-OFFSET_LIMIT, n)) * 10) / 10;
    }

    function sizeFor(key) {
      const n = Number(design.sizes[key]);
      return Number.isFinite(n) && n > 0 ? Math.min(SIZE_MAX, Math.max(SIZE_MIN, n)) : 1;
    }

    function clampSize(value) {
      const n = Number(value) || 1;
      return Math.round(Math.min(SIZE_MAX, Math.max(SIZE_MIN, n)) * 100) / 100;
    }

    function spaceFor(key) {
      const n = Number(design.spacing[key]);
      return Number.isFinite(n) && n > 0 ? Math.min(SPACE_MAX, Math.max(SPACE_MIN, n)) : 1;
    }

    function clampSpacing(value) {
      const n = Number(value) || 1;
      return Math.round(Math.min(SPACE_MAX, Math.max(SPACE_MIN, n)) * 100) / 100;
    }

    function setBlockVisible(key, visible) {
      (BLOCK_SHOW[key] || []).forEach((item) => {
        design.show[item] = visible;
      });
    }

    function renderOrder() {
      orderList.innerHTML = design.order.map((key) => {
        const meta = BLOCKS[key];
        if (!meta) return '';
        const showKeys = BLOCK_SHOW[key];
        const checked = showKeys ? showKeys.some((item) => design.show[item] !== false) : true;
        return '<li class="rd-layer' + (selectedKey === key ? ' is-selected' : '') +
          '" draggable="true" data-block="' + key + '">' +
          '<span class="rd-grip" aria-hidden="true">⠿</span>' +
          '<button class="rd-layer-name" type="button" data-select="' + key + '">' + meta.name + '</button>' +
          (showKeys
            ? '<label class="rd-layer-eye" title="Show or hide ' + meta.name + '">' +
              '<input type="checkbox" data-eye="' + key + '"' + (checked ? ' checked' : '') +
              ' aria-label="Show ' + meta.name + '"><span aria-hidden="true"></span></label>'
            : '<span class="rd-layer-lock" aria-hidden="true"></span>') +
          '</li>';
      }).join('');
    }

    function renderLabels() {
      labelGrid.innerHTML = Object.keys(LABELS).map((key) => {
        const long = key === 'qr_caption' || key === 'footer';
        const max = key === 'footer' ? 60 : key === 'qr_caption' ? 40 : 20;
        return '<label' + (long ? ' class="rd-span-2"' : '') + '>' + LABELS[key] +
          '<input type="text" data-label-key="' + key + '" maxlength="' + max +
          '" value="' + esc(design.labels[key]) + '"></label>';
      }).join('');
    }

    function updateTypeOutputs() {
      const typeOut = $('rd-type-out');
      const spaceOut = $('rd-space-out');
      if (typeOut) typeOut.textContent = Math.round(design.type_scale * 100) + '%';
      if (spaceOut) spaceOut.textContent = Math.round(design.space_scale * 100) + '%';
      if (sizeEl) sizeEl.textContent = width + 'mm';
      document.querySelectorAll('input[name="rd-width"]').forEach((radio) => {
        radio.checked = Number(radio.value) === width;
      });
    }

    function setLabel(key, text) {
      design = normalize(Object.assign({}, design, {
        labels: Object.assign({}, design.labels, { [key]: text })
      }));
      const gridInput = labelGrid.querySelector('[data-label-key="' + key + '"]');
      if (gridInput && gridInput !== document.activeElement) gridInput.value = design.labels[key];
      const propInput = selectionBox && selectionBox.querySelector('input[data-prop="label"][data-key="' + key + '"]');
      if (propInput && propInput !== document.activeElement) propInput.value = design.labels[key];
    }

    function renderSelection() {
      if (selectionName) selectionName.textContent = selectedKey ? BLOCKS[selectedKey].name : 'Nothing selected';
      if (deselectBtn) deselectBtn.hidden = !selectedKey;
      orderList.querySelectorAll('.rd-layer').forEach((layer) => {
        layer.classList.toggle('is-selected', layer.dataset.block === selectedKey);
      });
      if (!selectionBox) return;

      if (!selectedKey) {
        selectionBox.innerHTML = '<p class="rd-hint">Click any part of the receipt to edit it. Drag the selected element to move it. Double-click text to change the words.</p>';
        return;
      }

      const meta = BLOCKS[selectedKey];
      const offset = offsetFor(selectedKey);
      let html = '';

      if (meta.labels.length) {
        html += '<div class="rd-prop-fields">' + meta.labels.map((key) => {
          const max = key === 'footer' ? 60 : key === 'qr_caption' ? 40 : 20;
          return '<label>' + LABELS[key] +
            '<input type="text" data-prop="label" data-key="' + key + '" maxlength="' + max +
            '" value="' + esc(design.labels[key]) + '"></label>';
        }).join('') + '</div>';
      }

      if (meta.align) {
        html += '<label class="rd-prop-field">Align' +
          '<select data-prop="align" data-key="' + meta.align + '">' +
          ['left', 'center', 'right'].map((value) =>
            '<option value="' + value + '"' + (design[meta.align] === value ? ' selected' : '') + '>' +
            value.charAt(0).toUpperCase() + value.slice(1) + '</option>').join('') +
          '</select></label>';
      }

      if (meta.toggles.length) {
        html += '<div class="rd-checks">' + meta.toggles.map((key) =>
          '<label class="rd-check"><input type="checkbox" data-prop="show" data-key="' + key + '"' +
          (design.show[key] !== false ? ' checked' : '') + '>' + TOGGLES[key] + '</label>').join('') + '</div>';
      }

      const size = sizeFor(selectedKey);
      html += '<div class="rd-element-size">' +
        '<div class="rd-element-size-head"><span>Element size</span>' +
        '<button class="rd-link-btn" type="button" data-prop="reset-size">Reset size</button></div>' +
        '<label class="rd-element-size-range">' +
        '<input type="range" data-prop="size" min="' + SIZE_MIN + '" max="' + SIZE_MAX +
        '" step="0.01" value="' + size + '">' +
        '<output data-size-out>' + Math.round(size * 100) + '%</output></label>' +
        '<p class="rd-hint">Scales only this element. Everything below it reflows inside the paper width.</p>' +
        '</div>';

      const spacing = spaceFor(selectedKey);
      html += '<div class="rd-element-spacing">' +
        '<div class="rd-element-spacing-head"><span>Line spacing</span>' +
        '<button class="rd-link-btn" type="button" data-prop="reset-space">Reset spacing</button></div>' +
        '<label class="rd-element-spacing-range">' +
        '<input type="range" data-prop="space" min="' + SPACE_MIN + '" max="' + SPACE_MAX +
        '" step="0.01" value="' + spacing + '">' +
        '<output data-space-out>' + Math.round(spacing * 100) + '%</output></label>' +
        '<p class="rd-hint">Changes the vertical gaps inside this element only. Text size and other elements stay as they are.</p>' +
        '</div>';

      html += '<div class="rd-position">' +
        '<div class="rd-position-head"><span>Position</span>' +
        '<button class="rd-link-btn" type="button" data-prop="reset-pos">Reset position</button></div>' +
        '<div class="rd-position-grid">' +
        '<label>Left / right <span data-pos-x>' + offset.x.toFixed(1) + ' mm</span>' +
        '<input type="range" data-prop="pos-x" min="-' + OFFSET_LIMIT + '" max="' + OFFSET_LIMIT +
        '" step="0.5" value="' + offset.x + '"></label>' +
        '<label>Up / down <span data-pos-y>' + offset.y.toFixed(1) + ' mm</span>' +
        '<input type="range" data-prop="pos-y" min="-' + OFFSET_LIMIT + '" max="' + OFFSET_LIMIT +
        '" step="0.5" value="' + offset.y + '"></label>' +
        '</div>' +
        '<p class="rd-hint">Or drag this element directly on the receipt. Keep it inside the paper edge.</p>' +
        '</div>' +
        '<div class="rd-prop-actions">' +
        '<button class="btn btn-outline btn-small" type="button" data-prop="move-up">Move up</button>' +
        '<button class="btn btn-outline btn-small" type="button" data-prop="move-down">Move down</button>' +
        '</div>';

      selectionBox.innerHTML = html;
    }

    function applySelection(doc) {
      if (!doc) return;
      doc.querySelectorAll('.rc-block').forEach((block) => {
        block.classList.toggle('is-selected', block.dataset.block === selectedKey);
      });
    }

    function selectBlock(key) {
      selectedKey = key && BLOCKS[key] ? key : null;
      applySelection(currentDoc());
      renderSelection();
    }

    function moveLayer(key, delta) {
      const index = design.order.indexOf(key);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= design.order.length) return;
      const next = design.order.slice();
      const swap = next[index];
      next[index] = next[target];
      next[target] = swap;
      design = normalize(Object.assign({}, design, { order: next }));
      renderOrder();
      renderSelection();
      schedulePreview(0);
      setStatus('Moved ' + BLOCKS[key].name + ' ' + (delta < 0 ? 'up' : 'down') + '.');
    }

    function beginInlineEdit(doc, el) {
      if (!el || el.getAttribute('contenteditable') === 'true') return;
      const key = el.dataset.labelKey;
      if (!key) return;
      if (dragState) dragState = null;
      const original = el.textContent;
      el.setAttribute('contenteditable', 'true');
      el.classList.add('rd-editing');
      try {
        const range = doc.createRange();
        range.selectNodeContents(el);
        const selection = doc.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        el.focus();
      } catch (_) {}

      const onKey = (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          el.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          el.textContent = original;
          el.blur();
        }
      };
      el.addEventListener('keydown', onKey);
      el.addEventListener('blur', () => {
        el.removeEventListener('keydown', onKey);
        el.removeAttribute('contenteditable');
        el.classList.remove('rd-editing');
        const text = el.textContent.replace(/\s+/g, ' ').trim();
        if (text && text !== original) {
          setLabel(key, text);
          schedulePreview(0);
          setStatus('Updated ' + BLOCK_LABEL[key] + '.');
        }
      }, { once: true });
    }

    function wireEditor(doc) {
      if (!doc || !doc.documentElement) return;
      const root = doc.documentElement;
      if (root.dataset.rdEditor === '1') return;
      root.dataset.rdEditor = '1';
      try {
        const style = doc.createElement('style');
        style.textContent =
          '.rc-block{position:relative;cursor:grab}' +
          '.rc-block:hover>*{outline:1px dashed rgba(185,154,101,.75);outline-offset:2px}' +
          '.rc-block.is-selected>*{outline:1.5px solid #b99a65;outline-offset:2px}' +
          '.rc-block.is-dragging>*{outline:2px solid #b99a65;outline-offset:2px}' +
          '.rc-block a{pointer-events:none}' +
          '[data-label-key]{cursor:text}' +
          'html,body{user-select:none;touch-action:none}' +
          '[contenteditable="true"]{user-select:text;outline:1.5px solid #b99a65;outline-offset:2px;background:rgba(185,154,101,.10)}';
        doc.head.appendChild(style);
      } catch (_) {}

      doc.addEventListener('dragstart', (event) => event.preventDefault(), true);

      doc.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        if (event.target.closest('[contenteditable="true"]')) return;
        const block = event.target.closest('.rc-block');
        if (!block) {
          selectBlock(null);
          return;
        }
        const key = block.dataset.block;
        if (selectedKey !== key) selectBlock(key);
        const offset = offsetFor(key);
        dragState = {
          key,
          block,
          pointerId: event.pointerId,
          kids: Array.from(block.children),
          startX: event.clientX,
          startY: event.clientY,
          baseX: offset.x,
          baseY: offset.y,
          liveX: offset.x,
          liveY: offset.y,
          moved: false
        };
        try { block.setPointerCapture(event.pointerId); } catch (_) {}
      }, true);

      doc.addEventListener('pointermove', (event) => {
        if (!dragState) return;
        const dx = event.clientX - dragState.startX;
        const dy = event.clientY - dragState.startY;
        if (!dragState.moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
        if (!dragState.moved) clearTimeout(previewTimer);
        dragState.moved = true;
        // The wrapper may already carry a saved offset. Clear it while the
        // children are dragged so the live transform is not applied twice.
        if (dragState.block.style.transform) dragState.block.style.transform = 'none';
        dragState.block.classList.add('is-dragging');
        const x = clampOffset(dragState.baseX + dx / PX_PER_MM);
        const y = clampOffset(dragState.baseY + dy / PX_PER_MM);
        dragState.liveX = x;
        dragState.liveY = y;
        // The wrapper may be zoomed by the element's own size. CSS zoom scales
        // a child transform too, so divide the live offset to keep the pointer
        // locked to the paper's millimetre grid.
        const zoom = sizeFor(dragState.key);
        const tx = (x / zoom).toFixed(3);
        const ty = (y / zoom).toFixed(3);
        dragState.kids.forEach((kid) => {
          kid.style.transform = 'translate(' + tx + 'mm,' + ty + 'mm)';
        });
        setStatus('Moving ' + BLOCKS[dragState.key].name + ' · ' + x.toFixed(1) + ' mm, ' + y.toFixed(1) + ' mm');
      }, true);

      const finishDrag = () => {
        if (!dragState) return;
        const state = dragState;
        dragState = null;
        state.block.classList.remove('is-dragging');
        try { state.block.releasePointerCapture(state.pointerId); } catch (_) {}
        if (!state.moved) return;
        design = normalize(Object.assign({}, design, {
          offsets: Object.assign({}, design.offsets, {
            [state.key]: { x: state.liveX, y: state.liveY }
          })
        }));
        renderSelection();
        schedulePreview(0);
        setStatus('Moved ' + BLOCKS[state.key].name + ' to ' +
          state.liveX.toFixed(1) + ' mm, ' + state.liveY.toFixed(1) + ' mm.');
      };
      doc.addEventListener('pointerup', finishDrag, true);
      doc.addEventListener('pointercancel', finishDrag, true);

      doc.addEventListener('click', (event) => {
        if (event.target.closest('a')) event.preventDefault();
        const block = event.target.closest('.rc-block');
        selectBlock(block ? block.dataset.block : null);
      }, true);

      doc.addEventListener('dblclick', (event) => {
        const label = event.target.closest('[data-label-key]');
        if (label) beginInlineEdit(doc, label);
      }, true);
    }

    function renderPreview() {
      if (!bill) return;
      if (dragState && dragState.moved) return;
      const docHtml = window.NariusPrint.receiptHtmlWithQr(
        bill,
        Object.assign({}, profile || {}, { receipt_design: design, receipt_width: String(width) }),
        { width }
      );
      if (!docHtml) {
        previewBox.innerHTML = '<p class="empty-state">Could not build the preview. Reload the page and try again.</p>';
        return;
      }

      const frame = document.createElement('iframe');
      frame.className = 'rd-frame';
      frame.title = 'Receipt preview at ' + width + 'mm';
      frame.setAttribute('scrolling', 'no');
      frame.style.width = width + 'mm';
      frame.style.height = Math.round(width * 5.8) + 'px';

      const fit = () => {
        try {
          const inner = frame.contentDocument;
          if (!inner || !inner.body) return;
          const height = Math.max(
            inner.body.scrollHeight,
            Math.ceil(inner.body.getBoundingClientRect().height)
          );
          if (height > 0) frame.style.height = Math.ceil(height + 1) + 'px';
        } catch (_) {}
      };

      frame.addEventListener('load', () => {
        fit();
        try {
          const inner = frame.contentDocument;
          inner.querySelectorAll('img').forEach((img) => {
            if (!img.complete) img.addEventListener('load', fit);
          });
          if (inner.fonts && inner.fonts.ready) inner.fonts.ready.then(fit).catch(() => {});
          wireEditor(inner);
          applySelection(inner);
        } catch (_) {}
      });

      const scroll = { top: previewBox.scrollTop, left: previewBox.scrollLeft };
      frame.srcdoc = docHtml;
      previewBox.innerHTML = '';
      previewBox.appendChild(frame);
      previewBox.scrollTop = scroll.top;
      previewBox.scrollLeft = scroll.left;
      if (sizeEl) sizeEl.textContent = width + 'mm';
    }

    function syncFromForm() {
      const picked = document.querySelector('input[name="rd-width"]:checked');
      width = Number(picked && picked.value) === 58 ? 58 : 80;
      design = normalize(Object.assign({}, design, {
        type_scale: $('rd-type') ? $('rd-type').value : design.type_scale,
        space_scale: $('rd-space') ? $('rd-space').value : design.space_scale,
        order: Array.from(orderList.querySelectorAll('.rd-layer')).map((layer) => layer.dataset.block)
      }));
      updateTypeOutputs();
    }

    function schedulePreview(delay) {
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => {
        if (dragState && dragState.moved) return;
        syncFromForm();
        renderPreview();
      }, typeof delay === 'number' ? delay : 120);
    }

    function fillForm(settings, nextWidth) {
      width = Number(nextWidth) === 58 ? 58 : 80;
      design = settings;
      if ($('rd-type')) $('rd-type').value = String(design.type_scale);
      if ($('rd-space')) $('rd-space').value = String(design.space_scale);
      renderOrder();
      renderLabels();
      updateTypeOutputs();
      renderSelection();
    }

    // --- wiring -------------------------------------------------------------

    $('rd-type')?.addEventListener('input', () => schedulePreview());
    $('rd-space')?.addEventListener('input', () => schedulePreview());

    document.querySelectorAll('input[name="rd-width"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const picked = document.querySelector('input[name="rd-width"]:checked');
        width = Number(picked && picked.value) === 58 ? 58 : 80;
        updateTypeOutputs();
        schedulePreview(0);
      });
    });

    $('rd-deselect')?.addEventListener('click', () => selectBlock(null));
    $('rd-save')?.addEventListener('click', async () => {
      clearTimeout(previewTimer);
      syncFromForm();
      const button = $('rd-save');
      if (button) {
        button.disabled = true;
        button.textContent = 'Saving…';
      }
      try {
        const saved = await window.db.saveBusinessProfile({
          receipt_design: design,
          receipt_width: String(width)
        });
        profile = Object.assign({}, profile || {}, saved || {}, {
          receipt_design: design,
          receipt_width: String(width)
        });
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(design)); } catch (_) {}
        setStatus('Saved. New bills will print with this design.', false);
        toast('Receipt design saved.', 'success');
      } catch (error) {
        setStatus('Could not save: ' + error.message, true);
        toast('Could not save the receipt design: ' + error.message, 'error');
      } finally {
        if (button) {
          button.disabled = false;
          button.textContent = 'Save design';
        }
      }
    });

    $('rd-reset')?.addEventListener('click', () => {
      clearTimeout(previewTimer);
      selectedKey = null;
      design = normalize(null);
      fillForm(design, width);
      renderPreview();
      setStatus('Reference design restored in the preview. Save to keep it.', false);
    });

    labelGrid?.addEventListener('input', (event) => {
      const input = event.target.closest('[data-label-key]');
      if (!input) return;
      setLabel(input.dataset.labelKey, input.value);
      schedulePreview();
    });

    orderList.addEventListener('click', (event) => {
      if (event.target.closest('[data-eye]')) return;
      const layer = event.target.closest('.rd-layer');
      if (layer) selectBlock(layer.dataset.block);
    });

    orderList.addEventListener('change', (event) => {
      const input = event.target;
      if (!input.dataset.eye) return;
      setBlockVisible(input.dataset.eye, input.checked);
      renderSelection();
      schedulePreview(0);
    });

    orderList.addEventListener('dragstart', (event) => {
      const layer = event.target.closest('.rd-layer');
      if (!layer) return;
      layerDragKey = layer.dataset.block;
      layer.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', layerDragKey); } catch (_) {}
      }
    });

    orderList.addEventListener('dragover', (event) => {
      if (!layerDragKey) return;
      event.preventDefault();
      const dragging = orderList.querySelector('.rd-layer.is-dragging');
      if (!dragging) return;
      const after = layerAfter(event.clientY);
      if (after === dragging) return;
      if (after) orderList.insertBefore(dragging, after);
      else orderList.appendChild(dragging);
    });

    orderList.addEventListener('dragend', () => {
      const dragging = orderList.querySelector('.rd-layer.is-dragging');
      if (dragging) dragging.classList.remove('is-dragging');
      layerDragKey = null;
      const next = Array.from(orderList.querySelectorAll('.rd-layer')).map((layer) => layer.dataset.block);
      design = normalize(Object.assign({}, design, { order: next }));
      renderOrder();
      schedulePreview(0);
      setStatus('Layer order updated.');
    });

    function layerAfter(y) {
      const layers = Array.from(orderList.querySelectorAll('.rd-layer:not(.is-dragging)'));
      let closest = null;
      let closestOffset = Number.NEGATIVE_INFINITY;
      layers.forEach((layer) => {
        const box = layer.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;
        if (offset < 0 && offset > closestOffset) {
          closestOffset = offset;
          closest = layer;
        }
      });
      return closest;
    }

    if (selectionBox) {
      selectionBox.addEventListener('input', (event) => {
        const input = event.target;
        if (!selectedKey) return;
        if (input.dataset.prop === 'label') {
          setLabel(input.dataset.key, input.value);
          schedulePreview();
          return;
        }
        if (input.dataset.prop === 'size') {
          const size = clampSize(input.value);
          design = normalize(Object.assign({}, design, {
            sizes: Object.assign({}, design.sizes, { [selectedKey]: size })
          }));
          const output = selectionBox.querySelector('[data-size-out]');
          if (output) output.textContent = Math.round(size * 100) + '%';
          schedulePreview();
          return;
        }
        if (input.dataset.prop === 'space') {
          const spacing = clampSpacing(input.value);
          design = normalize(Object.assign({}, design, {
            spacing: Object.assign({}, design.spacing, { [selectedKey]: spacing })
          }));
          const output = selectionBox.querySelector('[data-space-out]');
          if (output) output.textContent = Math.round(spacing * 100) + '%';
          schedulePreview();
          return;
        }
        if (input.dataset.prop === 'pos-x' || input.dataset.prop === 'pos-y') {
          const axis = input.dataset.prop === 'pos-x' ? 'x' : 'y';
          const offset = Object.assign({ x: 0, y: 0 }, offsetFor(selectedKey));
          offset[axis] = clampOffset(input.value);
          design = normalize(Object.assign({}, design, {
            offsets: Object.assign({}, design.offsets, { [selectedKey]: offset })
          }));
          const output = selectionBox.querySelector(axis === 'x' ? '[data-pos-x]' : '[data-pos-y]');
          if (output) output.textContent = offset[axis].toFixed(1) + ' mm';
          schedulePreview();
        }
      });

      selectionBox.addEventListener('change', (event) => {
        const input = event.target;
        if (!selectedKey) return;
        if (input.dataset.prop === 'align') {
          design = normalize(Object.assign({}, design, { [input.dataset.key]: input.value }));
          schedulePreview(0);
        } else if (input.dataset.prop === 'show') {
          design = normalize(Object.assign({}, design, {
            show: Object.assign({}, design.show, { [input.dataset.key]: input.checked })
          }));
          renderOrder();
          schedulePreview(0);
        }
      });

      selectionBox.addEventListener('click', (event) => {
        const button = event.target.closest('[data-prop]');
        if (!button || !selectedKey) return;
        const prop = button.dataset.prop;
        if (prop === 'reset-pos') {
          design = normalize(Object.assign({}, design, {
            offsets: Object.assign({}, design.offsets, { [selectedKey]: { x: 0, y: 0 } })
          }));
          renderSelection();
          schedulePreview(0);
          setStatus('Position reset.');
        } else if (prop === 'reset-size') {
          design = normalize(Object.assign({}, design, {
            sizes: Object.assign({}, design.sizes, { [selectedKey]: 1 })
          }));
          renderSelection();
          schedulePreview(0);
          setStatus('Element size reset.');
        } else if (prop === 'reset-space') {
          design = normalize(Object.assign({}, design, {
            spacing: Object.assign({}, design.spacing, { [selectedKey]: 1 })
          }));
          renderSelection();
          schedulePreview(0);
          setStatus('Line spacing reset.');
        } else if (prop === 'move-up' || prop === 'move-down') {
          moveLayer(selectedKey, prop === 'move-up' ? -1 : 1);
        }
      });
    }

    // --- load ---------------------------------------------------------------

    try {
      profile = await window.db.getBusinessProfile();
    } catch (error) {
      toast('Could not load your business profile: ' + error.message, 'error');
    }

    let stored = profile && profile.receipt_design;
    if (!stored) {
      try { stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch (_) {}
    }
    design = normalize(stored);
    width = Number((profile && profile.receipt_width) || 80) === 58 ? 58 : 80;

    let latest = null;
    try {
      const recent = await window.db.getBills(1);
      if (recent && recent.length) latest = recent[0];
    } catch (error) {
      console.warn('Receipt preview could not load bills', error);
    }
    if (latest) {
      try {
        bill = await window.db.getBillFull(latest.id);
      } catch (_) {
        bill = latest;
      }
    }
    if (!bill) {
      bill = demoBill();
      showingDemo = true;
    } else {
      // Real bills often have no customer because the counter skips the
      // optional name. The designer still has to show what those fields look
      // like, so fill only the missing values in this preview copy. The saved
      // bill and everything it prints stay untouched.
      const name = String(bill.customer_name || '').trim();
      const phone = String(bill.customer_phone || '').trim();
      const nameMissing = !name || name.toLowerCase() === 'walk-in';
      const phoneMissing = !phone;
      if (nameMissing || phoneMissing) {
        bill = Object.assign({}, bill, {
          customer_name: nameMissing ? PREVIEW_NAME : name,
          customer_phone: phoneMissing ? PREVIEW_PHONE : phone
        });
        showingSampleCustomer = true;
      }
    }

    fillForm(design, width);

    if (noteEl) {
      noteEl.textContent = showingDemo
        ? 'No saved bills yet — showing a sample bill so you can design the layout.'
        : 'Latest saved bill · Bill No. ' + (bill.bill_no != null ? bill.bill_no : '') +
          (bill.token_no != null ? ' · Token ' + N.formatToken(bill.token_no) : '') +
          (showingSampleCustomer ? ' · sample name and phone' : '');
    }

    renderPreview();
  }

  // Shown only until the first bill exists. It runs through the exact same
  // print renderer as a real bill, so spacing, wording and position are honest.
  function demoBill() {
    return {
      bill_no: 42,
      token_no: 7,
      public_token: 'designer-preview',
      created_at: new Date().toISOString(),
      order_type: 'dine_in',
      customer_name: 'Preview Guest',
      customer_phone: '+91 90000 00000',
      items: [
        { product_name: 'Cappuccino', quantity: 2, total: 240, tax_rate: 5, tax_amount: 12 },
        { product_name: 'Butter Croissant', quantity: 1, total: 90, tax_rate: 5, tax_amount: 4.5 },
        {
          product_name: 'Club Sandwich', quantity: 1, total: 260, tax_rate: 5, tax_amount: 13,
          addons: [{ option: 'Extra cheese', quantity: 1, price: 40 }]
        }
      ],
      subtotal: 590,
      tax_amount: 29.5,
      discount_amount: 0,
      total_amount: 619.5,
      payment_method: 'cash',
      payment_status: 'paid',
      payments: [{ method: 'cash', amount: 619.5 }],
      business_snapshot: {}
    };
  }

  // ------------------------------------------------------------------ router

  const routes = {
    sales: salesPage,
    customers: customersPage,
    products: productsPage,
    inventory: inventoryPage,
    expenses: expensesPage,
    analytics: analyticsPage,
    backup: backupPage,
    settings: settingsPage,
    'business-profile': businessProfilePage,
    'customer-details': customerDetailsPage,
    invoice: invoicePage
  };

  document.addEventListener('DOMContentLoaded', async () => {
    const page = document.body.dataset.page;
    const user = window.initProtectedPage ? await window.initProtectedPage() : null;
    if (!user) return;

    window.db.updateOfflineStatus();
    window.db.pendingBillCount().then((count) => {
      const el = $('pending-count');
      if (el) el.textContent = String(count);
    }).catch(() => {});

    const handler = routes[page];
    if (!handler) return;

    try {
      await handler(user);
    } catch (error) {
      console.error('Page error (' + page + ')', error);
      toast('Something went wrong: ' + error.message, 'error');
    }
  });
})();
