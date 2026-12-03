// ============================================================================
// NARIUS By Abhinash - Dashboard
// Real Supabase records only. Bounded date windows and paged queries keep this
// page fast even after thousands of historical bills.
// ============================================================================

(function () {
  'use strict';

  const money = (value) => {
    const n = Number(value) || 0;
    return (n < 0 ? '-₹' : '₹') + Math.abs(n).toFixed(2);
  };

  const shortMoney = (value) => {
    const n = Number(value) || 0;
    if (Math.abs(n) >= 100000) return '₹' + (n / 100000).toFixed(1) + 'L';
    if (Math.abs(n) >= 1000) return '₹' + (n / 1000).toFixed(1) + 'k';
    return '₹' + Math.round(n);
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

  const startOfDay = (date) => {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  };

  const addDays = (date, days) => {
    const d = new Date(date);
    d.setDate(d.getDate() + days);
    return d;
  };

  const startOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);

  const isoDate = (date) => {
    const d = new Date(date);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  const paymentLabel = (method) => {
    const map = { cash: 'Cash', upi: 'UPI', card: 'Card', credit: 'Credit', split: 'Split', other: 'Other' };
    return map[method] || (method ? String(method).charAt(0).toUpperCase() + String(method).slice(1) : 'Other');
  };

  function barList(rows, emptyMessage) {
    if (!rows.length) return '<div class="dash-empty">' + escapeHtml(emptyMessage) + '</div>';
    const max = Math.max.apply(null, rows.map((row) => row.value).concat([1]));
    return '<div class="dash-bars">' + rows.map((row) =>
      '<div class="dash-bar-row"><span>' + escapeHtml(row.label) + '</span>' +
      '<div class="dash-bar-track"><div class="dash-bar-fill" style="width:' + Math.max(2, Math.round((row.value / max) * 100)) + '%"></div></div>' +
      '<strong>' + escapeHtml(row.display || shortMoney(row.value)) + '</strong></div>'
    ).join('') + '</div>';
  }

  function empty(message) {
    return '<p class="empty-state">' + escapeHtml(message) + '</p>';
  }

  document.addEventListener('DOMContentLoaded', async () => {
    const user = window.initProtectedPage ? await window.initProtectedPage() : null;
    if (!user) return;

    const container = document.getElementById('recent-sales-container');

    try {
      const now = new Date();
      const today = startOfDay(now);
      const tomorrow = addDays(today, 1);
      const monthStart = startOfMonth(now);
      const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
      const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const rangeStart = addDays(today, -13);
      const trendStart = new Date(now.getFullYear(), now.getMonth() - 5, 1);

      const [rangeBills, recentPage, customers, products, expenses] = await Promise.all([
        window.db.getBillsForRange(trendStart.toISOString(), tomorrow.toISOString()),
        window.db.getBillsPage({ page: 1, pageSize: 8 }).catch(() => ({ rows: [] })),
        window.db.getCustomers().catch(() => []),
        window.db.getProducts(true).catch(() => []),
        window.db.getExpenses().catch(() => [])
      ]);

      const active = rangeBills.filter((bill) => !bill.voided_at);
      const todayBills = active.filter((bill) => {
        const t = new Date(bill.created_at);
        return t >= today && t < tomorrow;
      });
      const monthBills = active.filter((bill) => {
        const t = new Date(bill.created_at);
        return t >= monthStart && t < nextMonth;
      });
      const prevMonthBills = active.filter((bill) => {
        const t = new Date(bill.created_at);
        return t >= prevMonthStart && t < monthStart;
      });

      const todaySales = todayBills.reduce((sum, bill) => sum + (Number(bill.total_amount) || 0), 0);
      const monthSales = monthBills.reduce((sum, bill) => sum + (Number(bill.total_amount) || 0), 0);
      const prevSales = prevMonthBills.reduce((sum, bill) => sum + (Number(bill.total_amount) || 0), 0);
      const monthAov = monthBills.length ? monthSales / monthBills.length : 0;
      const outstanding = customers.reduce((sum, customer) => sum + (Number(customer.outstanding_balance) || 0), 0);

      setText('dash-today-sales', money(todaySales));
      setText('dash-today-meta', todayBills.length
        ? todayBills.length + ' bill(s) · average ' + money(todaySales / todayBills.length)
        : 'No completed bills yet today.');
      setText('dash-month-sales', money(monthSales));
      setText('dash-month-delta', prevSales > 0
        ? (monthSales >= prevSales ? '▲ ' : '▼ ') + Math.abs(Math.round(((monthSales - prevSales) / prevSales) * 100)) + '% vs last month'
        : 'First month of data');
      setText('dash-month-bills', String(monthBills.length));
      setText('dash-month-bills-note', monthBills.length ? 'Completed bills' : 'No bills yet');
      setText('dash-aov', money(monthAov));
      setText('dash-outstanding', money(outstanding));
      setText('dash-outstanding-note', customers.length ? customers.length + ' customer(s)' : 'No customers yet');

      // ---------------------------------------------------------- trend
      const trendWrap = document.getElementById('dash-trend');
      const buckets = {};
      active.forEach((bill) => {
        const t = new Date(bill.created_at);
        if (t < rangeStart || t >= tomorrow) return;
        const key = isoDate(t);
        buckets[key] = (buckets[key] || 0) + (Number(bill.total_amount) || 0);
      });
      const keys = [];
      for (let i = 0; i < 14; i++) keys.push(isoDate(addDays(rangeStart, i)));
      const values = keys.map((key) => buckets[key] || 0);
      const maxTrend = Math.max.apply(null, values.concat([1]));
      const trendTotal = values.reduce((sum, value) => sum + value, 0);
      setText('dash-trend-total', shortMoney(trendTotal));
      if (trendWrap) {
        if (!trendTotal) {
          trendWrap.innerHTML = '<div class="dash-empty">No completed sales in the last 14 days.</div>';
        } else {
          trendWrap.innerHTML = '<div class="dash-trend">' + keys.map((key, index) => {
            const date = new Date(key + 'T00:00:00');
            const label = date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
            const value = values[index];
            return '<div class="dash-trend-col" title="' + escapeHtml(label + ': ' + money(value)) + '">' +
              '<div class="dash-trend-bar" style="height:' + (value ? Math.max(4, Math.round((value / maxTrend) * 120)) : 2) + 'px"></div>' +
              '<span>' + escapeHtml(label) + '</span></div>';
          }).join('') + '</div>';
        }
      }

      // ------------------------------------------------------- payments
      const methodTotals = {};
      monthBills.forEach((bill) => {
        const split = bill.payment_details && bill.payment_details.split;
        if (bill.payment_method === 'split' && split && typeof split === 'object') {
          Object.keys(split).forEach((method) => {
            const amount = Number(split[method]) || 0;
            if (amount > 0) methodTotals[method] = (methodTotals[method] || 0) + amount;
          });
        } else {
          const method = bill.payment_method || 'other';
          methodTotals[method] = (methodTotals[method] || 0) + (Number(bill.total_amount) || 0);
        }
      });
      const paymentRows = Object.keys(methodTotals)
        .map((method) => ({ label: paymentLabel(method), value: methodTotals[method] }))
        .sort((a, b) => b.value - a.value);
      const paymentsWrap = document.getElementById('dash-payments');
      if (paymentsWrap) paymentsWrap.innerHTML = barList(paymentRows, 'No payments recorded this month.');

      // --------------------------------------------------- top products
      const monthIds = monthBills.map((bill) => bill.id);
      let items = [];
      if (monthIds.length) {
        items = await window.db.getBillItemsForBills(monthIds).catch(() => []);
      }
      const productMap = {};
      items.forEach((item) => {
        const key = item.product_id || item.product_name || 'unknown';
        if (!productMap[key]) productMap[key] = { name: item.product_name || 'Item', qty: 0, revenue: 0 };
        productMap[key].qty += Number(item.quantity) || 0;
        productMap[key].revenue += Number(item.total) || 0;
      });
      const topProducts = Object.values(productMap)
        .sort((a, b) => b.revenue - a.revenue)
        .slice(0, 6)
        .map((row) => ({ label: row.name, value: row.revenue, display: shortMoney(row.revenue) + ' · ' + row.qty }));
      const topWrap = document.getElementById('dash-top-products');
      if (topWrap) topWrap.innerHTML = barList(topProducts, 'No item sales this month.');

      // ------------------------------------------------------- low stock
      const lowStock = products.filter((p) => p.is_active !== false && p.track_inventory === true &&
        (Number(p.stock_quantity) || 0) <= (Number(p.min_stock_level) || 0));
      const stockWrap = document.getElementById('dash-low-stock');
      if (stockWrap) {
        stockWrap.innerHTML = lowStock.length
          ? '<div class="dash-list">' + lowStock.slice(0, 6).map((p) =>
            '<div class="dash-list-row"><span>' + escapeHtml(p.name) +
            '<small>Minimum ' + (Number(p.min_stock_level) || 0) + '</small></span>' +
            '<strong>' + (Number(p.stock_quantity) || 0) + ' left</strong></div>').join('') + '</div>'
          : '<div class="dash-empty">Nothing needs restocking right now.</div>';
      }

      // ------------------------------------------------------- expenses
      const monthExpenses = expenses.filter((expense) => {
        const t = new Date(expense.expense_date || expense.created_at);
        return t >= monthStart && t < nextMonth;
      });
      const expenseTotal = monthExpenses.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
      const expenseWrap = document.getElementById('dash-expenses');
      if (expenseWrap) {
        expenseWrap.innerHTML = monthExpenses.length
          ? '<div class="dash-list"><div class="dash-list-row"><span>Total this month<small>' +
            monthExpenses.length + ' record(s)</small></span><strong>' + money(expenseTotal) + '</strong></div>' +
            '<div class="dash-list-row"><span>Net after expenses<small>Sales minus expenses</small></span><strong>' +
            money(monthSales - expenseTotal) + '</strong></div></div>'
          : '<div class="dash-empty">No expenses recorded this month.</div>';
      }

      // --------------------------------------------------- recent sales
      if (!container) return;
      const recent = (recentPage && recentPage.rows) || [];
      if (!recent.length) {
        container.innerHTML = empty('No sales yet. Start billing!');
        return;
      }
      const rows = recent.map((bill) => {
        const status = bill.voided_at ? 'cancelled' : String(bill.payment_status || 'pending');
        const badge = bill.voided_at ? 'badge-danger'
          : status === 'paid' ? 'badge-success'
          : (status === 'partial' || status === 'credit') ? 'badge-warning' : 'badge-info';
        return '<tr>' +
          '<td><strong>#' + escapeHtml(bill.bill_no != null ? bill.bill_no : bill.bill_number) + '</strong></td>' +
          '<td>' + escapeHtml(bill.customer_name || 'Walk-in') + '</td>' +
          '<td>' + new Date(bill.created_at || bill.bill_date || Date.now()).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) + '</td>' +
          '<td>' + money(bill.total_amount) + '</td>' +
          '<td><span class="badge ' + badge + '">' + escapeHtml(status) + '</span></td>' +
          '</tr>';
      }).join('');
      container.innerHTML =
        '<table class="data-table"><thead><tr><th>Bill</th><th>Customer</th><th>Date</th><th>Amount</th><th>Status</th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table>';
    } catch (error) {
      console.error('Dashboard error', error);
      if (container) {
        container.innerHTML = '<p class="empty-state">Could not load dashboard data: ' + escapeHtml(error.message) + '</p>';
      }
    }
  });
})();
