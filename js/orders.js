// ============================================================================
// NARIUS By Abhinash - Orders / pending orders
// Unbilled orders are operational records only. They never add revenue.
// ============================================================================

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let orders = [];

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

  function itemCount(items) {
    return (items || []).reduce((sum, item) => sum + (Number(item.qty || item.quantity) || 0), 0);
  }

  function tokenText(value) {
    if (value == null || value === '') return '';
    const n = Number(value);
    return Number.isFinite(n) ? String(Math.trunc(n)).padStart(3, '0') : String(value);
  }

  function render(term) {
    const wrap = $('orders-list');
    if (!wrap) return;
    const search = String(term || '').trim().toLowerCase();
    const rows = orders.filter((order) => !search ||
      String(order.order_no || '').includes(search) ||
      String(order.table_no || '').toLowerCase().includes(search) ||
      String(order.customer_name || '').toLowerCase().includes(search) ||
      String(order.customer_phone || '').includes(search));

    if (!rows.length) {
      wrap.innerHTML = '<p class="empty-state">No held or saved orders' + (search ? ' match this search' : ' right now') + '.</p>';
      return;
    }

    wrap.innerHTML = rows.map((order) => {
      const type = order.order_type === 'takeaway' ? 'Takeaway' : 'Dine-in';
      const token = tokenText(order.token_no);
      const when = new Date(order.updated_at || order.created_at).toLocaleString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      return '<div class="held-order-card order-row-card">' +
        '<div class="held-order-main">' +
        '<div class="order-row-title"><strong>Order #' + esc(order.order_no) + '</strong>' +
        (token ? '<span class="token-badge">Token ' + esc(token) + '</span>' : '') +
        '<span class="badge ' + (order.status === 'held' ? 'badge-warning' : 'badge-info') + '">' +
        esc(order.status === 'held' ? 'Held' : 'Saved — no bill') + '</span></div>' +
        '<p>' + esc(type) + (order.table_no ? ' · Table ' + esc(order.table_no) : '') +
        (order.customer_name ? ' · ' + esc(order.customer_name) : '') +
        (order.customer_phone ? ' · ' + esc(order.customer_phone) : '') + '</p>' +
        '<p class="text-muted">' + itemCount(order.items) + ' item(s) · ' + money(order.total_amount) +
        ' · Updated ' + esc(when) + '</p>' +
        (order.kitchen_notes ? '<p class="text-muted">Kitchen: ' + esc(order.kitchen_notes) + '</p>' : '') +
        '</div>' +
        '<div class="held-order-actions">' +
        '<a class="btn btn-primary btn-small" href="billing.html?order=' + encodeURIComponent(order.id) + '">Resume &amp; bill</a>' +
        '<button class="btn btn-outline btn-small" data-remove="' + esc(order.id) + '">Remove</button>' +
        '</div></div>';
    }).join('');

    wrap.querySelectorAll('[data-remove]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!window.confirm('Remove this order? Its items will be discarded. This cannot be undone.')) return;
        try {
          await window.db.deleteOrder(button.dataset.remove);
          toast('Order removed.', 'success');
          await load();
        } catch (error) {
          toast('Could not remove order: ' + error.message, 'error');
        }
      });
    });
  }

  async function load() {
    const wrap = $('orders-list');
    if (wrap) wrap.innerHTML = '<p class="empty-state">Loading…</p>';
    try {
      orders = await window.db.getOrders({ openOnly: true, limit: 200 });
      render($('orders-search')?.value || '');
    } catch (error) {
      if (wrap) wrap.innerHTML = '<p class="empty-state">Could not load orders: ' + esc(error.message) + '</p>';
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const user = window.initProtectedPage ? await window.initProtectedPage() : null;
    if (!user) return;
    window.db.updateOfflineStatus();
    $('orders-search')?.addEventListener('input', (event) => render(event.target.value));
    $('orders-refresh')?.addEventListener('click', load);
    await load();
  });
})();
