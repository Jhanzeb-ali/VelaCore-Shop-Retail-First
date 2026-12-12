import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  createTursoConnection,
} from '../src/db/turso.ts';
import {
  AtomicGuardConflictError,
  acquireLockLease,
  assertAtomicGuardApplied,
  atomicCompareAndSetStatus,
  atomicDecrementNonNegative,
  atomicIncrementWithinCap,
  releaseLockLease,
  renewLockLease,
  withLockLease,
} from '../src/server/lib/turso/primitives.ts';
import {
  allocateTursoSequence,
  inspectTursoSequenceCounter,
  nextTursoDocumentCode,
  nextTursoEntityCode,
  seedTursoSequenceCounter,
} from '../src/server/lib/turso/sequences.ts';
import { withTursoImmediateTransaction } from '../src/server/lib/turso/transactions.ts';

function createTempDbUrl(prefix: string): { url: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const filePath = path.join(dir, 'test.db');
  return {
    url: `file:${filePath}`,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe('Turso Concurrency Primitives & Sequence Counters', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      try {
        cleanups.pop()!();
      } catch {
        // ignore
      }
    }
  });

  it('enforces atomic guarded updates (stock non-negative, return/payment cap, status CAS) without FOR UPDATE', async () => {
    const tmp = createTempDbUrl('velacore-turso-guards-');
    cleanups.push(tmp.cleanup);

    const { client } = await createTursoConnection({ url: tmp.url, initSchema: true });
    try {
      await client.execute(`
        CREATE TABLE test_stock (
          id INTEGER PRIMARY KEY,
          quantity_on_hand INTEGER NOT NULL CHECK (quantity_on_hand >= 0)
        )
      `);
      await client.execute(`
        CREATE TABLE test_returns (
          id INTEGER PRIMARY KEY,
          total_refund_paisa INTEGER NOT NULL,
          refunded_amount_paisa INTEGER NOT NULL,
          status TEXT NOT NULL
        )
      `);
      await client.execute('INSERT INTO test_stock (id, quantity_on_hand) VALUES (1, 5)');
      await client.execute(
        'INSERT INTO test_returns (id, total_refund_paisa, refunded_amount_paisa, status) VALUES (10, 10000, 7000, \'pending\')'
      );

      // 1. Concurrent-style guarded stock decrement: 3 succeeds (5 -> 2), next 4 fails safely (no negative stock!)
      await withTursoImmediateTransaction(client, async (tx) => {
        const res1 = await atomicDecrementNonNegative(tx, {
          table: 'test_stock',
          quantityColumn: 'quantity_on_hand',
          recordId: 1,
          decrementBy: 3,
        });
        assert.equal(res1.updated, true);
        assert.equal(res1.rowsAffected, 1);
      });

      await withTursoImmediateTransaction(client, async (tx) => {
        const res2 = await atomicDecrementNonNegative(tx, {
          table: 'test_stock',
          quantityColumn: 'quantity_on_hand',
          recordId: 1,
          decrementBy: 4,
        });
        assert.equal(res2.updated, false);
        assert.equal(res2.rowsAffected, 0);
        assert.throws(
          () => assertAtomicGuardApplied(res2, 'inventory', 'Insufficient stock'),
          (err: unknown) => err instanceof AtomicGuardConflictError && err.statusCode === 409
        );
      });

      const stockAfter = await client.execute('SELECT quantity_on_hand FROM test_stock WHERE id = 1');
      assert.equal(Number((stockAfter.rows[0] as Record<string, unknown>).quantity_on_hand), 2);

      // 2. Boundary cap increment: 7000 + 4000 > 10000 rejected; 7000 + 3000 <= 10000 accepted
      await withTursoImmediateTransaction(client, async (tx) => {
        const overCap = await atomicIncrementWithinCap(tx, {
          table: 'test_returns',
          amountColumn: 'refunded_amount_paisa',
          capColumn: 'total_refund_paisa',
          recordId: 10,
          incrementBy: 4000,
        });
        assert.equal(overCap.updated, false);

        const withinCap = await atomicIncrementWithinCap(tx, {
          table: 'test_returns',
          amountColumn: 'refunded_amount_paisa',
          capColumn: 'total_refund_paisa',
          recordId: 10,
          incrementBy: 3000,
        });
        assert.equal(withinCap.updated, true);

        const cas1 = await atomicCompareAndSetStatus(tx, {
          table: 'test_returns',
          recordId: 10,
          expectedStatus: 'pending',
          nextStatus: 'completed',
        });
        assert.equal(cas1.updated, true);

        const cas2 = await atomicCompareAndSetStatus(tx, {
          table: 'test_returns',
          recordId: 10,
          expectedStatus: 'pending',
          nextStatus: 'completed',
        });
        assert.equal(cas2.updated, false);
      });
    } finally {
      client.close();
    }
  });

  it('handles distributed_lock_leases acquisition, wrong-owner protection, renewal, expiry takeover, and multi-caller contention', async () => {
    const tmp = createTempDbUrl('velacore-turso-locks-');
    cleanups.push(tmp.cleanup);

    const { client } = await createTursoConnection({ url: tmp.url, initSchema: true });
    try {
      const baseMs = 1_700_000_000_000;

      // 1. Worker A acquires lock
      const lockA = await acquireLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ttlMs: 10_000,
        holderLabel: 'worker-a',
        nowMs: baseMs,
      });
      assert.equal(lockA.acquired, true);
      if (!lockA.acquired) throw new Error('expected lockA');
      assert.equal(lockA.lease.fencingToken, 1);

      // 2. Worker B fails while lease is active (and receives no ownerToken)
      const lockB = await acquireLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ttlMs: 10_000,
        holderLabel: 'worker-b',
        nowMs: baseMs + 2_000,
      });
      assert.equal(lockB.acquired, false);
      if (lockB.acquired) throw new Error('expected lockB rejected');
      assert.equal(lockB.currentHolderLabel, 'worker-a');
      assert.equal('ownerToken' in lockB, false);

      // 3. Wrong ownerToken cannot release or renew Worker A's lease
      const wrongRelease = await releaseLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ownerToken: 'forged-token',
      });
      assert.equal(wrongRelease.released, false);

      const wrongRenew = await renewLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ownerToken: 'forged-token',
        ttlMs: 10_000,
        nowMs: baseMs + 3_000,
      });
      assert.equal(wrongRenew.renewed, false);

      // 4. Valid owner renews successfully
      const okRenew = await renewLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ownerToken: lockA.lease.ownerToken,
        ttlMs: 10_000,
        nowMs: baseMs + 5_000,
      });
      assert.equal(okRenew.renewed, true);
      assert.equal(okRenew.expiresAtMs, baseMs + 15_000);

      // 5. After expiry, Worker B atomically takes over with incremented fencingToken
      const takeoverB = await acquireLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ttlMs: 10_000,
        holderLabel: 'worker-b',
        nowMs: baseMs + 16_000,
      });
      assert.equal(takeoverB.acquired, true);
      if (!takeoverB.acquired) throw new Error('expected takeoverB');
      assert.equal(takeoverB.lease.fencingToken, 2);

      // 6. Stale Worker A release CANNOT delete Worker B's taken-over lease!
      const staleReleaseA = await releaseLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ownerToken: lockA.lease.ownerToken,
      });
      assert.equal(staleReleaseA.released, false);

      // 7. Valid Worker B release cleans up cleanly, enabling withLockLease
      const cleanReleaseB = await releaseLockLease(client, {
        lockKey: 'velacore_job:daily-backup',
        ownerToken: takeoverB.lease.ownerToken,
      });
      assert.equal(cleanReleaseB.released, true);

      // 8. Concurrent multi-connection race across 6 independent callers
      const conns = await Promise.all(
        Array.from({ length: 6 }, () => createTursoConnection({ url: tmp.url, busyTimeoutMs: 250 }))
      );
      try {
        const raceResults = await Promise.all(
          conns.map((c, idx) =>
            acquireLockLease(c.client, {
              lockKey: 'velacore_job:race',
              ttlMs: 30_000,
              holderLabel: `racer-${idx}`,
            })
          )
        );
        const winners = raceResults.filter((r) => r.acquired);
        assert.equal(winners.length, 1, 'Exactly one concurrent caller must win distributed lock lease');
      } finally {
        for (const c of conns) c.client.close();
      }

      // 9. withLockLease convenience wrapper releases automatically
      const ran = await withLockLease(
        client,
        { lockKey: 'velacore_job:scoped', ttlMs: 5_000, holderLabel: 'scoped' },
        async (lease) => {
          assert.ok(lease.ownerToken);
          return 42;
        }
      );
      assert.equal(ran.acquired, true);
      if (ran.acquired) assert.equal(ran.result, 42);
    } finally {
      client.close();
    }
  });

  it('generates collision-free VelaCore sequences concurrently and prevents silent counter resets', async () => {
    const tmp = createTempDbUrl('velacore-turso-seq-');
    cleanups.push(tmp.cleanup);

    const { client } = await createTursoConnection({ url: tmp.url, initSchema: true });
    try {
      // Preserves exact VelaCore formats across prefixes
      const fixedDate = new Date('2026-12-06T07:00:00.000Z'); // 12:00 Asia/Karachi -> 20261206
      const inv1 = await nextTursoDocumentCode(client, 'INV', { date: fixedDate });
      const rcp1 = await nextTursoDocumentCode(client, 'RCP', { date: fixedDate });
      const pur1 = await nextTursoDocumentCode(client, 'PUR', { date: fixedDate });
      const ppay1 = await nextTursoDocumentCode(client, 'PPAY', { date: fixedDate });
      const exp1 = await nextTursoDocumentCode(client, 'EXP', { date: fixedDate });
      const epay1 = await nextTursoDocumentCode(client, 'EPAY', { date: fixedDate });
      const cus1 = await nextTursoEntityCode(client, 'CUS');
      const sup1 = await nextTursoEntityCode(client, 'SUP');

      assert.equal(inv1, 'INV-20261206-000001');
      assert.equal(rcp1, 'RCP-20261206-000001');
      assert.equal(pur1, 'PUR-20261206-000001');
      assert.equal(ppay1, 'PPAY-20261206-000001');
      assert.equal(exp1, 'EXP-20261206-000001');
      assert.equal(epay1, 'EPAY-20261206-000001');
      assert.equal(cus1, 'CUS-000001');
      assert.equal(sup1, 'SUP-000001');

      // Seeding minimum floor raises counter and refuses silent backward reset
      await seedTursoSequenceCounter(client, {
        sequenceName: 'INV:20261206',
        prefix: 'INV',
        scopeKey: '20261206',
        minimumValue: 42,
      });
      await seedTursoSequenceCounter(client, {
        sequenceName: 'INV:20261206',
        prefix: 'INV',
        scopeKey: '20261206',
        minimumValue: 10, // Attempted lower seed must NEVER reset backward!
      });
      const stateAfterLowerSeed = await inspectTursoSequenceCounter(client, 'INV:20261206');
      assert.equal(stateAfterLowerSeed?.currentValue, 42);

      const invNext = await nextTursoDocumentCode(client, 'INV', { date: fixedDate });
      assert.equal(invNext, 'INV-20261206-000043');

      // Multi-connection concurrent allocation (4 independent clients * 5 sequences = 20 unique values)
      const conns = await Promise.all(
        Array.from({ length: 4 }, () => createTursoConnection({ url: tmp.url, busyTimeoutMs: 250 }))
      );
      try {
        const allocated = await Promise.all(
          conns.flatMap((c) =>
            Array.from({ length: 5 }, () =>
              allocateTursoSequence(c.client, {
                sequenceName: 'ORD:20261206',
                prefix: 'ORD',
                scopeKey: '20261206',
              })
            )
          )
        );

        assert.equal(allocated.length, 20);
        const unique = new Set(allocated);
        assert.equal(unique.size, 20, 'Concurrent sequence allocations must never produce duplicates');
        const sorted = [...allocated].sort((a, b) => a - b);
        assert.deepEqual(
          sorted,
          Array.from({ length: 20 }, (_, i) => i + 1)
        );
      } finally {
        for (const c of conns) c.client.close();
      }
    } finally {
      client.close();
    }
  });
});
