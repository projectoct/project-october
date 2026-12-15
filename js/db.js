// ============================================================================
// NARIUS By Abhinash - Data layer
// Supabase is the single source of truth. Bill creation, bill numbering and
// customer upserts happen inside one atomic database function so two devices
// can never produce the same bill number or a duplicate bill.
// ============================================================================

(function () {
  'use strict';

  const DB_NAME = 'NARIUSBillDB';
  const DB_VERSION = 2;
  const BUCKET = 'business-assets';
  let dbPromise = null;

  const client = () => window.supabaseClient || window.supabase;

  function uid() {
    const user = window.getCurrentUser ? window.getCurrentUser() : null;
    return user ? user.id : null;
  }

  function requireUser() {
    const id = uid();
    if (!id) throw new Error('Not signed in. Please sign in again.');
    return id;
  }

  function uuid() {
    try {
      if (globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
    } catch (_) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function isOnline() {
    return typeof navigator === 'undefined' ? true : navigator.onLine;
  }

  // ------------------------------------------------------------- IndexedDB
  // Used only to stage a bill when the device is offline. Nothing is ever
  // treated as final until the database function returns a bill number.

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
      request.onupgradeneeded = (event) => {
        const database = event.target.result;
        if (!database.objectStoreNames.contains('pending_bills')) {
          database.createObjectStore('pending_bills', { keyPath: 'id' });
        }
        if (!database.objectStoreNames.contains('cache')) {
          database.createObjectStore('cache', { keyPath: 'key' });
        }
      };
    });
    return dbPromise;
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  async function idbPut(store, value) {
    const database = await openDb();
    const tx = database.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    await txDone(tx);
    return value;
  }

  async function idbGetAll(store) {
    const database = await openDb();
    const tx = database.transaction(store, 'readonly');
    const request = tx.objectStore(store).getAll();
    const rows = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
    await txDone(tx);
    return rows;
  }

  async function idbDelete(store, key) {
    const database = await openDb();
    const tx = database.transaction(store, 'readwrite');
    tx.objectStore(store).delete(key);
    await txDone(tx);
  }

  // -------------------------------------------------------------- status UI

  function updateOfflineStatus() {
    document.querySelectorAll('#offline-status').forEach((el) => {
      el.classList.toggle('offline', !isOnline());
      el.innerHTML = '<span class="status-dot' + (isOnline() ? '' : ' offline') + '"></span>' +
        (isOnline() ? 'Online' : 'Offline');
    });
  }

  // ------------------------------------------------------------------ bills

  async function getBills(limit) {
    const userId = requireUser();
    let query = client()
      .from('bills')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (limit) query = query.limit(limit);
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async function getBillItems(billId) {
    const { data, error } = await client()
      .from('bill_items')
      .select('*')
      .eq('bill_id', billId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function getBillFull(billId) {
    const { data, error } = await client().rpc('get_bill_full', { p_bill_id: billId });
    if (error) throw error;
    return data;
  }

  async function getPublicBill(token) {
    const clean = String(token || '').trim();
    if (!clean) throw new Error('Missing bill token.');
    const { data, error } = await client().rpc('get_public_bill', { p_token: clean });
    if (error) throw error;
    if (!data) throw new Error('This bill link is invalid or no longer available.');
    return data;
  }

  // All writes for one bill happen inside this single database transaction.
  async function createBillAtomic(payload) {
    const userId = requireUser();
    if (!isOnline()) {
      throw new Error('You are offline. Reconnect to generate the bill; your cart is kept.');
    }
    const body = {
      ...payload,
      user_id: userId,
      client_token: payload.client_token || uuid()
    };
    const { data, error } = await client().rpc('create_bill_atomic', { p_payload: body });
    if (error) throw error;
    return data;
  }

  async function updateBill(id, updates) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('bills')
      .update(updates)
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function deleteBill(id) {
    const userId = requireUser();
    const { error } = await client().from('bills').delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
  }

  // Paged sales history: only the columns the table needs, so a large history
  // never downloads every bill and every snapshot at once.
  async function getBillsPage(options) {
    const userId = requireUser();
    const o = options || {};
    const page = Math.max(1, Number(o.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(o.pageSize) || 25));
    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    let query = client()
      .from('bills')
      .select('id,bill_no,bill_number,token_no,business_date,created_at,bill_date,customer_name,customer_phone,total_amount,payment_method,payment_status,order_type,table_no,voided_at,void_reason,public_token,version,edited_at,print_status,printed_at', { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .range(from, to);

    if (o.status === 'active') query = query.is('voided_at', null);
    if (o.status === 'voided') query = query.not('voided_at', 'is', null);

    // Date range uses created_at so a bill appears on the day it was rung up.
    if (o.startIso) query = query.gte('created_at', o.startIso);
    if (o.endIso) query = query.lt('created_at', o.endIso);
    if (o.payment) query = query.eq('payment_method', o.payment);
    if (o.orderType) query = query.eq('order_type', o.orderType);
    if (o.printStatus === 'pending') query = query.in('print_status', ['unprinted', 'requested']);
    else if (o.printStatus) query = query.eq('print_status', o.printStatus);

    const term = String(o.search || '').trim();
    if (term) {
      const safe = term.replace(/[%,()*]/g, ' ').trim();
      const filters = ['bill_number.ilike.%' + safe + '%', 'customer_name.ilike.%' + safe + '%', 'customer_phone.ilike.%' + safe + '%'];
      if (/^\d+$/.test(safe)) {
        filters.push('bill_no.eq.' + Number(safe));
        filters.push('token_no.eq.' + Number(safe));
      }
      query = query.or(filters.join(','));
    }

    const { data, error, count } = await query;
    if (error) throw error;
    return { rows: data || [], total: count || 0, page, pageSize };
  }

  // Analytics reads a bounded date window and only the columns it aggregates.
  async function getBillsForRange(startIso, endIso) {
    const userId = requireUser();
    let query = client()
      .from('bills')
      .select('id,bill_no,token_no,business_date,created_at,customer_name,customer_phone,total_amount,subtotal,tax_amount,discount_amount,payment_method,payment_status,order_type,table_no,voided_at,void_reason,refund_amount,payment_details')
      .eq('user_id', userId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .order('created_at', { ascending: true });
    const { data, error } = await query.limit(20000);
    if (error) throw error;
    return data || [];
  }

  async function getActiveBillCount() {
    const userId = requireUser();
    const { count, error } = await client()
      .from('bills')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .is('voided_at', null);
    if (error) throw error;
    return count || 0;
  }

  async function getBillItemsForBills(ids) {
    const list = (ids || []).filter(Boolean);
    if (!list.length) return [];
    const rows = [];
    for (let i = 0; i < list.length; i += 100) {
      const chunk = list.slice(i, i + 100);
      const { data, error } = await client()
        .from('bill_items')
        .select('bill_id,product_id,product_name,quantity,unit_price,total,tax_rate,tax_amount')
        .in('bill_id', chunk);
      if (error) throw error;
      rows.push(...(data || []));
    }
    return rows;
  }

  async function getPaymentsForBills(ids) {
    const list = (ids || []).filter(Boolean);
    if (!list.length) return [];
    const rows = [];
    for (let i = 0; i < list.length; i += 100) {
      const chunk = list.slice(i, i + 100);
      const { data, error } = await client()
        .from('payments')
        .select('bill_id,method,amount')
        .in('bill_id', chunk);
      if (error) throw error;
      rows.push(...(data || []));
    }
    return rows;
  }

  async function getOrder(id) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('orders')
      .select('*')
      .eq('id', id)
      .eq('user_id', userId)
      .maybeSingle();
    if (error) throw error;
    return data || null;
  }

  async function getOrders(options) {
    const userId = requireUser();
    const o = options || {};
    let query = client()
      .from('orders')
      .select('id,order_no,status,order_type,table_no,customer_name,customer_phone,kitchen_notes,subtotal,total_amount,payment_method,bill_id,items,token_no,business_date,created_at,updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false })
      .limit(Math.min(200, Number(o.limit) || 60));
    if (o.status) query = query.eq('status', o.status);
    if (o.openOnly) query = query.in('status', ['held', 'open']);
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async function getBillDateBounds() {
    const userId = requireUser();
    const [first, last] = await Promise.all([
      client().from('bills').select('created_at').eq('user_id', userId)
        .order('created_at', { ascending: true }).limit(1).maybeSingle(),
      client().from('bills').select('created_at').eq('user_id', userId)
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
    ]);
    if (first.error) throw first.error;
    if (last.error) throw last.error;
    return {
      first: first.data ? first.data.created_at : null,
      last: last.data ? last.data.created_at : null
    };
  }

  async function getKotsForRange(startIso, endIso) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('kots')
      .select('id,kot_no,status,order_type,items,bill_id,order_id,created_at')
      .eq('user_id', userId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .order('created_at', { ascending: true })
      .limit(20000);
    if (error) throw error;
    return data || [];
  }

  async function getOrdersForRange(startIso, endIso) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('orders')
      .select('id,order_no,status,order_type,total_amount,bill_id,created_at')
      .eq('user_id', userId)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .order('created_at', { ascending: true })
      .limit(20000);
    if (error) throw error;
    return data || [];
  }

  async function saveOrder(payload) {
    const { data, error } = await client().rpc('save_order', { p_payload: payload });
    if (error) throw error;
    return data;
  }

  async function updateOrder(id, payload) {
    const { data, error } = await client().rpc('update_order', { p_order_id: id, p_payload: payload });
    if (error) throw error;
    return data;
  }

  async function deleteOrder(id) {
    const { data, error } = await client().rpc('delete_order', { p_order_id: id });
    if (error) throw error;
    return data;
  }

  async function allocateOrderToken(orderId) {
    const { data, error } = await client().rpc('allocate_order_token', { p_order_id: orderId });
    if (error) throw error;
    return data;
  }

  async function createKot(payload) {
    const { data, error } = await client().rpc('create_kot', { p_payload: payload });
    if (error) throw error;
    return data;
  }

  async function getKots(options) {
    const userId = requireUser();
    const o = options || {};
    let query = client()
      .from('kots')
      .select('id,kot_no,batch_no,status,order_type,table_no,customer_name,notes,items,print_count,last_printed_at,bill_id,order_id,token_no,business_date,created_at,updated_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(Math.min(300, Number(o.limit) || 100));
    if (o.status) query = query.eq('status', o.status);
    if (o.orderId) query = query.eq('order_id', o.orderId);
    const { data, error } = await query;
    if (error) throw error;
    return data || [];
  }

  async function setKotStatus(id, status) {
    const { data, error } = await client().rpc('set_kot_status', { p_kot_id: id, p_status: status });
    if (error) throw error;
    return data;
  }

  async function markKotPrinted(id) {
    const { data, error } = await client().rpc('mark_kot_printed', { p_kot_id: id });
    if (error) throw error;
    return data;
  }

  async function attachBillOrder(billId, orderId, orderType, tableNo, notes) {
    const { data, error } = await client().rpc('attach_bill_order', {
      p_bill_id: billId,
      p_order_id: orderId || null,
      p_order_type: orderType || null,
      p_table_no: tableNo || null,
      p_notes: notes || null
    });
    if (error) throw error;
    return data;
  }

  async function editBill(id, payload) {
    const { data, error } = await client().rpc('edit_bill_atomic', {
      p_bill_id: id,
      p_payload: payload
    });
    if (error) throw error;
    return data;
  }

  async function voidBill(id, reason, refund) {
    const { data, error } = await client().rpc('void_bill', {
      p_bill_id: id,
      p_reason: reason,
      p_refund: refund == null ? null : Number(refund)
    });
    if (error) throw error;
    return data;
  }

  async function getBillAudits(billId) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('bill_audits')
      .select('id,action,reason,created_at,old_data,new_data,user_id')
      .eq('bill_id', billId)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  // Print status is descriptive only: it never changes the bill total, stock or
  // payments. The database rejects unknown values.
  async function setBillPrintStatus(billId, status) {
    const { data, error } = await client().rpc('set_bill_print_status', {
      p_bill_id: billId,
      p_status: status
    });
    if (error) throw error;
    return data;
  }

  // Public feedback: the RPC only accepts the bill token, so the browser never
  // needs the owner's identity or the internal bill id.
  async function submitBillFeedback(token, rating, note) {
    const clean = String(token || '').trim();
    if (!clean) throw new Error('Missing bill token.');
    const { data, error } = await client().rpc('submit_bill_feedback', {
      p_token: clean,
      p_rating: Number(rating),
      p_note: String(note || '').trim() || null
    });
    if (error) throw error;
    return data;
  }

  // Owner-only feedback summary for the dashboard. RLS limits the read to the
  // signed-in business, and bill numbers are fetched separately so no
  // cross-business join is possible.
  async function getFeedbackSummary() {
    const userId = requireUser();
    const [all, recent] = await Promise.all([
      client().from('bill_feedback').select('rating').eq('user_id', userId).limit(5000),
      client().from('bill_feedback')
        .select('id,rating,note,created_at,bill_id')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(10)
    ]);
    if (all.error) throw all.error;
    if (recent.error) throw recent.error;

    const ratings = (all.data || []).map((row) => Number(row.rating) || 0).filter((n) => n > 0);
    const average = ratings.length ? ratings.reduce((sum, n) => sum + n, 0) / ratings.length : 0;

    const rows = recent.data || [];
    const ids = Array.from(new Set(rows.map((row) => row.bill_id).filter(Boolean)));
    let numbers = {};
    if (ids.length) {
      const { data: bills, error: billError } = await client()
        .from('bills')
        .select('id,bill_no,bill_number')
        .eq('user_id', userId)
        .in('id', ids);
      if (billError) throw billError;
      (bills || []).forEach((bill) => {
        numbers[bill.id] = bill.bill_no != null ? bill.bill_no : bill.bill_number;
      });
    }

    return {
      count: ratings.length,
      average,
      recent: rows.map((row) => ({ ...row, bill_no: numbers[row.bill_id] }))
    };
  }

  // -------------------------------------------------------------- customers

  function normaliseCustomerPhone(value) {
    let digits = String(value || '').replace(/\D/g, '');
    if (digits.length > 10 && digits.startsWith('91')) digits = digits.slice(2);
    if (digits.length > 10 && digits.startsWith('0')) digits = digits.slice(1);
    return digits;
  }

  async function getCustomers() {
    const userId = requireUser();
    const { data, error } = await client()
      .from('customers')
      .select('*')
      .eq('user_id', userId)
      .order('name', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function getCustomer(id) {
    const userId = requireUser();
    if (!id) return null;
    const { data, error } = await client()
      .from('customers')
      .select('id,name,phone,address,gst_number,total_purchases,outstanding_balance,created_at')
      .eq('user_id', userId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data || null;
  }

  // One customer's bills only: avoids downloading every bill just to filter
  // client-side on the customer details page.
  async function getBillsByCustomer(customerId, limit) {
    const userId = requireUser();
    if (!customerId) return [];
    const { data, error } = await client()
      .from('bills')
      .select('id,bill_no,bill_number,token_no,created_at,bill_date,total_amount,payment_status,payment_method,order_type,print_status,voided_at,public_token')
      .eq('user_id', userId)
      .eq('customer_id', customerId)
      .order('created_at', { ascending: false })
      .limit(Math.min(500, Math.max(1, Number(limit) || 100)));
    if (error) throw error;
    return data || [];
  }

  async function getCustomerCount() {
    const userId = requireUser();
    const { count, error } = await client()
      .from('customers')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .neq('name', '[deleted]');
    if (error) throw error;
    return count || 0;
  }

  async function searchCustomers(query) {
    const userId = requireUser();
    const term = String(query || '').trim();
    if (!term) return [];
    const safe = term.replace(/[%,()*]/g, ' ').trim();
    if (!safe) return [];
    const { data, error } = await client()
      .from('customers')
      .select('id,name,phone,total_purchases,outstanding_balance')
      .eq('user_id', userId)
      .or('name.ilike.%' + safe + '%,phone.ilike.%' + safe + '%')
      .order('total_purchases', { ascending: false })
      .limit(8);
    if (error) throw error;
    return (data || []).filter((c) => c.name !== '[deleted]');
  }

  // Prefix search for the billing phone field. Only digits reach the query, so
  // wildcard characters can never widen the result set. At most 8 rows are
  // returned and only non-sensitive columns are selected.
  async function searchCustomersByPhone(prefix) {
    const userId = requireUser();
    const raw = String(prefix || '').replace(/\D/g, '');
    if (raw.length < 2) return [];

    // Try the digits as typed plus the local-number form. This keeps prefix
    // search working while someone is still typing "+91 7205…" instead of
    // silently returning nothing until all ten digits are present.
    const prefixes = new Set([raw]);
    if (raw.length > 2 && raw.startsWith('91')) prefixes.add(raw.slice(2));
    if (raw.length > 1 && raw.startsWith('0')) prefixes.add(raw.slice(1));
    const candidates = Array.from(prefixes).filter((value) => value.length >= 2);
    if (!candidates.length) return [];

    const { data, error } = await client()
      .from('customers')
      .select('id,name,phone,total_purchases,outstanding_balance')
      .eq('user_id', userId)
      .or(candidates.map((value) => 'phone.like.' + value + '%').join(','))
      .neq('name', '[deleted]')
      .order('total_purchases', { ascending: false })
      .limit(8);
    if (error) throw error;
    return data || [];
  }

  async function findCustomerByPhone(phone) {
    const userId = requireUser();
    let value = String(phone || '').replace(/\D/g, '');
    if (value.length > 10 && value.startsWith('91')) value = value.slice(2);
    if (value.length > 10 && value.startsWith('0')) value = value.slice(1);
    if (!value) return null;
    const { data, error } = await client()
      .from('customers')
      .select('id,name,phone,total_purchases,outstanding_balance')
      .eq('user_id', userId)
      .eq('phone', value)
      .limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  async function createCustomer(customerData) {
    const userId = requireUser();
    const phone = normaliseCustomerPhone(customerData.phone);
    if (phone && phone.length !== 10) {
      throw new Error('Enter a valid 10-digit phone number, or leave it blank.');
    }
    if (phone) {
      const existing = await findCustomerByPhone(phone);
      if (existing) {
        const { data, error } = await client()
          .from('customers')
          .update({ name: customerData.name || existing.name, address: customerData.address ?? existing.address })
          .eq('id', existing.id)
          .eq('user_id', userId)
          .select()
          .single();
        if (error) throw error;
        return { ...data, merged: true };
      }
    }
    const { data, error } = await client()
      .from('customers')
      .insert({ ...customerData, phone: phone || null, user_id: userId })
      .select()
      .single();
    if (error) throw error;
    return { ...data, merged: false };
  }

  async function updateCustomer(id, updates) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('customers')
      .update(updates)
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  // --------------------------------------------------------------- products

  async function getProducts(includeInactive) {
    const userId = requireUser();
    let query = client().from('products').select('*').eq('user_id', userId);
    if (!includeInactive) query = query.eq('is_active', true);
    const { data, error } = await query.order('name', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function searchProducts(query) {
    const userId = requireUser();
    const term = String(query || '').trim();
    if (!term) return [];
    const safe = term.replace(/[%,()*]/g, ' ').trim();
    const { data, error } = await client()
      .from('products')
      .select('*')
      .eq('user_id', userId)
      .eq('is_active', true)
      .or('name.ilike.%' + safe + '%,barcode.ilike.%' + safe + '%,sku.ilike.%' + safe + '%')
      .limit(12);
    if (error) throw error;
    return data || [];
  }

  async function createProduct(productData) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('products')
      .insert({ ...productData, user_id: userId })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function updateProduct(id, updates) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('products')
      .update(updates)
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function deleteProduct(id) {
    return updateProduct(id, { is_active: false });
  }

  // ------------------------------------------------------------- categories

  async function getCategories() {
    const userId = requireUser();
    const { data, error } = await client()
      .from('categories')
      .select('*')
      .eq('user_id', userId)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function createCategory(name, sortOrder) {
    const userId = requireUser();
    const clean = String(name || '').trim();
    if (!clean) throw new Error('Category name is required.');
    const { data, error } = await client()
      .from('categories')
      .insert({ user_id: userId, name: clean, sort_order: Number(sortOrder) || 0 })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function updateCategory(id, updates) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('categories')
      .update(updates)
      .eq('id', id)
      .eq('user_id', userId)
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function deleteCategory(id) {
    const userId = requireUser();
    const { error } = await client().from('categories').delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
  }

  // --------------------------------------------------------------- variants

  async function getVariants(productId) {
    const userId = requireUser();
    let query = client().from('product_variants').select('*').eq('user_id', userId);
    if (productId) query = query.eq('product_id', productId);
    const { data, error } = await query.order('sort_order', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function saveVariants(productId, variants) {
    const userId = requireUser();
    const rows = (variants || [])
      .map((v, index) => ({
        user_id: userId,
        product_id: productId,
        name: String(v.name || '').trim(),
        price: Number(v.price) || 0,
        is_default: index === 0,
        sort_order: index,
        is_active: true
      }))
      .filter((v) => v.name);
    const { error: delError } = await client()
      .from('product_variants')
      .delete()
      .eq('user_id', userId)
      .eq('product_id', productId);
    if (delError) throw delError;
    if (!rows.length) return [];
    const { data, error } = await client().from('product_variants').insert(rows).select();
    if (error) throw error;
    return data || [];
  }

  // ----------------------------------------------------------------- addons

  async function getAddons() {
    const userId = requireUser();
    const [groups, options] = await Promise.all([
      client().from('addons').select('*').eq('user_id', userId).eq('is_active', true).order('sort_order'),
      client().from('addon_options').select('*').eq('user_id', userId).eq('is_active', true).order('sort_order')
    ]);
    if (groups.error) throw groups.error;
    if (options.error) throw options.error;
    const byGroup = {};
    (options.data || []).forEach((opt) => {
      (byGroup[opt.addon_id] = byGroup[opt.addon_id] || []).push(opt);
    });
    return (groups.data || []).map((group) => ({
      ...group,
      options: (byGroup[group.id] || []).sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
    }));
  }

  // Product-specific add-on groups. An empty result means the product has no
  // add-ons and can be added straight to the cart.
  async function getProductAddons(productId) {
    const userId = requireUser();
    let query = client()
      .from('product_addons')
      .select('product_id,addon_id,sort_order')
      .eq('user_id', userId);
    if (productId) query = query.eq('product_id', productId);
    const { data, error } = await query.order('sort_order', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  async function saveProductAddons(productId, addonIds) {
    const userId = requireUser();
    const ids = Array.from(new Set((addonIds || []).filter(Boolean)));
    const { error: delError } = await client()
      .from('product_addons')
      .delete()
      .eq('user_id', userId)
      .eq('product_id', productId);
    if (delError) throw delError;
    if (!ids.length) return [];
    const rows = ids.map((addonId, index) => ({
      user_id: userId,
      product_id: productId,
      addon_id: addonId,
      sort_order: index
    }));
    const { data, error } = await client().from('product_addons').insert(rows).select();
    if (error) throw error;
    return data || [];
  }

  // One round of parallel reads powers the whole POS catalogue.
  async function getCatalog() {
    const [products, categories, variants, addons, mappings] = await Promise.all([
      getProducts(false),
      getCategories(),
      getVariants(),
      getAddons(),
      getProductAddons()
    ]);
    const variantsByProduct = {};
    variants.forEach((v) => {
      (variantsByProduct[v.product_id] = variantsByProduct[v.product_id] || []).push(v);
    });
    const categoryById = {};
    categories.forEach((c) => { categoryById[c.id] = c; });
    const addonById = {};
    addons.forEach((a) => { addonById[a.id] = a; });
    const addonsByProduct = {};
    mappings.forEach((row) => {
      const group = addonById[row.addon_id];
      if (!group) return;
      (addonsByProduct[row.product_id] = addonsByProduct[row.product_id] || []).push(group);
    });
    const normalized = products.map((p) => ({
      ...p,
      category_name: (categoryById[p.category_id] && categoryById[p.category_id].name) || 'Uncategorised',
      variants: variantsByProduct[p.id] || [],
      addons: addonsByProduct[p.id] || [],
      addon_ids: (addonsByProduct[p.id] || []).map((a) => a.id)
    }));
    return { products: normalized, categories, addons, variants, productAddons: mappings };
  }

  // --------------------------------------------------------------- payments

  async function getPaymentsForBill(billId) {
    const { data, error } = await client()
      .from('payments')
      .select('*')
      .eq('bill_id', billId)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return data || [];
  }

  // ---------------------------------------------------------------- stock

  async function adjustStock(productId, delta) {
    const userId = requireUser();
    const { data: product, error } = await client()
      .from('products')
      .select('id, stock_quantity')
      .eq('id', productId)
      .eq('user_id', userId)
      .single();
    if (error) throw error;
    const current = Number(product.stock_quantity) || 0;
    const next = current + Number(delta);
    if (next < 0) throw new Error('Not enough stock for this product.');
    const { error: updateError } = await client()
      .from('products')
      .update({ stock_quantity: next })
      .eq('id', productId)
      .eq('user_id', userId);
    if (updateError) throw updateError;
    return next;
  }

  // --------------------------------------------------------------- expenses

  async function getExpenses() {
    const userId = requireUser();
    const { data, error } = await client()
      .from('expenses')
      .select('*')
      .eq('user_id', userId)
      .order('expense_date', { ascending: false });
    if (error) throw error;
    return data || [];
  }

  async function createExpense(expenseData) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('expenses')
      .insert({ ...expenseData, user_id: userId })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  async function deleteExpense(id) {
    const userId = requireUser();
    const { error } = await client().from('expenses').delete().eq('id', id).eq('user_id', userId);
    if (error) throw error;
  }

  // -------------------------------------------------------- business profile

  async function getBusinessProfile() {
    const userId = requireUser();
    const { data, error } = await client()
      .from('business_profiles')
      .select('*')
      .eq('user_id', userId)
      .limit(1);
    if (error) throw error;
    return (data && data[0]) || null;
  }

  async function saveBusinessProfile(profileData) {
    const userId = requireUser();
    const { data, error } = await client()
      .from('business_profiles')
      .upsert({ ...profileData, user_id: userId }, { onConflict: 'user_id' })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  function extensionFor(file) {
    const type = String(file && file.type || '').toLowerCase();
    if (type === 'image/png') return 'png';
    if (type === 'image/webp') return 'webp';
    if (type === 'image/jpeg' || type === 'image/jpg') return 'jpg';
    const name = String(file && file.name || '');
    const match = name.match(/\.([a-z0-9]+)$/i);
    return match ? match[1].toLowerCase() : 'png';
  }

  async function uploadImage(file, folder) {
    const userId = requireUser();
    if (!file) throw new Error('Choose an image first.');
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '')) {
      throw new Error('Use a PNG, JPG, JPEG or WebP image.');
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('Image must be 5 MB or smaller.');
    }
    const ext = extensionFor(file);
    const path = userId + '/' + (folder || 'images') + '/' + uuid() + '.' + ext;
    const { error } = await client().storage.from(BUCKET).upload(path, file, {
      cacheControl: '31536000',
      upsert: false,
      contentType: file.type
    });
    if (error) throw error;
    const { data } = client().storage.from(BUCKET).getPublicUrl(path);
    return data.publicUrl;
  }

  async function removeImage(url) {
    if (!url) return;
    const marker = '/object/public/' + BUCKET + '/';
    const index = String(url).indexOf(marker);
    if (index === -1) return;
    const path = decodeURIComponent(String(url).slice(index + marker.length).split('?')[0]);
    await client().storage.from(BUCKET).remove([path]);
  }

  async function uploadLogo(file) {
    const url = await uploadImage(file, 'logo');
    await saveBusinessProfile({ business_logo_url: url });
    return url;
  }

  async function removeLogo() {
    const profile = await getBusinessProfile();
    if (profile && profile.business_logo_url) {
      try { await removeImage(profile.business_logo_url); } catch (_) {}
    }
    await saveBusinessProfile({ business_logo_url: null });
  }

  // ------------------------------------------------------- business reset

  async function deleteAllBusinessData(confirmation) {
    const { data, error } = await client().rpc('delete_all_business_data', {
      p_confirm: String(confirmation || '')
    });
    if (error) throw error;
    return data;
  }

  // ---------------------------------------------------------------- offline
  // js/sync-queue.js owns retry, backoff, conflict detection and the
  // Pending/Syncing/Synced/Failed lifecycle. This layer only adapts IndexedDB
  // to the queue's storage contract and exposes it to the pages.

  const queueStorage = {
    async get(id) {
      const database = await openDb();
      const tx = database.transaction('pending_bills', 'readonly');
      const request = tx.objectStore('pending_bills').get(id);
      const row = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
      await txDone(tx);
      return row || null;
    },
    async all() {
      return idbGetAll('pending_bills');
    },
    async put(row) {
      return idbPut('pending_bills', row);
    },
    async remove(id) {
      return idbDelete('pending_bills', id);
    }
  };

  let syncQueue = null;
  let syncCounts = { total: 0, pending: 0, syncing: 0, synced: 0, failed: 0, needsAttention: 0 };

  // Offline sends bypass the online guard in createBillAtomic: the queue calls
  // the same atomic RPC, and its own retry rules decide when to try again.
  async function sendBillToServer(payload) {
    const body = {
      ...payload,
      client_token: payload.client_token || uuid()
    };
    const { data, error } = await client().rpc('create_bill_atomic', { p_payload: body });
    if (error) throw error;
    return data;
  }

  function renderSyncStatus() {
    document.querySelectorAll('#sync-status').forEach((el) => {
      const pending = (syncCounts.pending || 0) + (syncCounts.syncing || 0);
      const failed = syncCounts.failed || 0;
      let label = 'All bills synced';
      let cls = 'synced';
      if (!isOnline()) {
        label = pending ? pending + ' waiting for connection' : 'Offline';
        cls = 'offline';
      } else if (syncCounts.syncing) {
        label = 'Syncing ' + syncCounts.syncing + '…';
        cls = 'syncing';
      } else if (failed) {
        label = failed + ' need attention';
        cls = 'failed';
      } else if (pending) {
        label = pending + ' pending sync';
        cls = 'pending';
      } else if (!syncCounts.total) {
        label = 'All bills synced';
      }
      el.dataset.state = cls;
      el.classList.toggle('offline', cls === 'offline');
      el.classList.toggle('has-pending', pending > 0);
      el.classList.toggle('has-failed', failed > 0);
      const text = el.querySelector('.sync-status-text');
      if (text) text.textContent = label;
      else el.textContent = label;
      el.title = label;
    });
    try {
      window.dispatchEvent(new CustomEvent('narius:sync-status', { detail: { ...syncCounts } }));
    } catch (_) {}
  }

  function getSyncQueue() {
    if (syncQueue) return syncQueue;
    if (!window.NariusSyncQueue) return null;
    syncQueue = window.NariusSyncQueue.createQueue({
      storage: queueStorage,
      uuid,
      send: sendBillToServer,
      now: () => Date.now(),
      onChange: () => {
        // Recompute from storage so the badge only counts this account's bills.
        refreshSyncStatus().catch(() => {});
      },
      logger: console
    });
    return syncQueue;
  }

  async function refreshSyncStatus() {
    const q = getSyncQueue();
    if (!q) {
      renderSyncStatus();
      return syncCounts;
    }
    try {
      // Only the signed-in business sees its own queued bills in the badge,
      // matching the sync filter so a shared device never shows another
      // account's pending work as its own.
      const userId = uid();
      const rows = await q.list();
      const scoped = rows.filter((row) => !row.user_id || !userId || row.user_id === userId);
      const next = { total: 0, pending: 0, syncing: 0, synced: 0, failed: 0, needsAttention: 0 };
      scoped.forEach((row) => {
        next.total += 1;
        next[row.status] = (next[row.status] || 0) + 1;
        if (row.status === 'failed') next.needsAttention += 1;
      });
      syncCounts = next;
    } catch (error) {
      console.warn('Could not read the offline queue', error);
    }
    renderSyncStatus();
    return syncCounts;
  }

  // Sends every eligible queued bill. Transient failures stay pending with a
  // backoff; conflicts and validation failures wait for a manual retry.
  async function syncOfflineData(options) {
    const opts = options || {};
    const q = getSyncQueue();
    const userId = uid();
    if (!q || !userId) return { synced: 0, pending: 0, failed: 0, attempted: 0 };
    if (!isOnline() && !opts.force) {
      await refreshSyncStatus();
      return { synced: 0, pending: 0, failed: 0, attempted: 0, offline: true };
    }
    const result = await q.sync({ userId, force: opts.force === true });
    await refreshSyncStatus();
    return result;
  }

  async function queueBill(payload) {
    const q = getSyncQueue();
    if (!q) throw new Error('The offline queue did not load. Reconnect and try again.');
    const row = await q.enqueue(payload, uid());
    await refreshSyncStatus();
    return row.id;
  }

  async function listQueuedBills() {
    const q = getSyncQueue();
    if (!q) return [];
    return q.list();
  }

  async function retryQueuedBill(id) {
    const q = getSyncQueue();
    if (!q) throw new Error('The offline queue did not load.');
    const row = await q.retry(id);
    await refreshSyncStatus();
    return row;
  }

  async function acknowledgeQueuedBill(id) {
    const q = getSyncQueue();
    if (!q) return;
    await q.acknowledge(id);
    await refreshSyncStatus();
  }

  async function pendingBillCount() {
    const counts = await refreshSyncStatus();
    return (counts.pending || 0) + (counts.syncing || 0) + (counts.failed || 0);
  }

  // Keeps local records from growing forever without ever hiding an unsynced
  // bill: only records the server already confirmed are pruned.
  function pruneSyncedBills(maxAgeMs) {
    const q = getSyncQueue();
    return q ? q.pruneSynced(maxAgeMs) : Promise.resolve(0);
  }

  async function completeAllActiveKots() {
    requireUser();
    const { data, error } = await client().rpc('complete_all_active_kots');
    if (error) throw error;
    return data;
  }

  window.addEventListener('online', () => {
    updateOfflineStatus();
    syncOfflineData().catch((error) => console.warn('Offline bill sync failed', error));
  });
  window.addEventListener('offline', () => {
    updateOfflineStatus();
    renderSyncStatus();
  });
  window.addEventListener('load', () => {
    limitQueueRefresh();
  });

  function limitQueueRefresh() {
    // The queue is lazy; pages that show status call refreshSyncStatus after
    // load. This keeps the first paint instant and avoids work on login.
    if (syncQueue || document.querySelector('#sync-status')) refreshSyncStatus();
  }

  // ------------------------------------------------------------------ export

  window.db = {
    BUCKET,
    initOfflineDB: openDb,
    isOnline,
    updateOfflineStatus,
    getCurrentUserId: uid,
    uuid,
    // bills
    getBills,
    getBillsPage,
    getBillsForRange,
    getActiveBillCount,
    getBillDateBounds,
    getBillItems,
    getBillItemsForBills,
    getPaymentsForBills,
    getBillFull,
    getPublicBill,
    createBillAtomic,
    updateBill,
    deleteBill,
    editBill,
    voidBill,
    getBillAudits,
    setBillPrintStatus,
    submitBillFeedback,
    getFeedbackSummary,
    // orders + kitchen
    getOrder,
    getOrders,
    getOrdersForRange,
    saveOrder,
    updateOrder,
    deleteOrder,
    allocateOrderToken,
    createKot,
    getKots,
    getKotsForRange,
    setKotStatus,
    markKotPrinted,
    completeAllActiveKots,
    attachBillOrder,
    // customers
    getCustomers,
    getCustomer,
    getBillsByCustomer,
    getCustomerCount,
    searchCustomers,
    searchCustomersByPhone,
    findCustomerByPhone,
    createCustomer,
    updateCustomer,
    // catalogue
    getProducts,
    searchProducts,
    createProduct,
    updateProduct,
    deleteProduct,
    getCategories,
    createCategory,
    updateCategory,
    deleteCategory,
    getVariants,
    saveVariants,
    getAddons,
    getProductAddons,
    saveProductAddons,
    getCatalog,
    // stock
    adjustStock,
    updateProductStock: adjustStock,
    // payments
    getPaymentsForBill,
    // expenses
    getExpenses,
    createExpense,
    deleteExpense,
    // profile + storage
    getBusinessProfile,
    saveBusinessProfile,
    uploadImage,
    removeImage,
    uploadLogo,
    removeLogo,
    // destructive
    deleteAllBusinessData,
    // offline
    queueBill,
    syncOfflineData,
    pendingBillCount,
    listQueuedBills,
    retryQueuedBill,
    acknowledgeQueuedBill,
    pruneSyncedBills,
    refreshSyncStatus
  };
})();
