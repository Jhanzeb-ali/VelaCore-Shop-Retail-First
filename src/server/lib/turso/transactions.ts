import type { Client, Transaction } from '@libsql/client';

/**
 * VelaCore Phase B — libSQL Transaction & Bounded Retry Foundation
 *
 * Design & Ownership Rules:
 * 1. Write transactions MUST use `BEGIN IMMEDIATE` semantics (`client.transaction('write')`)
 *    so SQLite acquires the write lock up front and avoids mid-transaction read->write
 *    deadlocks (SQLITE_BUSY snapshot upgrade failures).
 * 2. Keep transactions short and strictly local to database operations:
 *    NEVER perform R2 uploads/downloads, external HTTP calls, email/SMS, or PDF
 *    rendering while holding an open libSQL write transaction.
 * 3. Transaction ownership stays with the top-level caller:
 *    If `existingTx` is passed into a helper, it participates in the outer transaction
 *    and MUST NOT commit, roll back, or blindly retry internally.
 * 4. Bounded retry ONLY wraps transient SQLite lock contention (`SQLITE_BUSY` / `SQLITE_LOCKED`)
 *    on explicitly idempotent or top-level fresh transactions. Domain errors and
 *    constraint violations (`SQLITE_CONSTRAINT`) fail immediately.
 */

export interface SqliteBusyRetryOptions {
  operationName: string;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  allowRetry?: boolean;
  signal?: AbortSignal;
  sleepFn?: (ms: number) => Promise<void>;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

export interface TursoWriteTxOptions extends Omit<SqliteBusyRetryOptions, 'operationName'> {
  operationName?: string;
  existingTx?: Transaction;
}

const TRANSIENT_LOCK_CODES = new Set([
  'SQLITE_BUSY',
  'SQLITE_BUSY_SNAPSHOT',
  'SQLITE_BUSY_RECOVERY',
  'SQLITE_BUSY_TIMEOUT',
  'SQLITE_LOCKED',
  'SQLITE_LOCKED_SHAREDCACHE',
]);

const activeTransactions = new WeakSet<object>();

export function markTransactionActive(tx: Transaction): void {
  activeTransactions.add(tx as unknown as object);
}

export function clearTransactionActive(tx: Transaction): void {
  activeTransactions.delete(tx as unknown as object);
}

export function isTransactionMarkedActive(tx: Transaction | null | undefined): boolean {
  return Boolean(tx && activeTransactions.has(tx as unknown as object));
}

/**
 * Guard helper to prevent long-running external I/O (R2, HTTP, PDF) inside an active transaction.
 */
export function assertNoActiveTursoTransaction(
  tx: Transaction | null | undefined,
  externalOperationName: string
): void {
  if (isTransactionMarkedActive(tx)) {
    throw new Error(
      `[TursoTransactionGuard] External operation "${externalOperationName}" cannot execute inside an open libSQL write transaction.`
    );
  }
}

export function isSqliteBusyOrLockedError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;

  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const obj = current as {
      code?: unknown;
      extendedCode?: unknown;
      rawCode?: unknown;
      message?: unknown;
      cause?: unknown;
    };

    const codeCandidates = [obj.code, obj.extendedCode, obj.rawCode]
      .filter((c): c is string => typeof c === 'string')
      .map((c) => c.toUpperCase());

    for (const c of codeCandidates) {
      if (TRANSIENT_LOCK_CODES.has(c) || c.startsWith('SQLITE_BUSY') || c.startsWith('SQLITE_LOCKED')) {
        return true;
      }
    }

    if (typeof obj.message === 'string') {
      const msg = obj.message.toUpperCase();
      if (
        msg.includes('SQLITE_BUSY') ||
        msg.includes('SQLITE_LOCKED') ||
        msg.includes('DATABASE IS LOCKED') ||
        msg.includes('DATABASE TABLE IS LOCKED') ||
        msg.includes('DATABASE SCHEMA IS LOCKED')
      ) {
        return true;
      }
    }

    current = obj.cause;
  }

  return false;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeBackoffDelayMs(
  attempt: number,
  baseDelayMs: number,
  maxDelayMs: number,
  jitterRatio: number
): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitter = exp * jitterRatio * Math.random();
  return Math.max(1, Math.round(exp + jitter));
}

/**
 * Bounded retry wrapper specifically for transient `SQLITE_BUSY` / `SQLITE_LOCKED` failures.
 * Rejects immediately for constraint errors, syntax errors, non-retryable operations,
 * or aborted signals.
 */
export async function withSqliteBusyRetry<T>(
  fn: (attempt: number) => Promise<T>,
  options: SqliteBusyRetryOptions
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(10, options.maxAttempts ?? 5));
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? 25);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 400);
  const jitterRatio = Math.max(0, Math.min(1, options.jitterRatio ?? 0.3));
  const allowRetry = options.allowRetry ?? true;
  const sleep = options.sleepFn ?? defaultSleep;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new Error(`Operation "${options.operationName}" aborted before attempt ${attempt}.`);
    }

    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      const retryable = allowRetry && isSqliteBusyOrLockedError(err);
      if (!retryable || attempt >= maxAttempts) {
        throw err;
      }

      const delayMs = computeBackoffDelayMs(attempt, baseDelayMs, maxDelayMs, jitterRatio);
      options.onRetry?.({ attempt, delayMs, error: err });
      await sleep(delayMs);
    }
  }

  throw lastError;
}

const localClientWriteQueues = new WeakMap<Client, Promise<unknown>>();

async function runSerializedIfLocalClient<T>(client: Client, work: () => Promise<T>): Promise<T> {
  const protocol = (client as { protocol?: string }).protocol;
  if (protocol !== 'file') {
    return work();
  }

  const prev = localClientWriteQueues.get(client) ?? Promise.resolve();
  const next = prev.then(
    () => work(),
    () => work()
  );
  localClientWriteQueues.set(client, next);
  try {
    return await next;
  } finally {
    if (localClientWriteQueues.get(client) === next) {
      localClientWriteQueues.delete(client);
    }
  }
}

async function recoverLocalClientAfterBusyIfNeeded(client: Client, error: unknown): Promise<void> {
  if (client.protocol !== 'file' || !isSqliteBusyOrLockedError(error)) {
    return;
  }
  if (typeof client.reconnect === 'function') {
    try {
      await Promise.resolve(client.reconnect());
      await client.execute('PRAGMA foreign_keys = ON');
    } catch {
      // ignore reconnect recovery failure; retry or caller handles final error
    }
  }
}

/**
 * Executes `fn` inside a libSQL `'write'` (`BEGIN IMMEDIATE`) transaction with automatic
 * commit on success, guaranteed rollback on exception, and resource cleanup (`tx.close()`).
 *
 * When `options.existingTx` is supplied, participates in the outer transaction without
 * opening/committing/rolling back a nested transaction or retrying internally.
 */
export async function withTursoImmediateTransaction<T>(
  client: Client,
  fn: (tx: Transaction) => Promise<T>,
  options: TursoWriteTxOptions = {}
): Promise<T> {
  if (options.existingTx) {
    return fn(options.existingTx);
  }

  const operationName = options.operationName || 'turso_write_tx';

  return runSerializedIfLocalClient(client, () =>
    withSqliteBusyRetry(
      async () => {
        let tx: Transaction | null = null;
        let committed = false;

        try {
          tx = await client.transaction('write');
          markTransactionActive(tx);
          const result = await fn(tx);
          await tx.commit();
          committed = true;
          return result;
        } catch (err) {
          if (tx && !committed) {
            try {
              await tx.rollback();
            } catch {
              // Rollback may fail if SQLite already auto-rolled back on busy/IO error; ensure tx.close() still runs
            }
          }
          if (tx) {
            clearTransactionActive(tx);
            try {
              tx.close();
            } catch {
              // ignore close errors
            }
            tx = null;
          }
          await recoverLocalClientAfterBusyIfNeeded(client, err);
          throw err;
        } finally {
          if (tx) {
            clearTransactionActive(tx);
            try {
              tx.close();
            } catch {
              // ignore close errors
            }
          }
        }
      },
      {
        operationName,
        maxAttempts: options.maxAttempts,
        baseDelayMs: options.baseDelayMs,
        maxDelayMs: options.maxDelayMs,
        jitterRatio: options.jitterRatio,
        allowRetry: options.allowRetry ?? true,
        signal: options.signal,
        sleepFn: options.sleepFn,
        onRetry: options.onRetry,
      }
    )
  );
}

/**
 * Executes a read-only snapshot transaction (`BEGIN DEFERRED` / `'read'`).
 */
export async function withTursoReadTransaction<T>(
  client: Client,
  fn: (tx: Transaction) => Promise<T>
): Promise<T> {
  const tx = await client.transaction('read');
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    try {
      await tx.rollback();
    } catch {
      // ignore
    }
    throw err;
  } finally {
    try {
      tx.close();
    } catch {
      // ignore
    }
  }
}
