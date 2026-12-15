// ============================================================================
// Critical-fix tests: offline bill queue
// Run with: node --test tests/
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const SyncQueue = require('../js/sync-queue.js');

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

function memoryStorage() {
  const rows = new Map();
  return {
    rows,
    async get(id) { return rows.get(id) || null; },
    async all() { return Array.from(rows.values()); },
    async put(row) { rows.set(row.id, { ...row }); return row; },
    async remove(id) { rows.delete(id); }
  };
}

function makeQueue(overrides = {}) {
  const storage = overrides.storage || memoryStorage();
  let clock = overrides.clock || Date.parse('2026-12-14T10:00:00.000Z');
  const calls = [];
  const warnings = [];
  const queue = SyncQueue.createQueue({
    storage,
    uuid: () => UUID_B,
    now: () => clock,
    logger: { warn: (...args) => warnings.push(args) },
    send: overrides.send || (async (payload) => {
      calls.push(payload);
      return { id: 'bill-' + calls.length, bill_no: 40 + calls.length };
    })
  });
  return {
    queue,
    storage,
    calls,
    warnings,
    advance(ms) { clock += ms; },
    setClock(value) { clock = value; }
  };
}

function payload(token = UUID_A) {
  return {
    client_token: token,
    total_amount: 130,
    items: [{ product_id: 'p1', quantity: 1 }],
    payments: [{ method: 'cash', amount: 130 }]
  };
}

test('enqueue keeps the original UUID and full bill details', async () => {
  const t = makeQueue();
  const row = await t.queue.enqueue(payload(), 'user-1');
  assert.equal(row.id, UUID_A);
  assert.equal(row.status, SyncQueue.STATUS.PENDING);
  assert.equal(row.payload.total_amount, 130);
  assert.deepEqual(row.payload.payments, [{ method: 'cash', amount: 130 }]);
  assert.equal(row.payload.client_token, UUID_A);
  assert.equal(t.storage.rows.size, 1);
});

test('enqueue replaces a non-UUID token with a real UUID', async () => {
  const t = makeQueue();
  const row = await t.queue.enqueue(payload('offline_12345'), 'user-1');
  assert.equal(row.id, UUID_B);
  assert.equal(row.payload.client_token, UUID_B);
});

test('successful sync keeps the record with its server bill number', async () => {
  const t = makeQueue();
  await t.queue.enqueue(payload(), 'user-1');
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.synced, 1);
  const [row] = await t.queue.list();
  assert.equal(row.status, SyncQueue.STATUS.SYNCED);
  assert.equal(row.server_bill_id, 'bill-1');
  assert.equal(row.server_bill_no, 41);
  assert.ok(row.synced_at);
});

test('a synced bill is never sent twice', async () => {
  const t = makeQueue();
  await t.queue.enqueue(payload(), 'user-1');
  await t.queue.sync({ userId: 'user-1' });
  const second = await t.queue.sync({ userId: 'user-1' });
  assert.equal(t.calls.length, 1);
  assert.equal(second.attempted, 0);
});

test('transient failures retry with backoff and eventually succeed', async () => {
  let attempts = 0;
  const t = makeQueue({
    send: async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('Failed to fetch');
      return { id: 'bill-ok', bill_no: 77 };
    }
  });
  await t.queue.enqueue(payload(), 'user-1');

  const first = await t.queue.sync({ userId: 'user-1' });
  assert.equal(first.pending, 1);
  let [row] = await t.queue.list();
  assert.equal(row.status, SyncQueue.STATUS.PENDING);
  assert.equal(row.attempts, 1);
  assert.equal(Date.parse(row.next_attempt_at), Date.parse('2026-12-14T10:00:00.000Z') + 10000);

  // Too early: the queue must not hammer the server.
  const early = await t.queue.sync({ userId: 'user-1' });
  assert.equal(early.attempted, 0);
  assert.equal(attempts, 1);

  t.advance(10000);
  await t.queue.sync({ userId: 'user-1' });
  assert.equal(attempts, 2);

  t.advance(20000);
  const done = await t.queue.sync({ userId: 'user-1' });
  assert.equal(done.synced, 1);
  [row] = await t.queue.list();
  assert.equal(row.status, SyncQueue.STATUS.SYNCED);
  assert.equal(attempts, 3);
});

test('a catalogue conflict stops automatic retries and needs attention', async () => {
  const t = makeQueue({
    send: async () => { throw new Error('Price for "Waffle" changed (expected 140, received 130)'); }
  });
  await t.queue.enqueue(payload(), 'user-1');
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.failed, 1);
  const [row] = await t.queue.list();
  assert.equal(row.status, SyncQueue.STATUS.FAILED);
  assert.equal(row.conflict, true);
  assert.equal(row.attempts, 1);
  assert.match(row.last_error, /Price for/);

  const again = await t.queue.sync({ userId: 'user-1' });
  assert.equal(again.attempted, 0);

  const manual = await t.queue.retry(row.id);
  assert.equal(manual.status, SyncQueue.STATUS.PENDING);
  assert.equal(manual.attempts, 0);
  assert.equal(manual.conflict, false);
});

test('a permanent validation error is not auto-retried forever', async () => {
  const t = makeQueue({
    send: async () => { throw new Error('Invalid item quantity'); }
  });
  await t.queue.enqueue(payload(), 'user-1');
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.failed, 1);
  const [row] = await t.queue.list();
  assert.equal(row.status, SyncQueue.STATUS.FAILED);
  assert.equal(row.conflict, false);
});

test('a record left syncing by a crashed tab is retried after the stale window', async () => {
  const t = makeQueue();
  const row = await t.queue.enqueue(payload(), 'user-1');
  await t.storage.put({
    ...row,
    status: SyncQueue.STATUS.SYNCING,
    updated_at: new Date(Date.parse('2026-12-14T09:50:00.000Z')).toISOString()
  });
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.synced, 1);
});

test('a fresh syncing record is skipped, not duplicated', async () => {
  const t = makeQueue();
  const row = await t.queue.enqueue(payload(), 'user-1');
  await t.storage.put({
    ...row,
    status: SyncQueue.STATUS.SYNCING,
    updated_at: new Date(Date.parse('2026-12-14T09:59:30.000Z')).toISOString()
  });
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.attempted, 0);
  assert.equal(result.skipped, 1);
  assert.equal(t.calls.length, 0);
});

test('bills from another business are never synced', async () => {
  const t = makeQueue();
  await t.queue.enqueue(payload(), 'user-1');
  await t.queue.enqueue(payload(UUID_B), 'user-2');
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.synced, 1);
  assert.equal(t.calls.length, 1);
});

test('only synced records can be acknowledged, and pruned after the retention window', async () => {
  const t = makeQueue();
  await t.queue.enqueue(payload(), 'user-1');
  await assert.rejects(() => t.queue.acknowledge(UUID_A), /Only a synced bill/);

  await t.queue.sync({ userId: 'user-1' });
  t.advance(8 * 24 * 60 * 60 * 1000);
  assert.equal(await t.queue.pruneSynced(), 1);
  assert.equal((await t.queue.list()).length, 0);
});

test('counts expose pending, syncing, synced and failed states', async () => {
  const t = makeQueue();
  await t.queue.enqueue(payload(UUID_A), 'user-1');
  await t.queue.enqueue(payload(UUID_B), 'user-1');
  const result = await t.queue.sync({ userId: 'user-1' });
  assert.equal(result.synced, 2);
  const counts = await t.queue.counts();
  assert.equal(counts.total, 2);
  assert.equal(counts.synced, 2);
  assert.equal(counts.failed, 0);
});

test('classifyError separates transient, conflict and permanent failures', () => {
  assert.equal(SyncQueue.classifyError(new Error('Failed to fetch')), 'transient');
  assert.equal(SyncQueue.classifyError(new Error('JWT expired')), 'transient');
  assert.equal(SyncQueue.classifyError(new Error('Insufficient stock for "Waffle"')), 'conflict');
  assert.equal(SyncQueue.classifyError(new Error('This order has already been billed')), 'conflict');
  assert.equal(SyncQueue.classifyError(new Error('Invalid item quantity')), 'permanent');
});

test('backoff is capped and monotonic', () => {
  assert.equal(SyncQueue.backoffDelay(0), 5000);
  assert.equal(SyncQueue.backoffDelay(1), 10000);
  assert.equal(SyncQueue.backoffDelay(20), 15 * 60 * 1000);
  assert.ok(SyncQueue.backoffDelay(2) > SyncQueue.backoffDelay(1));
});

test('UUID validation matches the database contract', () => {
  assert.equal(SyncQueue.isUuid(UUID_A), true);
  assert.equal(SyncQueue.isUuid('offline_123'), false);
  assert.equal(SyncQueue.isUuid(''), false);
});
