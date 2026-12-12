import crypto from 'node:crypto';
import type { Client, InValue, Transaction } from '@libsql/client';
import { nowUtcIso } from '../../../db/turso-schema.ts';
import { withTursoImmediateTransaction } from './transactions.ts';

/**
 * VelaCore Phase B — Portable Concurrency Primitives for Turso / libSQL
 *
 * Replaces two PostgreSQL-specific concurrency mechanisms:
 * 1. Row-level `SELECT ... FOR UPDATE` -> replaced by `BEGIN IMMEDIATE` write transactions
 *    plus atomic guarded conditional `UPDATE ... WHERE ...` inspecting `rowsAffected`.
 * 2. Session-level `pg_try_advisory_lock` / `pg_advisory_unlock` -> replaced by
 *    database-backed lease rows in `distributed_lock_leases` with UTC expiry and
 *    strict `owner_token` verification.
 *
 * IMPORTANT CONCURRENCY CAVEAT:
 * SQLite / Turso allows a single active writer at a time per database primary.
 * Leases prevent overlapping scheduled jobs or backup operations across stateless app
 * instances even across non-transactional pauses (such as R2 uploads), while short
 * `BEGIN IMMEDIATE` transactions handle in-transaction row safety.
 */

export type TursoExecutor = Pick<Client, 'execute'> | Pick<Transaction, 'execute'>;

const SAFE_SQL_IDENTIFIER = /^[a-z_][a-z0-9_]{0,63}$/;
const SAFE_LOCK_KEY = /^[a-zA-Z0-9:._-]{1,120}$/;

function assertSqlIdentifier(value: string, label: string): string {
  if (!SAFE_SQL_IDENTIFIER.test(value)) {
    throw new Error(`Invalid SQL identifier for ${label}: "${value}"`);
  }
  return value;
}

export class AtomicGuardConflictError extends Error {
  readonly code = 'ATOMIC_GUARD_CONFLICT';
  readonly statusCode = 409;
  readonly entity: string;

  constructor(entity: string, message: string) {
    super(message);
    this.name = 'AtomicGuardConflictError';
    this.entity = entity;
  }
}

export interface AtomicGuardResult {
  updated: boolean;
  rowsAffected: number;
}

/**
 * Generic atomic conditional update helper.
 * Callers provide a parameterized SQL `UPDATE ... WHERE ...` statement; this verifies
 * `rowsAffected` cleanly instead of relying on PostgreSQL `FOR UPDATE` row locks.
 */
export async function executeAtomicGuardedUpdate(
  tx: TursoExecutor,
  sqlText: string,
  args: InValue[]
): Promise<AtomicGuardResult> {
  const res = await tx.execute({ sql: sqlText, args });
  const rowsAffected = Number(res.rowsAffected ?? 0);
  return {
    updated: rowsAffected > 0,
    rowsAffected,
  };
}

/**
 * Atomically decrements a non-negative balance/stock column only when `current >= delta`.
 * Safe replacement for `SELECT ... FOR UPDATE` + in-memory check + `UPDATE`:
 *   - Inventory stock (`inventory_balances.quantity_on_hand`)
 *   - Batch remaining quantity (`inventory_batches.remaining_quantity`)
 */
export async function atomicDecrementNonNegative(
  tx: TursoExecutor,
  params: {
    table: string;
    quantityColumn: string;
    idColumn?: string;
    recordId: number | string;
    decrementBy: number;
    extraWhereSql?: string;
    extraWhereArgs?: InValue[];
    extraSetSql?: string;
    extraSetArgs?: InValue[];
  }
): Promise<AtomicGuardResult> {
  const table = assertSqlIdentifier(params.table, 'table');
  const qtyCol = assertSqlIdentifier(params.quantityColumn, 'quantityColumn');
  const idCol = assertSqlIdentifier(params.idColumn || 'id', 'idColumn');

  if (!Number.isFinite(params.decrementBy) || params.decrementBy <= 0) {
    throw new Error(`decrementBy must be positive (received ${params.decrementBy}).`);
  }

  const extraSet = params.extraSetSql ? `, ${params.extraSetSql}` : '';
  const extraWhere = params.extraWhereSql ? ` AND (${params.extraWhereSql})` : '';
  const args: InValue[] = [
    params.decrementBy,
    ...(params.extraSetArgs ?? []),
    params.recordId,
    params.decrementBy,
    ...(params.extraWhereArgs ?? []),
  ];

  const sqlText = `UPDATE ${table} SET ${qtyCol} = ${qtyCol} - ?${extraSet} WHERE ${idCol} = ? AND ${qtyCol} >= ?${extraWhere}`;
  return executeAtomicGuardedUpdate(tx, sqlText, args);
}

/**
 * Atomically increments a cumulative amount/quantity column only when
 * `(current + delta) <= capValue` (or `capColumn`).
 * Safe replacement for `FOR UPDATE` boundary checks on:
 *   - Purchase payments (`paid_amount_paisa <= total_amount_paisa`)
 *   - Customer refunds (`refunded_amount_paisa <= total_refund_paisa`)
 *   - Returnable order item quantities (`returned_qty <= quantity`)
 */
export async function atomicIncrementWithinCap(
  tx: TursoExecutor,
  params: {
    table: string;
    amountColumn: string;
    capColumn: string;
    idColumn?: string;
    recordId: number | string;
    incrementBy: number;
    extraWhereSql?: string;
    extraWhereArgs?: InValue[];
    extraSetSql?: string;
    extraSetArgs?: InValue[];
  }
): Promise<AtomicGuardResult> {
  const table = assertSqlIdentifier(params.table, 'table');
  const amtCol = assertSqlIdentifier(params.amountColumn, 'amountColumn');
  const capCol = assertSqlIdentifier(params.capColumn, 'capColumn');
  const idCol = assertSqlIdentifier(params.idColumn || 'id', 'idColumn');

  if (!Number.isFinite(params.incrementBy) || params.incrementBy <= 0) {
    throw new Error(`incrementBy must be positive (received ${params.incrementBy}).`);
  }

  const extraSet = params.extraSetSql ? `, ${params.extraSetSql}` : '';
  const extraWhere = params.extraWhereSql ? ` AND (${params.extraWhereSql})` : '';
  const args: InValue[] = [
    params.incrementBy,
    ...(params.extraSetArgs ?? []),
    params.recordId,
    params.incrementBy,
    ...(params.extraWhereArgs ?? []),
  ];

  const sqlText = `UPDATE ${table} SET ${amtCol} = ${amtCol} + ?${extraSet} WHERE ${idCol} = ? AND (${amtCol} + ?) <= ${capCol}${extraWhere}`;
  return executeAtomicGuardedUpdate(tx, sqlText, args);
}

/**
 * Atomically transitions an entity's status column only if its current status matches `expectedStatus`.
 */
export async function atomicCompareAndSetStatus(
  tx: TursoExecutor,
  params: {
    table: string;
    statusColumn?: string;
    idColumn?: string;
    recordId: number | string;
    expectedStatus: string;
    nextStatus: string;
    extraSetSql?: string;
    extraSetArgs?: InValue[];
  }
): Promise<AtomicGuardResult> {
  const table = assertSqlIdentifier(params.table, 'table');
  const statusCol = assertSqlIdentifier(params.statusColumn || 'status', 'statusColumn');
  const idCol = assertSqlIdentifier(params.idColumn || 'id', 'idColumn');

  const extraSet = params.extraSetSql ? `, ${params.extraSetSql}` : '';
  const args: InValue[] = [
    params.nextStatus,
    ...(params.extraSetArgs ?? []),
    params.recordId,
    params.expectedStatus,
  ];

  const sqlText = `UPDATE ${table} SET ${statusCol} = ?${extraSet} WHERE ${idCol} = ? AND ${statusCol} = ?`;
  return executeAtomicGuardedUpdate(tx, sqlText, args);
}

export function assertAtomicGuardApplied(
  result: AtomicGuardResult,
  entity: string,
  failureMessage: string
): void {
  if (!result.updated || result.rowsAffected < 1) {
    throw new AtomicGuardConflictError(entity, failureMessage);
  }
}

// =============================================================================
// DISTRIBUTED LOCK LEASES (`distributed_lock_leases`)
// =============================================================================

export interface DistributedLockLease {
  lockKey: string;
  ownerToken: string;
  holderLabel: string | null;
  fencingToken: number;
  acquiredAtMs: number;
  expiresAtMs: number;
  acquiredAt: string;
  expiresAt: string;
}

export type AcquireLockLeaseResult =
  | { acquired: true; lease: DistributedLockLease }
  | {
      acquired: false;
      lockKey: string;
      currentHolderLabel: string | null;
      expiresAt: string | null;
      expiresAtMs: number | null;
    };

function validateLockKey(lockKey: string): string {
  const trimmed = lockKey.trim();
  if (!SAFE_LOCK_KEY.test(trimmed)) {
    throw new Error(
      `Invalid lockKey "${lockKey}". Allowed characters: letters, digits, ':', '.', '_', '-' (1..120 chars).`
    );
  }
  return trimmed;
}

function validateTtlMs(ttlMs: number): number {
  if (!Number.isInteger(ttlMs) || ttlMs < 500 || ttlMs > 86_400_000) {
    throw new Error(`Invalid lock ttlMs "${ttlMs}". Must be an integer between 500 and 86,400,000 ms.`);
  }
  return ttlMs;
}

/**
 * Atomically acquires (or takes over if expired, or re-enters with matching ownerToken)
 * a distributed lock lease row in `distributed_lock_leases`.
 */
export async function acquireLockLease(
  client: Client,
  params: {
    lockKey: string;
    ttlMs: number;
    ownerToken?: string;
    holderLabel?: string | null;
    nowMs?: number;
  }
): Promise<AcquireLockLeaseResult> {
  const lockKey = validateLockKey(params.lockKey);
  const ttlMs = validateTtlMs(params.ttlMs);
  const ownerToken = params.ownerToken?.trim() || crypto.randomUUID();
  const holderLabel = params.holderLabel?.slice(0, 120) ?? null;
  const nowMs = params.nowMs ?? Date.now();
  const expiresAtMs = nowMs + ttlMs;
  const acquiredIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(expiresAtMs).toISOString();
  const updatedIso = nowUtcIso();

  return withTursoImmediateTransaction(
    client,
    async (tx) => {
      const upsertRes = await tx.execute({
        sql: `
          INSERT INTO distributed_lock_leases (
            lock_key, owner_token, holder_label, fencing_token,
            acquired_at_ms, expires_at_ms, acquired_at, expires_at, updated_at
          )
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
          ON CONFLICT(lock_key) DO UPDATE SET
            owner_token = excluded.owner_token,
            holder_label = excluded.holder_label,
            fencing_token = distributed_lock_leases.fencing_token + 1,
            acquired_at_ms = excluded.acquired_at_ms,
            expires_at_ms = excluded.expires_at_ms,
            acquired_at = excluded.acquired_at,
            expires_at = excluded.expires_at,
            updated_at = excluded.updated_at
          WHERE distributed_lock_leases.expires_at_ms <= excluded.acquired_at_ms
             OR distributed_lock_leases.owner_token = excluded.owner_token
        `,
        args: [
          lockKey,
          ownerToken,
          holderLabel,
          nowMs,
          expiresAtMs,
          acquiredIso,
          expiresIso,
          updatedIso,
        ],
      });

      if (Number(upsertRes.rowsAffected ?? 0) === 1) {
        const rowRes = await tx.execute({
          sql: `
            SELECT lock_key, owner_token, holder_label, fencing_token,
                   acquired_at_ms, expires_at_ms, acquired_at, expires_at
            FROM distributed_lock_leases
            WHERE lock_key = ? AND owner_token = ?
          `,
          args: [lockKey, ownerToken],
        });
        const row = rowRes.rows[0] as Record<string, unknown> | undefined;
        if (row) {
          return {
            acquired: true as const,
            lease: {
              lockKey: String(row.lock_key),
              ownerToken: String(row.owner_token),
              holderLabel: row.holder_label ? String(row.holder_label) : null,
              fencingToken: Number(row.fencing_token),
              acquiredAtMs: Number(row.acquired_at_ms),
              expiresAtMs: Number(row.expires_at_ms),
              acquiredAt: String(row.acquired_at),
              expiresAt: String(row.expires_at),
            },
          };
        }
      }

      const existingRes = await tx.execute({
        sql: `
          SELECT holder_label, expires_at, expires_at_ms
          FROM distributed_lock_leases
          WHERE lock_key = ?
        `,
        args: [lockKey],
      });
      const existing = existingRes.rows[0] as Record<string, unknown> | undefined;

      return {
        acquired: false as const,
        lockKey,
        currentHolderLabel: existing?.holder_label ? String(existing.holder_label) : null,
        expiresAt: existing?.expires_at ? String(existing.expires_at) : null,
        expiresAtMs: existing?.expires_at_ms !== undefined ? Number(existing.expires_at_ms) : null,
      };
    },
    { operationName: `acquire_lock:${lockKey}` }
  );
}

/**
 * Renews an active lock lease ONLY if the caller holds the exact `ownerToken`
 * and the lease has not yet expired.
 */
export async function renewLockLease(
  client: Client,
  params: {
    lockKey: string;
    ownerToken: string;
    ttlMs: number;
    nowMs?: number;
  }
): Promise<{ renewed: boolean; expiresAt?: string; expiresAtMs?: number }> {
  const lockKey = validateLockKey(params.lockKey);
  const ttlMs = validateTtlMs(params.ttlMs);
  const ownerToken = params.ownerToken.trim();
  if (!ownerToken) {
    return { renewed: false };
  }

  const nowMs = params.nowMs ?? Date.now();
  const nextExpiresAtMs = nowMs + ttlMs;
  const nextExpiresIso = new Date(nextExpiresAtMs).toISOString();
  const updatedIso = nowUtcIso();

  return withTursoImmediateTransaction(
    client,
    async (tx) => {
      const res = await tx.execute({
        sql: `
          UPDATE distributed_lock_leases
          SET expires_at_ms = ?, expires_at = ?, updated_at = ?
          WHERE lock_key = ? AND owner_token = ? AND expires_at_ms > ?
        `,
        args: [nextExpiresAtMs, nextExpiresIso, updatedIso, lockKey, ownerToken, nowMs],
      });

      if (Number(res.rowsAffected ?? 0) === 1) {
        return {
          renewed: true,
          expiresAt: nextExpiresIso,
          expiresAtMs: nextExpiresAtMs,
        };
      }
      return { renewed: false };
    },
    { operationName: `renew_lock:${lockKey}` }
  );
}

/**
 * Releases a distributed lock lease ONLY if `ownerToken` matches.
 * Prevents a slower/stale worker from deleting a lock that already expired and was
 * acquired by another worker.
 */
export async function releaseLockLease(
  client: Client,
  params: {
    lockKey: string;
    ownerToken: string;
  }
): Promise<{ released: boolean }> {
  const lockKey = validateLockKey(params.lockKey);
  const ownerToken = params.ownerToken.trim();
  if (!ownerToken) {
    return { released: false };
  }

  return withTursoImmediateTransaction(
    client,
    async (tx) => {
      const res = await tx.execute({
        sql: `
          DELETE FROM distributed_lock_leases
          WHERE lock_key = ? AND owner_token = ?
        `,
        args: [lockKey, ownerToken],
      });
      return { released: Number(res.rowsAffected ?? 0) === 1 };
    },
    { operationName: `release_lock:${lockKey}` }
  );
}

/**
 * Convenience guard combining lease acquisition, work execution, and safe ownerToken cleanup.
 */
export async function withLockLease<T>(
  client: Client,
  params: {
    lockKey: string;
    ttlMs: number;
    holderLabel?: string | null;
  },
  fn: (lease: DistributedLockLease) => Promise<T>
): Promise<{ acquired: true; result: T } | { acquired: false; lockKey: string; expiresAt: string | null }> {
  const acquired = await acquireLockLease(client, params);
  if (!acquired.acquired) {
    return {
      acquired: false,
      lockKey: acquired.lockKey,
      expiresAt: acquired.expiresAt,
    };
  }

  try {
    const result = await fn(acquired.lease);
    return { acquired: true, result };
  } finally {
    await releaseLockLease(client, {
      lockKey: acquired.lease.lockKey,
      ownerToken: acquired.lease.ownerToken,
    }).catch((err) => {
      console.error(`Failed releasing distributed lock lease "${acquired.lease.lockKey}":`, err);
    });
  }
}
