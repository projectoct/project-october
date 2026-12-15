// ============================================================================
// NARIUS By Abhinash - offline bill sync queue
//
// The queue is deliberately independent of the DOM and of Supabase so its
// retry, backoff and conflict rules can be unit tested in Node.
//
// A queued bill is never removed until the server has confirmed the bill with
// its database id and bill number. The record then stays available as
// "Synced" until the user (or the pruner) acknowledges it.
// ============================================================================

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.NariusSyncQueue = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STATUS = Object.freeze({
    PENDING: 'pending',
    SYNCING: 'syncing',
    SYNCED: 'synced',
    FAILED: 'failed'
  });

  const MAX_AUTOMATIC_ATTEMPTS = 8;
  const BASE_DELAY_MS = 5000;
  const MAX_DELAY_MS = 15 * 60 * 1000;
  const STALE_SYNC_MS = 2 * 60 * 1000;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function backoffDelay(attempts, baseMs) {
    const count = Math.max(0, Math.min(20, Number(attempts) || 0));
    const base = Number(baseMs) || BASE_DELAY_MS;
    return Math.min(MAX_DELAY_MS, base * Math.pow(2, count));
  }

  // A transient error is safe to retry automatically. A conflict means the
  // catalogue changed after the order was taken and needs a person to decide.
  // Everything else is a validation/permanent error.
  function classifyError(error) {
    const message = String(
      (error && (error.message || error.details || error.hint)) || error || ''
    ).toLowerCase();
    if (!message) return 'transient';
    if (/failed to fetch|network|offline|timeout|timed out|connection|fetch failed|load failed|jwt|token has expired|503|502|504|429/.test(message)) {
      return 'transient';
    }
    if (/price for|tax rate|insufficient stock|add-on total|already been billed/.test(message)) {
      return 'conflict';
    }
    return 'permanent';
  }

  function cleanPhone(value) {
    return String(value || '').replace(/[^0-9]/g, '');
  }

  function createQueue(options) {
    const storage = options && options.storage;
    const send = options && options.send;
    const uuid = (options && options.uuid) || (() => {
      throw new Error('A uuid generator is required.');
    });
    const now = (options && options.now) || (() => Date.now());
    const onChange = (options && options.onChange) || (() => {});
    const logger = (options && options.logger) || console;

    if (!storage || !send) throw new Error('storage and send are required');

    let running = null;

    async function notify() {
      try { await onChange(await counts()); } catch (_) {}
    }

    function normalise(row) {
      if (!row) return null;
      const payload = row.payload || {};
      const clientToken = row.id || payload.client_token || uuid();
      return {
        id: clientToken,
        user_id: row.user_id || null,
        payload: { ...payload, client_token: clientToken },
        status: row.status || STATUS.PENDING,
        attempts: Number(row.attempts) || 0,
        last_error: row.last_error || null,
        conflict: row.conflict === true,
        server_bill_id: row.server_bill_id || null,
        server_bill_no: row.server_bill_no || null,
        created_at: row.created_at || new Date(now()).toISOString(),
        updated_at: row.updated_at || row.created_at || new Date(now()).toISOString(),
        next_attempt_at: row.next_attempt_at || new Date(now()).toISOString(),
        synced_at: row.synced_at || null
      };
    }

    async function list() {
      const rows = (await storage.all()) || [];
      return rows.map(normalise).filter(Boolean);
    }

    async function counts() {
      const rows = await list();
      const result = {
        total: rows.length,
        pending: 0,
        syncing: 0,
        synced: 0,
        failed: 0,
        needsAttention: 0
      };
      rows.forEach((row) => {
        result[row.status] = (result[row.status] || 0) + 1;
        if (row.status === STATUS.FAILED) result.needsAttention += 1;
      });
      return result;
    }

    async function enqueue(payload, userId) {
      const supplied = payload && payload.client_token ? String(payload.client_token) : '';
      const clientToken = UUID_RE.test(supplied) ? supplied : uuid();
      const existing = await storage.get(clientToken);
      if (existing) return normalise(existing);

      const stamp = new Date(now()).toISOString();
      const row = {
        id: clientToken,
        user_id: userId || null,
        payload: { ...payload, client_token: clientToken },
        status: STATUS.PENDING,
        attempts: 0,
        last_error: null,
        conflict: false,
        server_bill_id: null,
        server_bill_no: null,
        created_at: stamp,
        updated_at: stamp,
        next_attempt_at: stamp,
        synced_at: null
      };
      await storage.put(row);
      await notify();
      return normalise(row);
    }

    async function retry(id) {
      const row = normalise(await storage.get(id));
      if (!row) throw new Error('Queued bill not found.');
      if (row.status === STATUS.SYNCED) return row;
      const stamp = new Date(now()).toISOString();
      const updated = {
        ...row,
        status: STATUS.PENDING,
        attempts: 0,
        last_error: null,
        conflict: false,
        next_attempt_at: stamp,
        updated_at: stamp
      };
      await storage.put(updated);
      await notify();
      return updated;
    }

    async function acknowledge(id) {
      const row = normalise(await storage.get(id));
      if (!row) return;
      if (row.status !== STATUS.SYNCED) throw new Error('Only a synced bill can be cleared.');
      await storage.remove(id);
      await notify();
    }

    async function pruneSynced(maxAgeMs) {
      const maxAge = Number(maxAgeMs) || 7 * 24 * 60 * 60 * 1000;
      const rows = await list();
      let removed = 0;
      for (const row of rows) {
        if (row.status !== STATUS.SYNCED || !row.synced_at) continue;
        if (now() - Date.parse(row.synced_at) > maxAge) {
          await storage.remove(row.id);
          removed += 1;
        }
      }
      if (removed) await notify();
      return removed;
    }

    async function sync(options) {
      const opts = options || {};
      if (running) return running;

      running = (async () => {
        const rows = (await list()).filter((row) => {
          if (opts.userId && row.user_id && row.user_id !== opts.userId) return false;
          return row.status !== STATUS.SYNCED;
        });

        const summary = { attempted: 0, synced: 0, failed: 0, pending: 0, skipped: 0 };
        for (const row of rows) {
          // A record left as "syncing" by a crashed tab is retried once stale.
          if (row.status === STATUS.SYNCING) {
            const age = now() - Date.parse(row.updated_at || '');
            if (!opts.force && Number.isFinite(age) && age < STALE_SYNC_MS) {
              summary.skipped += 1;
              continue;
            }
          }
          if (!opts.force && row.next_attempt_at && Date.parse(row.next_attempt_at) > now()) {
            summary.skipped += 1;
            continue;
          }
          if (!opts.force && row.status === STATUS.FAILED) {
            summary.skipped += 1;
            summary.failed += 1;
            continue;
          }

          summary.attempted += 1;
          const stamp = new Date(now()).toISOString();
          await storage.put({ ...row, status: STATUS.SYNCING, updated_at: stamp, next_attempt_at: stamp });
          await notify();

          try {
            const bill = await send(row.payload);
            const doneAt = new Date(now()).toISOString();
            await storage.put({
              ...row,
              status: STATUS.SYNCED,
              server_bill_id: (bill && bill.id) || null,
              server_bill_no: (bill && (bill.bill_no || bill.bill_number)) || null,
              last_error: null,
              conflict: false,
              updated_at: doneAt,
              synced_at: doneAt,
              next_attempt_at: doneAt
            });
            summary.synced += 1;
          } catch (error) {
            const kind = classifyError(error);
            const attempts = row.attempts + 1;
            const automatic = kind === 'transient' && attempts < MAX_AUTOMATIC_ATTEMPTS;
            const failedAt = new Date(now()).toISOString();
            await storage.put({
              ...row,
              status: automatic ? STATUS.PENDING : STATUS.FAILED,
              attempts,
              last_error: (error && (error.message || error.details)) || String(error),
              conflict: kind === 'conflict',
              updated_at: failedAt,
              next_attempt_at: automatic ? new Date(now() + backoffDelay(attempts)).toISOString() : failedAt
            });
            if (automatic) summary.pending += 1;
            else summary.failed += 1;
            logger.warn('Offline bill sync failed', row.id, kind, error && error.message);
          }
          await notify();
        }
        return summary;
      })();

      try {
        return await running;
      } finally {
        running = null;
      }
    }

    return {
      STATUS,
      list,
      counts,
      enqueue,
      retry,
      acknowledge,
      pruneSynced,
      sync
    };
  }

  return {
    STATUS,
    MAX_AUTOMATIC_ATTEMPTS,
    BASE_DELAY_MS,
    backoffDelay,
    classifyError,
    cleanPhone,
    createQueue,
    isUuid: (value) => UUID_RE.test(String(value || ''))
  };
});
