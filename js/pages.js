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
    return '<table class="data-table"><thead><tr>' +
      headers.map((h) => '<th>' + esc(h) + '</th>').join('') +
      '</tr></thead><tbody>' + rows.join('') + '</tbody></table>';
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

    const withBill = async (id, callback) => {
      try {
        const bill = await window.db.getBillFull(id);
        if (!bill) throw new Error('Bill not found.');
        await callback(bill);
      } catch (error) {
        toast('Could not load bill: ' + error.message, 'error');
      }
    };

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
                return '<div class="audit-row">' +
                  '<div class="audit-head"><strong class="badge ' + (audit.action === 'void' ? 'badge-danger' : 'badge-warning') + '">' +
                  esc(action) + '</strong><span class="text-muted">' + dateTime(audit.created_at) + '</span></div>' +
                  '<p>' + (audit.reason ? 'Reason: ' + esc(audit.reason) : 'No reason recorded') + '</p>' +
                  '<p class="text-muted">Total ' + money(before) + ' → ' + money(after) + '</p>' +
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
      let full;
      try {
        full = await window.db.getBillFull(bill.id);
      } catch (error) {
        return toast('Could not load bill: ' + error.message, 'error');
      }
      const items = (full.items || []).map((item, index) => ({
        index,
        product_id: item.product_id || null,
        product_name: item.product_name || item.name || 'Item',
        variant_name: item.variant_name || null,
        hsn_code: item.hsn_code || null,
        unit: item.unit || 'pcs',
        quantity: Number(item.quantity) || 1,
        unit_price: Number(item.unit_price) || 0,
        tax_rate: Number(item.tax_rate) || 0,
        addons_total: Number(item.addons_total) || 0,
        addons: item.addons || []
      }));

      const itemRows = items.map((item) =>
        '<tr data-item="' + item.index + '">' +
        '<td><strong>' + esc(item.product_name) + '</strong>' +
        (item.variant_name ? '<br><span class="text-muted">' + esc(item.variant_name) + '</span>' : '') +
        '</td>' +
        '<td><input type="number" class="table-input" data-qty min="1" step="1" value="' + item.quantity + '"></td>' +
        '<td><input type="number" class="table-input" data-price min="0" step="0.01" value="' + item.unit_price + '"></td>' +
        '<td class="text-right" data-line-total>' + money((item.unit_price + item.addons_total) * item.quantity) + '</td>' +
        '</tr>').join('');

      openModal(
        '<div class="modal-head"><div><h2>Edit bill</h2><p>Bill No. ' +
        esc(full.bill_no) + ' · changes are audited and update stock.</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        '<div class="edit-bill-grid">' +
        '<div class="field"><label for="edit-phone">Customer phone</label>' +
        '<input type="tel" id="edit-phone" value="' + esc(full.customer_phone || '') + '" placeholder="10-digit phone"></div>' +
        '<div class="field"><label for="edit-name">Customer name</label>' +
        '<input type="text" id="edit-name" value="' + esc(full.customer_name || '') + '"></div>' +
        '<div class="field"><label for="edit-order-type">Order type</label>' +
        '<select id="edit-order-type">' +
        '<option value="dine_in"' + (full.order_type === 'dine_in' ? ' selected' : '') + '>Dine-in</option>' +
        '<option value="takeaway"' + (full.order_type === 'takeaway' ? ' selected' : '') + '>Takeaway</option>' +
        '</select></div>' +
        '<div class="field"><label for="edit-table">Table no.</label>' +
        '<input type="text" id="edit-table" maxlength="12" value="' + esc(full.table_no || '') + '"></div>' +
        '<div class="field"><label for="edit-method">Payment method</label>' +
        '<select id="edit-method">' +
        ['cash', 'upi', 'card', 'credit', 'other'].map((m) =>
          '<option value="' + m + '"' + (full.payment_method === m ? ' selected' : '') + '>' +
          esc(paymentLabel(m)) + '</option>').join('') +
        '</select></div>' +
        '<div class="field"><label for="edit-discount">Discount (₹)</label>' +
        '<input type="number" id="edit-discount" min="0" step="0.01" value="' + (Number(full.discount_amount) || 0) + '"></div>' +
        '</div>' +
        '<div class="table-wrapper"><table class="data-table edit-items-table"><thead><tr>' +
        '<th>Item</th><th>Qty</th><th>Unit price</th><th class="text-right">Line</th>' +
        '</tr></thead><tbody>' + itemRows + '</tbody></table></div>' +
        '<div class="edit-totals" id="edit-totals"></div>' +
        '<div class="field mt-2"><label for="edit-reason">Reason for edit <span class="required">Required</span></label>' +
        '<input type="text" id="edit-reason" maxlength="160" placeholder="e.g. wrong quantity entered"></div>' +
        '<p class="form-error" id="edit-error" hidden></p>' +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" data-modal-close>Cancel</button>' +
        '<button type="button" class="btn btn-primary" id="edit-save">Save changes</button></div>',
        {
          after: () => {
            const recalc = () => {
              let subtotal = 0;
              let tax = 0;
              items.forEach((item) => {
                const row = document.querySelector('[data-item="' + item.index + '"]');
                if (!row) return;
                item.quantity = Math.max(1, Number(row.querySelector('[data-qty]').value) || 1);
                item.unit_price = Math.max(0, Number(row.querySelector('[data-price]').value) || 0);
                const line = (item.unit_price + item.addons_total) * item.quantity;
                subtotal += line;
                tax += line * (item.tax_rate / 100);
                row.querySelector('[data-line-total]').textContent = money(line);
              });
              const discount = Math.min(Math.max(Number($('edit-discount')?.value) || 0, 0), subtotal + tax);
              const total = Math.max(0, subtotal + tax - discount);
              const box = $('edit-totals');
              if (box) {
                box.innerHTML =
                  '<div><span>Subtotal</span><span>' + money(subtotal) + '</span></div>' +
                  '<div><span>Tax</span><span>' + money(tax) + '</span></div>' +
                  '<div><span>Discount</span><span>-' + money(discount) + '</span></div>' +
                  '<div class="edit-total"><span>Total</span><span>' + money(total) + '</span></div>';
              }
              return { subtotal: round2(subtotal), tax: round2(tax), discount: round2(discount), total: round2(total) };
            };

            document.querySelectorAll('#modal-root [data-qty], #modal-root [data-price], #edit-discount')
              .forEach((input) => input.addEventListener('input', recalc));
            recalc();

            $('edit-save')?.addEventListener('click', async () => {
              const reason = ($('edit-reason')?.value || '').trim();
              if (!reason) return formError('edit-error', 'Enter a reason for this change.');
              const totals = recalc();
              const method = $('edit-method')?.value || 'cash';
              const phone = String($('edit-phone')?.value || '').replace(/\D/g, '').slice(-10);
              if (phone && phone.length !== 10) return formError('edit-error', 'Enter a valid 10-digit phone number.');
              const button = $('edit-save');
              button.disabled = true;
              button.textContent = 'Saving…';
              try {
                await window.db.editBill(full.id, {
                  customer_name: ($('edit-name')?.value || '').trim() || null,
                  customer_phone: phone || null,
                  order_type: $('edit-order-type')?.value === 'takeaway' ? 'takeaway' : 'dine_in',
                  table_no: $('edit-table')?.value.trim() || null,
                  edit_reason: reason,
                  subtotal: totals.subtotal,
                  tax_amount: totals.tax,
                  discount_amount: totals.discount,
                  discount_type: 'fixed',
                  total_amount: totals.total,
                  payment_method: method,
                  payment_status: method === 'credit' ? 'credit' : 'paid',
                  payment_details: {},
                  items: items.map((item) => {
                    const line = (item.unit_price + item.addons_total) * item.quantity;
                    return {
                      product_id: item.product_id,
                      product_name: item.product_name,
                      variant_name: item.variant_name,
                      hsn_code: item.hsn_code,
                      quantity: item.quantity,
                      unit: item.unit,
                      unit_price: item.unit_price,
                      discount_amount: 0,
                      discount_type: 'fixed',
                      tax_rate: item.tax_rate,
                      tax_amount: round2(line * (item.tax_rate / 100)),
                      addons_total: item.addons_total,
                      total: round2(line),
                      addons: (item.addons || []).map((addon) => ({
                        name: addon.name,
                        option: addon.option || null,
                        price: Number(addon.price) || 0,
                        quantity: Number(addon.quantity) || 1
                      }))
                    };
                  }),
                  payments: totals.total > 0 ? [{ method, amount: totals.total }] : []
                });
                closeModal();
                toast('Bill No. ' + full.bill_no + ' updated.', 'success');
                await load();
              } catch (error) {
                formError('edit-error', error.message || 'Could not update the bill.');
                button.disabled = false;
                button.textContent = 'Save changes';
              }
            });
          }
        }
      );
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
        ['Bill', 'Token', 'Date', 'Customer', 'Order', 'Amount', 'Payment', 'Status', ''],
        rows.map((bill) => {
          const number = bill.bill_no != null ? bill.bill_no : bill.bill_number;
          const token = tokenText(bill.token_no);
          const actions = '<div class="row-actions">' +
            (bill.public_token
              ? '<a class="btn btn-outline btn-small" href="bill.html?token=' + encodeURIComponent(bill.public_token) + '" target="_blank" rel="noopener">View</a>'
              : '') +
            '<button class="btn btn-outline btn-small" data-print="' + esc(bill.id) + '">PDF</button>' +
            (bill.voided_at ? '' : '<button class="btn btn-outline btn-small" data-edit="' + esc(bill.id) + '">Edit</button>') +
            '<button class="btn btn-ghost btn-small" data-history="' + esc(bill.id) + '">History</button>' +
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
            '<td>' + actions + '</td>' +
            '</tr>';
        })
      );

      container.querySelectorAll('[data-print]').forEach((button) => {
        button.addEventListener('click', () => withBill(button.dataset.print, async (bill) => {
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
        const result = await window.db.getBillsPage({
          page,
          pageSize,
          search: search ? search.value : '',
          status: statusSelect ? statusSelect.value : 'active'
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

    if (search) {
      search.addEventListener('input', () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          page = 1;
          load();
        }, 260);
      });
    }
    if (statusSelect) {
      statusSelect.addEventListener('change', () => {
        page = 1;
        load();
      });
    }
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
  }

  // -------------------------------------------------------------- customers

  async function customersPage() {
    const container = $('customers-table-container');
    const form = $('customer-form');

    const load = async () => {
      const customers = await window.db.getCustomers();
      if (!container) return;
      if (!customers.length) {
        container.innerHTML = empty('No customers yet. Add your first one above.');
        return;
      }
      container.innerHTML = table(
        ['Name', 'Phone', 'Purchases', 'Outstanding', ''],
        customers.map((c) =>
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

      container.querySelectorAll('[data-delete]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!window.confirm('Delete this customer? Their bills are kept but unlinked.')) return;
          try {
            await window.db.updateCustomer(button.dataset.delete, { name: '[deleted]', phone: null });
            toast('Customer removed.', 'success');
            load();
          } catch (error) {
            toast('Could not delete customer: ' + error.message, 'error');
          }
        });
      });
    };

    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const name = ($('c-name')?.value || '').trim();
      if (!name) return toast('Customer name is required.', 'error');
      try {
        await window.db.createCustomer({
          name,
          phone: ($('c-phone')?.value || '').trim(),
          address: ($('c-address')?.value || '').trim(),
          gst_number: ($('c-gst')?.value || '').trim()
        });
        form.reset();
        toast('Customer saved.', 'success');
        load();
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
        return (match && match.name) || p.category || 'Uncategorised';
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
          if (!product.category_id && product.category) {
            const match = categories.find((c) => c.name.toLowerCase() === String(product.category).toLowerCase());
            if (match) $('p-category').value = match.id;
          }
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

      container.querySelectorAll('[data-remove]').forEach((button) => {
        button.addEventListener('click', async () => {
          if (!window.confirm('Deactivate this product? Existing bills keep it.')) return;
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
      const name = window.prompt('New category name');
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
          category: category ? category.name : '',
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
                '<button class="btn btn-ghost btn-small" data-untrack="' + esc(p.id) + '">Stop</button>'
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
          if (!window.confirm('Stop tracking stock for this product?')) return;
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
          if (!window.confirm('Delete this expense?')) return;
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
      '<div class="bar-row">' +
      '<div class="bar-row-head"><span>' + esc(entry.label) +
      (entry.note ? ' <span class="text-muted">' + esc(entry.note) + '</span>' : '') + '</span>' +
      '<strong>' + esc(entry.display != null ? entry.display : money(entry.value)) + '</strong></div>' +
      '<div class="bar-track"><div class="bar-fill" style="width:' + pct(entry.value, max) + '%"></div></div>' +
      '</div>').join('') + '</div>';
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
      loading: false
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

    function statCard(label, value, hint) {
      return '<div class="stat-card"><span class="stat-label">' + esc(label) + '</span>' +
        '<strong class="stat-value">' + esc(value) + '</strong>' +
        (hint ? '<span class="stat-hint">' + esc(hint) + '</span>' : '') + '</div>';
    }

    function renderStats(d) {
      const wrap = $('analytics-stats');
      if (!wrap) return;
      wrap.innerHTML =
        statCard('Net sales', money(d.sales), d.billCount + ' bill(s) · cancelled bills excluded') +
        statCard('Average bill', money(d.average), d.itemCount + ' item(s) sold') +
        statCard('Discounts', money(d.discount), 'Given on completed bills') +
        statCard('Tax collected', money(d.tax), 'GST / tax on completed bills') +
        statCard('Refunds', money(d.refund), d.voidCount + ' cancelled bill(s)') +
        statCard('Unbilled orders', money(d.unbilledValue), d.unbilledCount + ' held/saved · not revenue');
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
      wrap.innerHTML = '<div class="trend-chart">' + keys.map((key, i) => {
        const value = values[i];
        const label = monthly
          ? new Date(key + '-01T00:00:00').toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
          : shortDate(key + 'T00:00:00');
        return '<div class="trend-col" title="' + esc(label + ': ' + money(value)) + '">' +
          '<span class="trend-value">' + (value ? Math.round(value) : '') + '</span>' +
          '<div class="trend-bar" style="height:' + (value ? Math.max(3, Math.round(pct(value, max) * 1.3)) : 0) + 'px"></div>' +
          '<span class="trend-label">' + esc(label) + '</span></div>';
      }).join('') + '</div>' +
        '<div class="trend-legend"><span>Highest day/month: ' + money(max) + '</span>' +
        '<span>Total: ' + money(d.sales) + '</span></div>';
    }

    function renderPayments(d) {
      const wrap = $('payment-container');
      if (!wrap) return;
      const note = $('split-note');
      if (note) note.textContent = 'Split payments are allocated per method';
      wrap.innerHTML = barList(d.payments.length
        ? d.payments.map((row) => ({ label: paymentLabel(row.method), value: row.amount, note: row.count + ' payment(s)' }))
        : [], { emptyMessage: 'No payments in this period.' });
    }

    function renderOrderTypes(d) {
      const wrap = $('order-type-container');
      if (!wrap) return;
      const total = d.orderTypes.reduce((sum, row) => sum + row.count, 0);
      if (!total) {
        wrap.innerHTML = empty('No completed bills in this period.');
        return;
      }
      wrap.innerHTML = '<div class="split-summary">' + d.orderTypes.map((row) =>
        '<div class="split-row"><span>' + esc(row.label) + ' <span class="text-muted">' + row.count + ' bill(s)</span></span>' +
        '<strong>' + money(row.amount) + '</strong></div>').join('') +
        '<div class="split-total"><span>Total</span><span>' + money(d.sales) + '</span></div></div>';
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
        category.innerHTML = barList(d.categories.map((row) => ({
          label: row.name, value: row.revenue, note: row.qty + ' sold'
        })), { emptyMessage: 'No category sales in this period.' });
      }
    }

    function renderOrders(d) {
      const wrap = $('orders-summary-container');
      if (!wrap) return;
      wrap.innerHTML = '<div class="split-summary">' +
        '<div class="split-row"><span>Orders created</span><strong>' + d.orders.total + '</strong></div>' +
        '<div class="split-row"><span>Finalized with a bill</span><strong>' + d.orders.billed + '</strong></div>' +
        '<div class="split-row"><span>Held / saved (not revenue)</span><strong>' + d.orders.open + '</strong></div>' +
        '<div class="split-row"><span>Value of unbilled orders</span><strong>' + money(d.orders.openValue) + '</strong></div>' +
        '<div class="split-row"><span>Kitchen tickets (KOT)</span><strong>' + d.kots.total + '</strong></div>' +
        '<div class="split-row"><span>Items sent to kitchen</span><strong>' + d.kots.items + '</strong></div>' +
        '<div class="split-row"><span>New / preparing / ready</span><strong>' +
        d.kots.new + ' / ' + d.kots.preparing + ' / ' + d.kots.ready + '</strong></div>' +
        '</div>';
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

    async function load() {
      if (state.loading) return;
      const range = presetRange(state.preset);
      state.range = range;
      state.loading = true;
      formError('analytics-error', '');
      const label = $('analytics-range-label');
      if (label) label.textContent = rangeLabel(range);
      ['analytics-stats', 'sales-trend-container', 'payment-container', 'order-type-container',
        'top-products-container', 'category-container', 'orders-summary-container', 'voids-container']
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
        renderTrend(state.data);
        renderPayments(state.data);
        renderOrderTypes(state.data);
        renderProducts(state.data);
        renderOrders(state.data);
        renderVoids(state.data);
      } catch (error) {
        formError('analytics-error', 'Could not load analytics: ' + (error.message || 'unknown error'));
      } finally {
        state.loading = false;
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

    populateMonths();
    if ($('analytics-start')) $('analytics-start').value = isoDate(startOfMonth(today));
    if ($('analytics-end')) $('analytics-end').value = isoDate(today);
    setPresetChips();
    await load();
  }

  // ----------------------------------------------------------------- backup

  async function collectBackup() {
    const [bills, customers, products, expenses, payments, profile, categories, variants, addons, orders, kots, audits] = await Promise.all([
      window.db.getBills(),
      window.db.getCustomers(),
      window.db.getProducts(true),
      window.db.getExpenses(),
      fetchAll('payments'),
      window.db.getBusinessProfile().catch(() => null),
      window.db.getCategories().catch(() => []),
      fetchAll('product_variants').catch(() => []),
      window.db.getAddons().catch(() => []),
      fetchAll('orders').catch(() => []),
      fetchAll('kots').catch(() => []),
      fetchAll('bill_audits').catch(() => [])
    ]);
    const items = await fetchAll('bill_items');
    return {
      exported_at: new Date().toISOString(),
      profile, bills, items, payments, customers, products, categories, variants, addons, expenses,
      orders, kots, audits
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

    const gather = async () => {
      const data = await collectBackup();
      return { ...data, bills: data.bills, items: data.items };
    };

    try {
      const data = await gather();
      if (counts) {
        counts.innerHTML =
          '<p><strong>Bills:</strong> ' + data.bills.length + '</p>' +
          '<p><strong>Bill items:</strong> ' + data.items.length + '</p>' +
          '<p><strong>Customers:</strong> ' + data.customers.length + '</p>' +
          '<p><strong>Products:</strong> ' + data.products.length + '</p>' +
          '<p><strong>Categories:</strong> ' + data.categories.length + '</p>' +
          '<p><strong>Payments:</strong> ' + data.payments.length + '</p>' +
          '<p><strong>Expenses:</strong> ' + data.expenses.length + '</p>';
      }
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

  async function settingsPage() {
    $('settings-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await window.db.saveBusinessProfile({
          currency: ($('currency-input')?.value || 'INR').trim(),
          tax_name: ($('tax-name-input')?.value || 'GST').trim(),
          default_tax_rate: Number($('tax-rate-input')?.value) || 0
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
          show_qr: $('show-qr-input').checked,
          receipt_width: $('receipt-width-input').value || '80',
          cafe_menu_url: menuUrl || '',
          receipt_printer_label: ($('receipt-printer-input')?.value || '').trim(),
          kot_printer_label: ($('kot-printer-input')?.value || '').trim()
        });
        toast('Billing preferences saved.', 'success');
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
    if ($('receipt-width-input')) $('receipt-width-input').value = String(profile.receipt_width || '80');
    if ($('allow-walkin-input')) $('allow-walkin-input').checked = profile.allow_walkin !== false;
    if ($('show-qr-input')) $('show-qr-input').checked = profile.show_qr !== false;
    fill('cafe-menu-url-input', profile.cafe_menu_url || '');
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
      if (!window.confirm('Remove the business logo?')) return;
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

    const customers = await window.db.getCustomers();
    const customer = customers.find((c) => String(c.id) === String(customerId));

    if (!customer) {
      if (heading) heading.textContent = 'Customer not found';
      if (container) container.innerHTML = empty('This customer no longer exists.');
      return;
    }

    if (heading) heading.textContent = customer.name;
    if ($('customer-phone-display')) $('customer-phone-display').textContent = customer.phone || 'No phone';
    if ($('total-purchases')) $('total-purchases').textContent = money(customer.total_purchases);
    if ($('outstanding-balance')) $('outstanding-balance').textContent = money(customer.outstanding_balance);

    const bills = (await window.db.getBills()).filter((b) => String(b.customer_id) === String(customerId));

    if (!container) return;
    container.innerHTML = bills.length
      ? table(['Bill No.', 'Date', 'Amount', 'Status', ''], bills.map((b) =>
          '<tr><td>' + esc(b.bill_no != null ? b.bill_no : b.bill_number) + '</td><td>' +
          new Date(b.created_at || b.bill_date).toLocaleDateString('en-IN') +
          '</td><td>' + money(b.total_amount) + '</td><td>' + badge(b.payment_status) + '</td>' +
          '<td class="text-right">' + (b.public_token
            ? '<a class="btn btn-outline btn-small" href="bill.html?token=' + encodeURIComponent(b.public_token) + '" target="_blank" rel="noopener">View</a>'
            : '') + '</td></tr>'))
      : empty('No bills for this customer yet.');
  }

  // --------------------------------------------------------------- invoice

  function invoicePage() {
    const preview = $('invoice-preview');
    const color = $('primary-color');

    const apply = () => {
      const value = color?.value || '#F5D76E';
      if (preview) {
        preview.style.borderColor = value;
        const title = preview.querySelector('[data-preview-title]');
        if (title) title.style.color = value;
        preview.dataset.width = $('receipt-width')?.value || '80mm';
      }
      try { localStorage.setItem('narius_invoice_color', value); } catch (_) {}
    };

    try {
      const saved = localStorage.getItem('narius_invoice_color');
      if (saved && color) color.value = saved;
    } catch (_) {}

    apply();
    color?.addEventListener('input', apply);
    $('receipt-width')?.addEventListener('change', apply);

    $('invoice-form')?.addEventListener('submit', (event) => {
      event.preventDefault();
      toast('Invoice preferences saved on this device.', 'success');
    });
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
