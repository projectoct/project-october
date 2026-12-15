// ============================================================================
// NARIUS By Abhinash - Point of sale
// Product grid + product-specific add-ons + orders + KOT + one atomic bill.
// Tokens are allocated by the database once per order and reused everywhere.
// ============================================================================

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const client = () => window.supabaseClient;

  const state = {
    catalog: { products: [], categories: [], addons: [] },
    profile: null,
    cart: [],
    customer: { id: null, name: '', phone: '' },
    payment: 'cash',
    split: { cash: 0, upi: 0, card: 0, credit: 0 },
    discountType: 'fixed',
    discountValue: 0,
    notes: '',
    filter: 'all',
    search: '',
    clientToken: '',
    orderClientToken: '',
    orderType: 'dine_in',
    tableNo: '',
    kitchenNotes: '',
    activeOrder: null,
    orderStatus: 'open',
    heldCount: 0,
    lastKot: null,
    busy: false,
    kotBusy: false,
    locked: false,
    lastBill: null,
    pendingClientToken: null,
    willPrintQueued: false,
    nextBill: null,
    lineSeq: 0,
    tokenNo: null,
    businessDate: null,
    productTimer: null,
    customerTimer: null,
    phoneTimer: null,
    lookupCustomer: null
  };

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

  function isTransientError(error) {
    if (window.db && window.db.isOnline && !window.db.isOnline()) return true;
    if (window.NariusSyncQueue) return window.NariusSyncQueue.classifyError(error) === 'transient';
    return /failed to fetch|network|offline|timeout|timed out|connection/i
      .test(String((error && error.message) || error || ''));
  }

  function formatToken(value) {
    if (value == null || value === '') return '—';
    const n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    return String(n).padStart(3, '0');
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

  function error(message) {
    const el = $('pos-error');
    if (!el) return;
    el.textContent = message || '';
    el.hidden = !message;
  }

  function newToken() {
    return window.db.uuid();
  }

  function digits(value) {
    return String(value || '').replace(/\D/g, '');
  }

  function normalisePhone(value) {
    let d = digits(value);
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    return d;
  }

  // ------------------------------------------------------------------ totals

  function lineTotal(line) {
    return (Number(line.unit_price) + Number(line.addons_total || 0)) * Number(line.qty);
  }

  function effectiveTaxRate(line) {
    const own = Number(line.tax_rate) || 0;
    if (own > 0) return own;
    const profile = state.profile || {};
    return profile.apply_default_tax ? (Number(profile.default_tax_rate) || 0) : 0;
  }

  function lineTaxBreakdown(line) {
    const amount = lineTotal(line);
    const rate = effectiveTaxRate(line) / 100;
    const inclusive = (state.profile && state.profile.tax_mode) === 'inclusive';
    if (inclusive && rate > 0) {
      const net = amount / (1 + rate);
      return { net, tax: amount - net, gross: amount };
    }
    return { net: amount, tax: amount * rate, gross: amount + amount * rate };
  }

  function grossTotals() {
    let net = 0;
    let tax = 0;
    let gross = 0;
    state.cart.forEach((line) => {
      const row = lineTaxBreakdown(line);
      net += row.net;
      tax += row.tax;
      gross += row.gross;
    });
    return { net, tax, gross };
  }

  function computeTotals() {
    const base = grossTotals();
    let discount = 0;
    if (state.discountType === 'percent') {
      const pct = Math.min(Math.max(Number(state.discountValue) || 0, 0), 100);
      discount = base.gross * (pct / 100);
    } else {
      discount = Math.min(Math.max(Number(state.discountValue) || 0, 0), base.gross);
    }
    discount = Math.round(discount * 100) / 100;
    // A discount reduces the taxable value proportionally, so the tax shown on
    // the bill always matches the amount actually charged.
    const ratio = base.gross > 0 ? Math.max(0, (base.gross - discount) / base.gross) : 0;
    return {
      subtotal: Math.round(base.net * ratio * 100) / 100,
      tax: Math.round(base.tax * ratio * 100) / 100,
      gross: Math.round(base.gross * 100) / 100,
      discount,
      ratio,
      total: Math.max(0, Math.round((base.gross - discount) * 100) / 100)
    };
  }

  function addonKey(addon) {
    return [addon.addon_id || addon.name || '', addon.option_id || addon.option || ''].join('|');
  }

  function lineSignature(productId, variantName, addons, note) {
    const keys = (addons || []).map(addonKey).sort().join(',');
    return [productId || '', variantName || '', keys, note || ''].join('|');
  }

  function lineKeyFromItem(item) {
    return lineSignature(
      item.product_id || '',
      item.variant_name || '',
      (item.addons || []).map((a) => ({
        addon_id: a.addon_id || a.name || '',
        option_id: a.option_id || a.option || ''
      })),
      item.note || ''
    );
  }

  // ------------------------------------------------------------------ render

  function categoryOrder() {
    return state.catalog.categories.slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  }

  function renderCategoryFilters() {
    const wrap = $('category-filters');
    if (!wrap) return;
    const keepScroll = wrap.dataset.ready ? wrap.scrollTop : 0;
    const counts = {};
    state.catalog.products.forEach((p) => {
      counts[p.category_name] = (counts[p.category_name] || 0) + 1;
    });
    const names = categoryOrder().map((c) => c.name).filter((name) => counts[name]);
    const buttons = [
      '<button type="button" class="category-btn' + (state.filter === 'all' ? ' active' : '') +
      '" data-filter="all" role="tab" aria-selected="' + (state.filter === 'all') + '">' +
      '<span class="category-name">All</span><span class="category-count">' + state.catalog.products.length + '</span></button>'
    ];
    names.forEach((name) => {
      const active = state.filter === name;
      buttons.push('<button type="button" class="category-btn' + (active ? ' active' : '') +
        '" data-filter="' + esc(name) + '" role="tab" aria-selected="' + active + '">' +
        '<span class="category-name">' + esc(name) + '</span>' +
        '<span class="category-count">' + counts[name] + '</span></button>');
    });
    wrap.innerHTML = buttons.join('');
    wrap.scrollTop = keepScroll;
    wrap.dataset.ready = '1';
    const total = $('category-count');
    if (total) total.textContent = String(names.length);
  }

  function productPriceLabel(product) {
    if (product.has_variants && product.variants && product.variants.length) {
      const prices = product.variants.map((v) => Number(v.price) || 0);
      const min = Math.min.apply(null, prices);
      return 'from ' + money(min);
    }
    return money(product.selling_price);
  }

  function productQuantity(productId) {
    return state.cart
      .filter((line) => String(line.product_id) === String(productId))
      .reduce((sum, line) => sum + Number(line.qty || 0), 0);
  }

  function cardHtml(product) {
    const qty = productQuantity(product.id);
    const selected = qty > 0 ? ' selected' : '';
    return '<div class="product-card' + selected + '" data-product="' + esc(product.id) + '" role="button" tabindex="0" aria-label="Add ' + esc(product.name) + '">' +
      '<span class="product-body">' +
      '<span class="product-name">' + esc(product.name) + '</span>' +
      '<span class="product-price">' + productPriceLabel(product) + '</span>' +
      '</span>' +
      (qty > 0 ? '<span class="product-qty" aria-label="' + qty + ' in order">' + qty + '</span>' : '') +
      '</div>';
  }

  function renderPinned() {
    const strip = $('pinned-strip');
    const grid = $('pinned-grid');
    if (!strip || !grid) return;
    const pinned = state.catalog.products.filter((p) => p.is_pinned);
    strip.hidden = !pinned.length;
    if (!pinned.length) {
      grid.innerHTML = '';
      return;
    }
    grid.innerHTML = pinned.map((product) => {
      const qty = productQuantity(product.id);
      return '<button type="button" class="pinned-item" data-pinned-product="' + esc(product.id) + '" aria-label="Add pinned ' + esc(product.name) + '">' +
        '<span>' + esc(product.name) + '</span>' +
        '<strong>' + productPriceLabel(product) + '</strong>' +
        (qty > 0 ? '<span class="pinned-qty">' + qty + '</span>' : '') +
        '</button>';
    }).join('');
  }

  function renderProducts() {
    const grid = $('product-grid');
    if (!grid) return;
    renderPinned();
    const term = state.search.trim().toLowerCase();
    let list = state.catalog.products;
    if (state.filter !== 'all') list = list.filter((p) => p.category_name === state.filter);
    if (term) {
      list = list.filter((p) =>
        String(p.name || '').toLowerCase().includes(term) ||
        String(p.category_name || '').toLowerCase().includes(term));
    }
    $('product-count').textContent = list.length + (list.length === 1 ? ' item' : ' items');

    if (!state.catalog.products.length) {
      grid.innerHTML = '<div class="empty-state">No active products yet. <a href="products.html">Add products</a> to start billing.</div>';
      return;
    }
    if (!list.length) {
      grid.innerHTML = '<p class="empty-state">No products match this search.</p>';
      return;
    }

    if (term || state.filter !== 'all') {
      grid.innerHTML = '<div class="product-grid-inner">' + list.map(cardHtml).join('') + '</div>';
      return;
    }

    const sections = [];
    categoryOrder().forEach((category) => {
      const products = list.filter((p) => p.category_name === category.name);
      if (!products.length) return;
      sections.push('<section class="product-section"><h3>' + esc(category.name) +
        '<span>' + products.length + '</span></h3><div class="product-grid-inner">' +
        products.map(cardHtml).join('') + '</div></section>');
    });
    const other = list.filter((p) => !categoryOrder().some((c) => c.name === p.category_name));
    if (other.length) {
      sections.push('<section class="product-section"><h3>Other<span>' + other.length +
        '</span></h3><div class="product-grid-inner">' + other.map(cardHtml).join('') + '</div></section>');
    }
    grid.innerHTML = sections.join('');
  }

  function cartLineHtml(line) {
    const addonText = (line.addons || []).length
      ? '<p class="cart-line-addons">' + line.addons.map((a) =>
          esc(a.option || a.name) + ' +' + money(a.price)).join(' · ') + '</p>'
      : '';
    const variant = line.variant_name
      ? '<span class="cart-line-variant">' + esc(line.variant_name) + '</span>'
      : '';
    const note = line.note
      ? '<p class="cart-line-note">Note: ' + esc(line.note) + '</p>'
      : '';
    return '<div class="cart-line" data-line="' + esc(line.line_id) + '">' +
      '<div class="cart-line-head">' +
      '<div class="cart-line-title"><p class="cart-line-name">' + esc(line.name) + variant + '</p>' +
      addonText + note + '</div>' +
      '<div class="cart-line-actions">' +
      '<div class="qty-control">' +
      '<button type="button" data-dec aria-label="Decrease quantity">' + window.nariusIcon('minus', 14) + '</button>' +
      '<span>' + Number(line.qty) + '</span>' +
      '<button type="button" data-inc aria-label="Increase quantity">' + window.nariusIcon('plus', 14) + '</button>' +
      '</div>' +
      '<button type="button" class="link-btn cart-line-customise" data-addons>Customise</button>' +
      '<button type="button" class="icon-btn danger" data-remove aria-label="Remove ' + esc(line.name) + '">' +
      window.nariusIcon('trash', 16) + '</button>' +
      '</div>' +
      '</div>' +
      '</div>';
  }

  function renderCart() {
    const wrap = $('cart-items');
    if (!wrap) return;
    const count = state.cart.reduce((sum, line) => sum + Number(line.qty), 0);
    $('cart-count').textContent = String(count);
    $('mobile-cart-count').textContent = String(count);
    const sheetCount = $('sheet-cart-count');
    if (sheetCount) sheetCount.textContent = String(count);

    if (!state.cart.length) {
      wrap.innerHTML = '<p class="empty-state">Tap a product to add it.</p>';
    } else {
      wrap.innerHTML = state.cart.map(cartLineHtml).join('');
    }
    renderTotals();
    renderProducts();
  }

  function renderTotals() {
    const totals = computeTotals();
    $('sum-subtotal').textContent = money(totals.subtotal);
    $('sum-tax').textContent = money(totals.tax);
    $('sum-total').textContent = money(totals.total);
    $('mobile-cart-total').textContent = money(totals.total);
    const sheetTotal = $('sheet-cart-total');
    if (sheetTotal) sheetTotal.textContent = money(totals.total);
    const taxLabel = $('sum-tax-label');
    if (taxLabel) {
      const inclusive = (state.profile && state.profile.tax_mode) === 'inclusive';
      taxLabel.textContent = inclusive ? 'Tax (included)' : 'Tax';
    }
    const discountRow = $('discount-amount-row');
    if (discountRow) discountRow.hidden = totals.discount <= 0;
    const discountAmount = $('discount-amount');
    if (discountAmount) discountAmount.textContent = '-' + money(totals.discount);
    const bar = $('mobile-cart-bar');
    if (bar) bar.classList.toggle('has-items', state.cart.length > 0);
    renderSplitSummary(totals);
  }

  function renderDiscountUi() {
    document.querySelectorAll('#discount-type-toggle [data-discount-type]').forEach((button) => {
      button.classList.toggle('active', button.dataset.discountType === state.discountType);
    });
    const prefix = $('discount-prefix');
    if (prefix) prefix.textContent = state.discountType === 'percent' ? '%' : '₹';
    const hint = $('discount-hint');
    if (hint) {
      hint.textContent = state.discountType === 'percent'
        ? 'Percentage off the bill before payment.'
        : 'Fixed amount off the bill.';
    }
    const input = $('discount-input');
    if (input) {
      input.max = state.discountType === 'percent' ? '100' : '';
      input.step = state.discountType === 'percent' ? '0.01' : '0.01';
    }
  }

  function renderSplitSummary(totals) {
    const el = $('split-sum');
    if (!el || state.payment !== 'split') return;
    const allocated = Object.keys(state.split).reduce((sum, key) => sum + (Number(state.split[key]) || 0), 0);
    const diff = Math.round((totals.total - allocated) * 100) / 100;
    el.className = 'split-sum' + (Math.abs(diff) > 0.5 ? ' warn' : ' ok');
    el.textContent = Math.abs(diff) <= 0.5
      ? 'Split matches the total.'
      : (diff > 0 ? money(diff) + ' still unallocated.' : money(Math.abs(diff)) + ' over the total.');
  }

  function renderOrderType() {
    document.querySelectorAll('#order-type-toggle [data-order-type]').forEach((button) => {
      button.classList.toggle('active', button.dataset.orderType === state.orderType);
    });
    const hint = $('order-hint');
    if (hint) hint.textContent = state.orderType === 'dine_in' ? 'Dine-in' : 'Takeaway';
    const tableField = $('table-field');
    if (tableField) tableField.hidden = state.orderType !== 'dine_in';
  }

  function renderToken() {
    const chip = $('token-chip');
    const label = $('token-label');
    const has = state.tokenNo != null && state.tokenNo !== '';
    if (chip) chip.hidden = !has;
    if (label) label.textContent = formatToken(state.tokenNo);
  }

  function renderActiveOrder() {
    const banner = $('active-order-banner');
    const text = $('active-order-text');
    if (!banner) return;
    if (!state.activeOrder) {
      banner.hidden = true;
      return;
    }
    const type = state.orderType === 'dine_in' ? 'Dine-in' : 'Takeaway';
    const table = state.tableNo ? ' · Table ' + state.tableNo : '';
    const status = state.orderStatus === 'held' ? 'Held' : 'Open';
    const token = state.tokenNo != null ? ' · Token ' + formatToken(state.tokenNo) : '';
    banner.hidden = false;
    if (text) {
      text.innerHTML = 'Resumed <strong>Order #' + esc(state.activeOrder.order_no) + '</strong> · ' +
        esc(status) + ' · ' + esc(type) + esc(table) + esc(token);
    }
  }

  // ------------------------------------------------------------------- cart

  function addProduct(product) {
    if (state.locked) return;
    const hasVariants = product.has_variants && product.variants && product.variants.length;
    const hasAddons = product.addons && product.addons.length;
    if (!hasVariants && !hasAddons) {
      pushLine(product, null, [], '', 1);
      return;
    }
    openProductModal(product, null);
  }

  function pushLine(product, variant, addons, note, qty) {
    const quantity = Math.max(1, Number(qty) || 1);
    const variantName = variant ? variant.name : null;
    const unitPrice = variant ? Number(variant.price) : Number(product.selling_price) || 0;
    const signature = lineSignature(product.id, variantName, addons, note);
    const existing = state.cart.find((line) => line.signature === signature);
    if (existing) {
      existing.qty += quantity;
    } else {
      state.lineSeq += 1;
      state.cart.push({
        line_id: 'l' + state.lineSeq,
        signature,
        product_id: product.id,
        name: product.name,
        variant_name: variantName,
        unit_price: unitPrice,
        tax_rate: Number(product.gst_rate) || 0,
        qty: quantity,
        addons: addons || [],
        addons_total: (addons || []).reduce((sum, a) => sum + (Number(a.price) || 0), 0),
        note: note || '',
        sent_qty: 0
      });
    }
    renderCart();
    flashAdded(product.id);
    error('');
  }

  function flashAdded(productId) {
    const card = document.querySelector('[data-product="' + CSS.escape(productId) + '"]');
    if (!card) return;
    card.classList.add('added');
    setTimeout(() => card.classList.remove('added'), 420);
  }

  function updateLine(lineId, mutate) {
    const line = state.cart.find((row) => row.line_id === lineId);
    if (!line) return;
    mutate(line);
    if (line.qty <= 0) {
      state.cart = state.cart.filter((row) => row.line_id !== lineId);
    } else if (Number(line.sent_qty) > line.qty) {
      line.sent_qty = line.qty;
    }
    if (line._resend && line.qty > 0) line.sent_qty = 0;
    delete line._resend;
    renderCart();
  }

  // ----------------------------------------------------------------- modals

  function openModal(html, options) {
    const root = $('modal-root');
    if (!root) return;
    const cardClass = options && options.cardClass ? ' ' + options.cardClass : '';
    root.innerHTML = '<div class="modal-backdrop" data-modal-close></div>' +
      '<div class="modal-card' + cardClass + '" role="dialog" aria-modal="true">' + html + '</div>';
    root.hidden = false;
    document.body.classList.add('modal-open');
    root.querySelectorAll('[data-modal-close]').forEach((el) => {
      el.addEventListener('click', closeModal);
    });
    if (options && options.after) options.after(root);
  }

  function closeModal() {
    const root = $('modal-root');
    if (!root) return;
    root.hidden = true;
    root.innerHTML = '';
    document.body.classList.remove('modal-open');
  }

  // Promise-based confirmation modal. Replaces window.confirm so destructive
  // POS actions look and behave like the rest of the app on mobile too.
  function confirmDialog(options) {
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
        '<p>' + esc(opts.message || '') + '</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        (opts.detail ? '<div class="' + (opts.danger ? 'danger-panel' : 'notice-strip') + '">' + opts.detail + '</div>' : '') +
        '<div class="modal-foot"><button type="button" class="btn btn-ghost" id="confirm-cancel">' +
        esc(opts.cancelLabel || 'Cancel') + '</button>' +
        '<button type="button" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" id="confirm-ok">' +
        esc(opts.confirmLabel || 'Confirm') + '</button></div>',
        {
          after: (root) => {
            root.querySelectorAll('[data-modal-close]').forEach((el) => {
              el.addEventListener('click', () => finish(false));
            });
            root.querySelector('#confirm-cancel')?.addEventListener('click', () => finish(false));
            root.querySelector('#confirm-ok')?.addEventListener('click', () => finish(true));
          }
        }
      );
    });
  }

  function addonGroupsHtml(groups, selected) {
    if (!groups || !groups.length) {
      return '<p class="addon-empty">No add-ons for this product.</p>';
    }
    return groups.map((group) => {
      const options = (group.options || []).map((option) => {
        const key = group.id + '|' + option.id;
        const isOn = selected.has(key);
        return '<button type="button" class="addon-option' + (isOn ? ' active' : '') + '"' +
          ' data-group="' + esc(group.id) + '" data-group-name="' + esc(group.name) + '"' +
          ' data-option="' + esc(option.id) + '" data-option-name="' + esc(option.name) + '"' +
          ' data-price="' + Number(option.price) + '" data-single="' + (group.selection_type === 'single' ? '1' : '0') + '"' +
          ' aria-pressed="' + (isOn ? 'true' : 'false') + '">' +
          '<span>' + esc(option.name) + '</span><strong>+' + money(option.price) + '</strong></button>';
      }).join('');
      return '<div class="addon-group"><h3>' + esc(group.name) +
        (group.selection_type === 'single' ? '<span class="addon-tag">Choose one</span>' : '') +
        '</h3><div class="addon-options">' + options + '</div></div>';
    }).join('');
  }

  function openProductModal(product, line) {
    const editing = Boolean(line);
    const groups = product.addons || [];
    const variants = product.variants || [];
    let variant = null;
    if (variants.length) {
      variant = line && line.variant_name
        ? variants.find((v) => v.name === line.variant_name) || variants[0]
        : variants[0];
    }
    let qty = line ? Math.max(1, Number(line.qty) || 1) : 1;
    const selected = new Map();
    (line ? line.addons || [] : []).forEach((a) => {
      selected.set((a.addon_id || a.name || '') + '|' + (a.option_id || a.option || ''), a);
    });

    const variantHtml = variants.length
      ? '<div class="variant-block compact"><span class="modal-label">Size / variant</span><div class="variant-list inline">' +
        variants.map((v, index) =>
          '<button type="button" class="variant-option' + (v === variant ? ' active' : '') + '" data-variant="' + index + '">' +
          '<span>' + esc(v.name) + '</span><strong>' + money(v.price) + '</strong></button>').join('') +
        '</div></div>'
      : '';

    openModal(
      '<div class="modal-scroll">' +
      '<div class="modal-head product-modal-head"><div>' +
      '<span class="modal-eyebrow">' + (editing ? 'Edit item' : 'Customise item') + '</span>' +
      '<h2>' + esc(product.name) + '</h2>' +
      '<p class="product-modal-price">Base price <strong id="modal-base-price">' + money(variant ? variant.price : product.selling_price) + '</strong>' +
      (product.category_name ? ' · ' + esc(product.category_name) : '') + '</p></div>' +
      '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
      variantHtml +
      '<div class="addon-groups" id="product-addon-groups">' + addonGroupsHtml(groups, selected) + '</div>' +
      '<div class="modal-item-grid">' +
      '<div class="modal-qty"><span class="modal-label">Quantity</span>' +
      '<div class="qty-control modal-qty-control">' +
      '<button type="button" id="modal-qty-dec" aria-label="Decrease quantity">' + window.nariusIcon('minus', 14) + '</button>' +
      '<span id="modal-qty-value">' + qty + '</span>' +
      '<button type="button" id="modal-qty-inc" aria-label="Increase quantity">' + window.nariusIcon('plus', 14) + '</button>' +
      '</div></div>' +
      '<div class="field modal-note-field"><label for="line-note">Kitchen instruction <span class="optional">optional</span></label>' +
      '<input type="text" id="line-note" maxlength="120" placeholder="e.g. no chocolate sauce" value="' + esc(line ? line.note || '' : '') + '"></div>' +
      '</div>' +
      '<div class="modal-price-row"><span>Line total <small id="modal-selection-summary">No add-ons selected</small></span><strong id="modal-line-total">₹0.00</strong></div>' +
      '</div>' +
      '<div class="modal-foot">' +
      '<button type="button" class="btn btn-ghost" data-modal-close>Cancel</button>' +
      '<button type="button" class="btn btn-primary" id="add-to-order">' + (editing ? 'Update item' : 'Add to Order') + '</button>' +
      '</div>',
      {
        cardClass: 'modal-card-floating',
        after: (root) => {
          const totalEl = root.querySelector('#modal-line-total');
          const baseEl = root.querySelector('#modal-base-price');
          const qtyEl = root.querySelector('#modal-qty-value');
          const summaryEl = root.querySelector('#modal-selection-summary');
          const commitButton = root.querySelector('#add-to-order');
          let committing = false;

          const recalc = () => {
            const unit = variant ? Number(variant.price) : Number(product.selling_price) || 0;
            const addonsTotal = Array.from(selected.values())
              .reduce((sum, a) => sum + (Number(a.price) || 0), 0);
            if (baseEl) baseEl.textContent = money(unit);
            if (qtyEl) qtyEl.textContent = String(qty);
            if (totalEl) totalEl.textContent = money((unit + addonsTotal) * qty);
            if (summaryEl) {
              const chosen = Array.from(selected.values());
              summaryEl.textContent = chosen.length
                ? chosen.map((a) => a.option || a.name).join(' · ')
                : (groups.length ? 'No add-ons selected' : 'No add-ons available');
            }
          };

          root.querySelectorAll('[data-variant]').forEach((button) => {
            button.addEventListener('click', () => {
              variant = variants[Number(button.dataset.variant)];
              root.querySelectorAll('[data-variant]').forEach((other) => other.classList.remove('active'));
              button.classList.add('active');
              recalc();
            });
          });

          root.querySelectorAll('.addon-option').forEach((button) => {
            button.addEventListener('click', () => {
              const key = button.dataset.group + '|' + button.dataset.option;
              if (selected.has(key)) {
                selected.delete(key);
                button.classList.remove('active');
                button.setAttribute('aria-pressed', 'false');
                recalc();
                return;
              }
              if (button.dataset.single === '1') {
                root.querySelectorAll('.addon-option[data-group="' + CSS.escape(button.dataset.group) + '"]').forEach((other) => {
                  selected.delete(other.dataset.group + '|' + other.dataset.option);
                  other.classList.remove('active');
                  other.setAttribute('aria-pressed', 'false');
                });
              }
              selected.set(key, {
                addon_id: button.dataset.group,
                name: button.dataset.groupName,
                option_id: button.dataset.option,
                option: button.dataset.optionName,
                price: Number(button.dataset.price) || 0
              });
              button.classList.add('active');
              button.setAttribute('aria-pressed', 'true');
              recalc();
            });
          });

          root.querySelector('#modal-qty-inc')?.addEventListener('click', () => {
            qty = Math.min(99, qty + 1);
            recalc();
          });
          root.querySelector('#modal-qty-dec')?.addEventListener('click', () => {
            qty = Math.max(1, qty - 1);
            recalc();
          });

          const commit = () => {
            if (committing) return;
            committing = true;
            if (commitButton) {
              commitButton.disabled = true;
              commitButton.textContent = editing ? 'Updating…' : 'Adding…';
            }
            const note = (root.querySelector('#line-note')?.value || '').trim();
            const addons = Array.from(selected.values());
            if (editing) {
              updateLine(line.line_id, (row) => {
                row.variant_name = variant ? variant.name : null;
                row.unit_price = variant ? Number(variant.price) : Number(product.selling_price) || 0;
                row.qty = qty;
                row.addons = addons;
                row.addons_total = addons.reduce((sum, a) => sum + (Number(a.price) || 0), 0);
                row.note = note;
                row.signature = lineSignature(row.product_id, row.variant_name, addons, note);
                row._resend = true;
              });
              closeModal();
              return;
            }
            pushLine(product, variant, addons, note, qty);
            closeModal();
          };

          commitButton?.addEventListener('click', () => commit());
          recalc();
        }
      }
    );
  }

  function openHeldOrders() {
    openModal(
      '<div class="modal-head"><div><h2>Held &amp; saved orders</h2>' +
      '<p>Resume an order, or remove one that was abandoned.</p></div>' +
      '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
      '<div id="held-orders-list"><p class="empty-state">Loading…</p></div>',
      {
        after: async (root) => {
          const list = root.querySelector('#held-orders-list');
          try {
            const orders = await window.db.getOrders({ openOnly: true, limit: 60 });
            state.heldCount = orders.length;
            renderHeldCount();
            if (!orders.length) {
              list.innerHTML = '<p class="empty-state">No held orders right now.</p>';
              return;
            }
            list.innerHTML = orders.map((order) => {
              const count = (order.items || []).reduce((sum, item) => sum + (Number(item.qty) || 0), 0);
              const type = order.order_type === 'takeaway' ? 'Takeaway' : 'Dine-in';
              return '<div class="held-order-card">' +
                '<div class="held-order-main"><strong>Order #' + esc(order.order_no) + '</strong>' +
                (order.token_no != null ? '<span class="token-badge">Token ' + formatToken(order.token_no) + '</span>' : '') +
                '<span class="badge">' + esc(order.status === 'held' ? 'Held' : 'Saved') + '</span>' +
                '<p>' + esc(type) + (order.table_no ? ' · Table ' + esc(order.table_no) : '') +
                (order.customer_name ? ' · ' + esc(order.customer_name) : '') + '</p>' +
                '<p class="text-muted">' + count + ' item(s) · ' + money(order.total_amount) +
                ' · ' + new Date(order.updated_at || order.created_at).toLocaleString('en-IN', {
                  day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
                }) + '</p></div>' +
                '<div class="held-order-actions">' +
                '<button class="btn btn-primary btn-small" data-resume="' + esc(order.id) + '">Resume</button>' +
                '<button class="btn btn-danger btn-small" data-remove-order="' + esc(order.id) + '">Remove</button>' +
                '</div></div>';
            }).join('');

            list.querySelectorAll('[data-resume]').forEach((button) => {
              button.addEventListener('click', () => {
                closeModal();
                resumeOrder(button.dataset.resume);
              });
            });
            list.querySelectorAll('[data-remove-order]').forEach((button) => {
              button.addEventListener('click', async () => {
                const remove = await confirmDialog({
                  title: 'Remove held order?',
                  message: 'Its items will be discarded. Financial records are not affected because no bill exists yet.',
                  confirmLabel: 'Remove order',
                  cancelLabel: 'Keep order',
                  danger: true
                });
                if (!remove) return;
                try {
                  await window.db.deleteOrder(button.dataset.removeOrder);
                  toast('Held order removed.', 'success');
                  refreshHeldCount();
                  openHeldOrders();
                } catch (err) {
                  toast('Could not remove order: ' + err.message, 'error');
                }
              });
            });
          } catch (err) {
            list.innerHTML = '<p class="empty-state">Could not load held orders: ' + esc(err.message) + '</p>';
          }
        }
      }
    );
  }

  // --------------------------------------------------------------- customer

  function hideSuggestions(boxId) {
    const ids = boxId ? [boxId] : ['customer-suggestions', 'phone-suggestions'];
    ids.forEach((id) => {
      const box = $(id);
      if (box) {
        box.hidden = true;
        box.innerHTML = '';
      }
    });
  }

  function showSuggestions(customers, boxId) {
    const box = $(boxId || 'customer-suggestions');
    if (!box) return;
    if (!customers.length) {
      hideSuggestions(boxId || 'customer-suggestions');
      return;
    }
    box.innerHTML = customers.map((c) =>
      '<button type="button" class="suggestion" data-customer="' + esc(c.id) + '">' +
      '<span class="suggestion-name">' + esc(c.name || 'Unnamed') +
      (c.id ? '<span class="suggestion-tag">Existing</span>' : '') + '</span>' +
      '<span class="suggestion-meta">' + esc(c.phone || 'No phone') +
      (Number(c.total_purchases) ? ' · ' + money(c.total_purchases) + ' lifetime' : '') +
      (Number(c.outstanding_balance) > 0 ? ' · Due ' + money(c.outstanding_balance) : '') +
      '</span></button>').join('');
    box.hidden = false;
    box.querySelectorAll('[data-customer]').forEach((button) => {
      button.addEventListener('click', () => {
        const customer = customers.find((c) => String(c.id) === button.dataset.customer);
        if (!customer) return;
        applyCustomer(customer);
        hideSuggestions();
      });
    });
  }

  function applyCustomer(customer) {
    state.customer = { id: customer.id, name: customer.name || '', phone: customer.phone || '' };
    if ($('customer-name')) $('customer-name').value = customer.name || '';
    if ($('customer-phone')) $('customer-phone').value = customer.phone || '';
    renderCustomerLookup(customer);
  }

  function setAccordion(bodyId, open) {
    const body = $(bodyId);
    if (!body) return;
    body.hidden = !open;
    const toggle = document.querySelector('[data-accordion-toggle][aria-controls="' + bodyId + '"]');
    if (toggle) toggle.setAttribute('aria-expanded', String(open));
  }

  function renderCustomerLookup(customer) {
    const hint = $('customer-lookup');
    if (!hint) return;
    if (!customer) {
      hint.hidden = true;
      hint.innerHTML = '';
      return;
    }
    hint.hidden = false;
    hint.innerHTML = 'Existing customer · <strong>' + esc(customer.name || 'Unnamed') + '</strong>' +
      (Number(customer.total_purchases) ? ' · ' + money(customer.total_purchases) + ' lifetime' : '');
  }

  async function searchCustomer(term) {
    if (!term || term.length < 2) {
      hideSuggestions('customer-suggestions');
      return;
    }
    try {
      const customers = await window.db.searchCustomers(term);
      showSuggestions(customers, 'customer-suggestions');
    } catch (_) {
      hideSuggestions('customer-suggestions');
    }
  }

  async function searchPhone(prefix) {
    const value = normalisePhone(prefix);
    if (value.length < 2) {
      hideSuggestions('phone-suggestions');
      return;
    }
    try {
      const customers = await window.db.searchCustomersByPhone(value);
      showSuggestions(customers, 'phone-suggestions');
    } catch (_) {
      hideSuggestions('phone-suggestions');
    }
  }

  async function lookupPhone(phone) {
    const normalised = normalisePhone(phone);
    if (normalised.length !== 10) {
      state.lookupCustomer = null;
      renderCustomerLookup(null);
      return;
    }
    const input = $('customer-phone');
    if (input && input.value !== normalised) input.value = normalised;
    try {
      const customer = await window.db.findCustomerByPhone(normalised);
      state.lookupCustomer = customer;
      if (customer) {
        state.customer.id = customer.id;
        state.customer.phone = customer.phone || normalised;
        if (!$('customer-name')?.value.trim()) {
          $('customer-name').value = customer.name || '';
          state.customer.name = customer.name || '';
        }
        renderCustomerLookup(customer);
      } else {
        renderCustomerLookup(null);
      }
    } catch (_) {
      renderCustomerLookup(null);
    }
  }

  // ---------------------------------------------------------------- payment

  function setPayment(method) {
    if (state.locked) return;
    state.payment = method;
    document.querySelectorAll('#payment-methods .payment-option').forEach((button) => {
      button.classList.toggle('active', button.dataset.method === method);
    });
    const split = $('split-payment-section');
    if (split) split.hidden = method !== 'split';
    renderTotals();
  }

  function readSplit() {
    state.split = {
      cash: Number($('split-cash')?.value) || 0,
      upi: Number($('split-upi')?.value) || 0,
      card: Number($('split-card')?.value) || 0,
      credit: Number($('split-credit')?.value) || 0
    };
    renderSplitSummary(computeTotals());
  }

  // ------------------------------------------------------------------ order

  function cartItemsForOrder() {
    return state.cart.map((line) => ({
      line_id: line.line_id,
      product_id: line.product_id,
      name: line.name,
      product_name: line.name,
      variant_name: line.variant_name || null,
      unit_price: Number(line.unit_price) || 0,
      tax_rate: Number(line.tax_rate) || 0,
      qty: Number(line.qty) || 0,
      addons: (line.addons || []).map((a) => ({
        addon_id: a.addon_id || null,
        name: a.name,
        option_id: a.option_id || null,
        option: a.option || null,
        price: Number(a.price) || 0,
        quantity: 1
      })),
      addons_total: Number(line.addons_total) || 0,
      note: line.note || ''
    }));
  }

  function orderPayload(status, assignToken) {
    const totals = computeTotals();
    const phone = normalisePhone($('customer-phone')?.value);
    const name = ($('customer-name')?.value || '').trim();
    return {
      client_token: state.activeOrder ? (state.activeOrder.client_token || state.orderClientToken) : state.orderClientToken,
      status,
      assign_token: Boolean(assignToken),
      order_type: state.orderType,
      table_no: state.orderType === 'dine_in' ? (($('table-no')?.value || '').trim() || null) : null,
      customer_name: name || null,
      customer_phone: phone || null,
      kitchen_notes: ($('kitchen-notes')?.value || '').trim() || null,
      notes: ($('bill-notes')?.value || '').trim() || null,
      items: cartItemsForOrder(),
      subtotal: totals.subtotal,
      discount_amount: totals.discount,
      tax_amount: totals.tax,
      total_amount: totals.total,
      payment_method: state.payment
    };
  }

  function syncTokenFromOrder(order) {
    if (!order) return;
    if (order.token_no != null) state.tokenNo = order.token_no;
    if (order.business_date) state.businessDate = order.business_date;
    renderToken();
  }

  async function persistOrder(status, assignToken) {
    if (!state.cart.length) throw new Error('Add at least one product first.');
    const nextStatus = status || state.orderStatus || 'open';
    const payload = orderPayload(nextStatus, assignToken);
    let order;
    if (state.activeOrder) {
      order = await window.db.updateOrder(state.activeOrder.id, { ...payload, status: nextStatus });
    } else {
      payload.client_token = state.orderClientToken || newToken();
      state.orderClientToken = payload.client_token;
      order = await window.db.saveOrder(payload);
    }
    state.activeOrder = order;
    state.orderStatus = order.status || nextStatus;
    syncTokenFromOrder(order);
    renderActiveOrder();
    return order;
  }

  async function refreshHeldCount() {
    try {
      const orders = await window.db.getOrders({ openOnly: true, limit: 200 });
      state.heldCount = orders.length;
    } catch (_) {
      state.heldCount = 0;
    }
    renderHeldCount();
  }

  function renderHeldCount() {
    const el = $('held-count');
    if (el) el.textContent = String(state.heldCount || 0);
  }

  async function resumeOrder(orderId) {
    if (state.cart.length) {
      const discard = await confirmDialog({
        title: 'Resume held order?',
        message: 'The current cart will be discarded and replaced by the held order.',
        confirmLabel: 'Resume order',
        cancelLabel: 'Keep current cart',
        danger: true
      });
      if (!discard) return;
    }
    try {
      const order = await window.db.getOrder(orderId);
      if (!order) throw new Error('Order not found.');
      if (order.status === 'billed') throw new Error('This order is already billed.');
      state.activeOrder = order;
      state.orderStatus = order.status;
      state.orderType = order.order_type === 'takeaway' ? 'takeaway' : 'dine_in';
      state.tableNo = order.table_no || '';
      state.kitchenNotes = order.kitchen_notes || '';
      state.customer = { id: null, name: order.customer_name || '', phone: order.customer_phone || '' };
      state.discountType = 'fixed';
      state.discountValue = Number(order.discount_amount) || 0;
      state.notes = order.notes || '';
      state.orderClientToken = order.client_token || newToken();
      state.tokenNo = order.token_no != null ? order.token_no : null;
      state.businessDate = order.business_date || null;
      state.lineSeq = 0;
      state.cart = (order.items || []).map((item) => {
        state.lineSeq += 1;
        return {
          line_id: 'l' + state.lineSeq,
          signature: lineKeyFromItem(item),
          product_id: item.product_id || null,
          name: item.product_name || item.name || 'Item',
          variant_name: item.variant_name || null,
          unit_price: Number(item.unit_price) || 0,
          tax_rate: Number(item.tax_rate) || 0,
          qty: Number(item.qty || item.quantity) || 1,
          addons: item.addons || [],
          addons_total: Number(item.addons_total) || 0,
          note: item.note || '',
          sent_qty: 0
        };
      });

      if ($('customer-name')) $('customer-name').value = state.customer.name;
      if ($('customer-phone')) $('customer-phone').value = state.customer.phone;
      if ($('table-no')) $('table-no').value = state.tableNo;
      if ($('kitchen-notes')) $('kitchen-notes').value = state.kitchenNotes;
      if ($('bill-notes')) $('bill-notes').value = state.notes;
      setAccordion('kitchen-body', Boolean(state.tableNo || state.kitchenNotes));
      setAccordion('bill-note-body', Boolean(state.notes));
      const discountInput = $('discount-input');
      if (discountInput) discountInput.value = String(state.discountValue || 0);
      if (order.payment_method) setPayment(order.payment_method);

      // Quantities already sent to the kitchen become the baseline for the
      // next ADDITIONAL KOT.
      try {
        const kots = await window.db.getKots({ orderId: order.id, limit: 100 });
        const sent = {};
        kots.forEach((kot) => (kot.items || []).forEach((item) => {
          const key = lineKeyFromItem(item);
          sent[key] = (sent[key] || 0) + (Number(item.quantity || item.qty) || 0);
        }));
        state.cart.forEach((line) => {
          line.sent_qty = Math.min(line.qty, sent[line.signature] || 0);
        });
      } catch (_) {}

      hideSuggestions();
      renderOrderType();
      renderDiscountUi();
      renderToken();
      renderActiveOrder();
      renderCart();
      refreshHeldCount();
      error('');
      toast('Order #' + order.order_no + ' resumed.', 'success');
    } catch (err) {
      toast('Could not resume order: ' + err.message, 'error');
    }
  }

  // -------------------------------------------------------------------- KOT

  function unsentLines() {
    return state.cart
      .map((line) => ({ line, delta: Number(line.qty) - (Number(line.sent_qty) || 0) }))
      .filter((row) => row.delta > 0);
  }

  function kotItemFromLine(line, delta) {
    return {
      product_id: line.product_id || null,
      product_name: line.name,
      variant_name: line.variant_name || null,
      quantity: delta,
      addons: (line.addons || []).map((a) => ({
        addon_id: a.addon_id || null,
        name: a.name,
        option_id: a.option_id || null,
        option: a.option || null,
        price: 0,
        quantity: 1
      })),
      note: line.note || ''
    };
  }

  async function sendKotInternal(options) {
    const opts = options || {};
    if (state.kotBusy) return null;
    if (!state.cart.length) {
      if (!opts.quiet) error('Add at least one product before sending a KOT.');
      return null;
    }
    const pending = unsentLines();
    if (!pending.length) {
      if (!opts.quiet) toast('Every item has already been sent to the kitchen.', 'info');
      return null;
    }

    state.kotBusy = true;
    error('');
    try {
      // Sending to the kitchen is the moment an order earns its token. The
      // database allocates it once and every later KOT/bill reuses it.
      const order = await persistOrder('open', true);
      const token = newToken();
      const kot = await window.db.createKot({
        client_token: token,
        order_id: order.id,
        order_type: state.orderType,
        table_no: state.orderType === 'dine_in' ? (($('table-no')?.value || '').trim() || null) : null,
        customer_name: ($('customer-name')?.value || '').trim() || null,
        notes: ($('kitchen-notes')?.value || '').trim() || null,
        items: pending.map((row) => kotItemFromLine(row.line, row.delta))
      });
      pending.forEach((row) => { row.line.sent_qty = Number(row.line.qty); });
      state.lastKot = kot;
      if (kot.token_no != null) state.tokenNo = kot.token_no;
      if (kot.business_date) state.businessDate = kot.business_date;
      renderToken();
      renderActiveOrder();
      const printButton = $('print-kot-btn');
      if (printButton) printButton.hidden = false;
      renderCart();
      refreshHeldCount();

      if (!opts.noPrint && window.NariusPrint) {
        const printed = window.NariusPrint.printKot(kot, state.profile, { width: 80 });
        if (printed) window.db.markKotPrinted(kot.id).catch(() => {});
      }
      // Success-only sound: the KOT is already stored at this point.
      if (window.NariusSounds) window.NariusSounds.playKotBell();
      if (!opts.quiet) toast('KOT #' + kot.kot_no + ' sent · Token ' + formatToken(kot.token_no), 'success');
      return kot;
    } catch (err) {
      error('KOT was not saved: ' + (err.message || 'unknown error'));
      if (!opts.quiet) toast('KOT could not be saved.', 'error');
      return null;
    } finally {
      state.kotBusy = false;
    }
  }

  // --------------------------------------------------------------- billing

  function buildPayload(totals, order) {
    const phone = normalisePhone($('customer-phone')?.value);
    const name = ($('customer-name')?.value || '').trim();
    const payments = [];
    let status = 'paid';

    if (state.payment === 'split') {
      let credit = 0;
      Object.keys(state.split).forEach((method) => {
        const amount = Number(state.split[method]) || 0;
        if (amount > 0) payments.push({ method, amount });
        if (method === 'credit') credit += amount;
      });
      // Mirror the database rule exactly: all-credit is "credit", some credit
      // is "partial", anything else is "paid".
      if (credit >= totals.total - 0.01) status = 'credit';
      else if (credit > 0) status = 'partial';
    } else {
      payments.push({ method: state.payment, amount: totals.total });
      if (state.payment === 'credit') status = 'credit';
    }

    const items = state.cart.map((line) => {
      const lineAmount = lineTotal(line);
      const rate = effectiveTaxRate(line);
      const taxShare = lineTaxBreakdown(line).tax * totals.ratio;
      return {
        product_id: line.product_id,
        product_name: line.name,
        variant_name: line.variant_name || null,
        quantity: Number(line.qty),
        unit: 'pcs',
        unit_price: Number(line.unit_price),
        discount_amount: 0,
        discount_type: 'fixed',
        tax_rate: rate,
        tax_amount: Math.round(taxShare * 100) / 100,
        addons_total: Number(line.addons_total) || 0,
        total: lineAmount,
        addons: (line.addons || []).map((a) => ({
          name: a.name,
          option: a.option || null,
          price: Number(a.price) || 0,
          quantity: 1
        }))
      };
    });

    const profile = state.profile || {};
    return {
      client_token: state.clientToken,
      order_id: order ? order.id : null,
      token_no: order && order.token_no != null ? order.token_no : null,
      business_date: order && order.business_date ? order.business_date : null,
      order_type: state.orderType,
      table_no: state.orderType === 'dine_in' ? (($('table-no')?.value || '').trim() || null) : null,
      kitchen_notes: ($('kitchen-notes')?.value || '').trim() || null,
      customer_name: name || null,
      customer_phone: phone || null,
      subtotal: totals.subtotal,
      discount_amount: totals.discount,
      discount_type: state.discountType,
      tax_amount: totals.tax,
      total_amount: totals.total,
      payment_method: state.payment,
      payment_status: status,
      payment_details: { split: state.payment === 'split' ? state.split : null },
      notes: ($('bill-notes')?.value || '').trim(),
      bill_date: new Date().toISOString(),
      items,
      payments,
      business_snapshot: {
        business_name: profile.business_name || '',
        business_address: profile.business_address || '',
        business_phone: profile.business_phone || '',
        business_email: profile.business_email || '',
        gst_number: profile.gst_number || '',
        business_logo_url: profile.business_logo_url || null,
        currency: profile.currency || 'INR',
        tax_name: profile.tax_name || 'GST',
        tax_mode: profile.tax_mode || 'exclusive',
        default_tax_rate: Number(profile.default_tax_rate) || 0,
        apply_default_tax: profile.apply_default_tax === true,
        bill_footer: 'Powered via NARIUS By Abhinash',
        qr_caption: String(profile.qr_caption || '').trim() || 'Scan to view Bill and Menu',
        receipt_width: Number(profile.receipt_width) || 80,
        receipt_design: profile.receipt_design || null,
        // Compulsory secure QR on every bill, regardless of legacy settings.
        show_qr: true
      }
    };
  }

  function validateCart(totals) {
    if (!state.cart.length) {
      error('Add at least one product to the bill.');
      return false;
    }
    if (totals.gross <= 0) {
      error('The bill total must be greater than zero.');
      return false;
    }
    if (state.discountType === 'percent' && (Number(state.discountValue) || 0) > 100) {
      error('Percentage discount cannot be more than 100%.');
      return false;
    }
    if (state.discountType === 'fixed' && (Number(state.discountValue) || 0) > totals.gross) {
      error('Fixed discount cannot be more than the bill subtotal and tax.');
      return false;
    }
    if (totals.total <= 0) {
      error('The bill total after discount must be greater than zero.');
      return false;
    }
    const phone = normalisePhone($('customer-phone')?.value);
    const allowWalkin = !state.profile || state.profile.allow_walkin !== false;
    if (phone && phone.length !== 10) {
      error('Enter a valid 10-digit phone number, or leave it blank.');
      return false;
    }
    if (!phone && !allowWalkin) {
      error('Customer phone is required for this business.');
      return false;
    }
    return true;
  }

  // --------------------------------------------------------- bill finalize
  // Save   → finalised bill, marked SAVED · UNPRINTED, no print dialog.
  // Generate → same bill, marked print requested, then printed once the
  //            browser print flow starts.
  // Both are idempotent: the atomic create is keyed by client_token, and the
  // print status is only ever applied to the bill returned by that one call.

  const PRINT_LABELS = {
    unprinted: 'Unprinted',
    saved: 'Saved · unprinted',
    requested: 'Print requested',
    printed: 'Printed'
  };

  function printStatusText(bill) {
    const status = (bill && bill.print_status) || 'unprinted';
    return PRINT_LABELS[status] || status;
  }

  function renderSuccessStatus(bill) {
    const el = $('success-status');
    if (!el) return;
    el.textContent = printStatusText(bill);
    el.dataset.status = (bill && bill.print_status) || 'unprinted';
  }

  async function markBillPrinted(bill) {
    if (!bill || !bill.id) return;
    try {
      await window.db.setBillPrintStatus(bill.id, 'printed');
      bill.print_status = 'printed';
      bill.printed_at = new Date().toISOString();
      if (state.lastBill && state.lastBill.id === bill.id) renderSuccessStatus(state.lastBill);
    } catch (_) {}
  }

  // Starts the receipt print and flips the bill to "printed" only once the
  // print flow has actually been launched. A locked/failed print keeps the
  // bill at "print requested" so it shows up as pending in Sales History.
  function startBillPrint(bill) {
    const width = Number(state.profile && state.profile.receipt_width) || 80;
    if (window.NariusPrint && window.NariusPrint.printReceipt) {
      const started = window.NariusPrint.printReceipt(bill, state.profile, {
        width,
        onPrinted: () => markBillPrinted(bill)
      });
      if (started) return true;
    }
    // No direct print support: the customer bill page prints itself.
    if (bill.public_token) {
      window.open('bill.html?token=' + encodeURIComponent(bill.public_token) + '&print=1', '_blank');
    }
    return false;
  }

  async function finalizeBill(mode) {
    const wantsPrint = mode === 'generate';
    if (state.busy || state.locked) return;
    error('');

    const totals = computeTotals();
    if (!validateCart(totals)) return;

    if (state.payment === 'split') {
      readSplit();
      const allocated = Object.keys(state.split).reduce((sum, key) => sum + (Number(state.split[key]) || 0), 0);
      if (Math.abs(allocated - totals.total) > 0.5) {
        error('Split payments must add up to ' + money(totals.total) + '.');
        return;
      }
    }

    state.busy = true;
    const button = wantsPrint ? $('generate-bill-btn') : $('save-order-btn');
    const originalLabel = button ? button.innerHTML : '';
    if (button) {
      button.disabled = true;
      button.textContent = wantsPrint ? 'Preparing bill…' : 'Saving bill…';
    }
    const generateButton = $('generate-bill-btn');
    if (generateButton) generateButton.disabled = true;

    try {
      // Every bill belongs to an order so the token is stored once and can be
      // printed on the bill, every KOT and the order history. When the device
      // is offline the order is skipped entirely: the bill is queued with its
      // original client token and receives its number on sync.
      let order = state.activeOrder || null;
      if (window.db.isOnline()) {
        try {
          order = await persistOrder('open', true);
        } catch (orderError) {
          if (!isTransientError(orderError)) throw orderError;
          order = state.activeOrder || null;
        }
      }

      const payload = buildPayload(totals, order);
      let bill = null;

      if (window.db.isOnline()) {
        try {
          bill = await window.db.createBillAtomic(payload);
        } catch (createError) {
          if (!isTransientError(createError)) throw createError;
          bill = null;
        }
      }

      if (!bill) {
        await queueCurrentBill(payload, wantsPrint);
        return;
      }

      // Print status is descriptive only and never touches totals, stock or
      // payments. It is applied after create so a retry can never create a
      // second bill or downgrade a bill that is already printed.
      const nextStatus = wantsPrint ? 'requested' : 'saved';
      try {
        await window.db.setBillPrintStatus(bill.id, nextStatus);
        bill.print_status = nextStatus;
      } catch (_) {
        bill.print_status = bill.print_status || nextStatus;
      }

      state.lastBill = bill;
      state.pendingClientToken = null;
      state.orderStatus = 'billed';
      state.locked = true;
      if (bill.token_no != null) state.tokenNo = bill.token_no;
      if (bill.business_date) state.businessDate = bill.business_date;
      showSuccess(bill, wantsPrint);
      refreshNextBill();
      refreshHeldCount();

      // Success-only printer sound; never played on a failed save.
      if (window.NariusSounds) window.NariusSounds.playBillPrinter();

      if (wantsPrint) startBillPrint(bill);

      toast(
        'Bill No. ' + bill.bill_no + ' ' + (wantsPrint ? 'saved and sent to print' : 'saved as unprinted') +
        ' · Token ' + formatToken(bill.token_no),
        'success'
      );
    } catch (err) {
      error('Bill was not saved: ' + (err.message || 'unknown error') + '. Your cart is safe — try again.');
      toast('Bill could not be saved. Cart kept.', 'error');
    } finally {
      state.busy = false;
      if (generateButton) generateButton.disabled = false;
      if (button && !state.locked) {
        button.disabled = false;
        button.innerHTML = originalLabel;
      }
    }
  }

  // ------------------------------------------------------- offline finalize

  function setBillActionsEnabled(enabled, reason) {
    ['print-bill-btn', 'pdf-bill-btn', 'whatsapp-bill-btn', 'copy-link-btn'].forEach((id) => {
      const btn = $(id);
      if (!btn) return;
      btn.disabled = !enabled;
      btn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
      btn.title = enabled ? '' : reason;
    });
  }

  async function queueCurrentBill(payload, wantsPrint) {
    await window.db.queueBill(payload);
    state.pendingClientToken = payload.client_token;
    state.willPrintQueued = Boolean(wantsPrint);
    state.lastBill = null;
    state.locked = true;
    state.orderStatus = 'pending_sync';
    showQueuedSuccess(payload, wantsPrint);
    toast('Saved on this device. It will sync when the connection returns.', 'info');
    // A brief network drop often clears immediately; nudge one background try.
    if (window.db.isOnline()) {
      window.db.syncOfflineData().catch((error) => console.warn('Queued bill sync failed', error));
    }
  }

  function showQueuedSuccess(payload, willPrint) {
    const cart = $('pos-cart');
    if (cart) cart.classList.add('locked');
    const panel = $('bill-success');
    if (panel) panel.hidden = false;
    const heading = $('success-heading');
    if (heading) {
      heading.textContent = 'Saved on this device · pending sync' +
        (willPrint ? ' · will print after sync' : '');
    }
    const number = $('success-bill-no');
    if (number) number.textContent = 'Pending';
    const token = $('success-token');
    if (token) token.textContent = '—';
    const status = $('success-status');
    if (status) {
      status.textContent = window.db.isOnline() ? 'Uploading…' : 'Waiting for connection';
      status.dataset.status = 'pending';
    }
    const label = $('next-bill-label');
    if (label) label.textContent = 'After sync';
    setBillActionsEnabled(false, 'Available once the server confirms this bill.');
    const bar = $('mobile-cart-bar');
    if (bar) bar.classList.remove('has-items');
    const kotButton = $('print-kot-btn');
    if (kotButton) kotButton.hidden = true;
    closeMobileCart();
    document.dispatchEvent(new CustomEvent('narius:bill-queued', {
      detail: { client_token: payload.client_token, total_amount: payload.total_amount, willPrint }
    }));
  }

  // Once the queue confirms the bill, replace the pending panel with the real
  // bill number, token and working print/PDF/share actions.
  async function reconcileQueuedBill() {
    const token = state.pendingClientToken;
    if (!token) return;
    let row = null;
    try {
      const rows = await window.db.listQueuedBills();
      row = rows.find((entry) => entry.id === token) || null;
    } catch (_) {
      return;
    }
    if (!row) return;

    if (row.status === 'failed') {
      const status = $('success-status');
      if (status) {
        status.textContent = row.conflict ? 'Needs review · tap Sync status' : 'Sync failed · tap Sync status';
        status.dataset.status = 'failed';
      }
      return;
    }
    if (row.status !== 'synced' || !row.server_bill_id) return;

    try {
      const bill = await window.db.getBillFull(row.server_bill_id);
      if (!bill) return;
      try {
        await window.db.setBillPrintStatus(bill.id, 'saved');
        bill.print_status = 'saved';
      } catch (_) {
        bill.print_status = bill.print_status || 'saved';
      }
      state.pendingClientToken = null;
      state.willPrintQueued = false;
      state.lastBill = bill;
      state.orderStatus = 'billed';
      state.locked = true;
      if (bill.token_no != null) state.tokenNo = bill.token_no;
      if (bill.business_date) state.businessDate = bill.business_date;
      setBillActionsEnabled(true, '');
      showSuccess(bill, false);
      toast('Offline bill synced · Bill No. ' + bill.bill_no + ' · Token ' + formatToken(bill.token_no), 'success');
      refreshNextBill();
      refreshHeldCount();
      await window.db.acknowledgeQueuedBill(row.id);
    } catch (error) {
      console.warn('Could not load the synced bill', error);
    }
  }

  // ------------------------------------------------------------ sync panel

  async function openSyncPanel() {
    let rows = [];
    try {
      rows = await window.db.listQueuedBills();
    } catch (_) {
      rows = [];
    }
    const userId = window.db.getCurrentUserId();
    rows = rows
      .filter((row) => !row.user_id || !userId || row.user_id === userId)
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

    const labels = { pending: 'Pending', syncing: 'Syncing', synced: 'Synced', failed: 'Failed' };
    const list = rows.length
      ? rows.map((row) => {
          const total = Number(row.payload && row.payload.total_amount) || 0;
          const customer = (row.payload && row.payload.customer_name) || 'Walk-in';
          const when = new Date(row.created_at).toLocaleString('en-IN', {
            day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
          });
          return '<div class="sync-row">' +
            '<div class="sync-row-main"><strong>' + money(total) + ' · ' + esc(customer) + '</strong>' +
            '<span class="badge">' + esc(labels[row.status] || row.status) + '</span>' +
            '<p class="text-muted">' + esc(when) +
            (row.server_bill_no != null ? ' · Bill No. ' + esc(row.server_bill_no) : '') + '</p>' +
            (row.last_error ? '<p class="field-error">' + esc(row.last_error) + '</p>' : '') +
            '</div><div class="sync-row-actions">' +
            (row.status === 'failed'
              ? '<button class="btn btn-outline btn-small" data-sync-retry="' + esc(row.id) + '">Retry</button>'
              : '') +
            (row.status === 'synced'
              ? '<button class="btn btn-ghost btn-small" data-sync-clear="' + esc(row.id) + '">Clear</button>'
              : '') +
            '</div></div>';
        }).join('')
      : '<p class="empty-state">No bills are waiting to sync.</p>';

    openModal(
      '<div class="modal-head"><div><h2>Offline bills</h2>' +
      '<p>Bills saved on this device while the connection was down. Nothing is lost.</p></div>' +
      '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
      '<div class="sync-list">' + list + '</div>' +
      '<div class="modal-foot"><button type="button" class="btn btn-ghost" data-modal-close>Close</button>' +
      '<button type="button" class="btn btn-primary" id="sync-now-btn">Sync now</button></div>',
      {
        after: (root) => {
          root.querySelector('#sync-now-btn')?.addEventListener('click', async (event) => {
            const btn = event.currentTarget;
            btn.disabled = true;
            btn.textContent = 'Syncing…';
            try {
              const result = await window.db.syncOfflineData({ force: true });
              toast(
                result.failed ? 'Sync finished · some bills need attention.' : 'Sync finished.',
                result.failed ? 'error' : 'success'
              );
            } catch (err) {
              toast('Could not sync: ' + (err.message || err), 'error');
            }
            closeModal();
            openSyncPanel();
          });
          root.querySelectorAll('[data-sync-retry]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              try {
                await window.db.retryQueuedBill(btn.dataset.syncRetry);
                await window.db.syncOfflineData({ force: true });
              } catch (err) {
                toast('Could not retry: ' + (err.message || err), 'error');
              }
              closeModal();
              openSyncPanel();
            });
          });
          root.querySelectorAll('[data-sync-clear]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              try { await window.db.acknowledgeQueuedBill(btn.dataset.syncClear); } catch (_) {}
              closeModal();
              openSyncPanel();
            });
          });
        }
      }
    );
  }

  // ------------------------------------------------------------- fullscreen

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function toggleFullscreen() {
    const root = document.documentElement;
    try {
      if (fullscreenElement()) {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit) exit.call(document);
        return;
      }
      const request = root.requestFullscreen || root.webkitRequestFullscreen;
      if (!request) {
        toast('Fullscreen is not available in this browser.', 'error');
        return;
      }
      const result = request.call(root);
      if (result && typeof result.catch === 'function') {
        result.catch(() => toast('Fullscreen was blocked by the browser.', 'error'));
      }
    } catch (_) {
      toast('Fullscreen is not available in this browser.', 'error');
    }
  }

  function syncFullscreenButton() {
    const btn = $('fullscreen-toggle');
    if (!btn) return;
    const active = Boolean(fullscreenElement());
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.title = active ? 'Exit fullscreen' : 'Fullscreen';
    const label = btn.querySelector('.fullscreen-label');
    if (label) label.textContent = active ? 'Exit' : 'Fullscreen';
  }

  // Hold writes only an order. No bill, payment, stock movement or revenue is
  // created until the order is resumed and a bill is generated from it.
  async function holdOrder() {
    if (state.busy || state.locked) return;
    error('');
    const totals = computeTotals();
    if (!validateCart(totals)) return;

    state.busy = true;
    const button = $('hold-order-btn');
    const originalLabel = button ? button.innerHTML : '';
    if (button) {
      button.disabled = true;
      button.textContent = 'Holding…';
    }
    try {
      const order = await persistOrder('held', false);
      const tokenText = order.token_no != null ? ' · Token ' + formatToken(order.token_no) : '';
      toast('Order #' + order.order_no + ' held' + tokenText + '. Resume it any time.', 'success');
      state.locked = false;
      await resetSession(true);
      refreshHeldCount();
    } catch (err) {
      error('Order was not held: ' + (err.message || 'unknown error'));
      toast('Order could not be held.', 'error');
    } finally {
      state.busy = false;
      if (button) {
        button.disabled = false;
        button.innerHTML = originalLabel;
      }
    }
  }

  function showSuccess(bill, willPrint) {
    const cart = $('pos-cart');
    if (cart) cart.classList.add('locked');
    const panel = $('bill-success');
    if (panel) panel.hidden = false;
    const heading = $('success-heading');
    if (heading) heading.textContent = willPrint ? 'Bill saved · printing' : 'Bill saved · unprinted';
    setBillActionsEnabled(true, '');
    const number = $('success-bill-no');
    if (number) number.textContent = String(bill.bill_no);
    const token = $('success-token');
    if (token) token.textContent = formatToken(bill.token_no);
    renderSuccessStatus(bill);
    const label = $('next-bill-label');
    if (label) label.textContent = String(Number(bill.bill_no) + 1);
    const bar = $('mobile-cart-bar');
    if (bar) bar.classList.remove('has-items');
    const kotButton = $('print-kot-btn');
    if (kotButton) kotButton.hidden = !state.lastKot;
    renderToken();
    closeMobileCart();
  }

  async function resetSession(force) {
    if (!force && !state.locked && (state.cart.length || state.activeOrder)) {
      const discard = await confirmDialog({
        title: 'Start a new bill?',
        message: 'The current cart and any unsaved order details will be discarded.',
        confirmLabel: 'Discard and start new',
        cancelLabel: 'Keep current bill',
        danger: true
      });
      if (!discard) return;
    }
    state.cart = [];
    state.customer = { id: null, name: '', phone: '' };
    state.lookupCustomer = null;
    state.payment = 'cash';
    state.split = { cash: 0, upi: 0, card: 0, credit: 0 };
    state.discountType = 'fixed';
    state.discountValue = 0;
    state.notes = '';
    state.clientToken = newToken();
    state.orderClientToken = newToken();
    state.orderType = 'dine_in';
    state.tableNo = '';
    state.kitchenNotes = '';
    state.activeOrder = null;
    state.orderStatus = 'open';
    state.lastKot = null;
    state.busy = false;
    state.kotBusy = false;
    state.locked = false;
    state.lastBill = null;
    state.pendingClientToken = null;
    state.willPrintQueued = false;
    state.tokenNo = null;
    state.businessDate = null;

    ['customer-name', 'customer-phone', 'bill-notes', 'table-no', 'kitchen-notes'].forEach((id) => {
      const el = $(id);
      if (el) el.value = '';
    });
    ['split-cash', 'split-upi', 'split-card', 'split-credit'].forEach((id) => {
      const el = $(id);
      if (el) el.value = '';
    });
    const discount = $('discount-input');
    if (discount) discount.value = '0';

    const panel = $('bill-success');
    if (panel) panel.hidden = true;
    setBillActionsEnabled(true, '');
    const cart = $('pos-cart');
    if (cart) cart.classList.remove('locked');
    const button = $('generate-bill-btn');
    if (button) {
      button.disabled = false;
      button.innerHTML = window.nariusIcon('billing', 18) + ' Generate Bill';
    }
    const saveButton = $('save-order-btn');
    if (saveButton) {
      saveButton.disabled = false;
      saveButton.textContent = 'Save';
    }
    const kotButton = $('print-kot-btn');
    if (kotButton) kotButton.hidden = true;
    hideSuggestions();
    renderCustomerLookup(null);
    error('');
    setPayment('cash');
    renderOrderType();
    renderDiscountUi();
    renderToken();
    renderActiveOrder();
    renderCart();
    refreshNextBill();
    $('product-search')?.focus();
  }

  async function refreshNextBill() {
    try {
      const { data } = await client().from('bill_sequences').select('last_number').maybeSingle();
      state.nextBill = (Number(data && data.last_number) || 0) + 1;
      const label = $('next-bill-label');
      if (label) label.textContent = String(state.nextBill);
    } catch (_) {}
  }

  // ------------------------------------------------------------ mobile cart

  function openMobileCart() {
    const cart = $('pos-cart');
    if (!cart) return;
    cart.classList.add('mobile-open');
    let overlay = document.querySelector('.cart-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'cart-overlay';
      document.body.appendChild(overlay);
      overlay.addEventListener('click', closeMobileCart);
    }
    overlay.classList.add('active');
  }

  function closeMobileCart() {
    $('pos-cart')?.classList.remove('mobile-open');
    document.querySelector('.cart-overlay')?.classList.remove('active');
  }

  // ----------------------------------------------------------- billing nav

  function setPosNav(open) {
    document.body.classList.toggle('pos-nav-open', open);
    const toggle = $('pos-nav-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    document.querySelector('.overlay-backdrop')?.classList.toggle('active', open);
  }

  function closePosNav() { setPosNav(false); }

  // ------------------------------------------------------------ bill actions

  function billUrl(bill) {
    return new URL('bill.html?token=' + encodeURIComponent(bill.public_token), location.href).href;
  }

  async function printBill() {
    if (!state.lastBill) return;
    const width = Number(state.profile && state.profile.receipt_width) || 80;
    const bill = state.lastBill;
    // Reprints from the success panel follow the same status trail as the
    // original print: requested, then printed once the dialog is launched.
    try {
      await window.db.setBillPrintStatus(bill.id, 'requested');
      bill.print_status = 'requested';
      renderSuccessStatus(bill);
    } catch (_) {}
    if (window.NariusPrint && window.NariusPrint.printReceipt) {
      const printed = window.NariusPrint.printReceipt(bill, state.profile, {
        width,
        onPrinted: () => markBillPrinted(bill)
      });
      if (printed) return;
    }
    // Fallback: open the customer bill page, which prints itself once the
    // logo and QR are ready.
    window.open('bill.html?token=' + encodeURIComponent(bill.public_token) + '&print=1', '_blank');
  }

  async function downloadPdf() {
    if (!state.lastBill) return;
    try {
      await window.generatePDFInvoice(state.lastBill, {
        width: Number(state.profile && state.profile.receipt_width) || 80,
        profile: state.profile
      });
      toast('PDF downloaded.', 'success');
    } catch (err) {
      toast('Could not create PDF: ' + err.message, 'error');
    }
  }

  async function copyLink() {
    if (!state.lastBill) return;
    const url = billUrl(state.lastBill);
    try {
      await navigator.clipboard.writeText(url);
      toast('Bill link copied.', 'success');
    } catch (_) {
      openModal(
        '<div class="modal-head"><div><h2>Copy bill link</h2>' +
        '<p>Clipboard access is blocked. Select the link and copy it manually.</p></div>' +
        '<button type="button" class="icon-btn" data-modal-close aria-label="Close">' + window.nariusIcon('close', 18) + '</button></div>' +
        '<div class="field"><label for="bill-link-value">Bill link</label>' +
        '<input type="text" id="bill-link-value" readonly value="' + esc(url) + '"></div>' +
        '<div class="modal-foot"><button type="button" class="btn btn-primary" data-modal-close>Done</button></div>',
        {
          after: (root) => {
            const input = root.querySelector('#bill-link-value');
            if (input) {
              input.focus();
              input.select();
            }
          }
        }
      );
    }
  }

  async function shareWhatsApp() {
    if (!state.lastBill) return;
    if (state.lastBill.pending_sync) {
      toast('This bill has not synced yet. Share it once the server confirms it.', 'error');
      return;
    }
    if (typeof window.shareBillPdf !== 'function') {
      toast('Sharing helper did not load.', 'error');
      return;
    }
    try {
      const result = await window.shareBillPdf(state.lastBill.customer_phone, state.lastBill);
      if (result && result.shared === 'file') {
        toast('Bill PDF shared.', 'success');
      } else if (result && result.shared === 'cancelled') {
        toast('Sharing cancelled. Nothing was sent.', 'info');
      } else if (result && result.downloaded) {
        toast('PDF downloaded. WhatsApp opened — attach the PDF to the chat.', 'info');
      } else if (result && result.linkOpened === false) {
        toast('The PDF could not be attached and the WhatsApp window was blocked. Allow pop-ups and try again.', 'error');
      } else {
        toast('WhatsApp opened with the secure bill link. This browser cannot attach the PDF directly.', 'info');
      }
    } catch (err) {
      toast('Could not share the bill: ' + (err.message || err), 'error');
    }
  }

  function printLastKot() {
    if (!state.lastKot) return;
    const printed = window.NariusPrint.printKot(state.lastKot, state.profile, { width: 80, reprint: true });
    if (printed) window.db.markKotPrinted(state.lastKot.id).catch(() => {});
  }

  // ------------------------------------------------------------------ events

  function bindEvents() {
    $('product-search')?.addEventListener('input', (event) => {
      state.search = event.target.value || '';
      clearTimeout(state.productTimer);
      state.productTimer = setTimeout(renderProducts, 90);
    });

    $('category-filters')?.addEventListener('click', (event) => {
      const chip = event.target.closest('[data-filter]');
      if (!chip) return;
      state.filter = chip.dataset.filter;
      renderCategoryFilters();
      renderProducts();
    });

    $('product-grid')?.addEventListener('click', (event) => {
      const card = event.target.closest('[data-product]');
      if (!card) return;
      const product = state.catalog.products.find((p) => String(p.id) === card.dataset.product);
      if (product) addProduct(product);
    });

    $('product-grid')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const card = event.target.closest('[data-product]');
      if (!card) return;
      event.preventDefault();
      const product = state.catalog.products.find((p) => String(p.id) === card.dataset.product);
      if (product) addProduct(product);
    });

    $('pinned-grid')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-pinned-product]');
      if (!button) return;
      const product = state.catalog.products.find((p) => String(p.id) === button.dataset.pinnedProduct);
      if (product) addProduct(product);
    });

    document.querySelectorAll('[data-accordion-toggle]').forEach((toggle) => {
      toggle.addEventListener('click', () => {
        const body = document.getElementById(toggle.getAttribute('aria-controls'));
        if (!body) return;
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(open));
        body.hidden = !open;
      });
    });

    $('cart-sheet-close')?.addEventListener('click', closeMobileCart);

    $('pos-nav-toggle')?.addEventListener('click', () => {
      setPosNav(!document.body.classList.contains('pos-nav-open'));
    });
    document.querySelector('.overlay-backdrop')?.addEventListener('click', closePosNav);
    document.querySelectorAll('#pos-sidebar a').forEach((link) => {
      link.addEventListener('click', closePosNav);
    });

    // Keep the bill totals compact on every screen. The breakup starts
    // collapsed so the order details above keep their height; tapping the
    // header reveals subtotal, tax and discount on demand.
    const breakup = $('summary-breakup');
    const breakupToggle = $('summary-breakup-toggle');
    if (breakup && breakupToggle) {
      const setBreakup = (open) => {
        breakup.hidden = !open;
        breakupToggle.setAttribute('aria-expanded', String(open));
        breakupToggle.classList.toggle('is-open', open);
      };
      setBreakup(false);
      breakupToggle.addEventListener('click', () => setBreakup(breakup.hidden));
    }

    $('discount-toggle')?.addEventListener('click', () => {
      const block = document.querySelector('.discount-block');
      const button = $('discount-toggle');
      if (!block || !button) return;
      const collapsed = block.classList.toggle('collapsed');
      button.textContent = collapsed ? 'Edit' : 'Hide';
      button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });

    $('order-type-toggle')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-order-type]');
      if (!button || state.locked) return;
      state.orderType = button.dataset.orderType === 'takeaway' ? 'takeaway' : 'dine_in';
      if (state.orderType === 'takeaway' && $('table-no')) $('table-no').value = '';
      renderOrderType();
    });

    $('cart-items')?.addEventListener('click', (event) => {
      const row = event.target.closest('[data-line]');
      if (!row) return;
      const lineId = row.dataset.line;
      if (event.target.closest('[data-inc]')) updateLine(lineId, (line) => { line.qty += 1; });
      else if (event.target.closest('[data-dec]')) updateLine(lineId, (line) => { line.qty -= 1; });
      else if (event.target.closest('[data-remove]')) updateLine(lineId, (line) => { line.qty = 0; });
      else if (event.target.closest('[data-addons]')) {
        const line = state.cart.find((l) => l.line_id === lineId);
        if (!line) return;
        const product = state.catalog.products.find((p) => String(p.id) === String(line.product_id));
        if (product) openProductModal(product, line);
        else openProductModal({
          id: line.product_id,
          name: line.name,
          category_name: '',
          selling_price: line.unit_price,
          gst_rate: line.tax_rate,
          addons: [],
          variants: []
        }, line);
      }
    });

    $('clear-cart-btn')?.addEventListener('click', async () => {
      if (state.locked) return;
      if (!state.cart.length) return;
      const clear = await confirmDialog({
        title: 'Clear this bill?',
        message: 'Every item will be removed from the current bill. This cannot be undone.',
        confirmLabel: 'Clear items',
        cancelLabel: 'Keep items',
        danger: true
      });
      if (!clear) return;
      state.cart = [];
      renderCart();
    });

    $('discount-type-toggle')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-discount-type]');
      if (!button || state.locked) return;
      state.discountType = button.dataset.discountType === 'percent' ? 'percent' : 'fixed';
      state.discountValue = 0;
      const input = $('discount-input');
      if (input) input.value = '0';
      renderDiscountUi();
      renderTotals();
    });

    $('discount-input')?.addEventListener('input', (event) => {
      state.discountValue = Number(event.target.value) || 0;
      renderTotals();
    });

    $('payment-methods')?.addEventListener('click', (event) => {
      const button = event.target.closest('[data-method]');
      if (button) setPayment(button.dataset.method);
    });

    ['split-cash', 'split-upi', 'split-card', 'split-credit'].forEach((id) => {
      $(id)?.addEventListener('input', readSplit);
    });

    $('customer-name')?.addEventListener('input', (event) => {
      state.customer.name = event.target.value;
      state.customer.id = null;
      const term = event.target.value.trim();
      clearTimeout(state.customerTimer);
      state.customerTimer = setTimeout(() => searchCustomer(term), 180);
    });

    $('customer-name')?.addEventListener('blur', () => {
      setTimeout(() => hideSuggestions('customer-suggestions'), 180);
    });

    $('customer-phone')?.addEventListener('input', (event) => {
      const raw = event.target.value;
      state.customer.phone = raw;
      state.customer.id = null;
      state.lookupCustomer = null;
      clearTimeout(state.phoneTimer);
      const normalised = normalisePhone(raw);
      if (normalised.length === 10) {
        renderCustomerLookup(null);
        state.phoneTimer = setTimeout(() => lookupPhone(raw), 220);
        return;
      }
      renderCustomerLookup(null);
      if (normalised.length >= 2) {
        state.phoneTimer = setTimeout(() => searchPhone(raw), 200);
      } else {
        hideSuggestions('phone-suggestions');
      }
    });

    $('customer-phone')?.addEventListener('blur', (event) => {
      setTimeout(() => hideSuggestions('phone-suggestions'), 180);
      if (normalisePhone(event.target.value).length === 10) lookupPhone(event.target.value);
    });

    ['customer-name', 'customer-phone'].forEach((id) => {
      $(id)?.addEventListener('keydown', (event) => {
        const box = $(id === 'customer-phone' ? 'phone-suggestions' : 'customer-suggestions');
        const items = box && !box.hidden ? Array.from(box.querySelectorAll('[data-customer]')) : [];
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (!items.length) return;
          event.preventDefault();
          const current = items.indexOf(document.activeElement);
          const step = event.key === 'ArrowDown' ? 1 : -1;
          const nextIndex = (current + step + items.length) % items.length;
          items[nextIndex].focus();
          return;
        }
        if (event.key !== 'Enter') return;
        const first = items.length ? items[0] : null;
        if (!first) return;
        event.preventDefault();
        first.click();
      });
    });

    $('generate-bill-btn')?.addEventListener('click', () => finalizeBill('generate'));
    $('send-kot-btn')?.addEventListener('click', () => sendKotInternal({}));
    $('hold-order-btn')?.addEventListener('click', holdOrder);
    $('save-order-btn')?.addEventListener('click', () => finalizeBill('save'));
    $('held-orders-btn')?.addEventListener('click', openHeldOrders);
    $('active-order-close')?.addEventListener('click', () => resetSession(false));

    $('new-bill-btn')?.addEventListener('click', () => resetSession(false));
    $('new-bill-top')?.addEventListener('click', () => resetSession(false));
    $('print-bill-btn')?.addEventListener('click', printBill);
    $('pdf-bill-btn')?.addEventListener('click', downloadPdf);
    $('copy-link-btn')?.addEventListener('click', copyLink);
    $('whatsapp-bill-btn')?.addEventListener('click', shareWhatsApp);
    $('print-kot-btn')?.addEventListener('click', printLastKot);
    $('fullscreen-toggle')?.addEventListener('click', toggleFullscreen);
    $('sync-status')?.addEventListener('click', openSyncPanel);
    document.addEventListener('fullscreenchange', syncFullscreenButton);
    document.addEventListener('webkitfullscreenchange', syncFullscreenButton);
    window.addEventListener('narius:sync-status', () => {
      reconcileQueuedBill().catch(() => {});
    });

    $('mobile-cart-bar')?.addEventListener('click', () => {
      if ($('pos-cart')?.classList.contains('mobile-open')) closeMobileCart();
      else openMobileCart();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeModal();
        closeMobileCart();
        closePosNav();
        hideSuggestions();
      }
      if (event.target.matches('input, textarea, select')) return;
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        $('product-search')?.focus();
      }
      if (event.key === 'c' || event.key === 'C') {
        event.preventDefault();
        $('customer-phone')?.focus();
      }
    });

    $('product-search')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const first = $('product-grid')?.querySelector('[data-product]');
      if (first) first.click();
    });

    window.addEventListener('beforeunload', (event) => {
      if (!state.locked && (state.cart.length || state.activeOrder)) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  // -------------------------------------------------------------------- init

  document.addEventListener('DOMContentLoaded', async () => {
    const user = window.initProtectedPage ? await window.initProtectedPage() : null;
    if (!user) return;

    state.clientToken = newToken();
    state.orderClientToken = newToken();
    window.db.updateOfflineStatus();
    bindEvents();
    syncFullscreenButton();
    window.db.refreshSyncStatus();
    window.db.syncOfflineData().catch((error) => console.warn('Queued bill sync failed', error));
    setPayment('cash');
    renderOrderType();
    renderDiscountUi();

    try {
      const [catalog, profile] = await Promise.all([
        window.db.getCatalog(),
        window.db.getBusinessProfile().catch(() => null)
      ]);
      state.catalog = catalog;
      state.profile = profile;
      const hint = $('customer-hint');
      if (hint) {
        hint.textContent = !profile || profile.allow_walkin !== false
          ? 'Walk-in allowed'
          : 'Phone required';
      }
      renderCategoryFilters();
      renderProducts();
      renderCart();
      renderToken();
      refreshNextBill();
      refreshHeldCount();

      const params = new URLSearchParams(location.search);
      const resumeId = params.get('order');
      if (resumeId) await resumeOrder(resumeId);
    } catch (err) {
      $('product-grid').innerHTML = '<p class="empty-state">Could not load products: ' + esc(err.message) + '</p>';
      toast('Could not load products: ' + err.message, 'error');
    }
  });
})();
