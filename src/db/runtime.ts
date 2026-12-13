import { AsyncLocalStorage } from 'node:async_hooks';
import type { Client, Transaction } from '@libsql/client';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/libsql';
import { sqliteBusinessSchema } from './sqlite-schema.ts';
import {
  TursoSchemaNotReadyError,
  ensureTursoSchemaReadOnlyReady,
  getTursoClient,
  getTursoCompleteDb,
  tursoCompleteSchema,
  type TursoCompleteDatabase,
} from './turso.ts';
import { checkTursoSchemaReadiness } from './turso-migrations.ts';
import {
  assertNoActiveTursoTransaction,
  withTursoImmediateTransaction,
} from '../server/lib/turso/transactions.ts';

/**
 * VelaCore Runtime Database Context & Transaction Manager (Turso / libSQL ONLY)
 *
 * Architectural guarantees:
 * - Turso (`@libsql/client` + `sqlite-schema.ts`) is the SOLE runtime database.
 * - Explicit `runWithTursoExecution(...)` scopes allow isolated tests and harnesses
 *   to bind an ephemeral libSQL database without touching shared global state.
 * - Outside an explicit scope, requests execute directly against the configured
 *   centralized Turso singleton (`getTursoClient()` / `getTursoCompleteDb()`), failing
 *   loudly with `TursoConfigError` (503) if credentials are unset.
 * - Zero PostgreSQL, zero dual-write, zero silent fallback.
 */

export type RuntimeDb = TursoCompleteDatabase;
export type RuntimeTables = typeof sqliteBusinessSchema;

export interface TursoExecutionContext {
  client: Client;
  db: TursoCompleteDatabase;
  rawTx?: Transaction;
  txDb?: TursoCompleteDatabase;
}

const tursoContextStorage = new AsyncLocalStorage<TursoExecutionContext>();
const verifiedScopedClients = new WeakSet<Client>();

/**
 * Verifies schema readiness using ONLY lightweight read queries (0 DDL).
 * Warm connections execute 0 SQL statements.
 */
export async function ensureRuntimeSchemaReady(): Promise<void> {
  const scoped = tursoContextStorage.getStore();
  if (scoped) {
    if (verifiedScopedClients.has(scoped.client)) {
      return;
    }
    const readiness = await checkTursoSchemaReadiness(scoped.client, {
      includeMissingDetails: true,
    });
    if (!readiness.ready) {
      throw new TursoSchemaNotReadyError(
        readiness.reason || 'Turso database schema is not ready.',
        readiness
      );
    }
    verifiedScopedClients.add(scoped.client);
    return;
  }

  await ensureTursoSchemaReadOnlyReady();
}

export function invalidateScopedReadinessCache(client?: Client): void {
  if (client) {
    verifiedScopedClients.delete(client);
  }
}

/**
 * Explicitly executes `fn` against a supplied Turso/libSQL connection & schema
 * (primarily for isolated unit/integration/E2E test scopes).
 */
export async function runWithTursoExecution<T>(
  ctx: { client: Client; db?: TursoCompleteDatabase },
  fn: () => Promise<T>
): Promise<T> {
  const completeDb = ctx.db ?? drizzle(ctx.client, { schema: tursoCompleteSchema });
  return tursoContextStorage.run(
    {
      client: ctx.client,
      db: completeDb,
    },
    fn
  );
}

export function getTursoExecutionContext(): TursoExecutionContext {
  const scoped = tursoContextStorage.getStore();
  if (scoped) {
    return scoped;
  }
  return {
    client: getTursoClient(),
    db: getTursoCompleteDb(),
  };
}

export function getRuntimeTursoClient(): Client {
  return tursoContextStorage.getStore()?.client ?? getTursoClient();
}

export function getRawTursoTx(): Transaction | undefined {
  return tursoContextStorage.getStore()?.rawTx;
}

/**
 * Returns the active Drizzle Turso database instance.
 * Returns the active transaction Drizzle wrapper when inside `runInRuntimeTransaction`,
 * preventing SQLITE_BUSY self-locks.
 */
export function getRuntimeDb(): RuntimeDb {
  const ctx = tursoContextStorage.getStore();
  if (ctx) {
    return ctx.txDb ?? ctx.db;
  }
  return getTursoCompleteDb();
}

/**
 * Returns the SQLite/Turso business Drizzle schema definitions (`src/db/sqlite-schema.ts`).
 */
export function getRuntimeTables(): RuntimeTables {
  return sqliteBusinessSchema;
}

/**
 * Prevents long-running external I/O (Cloudflare R2 upload/download, PDF rendering,
 * external HTTP) from executing while holding an open Turso BEGIN IMMEDIATE write tx.
 */
export function assertNoActiveRuntimeTransaction(externalOperationName: string): void {
  const ctx = tursoContextStorage.getStore();
  if (ctx?.rawTx) {
    assertNoActiveTursoTransaction(ctx.rawTx, externalOperationName);
  }
}

/**
 * Executes `fn` inside a serialized `BEGIN IMMEDIATE` libSQL write transaction with
 * bounded `SQLITE_BUSY` retry, propagating `{ rawTx, txDb }` through AsyncLocalStorage
 * so nested helpers participate cleanly in the same outer transaction without deadlocking.
 */
export async function runInRuntimeTransaction<T>(
  fn: (tx: RuntimeDb) => Promise<T>,
  options?: {
    operationName?: string;
    maxAttempts?: number;
  }
): Promise<T> {
  const scoped = tursoContextStorage.getStore();
  if (scoped?.rawTx && scoped.txDb) {
    return fn(scoped.txDb);
  }

  const client = scoped?.client ?? getTursoClient();
  const baseDb = scoped?.db ?? getTursoCompleteDb();

  return withTursoImmediateTransaction(
    client,
    async (rawTx) => {
      const txDb = drizzle(rawTx as unknown as Client, { schema: tursoCompleteSchema });
      return tursoContextStorage.run(
        {
          client,
          db: baseDb,
          rawTx,
          txDb,
        },
        () => fn(txDb)
      );
    },
    {
      operationName: options?.operationName,
      maxAttempts: options?.maxAttempts,
    }
  );
}

/**
 * Executes a SQL statement across Drizzle libSQL (`executor.run`) or raw
 * `@libsql/client` (`executor.execute`), returning normalized plain row records.
 */
export async function executeRawRows<T extends Record<string, unknown> = Record<string, unknown>>(
  executor: unknown,
  query: SQL | string
): Promise<T[]> {
  if (!executor || typeof executor !== 'object') {
    throw new Error('Invalid database executor passed to executeRawRows.');
  }
  const execObj = executor as {
    run?: (q: SQL) => Promise<{ rows?: unknown[] }>;
    execute?: (q: SQL | string) => Promise<{ rows?: unknown[] }>;
  };

  if (typeof execObj.run === 'function') {
    const sqlObj = typeof query === 'string' ? sql.raw(query) : query;
    const res = await execObj.run(sqlObj);
    return (res.rows ?? []) as T[];
  }

  if (typeof execObj.execute === 'function') {
    const res = await execObj.execute(typeof query === 'string' ? query : (query as never));
    return (res.rows ?? []) as T[];
  }

  throw new Error('Executor does not support raw SQL execution on Turso.');
}
