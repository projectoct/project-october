// ============================================================================
// NARIUS By Abhinash - Dashboard
// ============================================================================

(function () {
  'use strict';

  const money = (value) => {
    const n = Number(value) || 0;
    return (n < 0 ? '-₹' : '₹') + Math.abs(n).toFixed(2);
  };

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const user = window.initProtectedPage ? await window.initProtectedPage() : null;
    if (!user) return;

    const container = document.getElementById('recent-sales-container');

    try {
      const [bills, customers, products, expenses] = await Promise.all([
        window.db.getBills(),
        window.db.getCustomers(),
        window.db.getProducts(true),
        window.db.getExpenses()
      ]);

      const totalSales = bills.reduce((sum, bill) => sum + (bill.voided_at ? 0 : (Number(bill.total_amount) || 0)), 0);
      const activeBills = bills.filter((bill) => !bill.voided_at);
      const outstanding = customers.reduce((sum, customer) => sum + (Number(customer.outstanding_balance) || 0), 0);
      const lowStock = products.filter((p) => p.is_active !== false && p.track_inventory === true &&
        (Number(p.stock_quantity) || 0) <= (Number(p.min_stock_level) || 0));

      setText('stat-sales', money(totalSales));
      setText('stat-bills', String(activeBills.length));
      setText('stat-customers', String(customers.length));
      setText('stat-outstanding', money(outstanding));

      const pending = await window.db.pendingBillCount();
      const syncNote = document.getElementById('sync-note');
      if (syncNote) {
        syncNote.textContent = pending
          ? pending + ' bill(s) waiting to sync'
          : (window.db.isOnline() ? 'All data synced' : 'Offline');
      }

      const lowStockNote = document.getElementById('low-stock-note');
      if (lowStockNote) {
        lowStockNote.textContent = lowStock.length
          ? lowStock.length + ' product(s) at or below minimum stock'
          : 'Stock levels look healthy';
      }

      const expensesNote = document.getElementById('expenses-note');
      if (expensesNote) {
        const monthStart = new Date();
        monthStart.setDate(1);
        monthStart.setHours(0, 0, 0, 0);
        const monthTotal = expenses
          .filter((e) => new Date(e.expense_date || e.created_at) >= monthStart)
          .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
        expensesNote.textContent = money(monthTotal) + ' this month';
      }

      if (!container) return;

      if (!activeBills.length) {
        container.innerHTML = '<p class="empty-state">No sales yet. Start billing!</p>';
        return;
      }

      const rows = activeBills.slice(0, 10).map((bill) => {
        const status = String(bill.payment_status || 'pending');
        const badge = status === 'paid' ? 'badge-success' : (status === 'partial' ? 'badge-warning' : 'badge-danger');
        return '<tr>' +
          '<td><strong>' + escapeHtml(bill.bill_no != null ? bill.bill_no : bill.bill_number) + '</strong></td>' +
          '<td>' + escapeHtml(bill.customer_name || 'Walk-in') + '</td>' +
          '<td>' + new Date(bill.created_at || bill.bill_date || Date.now()).toLocaleDateString() + '</td>' +
          '<td>' + money(bill.total_amount) + '</td>' +
          '<td><span class="badge ' + badge + '">' + escapeHtml(status) + '</span></td>' +
          '</tr>';
      }).join('');

      container.innerHTML =
        '<table class="data-table"><thead><tr><th>Bill #</th><th>Customer</th><th>Date</th><th>Amount</th><th>Status</th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table>';
    } catch (error) {
      console.error('Dashboard error', error);
      if (container) {
        container.innerHTML = '<p class="empty-state">Could not load dashboard data: ' + escapeHtml(error.message) + '</p>';
      }
    }
  });
})();
