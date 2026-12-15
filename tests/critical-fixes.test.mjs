// ============================================================================
// Critical-fix source guards
// These tests do not run a browser. They lock in the wiring that makes the
// transactional, offline-sync, PDF-sharing, bulk-KOT and security fixes real,
// so a later edit cannot silently remove them.
//
// Run with: node --test tests/
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

const billingHtml = read('billing.html');
const billingJs = read('js/billing.js');
const dbJs = read('js/db.js');
const whatsappJs = read('js/whatsapp.js');
const kotsHtml = read('kots.html');
const kotsJs = read('js/kots.js');
const migration = read('supabase/20261214_atomic_security_sync.sql');
const loginJs = read('js/login.js');

test('billing page loads the sync queue before the data layer', () => {
  const queue = billingHtml.indexOf('js/sync-queue.js');
  const db = billingHtml.indexOf('js/db.js');
  assert.ok(queue > -1, 'sync-queue.js is included');
  assert.ok(db > -1, 'db.js is included');
  assert.ok(queue < db, 'sync-queue.js must load before db.js');
});

test('billing page exposes visible sync status and a user-triggered fullscreen control', () => {
  assert.match(billingHtml, /id="sync-status"/);
  assert.match(billingHtml, /id="fullscreen-toggle"/);
  assert.match(billingHtml, /id="whatsapp-bill-btn"[^>]*>Share PDF</);
});

test('offline finalize queues the bill instead of claiming server success', () => {
  assert.match(billingJs, /queueCurrentBill/);
  assert.match(billingJs, /window\.db\.queueBill/);
  assert.match(billingJs, /Saved on this device · pending sync/);
  assert.match(billingJs, /setBillActionsEnabled\(false/);
  assert.match(billingJs, /pendingClientToken/);
  assert.match(billingJs, /reconcileQueuedBill/);
});

test('billing share uses the PDF helper and reports honest outcomes', () => {
  assert.match(billingJs, /window\.shareBillPdf/);
  assert.match(billingJs, /result\.shared === 'file'/);
  assert.match(billingJs, /result\.downloaded/);
  assert.match(billingJs, /result\.linkOpened === false/);
});

test('whatsapp helper distinguishes file, link, download and cancellation', () => {
  assert.match(whatsappJs, /shared: 'file'/);
  assert.match(whatsappJs, /shared: 'link'/);
  assert.match(whatsappJs, /shared: 'cancelled'/);
  assert.match(whatsappJs, /downloaded/);
  assert.match(whatsappJs, /linkOpened/);
  assert.match(whatsappJs, /pdfError/);
});

test('data layer exposes the sync queue surface and the bulk KOT RPC', () => {
  [
    'queueBill', 'syncOfflineData', 'pendingBillCount', 'listQueuedBills',
    'retryQueuedBill', 'acknowledgeQueuedBill', 'refreshSyncStatus',
    'completeAllActiveKots'
  ].forEach((name) => {
    assert.match(dbJs, new RegExp('\\b' + name + '\\b'), name + ' is exposed');
  });
  assert.match(dbJs, /rpc\('complete_all_active_kots'\)/);
  assert.match(dbJs, /narius:sync-status/);
});

test('KOT page has a visible Mark All Complete control with a live count', () => {
  assert.match(kotsHtml, /id="kots-complete-all"/);
  assert.match(kotsHtml, /id="kots-active-count"/);
  assert.match(kotsJs, /completeAllActiveKots/);
  assert.match(kotsJs, /confirmBulkComplete/);
  assert.match(kotsJs, /'new', 'preparing', 'ready'/);
});

test('customer creation reports a duplicate-phone merge instead of creating a second record', () => {
  assert.match(dbJs, /merged: true/);
  assert.match(dbJs, /merged: false/);
  assert.match(read('js/pages.js'), /saved\.merged/);
});

test('security migration hardens billing, audits tables and revokes anonymous access', () => {
  assert.match(migration, /create or replace function public\.create_bill_atomic/);
  assert.match(migration, /client_token must be a valid UUID/);
  assert.match(migration, /Price for "%" changed/);
  assert.match(migration, /Insufficient stock for/);
  assert.match(migration, /This order has already been billed/);
  assert.match(migration, /create table if not exists public\.audit_logs/);
  assert.match(migration, /narius_audit_row/);
  assert.match(migration, /complete_all_active_kots/);
  assert.match(migration, /revoke all on all tables in schema public from anon/);
  assert.match(migration, /revoke all on all functions in schema public from anon/);
  assert.match(migration, /grant select \(id, username, role, created_at, updated_at\) on public\.users to authenticated/);
  assert.match(migration, /revoke execute on function public\.narius_audit_row\(\) from authenticated/);
});

test('login keeps passwords out of browser storage and verifies with Supabase Auth', () => {
  assert.match(loginJs, /signInWithPassword/);
  assert.doesNotMatch(loginJs, /localStorage\.setItem\([^)]*password/i);
  assert.doesNotMatch(loginJs, /sessionStorage\.setItem\([^)]*password/i);
});

test('no source file reintroduces native alert/prompt confirmation dialogs', () => {
  const files = [
    'js/billing.js', 'js/pages.js', 'js/kots.js', 'js/orders.js',
    'js/customers.js', 'js/dashboard.js'
  ];
  files.forEach((file) => {
    let source;
    try { source = read(file); } catch (_) { return; }
    assert.doesNotMatch(source, /(^|[^.\w])window\.(alert|prompt|confirm)\s*\(/, file);
    assert.doesNotMatch(source, /(^|[^.\w])(alert|prompt|confirm)\s*\(/, file);
  });
});
