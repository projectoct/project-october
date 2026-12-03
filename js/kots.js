// ============================================================================
// NARIUS By Abhinash - Kitchen Order Ticket history
// ============================================================================

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  let kots = [];
  let profile = null;
  let filter = '';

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

  const statusLabel = (status) => ({
    new: 'New', preparing: 'Preparing', ready: 'Ready', completed: 'Completed', cancelled: 'Cancelled'
  }[status] || status);

  function itemCount(items) {
    return (items || []).reduce((sum, item) => sum + (Number(item.quantity || item.qty) || 0), 0);
  }

  function tokenText(value) {
    if (value == null || value === '') return '';
    const n = Number(value);
    return Number.isFinite(n) ? String(Math.trunc(n)).padStart(3, '0') : String(value);
  }

  function render() {
    const wrap = $('kots-list');
    if (!wrap) return;
    const rows = kots.filter((kot) => !filter || kot.status === filter);
    if (!rows.length) {
      wrap.innerHTML = '<p class="empty-state">No kitchen tickets' + (filter ? ' with this status' : ' yet') + '.</p>';
      return;
    }
    wrap.innerHTML = rows.map((kot) => {
      const type = kot.order_type === 'takeaway' ? 'Takeaway' : (kot.order_type === 'dine_in' ? 'Dine-in' : '');
      const token = tokenText(kot.token_no);
      const items = (kot.items || []).map((item) =>
        '<li><strong>' + Number(item.quantity || item.qty) + '×</strong> ' + esc(item.product_name) +
        (item.variant_name ? ' <em>(' + esc(item.variant_name) + ')</em>' : '') +
        ((item.addons || []).length ? ' <span class="text-muted">+' +
          esc((item.addons || []).map((a) => a.option || a.name).join(', ')) + '</span>' : '') +
        (item.note ? ' <span class="kot-note">' + esc(item.note) + '</span>' : '') + '</li>').join('');
      return '<div class="kot-card">' +
        '<div class="kot-card-head">' +
        '<div><strong>KOT #' + esc(kot.kot_no) + '</strong>' +
        (token ? ' <span class="token-badge">Token ' + esc(token) + '</span>' : '') +
        (Number(kot.batch_no) > 1 ? ' <span class="badge badge-warning">Additional · batch ' + Number(kot.batch_no) + '</span>' : '') +
        ' <span class="badge badge-' + esc(kot.status) + '">' + esc(statusLabel(kot.status)) + '</span></div>' +
        '<span class="text-muted">' + new Date(kot.created_at).toLocaleString('en-IN', {
          day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
        }) + '</span></div>' +
        '<div class="kot-card-meta">' + (type ? '<span>' + esc(type) + '</span>' : '') +
        (kot.table_no ? '<span>Table ' + esc(kot.table_no) + '</span>' : '') +
        (kot.customer_name ? '<span>' + esc(kot.customer_name) + '</span>' : '') +
        '<span>' + itemCount(kot.items) + ' item(s)</span>' +
        (Number(kot.print_count) > 0 ? '<span>Printed ' + Number(kot.print_count) + '×</span>' : '<span>Not printed</span>') +
        '</div>' +
        '<ul class="kot-item-list">' + (items || '<li>No items</li>') + '</ul>' +
        (kot.notes ? '<p class="kot-note-block">Kitchen note: ' + esc(kot.notes) + '</p>' : '') +
        '<div class="kot-card-actions">' +
        '<button class="btn btn-outline btn-small" data-print="' + esc(kot.id) + '">' +
        (Number(kot.print_count) > 0 ? 'Reprint' : 'Print') + '</button>' +
        ['preparing', 'ready', 'completed'].map((status) =>
          kot.status === status ? '' :
          '<button class="btn btn-ghost btn-small" data-status-set="' + esc(kot.id) + '" data-status="' + status + '">' +
          (status === 'preparing' ? 'Preparing' : status === 'ready' ? 'Ready' : 'Complete') + '</button>'
        ).join('') +
        '</div></div>';
    }).join('');

    wrap.querySelectorAll('[data-print]').forEach((button) => {
      button.addEventListener('click', async () => {
        const kot = kots.find((row) => row.id === button.dataset.print);
        if (!kot) return;
        const reprint = Number(kot.print_count) > 0;
        const printed = window.NariusPrint.printKot(kot, profile, { width: 80, reprint });
        if (printed) {
          try {
            const count = await window.db.markKotPrinted(kot.id);
            kot.print_count = count;
            render();
          } catch (_) {}
        }
      });
    });

    wrap.querySelectorAll('[data-status-set]').forEach((button) => {
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await window.db.setKotStatus(button.dataset.statusSet, button.dataset.status);
          await load();
          toast('KOT marked ' + statusLabel(button.dataset.status).toLowerCase() + '.', 'success');
        } catch (error) {
          toast('Could not update KOT: ' + error.message, 'error');
          button.disabled = false;
        }
      });
    });
  }

  async function load() {
    const wrap = $('kots-list');
    if (wrap) wrap.innerHTML = '<p class="empty-state">Loading…</p>';
    try {
      kots = await window.db.getKots({ limit: 200 });
      render();
    } catch (error) {
      if (wrap) wrap.innerHTML = '<p class="empty-state">Could not load kitchen tickets: ' + esc(error.message) + '</p>';
    }
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const user = window.initProtectedPage ? await window.initProtectedPage() : null;
    if (!user) return;
    window.db.updateOfflineStatus();
    profile = await window.db.getBusinessProfile().catch(() => null);

    document.querySelectorAll('[data-status]').forEach((button) => {
      button.addEventListener('click', () => {
        filter = button.dataset.status || '';
        document.querySelectorAll('[data-status]').forEach((b) => b.classList.toggle('active', b === button));
        render();
      });
    });
    $('kots-refresh')?.addEventListener('click', load);
    await load();
  });
})();
