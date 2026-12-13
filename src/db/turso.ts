import crypto from 'node:crypto';
import { createClient, type Client } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import { sqliteBusinessSchema } from './sqlite-schema.ts';
import {
  initializeTursoCompleteSchema,
  type TursoCompleteSchemaInspection,
} from './sqlite-init.ts';
import {
  checkTursoSchemaReadiness,
  type TursoSchemaReadiness,
} from './turso-migrations.ts';
import {
  initializeTursoFoundationSchema,
  tursoFoundationSchema,
} from './turso-schema.ts';

/**
 * VelaCore Database Connection: Turso (libSQL / SQLite)
 *
 * Architectural guarantees:
 * - Turso (`@libsql/client` + Drizzle `libsql`) is the EXCLUSIVE application database.
 * - No PostgreSQL, Cloud SQL, dual-write, or fallback database exists.
 * - Fails loudly when `TURSO_DATABASE_URL` or required `TURSO_AUTH_TOKEN` is missing.
 * - Credentials (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`) remain strictly server-side.
 */

export const tursoCompleteSchema = {
  ...tursoFoundationSchema,
  ...sqliteBusinessSchema,
};

export type TursoCompleteDatabase = LibSQLDatabase<typeof tursoCompleteSchema>;
export type TursoDatabase = TursoCompleteDatabase;

export type TursoUrlMode = 'remote_libsql' | 'remote_http' | 'local_file' | 'memory' | 'invalid';

export interface TursoConfig {
  url: string;
  authToken?: string;
  mode: TursoUrlMode;
  targetHost: string;
}

export interface TursoConfigStatus {
  configured: boolean;
  urlPresent: boolean;
  authTokenPresent: boolean;
  authTokenRequired: boolean;
  mode: TursoUrlMode | 'unset';
  targetHost: string | null;
  error: string | null;
}

export class TursoConfigError extends Error {
  readonly code: 'TURSO_NOT_CONFIGURED' | 'TURSO_INVALID_CONFIG';
  readonly statusCode: number;

  constructor(
    code: 'TURSO_NOT_CONFIGURED' | 'TURSO_INVALID_CONFIG',
    message: string,
    statusCode = 503
  ) {
    super(message);
    this.name = 'TursoConfigError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class TursoSchemaNotReadyError extends Error {
  readonly code = 'TURSO_SCHEMA_NOT_READY' as const;
  readonly statusCode = 503;
  readonly readiness?: TursoSchemaReadiness;

  constructor(message: string, readiness?: TursoSchemaReadiness) {
    super(message);
    this.name = 'TursoSchemaNotReadyError';
    this.readiness = readiness;
  }
}

export function classifyTursoUrl(rawUrl: string): {
  valid: boolean;
  mode: TursoUrlMode;
  targetHost: string | null;
  authTokenRequired: boolean;
  error?: string;
} {
  const url = rawUrl.trim();
  if (!url) {
    return {
      valid: false,
      mode: 'invalid',
      targetHost: null,
      authTokenRequired: true,
      error: 'TURSO_DATABASE_URL is empty.',
    };
  }

  if (url === ':memory:') {
    return {
      valid: true,
      mode: 'memory',
      targetHost: 'memory',
      authTokenRequired: false,
    };
  }

  if (url.startsWith('file:')) {
    const fileTarget = url.slice('file:'.length).trim();
    if (!fileTarget) {
      return {
        valid: false,
        mode: 'invalid',
        targetHost: null,
        authTokenRequired: false,
        error: 'Local file TURSO_DATABASE_URL must specify a valid path (e.g. file:./tmp/velacore.db).',
      };
    }
    return {
      valid: true,
      mode: 'local_file',
      targetHost: 'local-file',
      authTokenRequired: false,
    };
  }

  try {
    const parsed = new URL(url);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'libsql:' || protocol === 'wss:' || protocol === 'ws:') {
      const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      return {
        valid: true,
        mode: 'remote_libsql',
        targetHost: parsed.hostname || 'turso-remote',
        authTokenRequired: !isLoopback,
      };
    }
    if (protocol === 'https:' || protocol === 'http:') {
      const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
      if (protocol === 'http:' && !isLoopback) {
        return {
          valid: false,
          mode: 'invalid',
          targetHost: null,
          authTokenRequired: true,
          error: 'Remote Turso HTTP URLs must use https:// or libsql:// (plain http:// is allowed only for localhost).',
        };
      }
      return {
        valid: true,
        mode: 'remote_http',
        targetHost: parsed.hostname || 'turso-http',
        authTokenRequired: !isLoopback,
      };
    }
    return {
      valid: false,
      mode: 'invalid',
      targetHost: null,
      authTokenRequired: true,
      error: `Unsupported TURSO_DATABASE_URL protocol "${parsed.protocol}". Expected libsql://, https://, file:, or :memory:.`,
    };
  } catch {
    return {
      valid: false,
      mode: 'invalid',
      targetHost: null,
      authTokenRequired: true,
      error: 'TURSO_DATABASE_URL is not a valid URL or SQLite file URI.',
    };
  }
}

export function getTursoConfigStatus(): TursoConfigStatus {
  const rawUrl = process.env.TURSO_DATABASE_URL?.trim() || '';
  const rawToken = process.env.TURSO_AUTH_TOKEN?.trim() || '';

  if (!rawUrl) {
    return {
      configured: false,
      urlPresent: false,
      authTokenPresent: Boolean(rawToken),
      authTokenRequired: true,
      mode: 'unset',
      targetHost: null,
      error: 'TURSO_DATABASE_URL is not configured.',
    };
  }

  const classified = classifyTursoUrl(rawUrl);
  if (!classified.valid) {
    return {
      configured: false,
      urlPresent: true,
      authTokenPresent: Boolean(rawToken),
      authTokenRequired: classified.authTokenRequired,
      mode: 'invalid',
      targetHost: null,
      error: classified.error || 'TURSO_DATABASE_URL is invalid.',
    };
  }

  if (classified.authTokenRequired && !rawToken) {
    return {
      configured: false,
      urlPresent: true,
      authTokenPresent: false,
      authTokenRequired: true,
      mode: classified.mode,
      targetHost: classified.targetHost,
      error: 'TURSO_AUTH_TOKEN is required for remote Turso connections.',
    };
  }

  return {
    configured: true,
    urlPresent: true,
    authTokenPresent: Boolean(rawToken),
    authTokenRequired: classified.authTokenRequired,
    mode: classified.mode,
    targetHost: classified.targetHost,
    error: null,
  };
}

export function isTursoConfigured(): boolean {
  return getTursoConfigStatus().configured;
}

export function requireTursoConfig(): TursoConfig {
  const rawUrl = process.env.TURSO_DATABASE_URL?.trim() || '';
  const rawToken = process.env.TURSO_AUTH_TOKEN?.trim() || '';
  const status = getTursoConfigStatus();

  if (!status.configured) {
    const code = status.urlPresent && status.mode === 'invalid'
      ? 'TURSO_INVALID_CONFIG'
      : 'TURSO_NOT_CONFIGURED';
    throw new TursoConfigError(
      code,
      status.error || 'Turso database configuration is missing (TURSO_DATABASE_URL / TURSO_AUTH_TOKEN).'
    );
  }

  return {
    url: rawUrl,
    authToken: rawToken || undefined,
    mode: status.mode as TursoUrlMode,
    targetHost: status.targetHost || 'unknown',
  };
}

interface TursoSingletonState {
  signature: string;
  client: Client;
  completeDb: TursoCompleteDatabase;
  config: TursoConfig;
  foundationInitPromise?: Promise<void>;
  foundationReady?: boolean;
  completeInitPromise?: Promise<TursoCompleteSchemaInspection>;
  completeInspection?: TursoCompleteSchemaInspection;
  schemaReadiness?: TursoSchemaReadiness;
  schemaReadinessCheckedAtMs?: number;
  schemaReadinessPromise?: Promise<TursoSchemaReadiness>;
}

declare global {
  var _tursoSingleton: TursoSingletonState | undefined;
}

function buildConfigSignature(config: TursoConfig): string {
  const tokenHash = config.authToken
    ? crypto.createHash('sha256').update(config.authToken).digest('hex').slice(0, 12)
    : 'none';
  return `${config.url}::${tokenHash}`;
}

export async function configureTursoClientPragmas(
  client: Client,
  mode: TursoUrlMode,
  options?: { busyTimeoutMs?: number }
): Promise<void> {
  await client.execute('PRAGMA foreign_keys = ON');
  if (mode === 'local_file' || mode === 'memory') {
    const busyTimeoutMs = Math.max(0, Math.floor(options?.busyTimeoutMs ?? 5000));
    await client.execute(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
    if (mode === 'local_file') {
      await client.execute('PRAGMA journal_mode = WAL');
      await client.execute('PRAGMA synchronous = NORMAL');
    }
  }
}

/**
 * Creates a standalone libSQL client + Drizzle instance (primarily for isolated tests,
 * multi-connection concurrency tests, or scoped CLI tasks).
 * Call `close()` on the returned client when finished.
 */
export async function createTursoConnection(options: {
  url: string;
  authToken?: string;
  initSchema?: boolean;
  initCompleteSchema?: boolean;
  busyTimeoutMs?: number;
}): Promise<{
  client: Client;
  db: TursoDatabase;
  completeDb: TursoCompleteDatabase;
  mode: TursoUrlMode;
}> {
  const classified = classifyTursoUrl(options.url);
  if (!classified.valid) {
    throw new TursoConfigError(
      'TURSO_INVALID_CONFIG',
      classified.error || 'Invalid libSQL database URL'
    );
  }
  if (classified.authTokenRequired && !options.authToken?.trim()) {
    throw new TursoConfigError(
      'TURSO_NOT_CONFIGURED',
      'authToken is required for remote libSQL connections.'
    );
  }

  const isLocal = classified.mode === 'local_file' || classified.mode === 'memory';
  const client = createClient({
    url: options.url.trim(),
    authToken: options.authToken?.trim() || undefined,
    ...(isLocal ? { concurrency: 1 } : {}),
  });

  await configureTursoClientPragmas(client, classified.mode, {
    busyTimeoutMs: options.busyTimeoutMs,
  });
  if (options.initCompleteSchema) {
    await initializeTursoCompleteSchema(client);
  } else if (options.initSchema) {
    await initializeTursoFoundationSchema(client);
  }

  const completeDb = drizzle(client, { schema: tursoCompleteSchema });
  return {
    client,
    db: completeDb,
    completeDb,
    mode: classified.mode,
  };
}

/**
 * Returns the centralized singleton Turso client, validating env vars strictly.
 * Automatically closes and recreates if `TURSO_DATABASE_URL` or `TURSO_AUTH_TOKEN`
 * changed between calls (helpful for isolated integration test runs).
 */
export function getTursoClient(): Client {
  const config = requireTursoConfig();
  const signature = buildConfigSignature(config);

  if (global._tursoSingleton && global._tursoSingleton.signature === signature) {
    return global._tursoSingleton.client;
  }

  if (global._tursoSingleton) {
    try {
      global._tursoSingleton.client.close();
    } catch {
      // ignore close errors when rotating client
    }
    global._tursoSingleton = undefined;
  }

  const isLocal = config.mode === 'local_file' || config.mode === 'memory';
  const client = createClient({
    url: config.url,
    authToken: config.authToken,
    ...(isLocal ? { concurrency: 1 } : {}),
  });
  const completeDb = drizzle(client, { schema: tursoCompleteSchema });

  global._tursoSingleton = {
    signature,
    client,
    completeDb,
    config,
  };

  return client;
}

const SCHEMA_NEGATIVE_CACHE_TTL_MS = 5_000;

function assertCachedSchemaNotExplicitlyFailed(state: TursoSingletonState): void {
  if (state.schemaReadiness && !state.schemaReadiness.ready) {
    throw new TursoSchemaNotReadyError(
      state.schemaReadiness.reason ||
        'Turso database schema is not ready. Run `npm run turso:migrate` before handling requests.',
      state.schemaReadiness
    );
  }
}

export function getTursoDb(): TursoDatabase {
  getTursoClient();
  const state = global._tursoSingleton!;
  assertCachedSchemaNotExplicitlyFailed(state);
  return state.completeDb;
}

export function getTursoCompleteDb(): TursoCompleteDatabase {
  getTursoClient();
  const state = global._tursoSingleton!;
  assertCachedSchemaNotExplicitlyFailed(state);
  return state.completeDb;
}

/**
 * Lightweight read-only startup/runtime readiness verification (2–3 read queries, zero DDL).
 * Caches verified readiness on the singleton so subsequent checks execute 0 SQL queries.
 */
export async function verifyTursoStartupReadiness(options?: {
  forceRefresh?: boolean;
}): Promise<TursoSchemaReadiness> {
  const client = getTursoClient();
  const state = global._tursoSingleton!;

  if (
    !options?.forceRefresh &&
    state.config.mode !== 'memory' &&
    state.schemaReadiness?.ready
  ) {
    return state.schemaReadiness;
  }

  if (!state.schemaReadinessPromise) {
    state.schemaReadinessPromise = (async () => {
      await configureTursoClientPragmas(client, state.config.mode);
      const readiness = await checkTursoSchemaReadiness(client, {
        includeMissingDetails: true,
      });
      state.schemaReadiness = readiness;
      state.schemaReadinessCheckedAtMs = Date.now();
      return readiness;
    })().finally(() => {
      if (global._tursoSingleton === state) {
        state.schemaReadinessPromise = undefined;
      }
    });
  }

  return state.schemaReadinessPromise;
}

/**
 * Ensures the singleton Turso database schema is ready using ONLY read-only checks (never runs DDL).
 * Throws `TursoConfigError` (503) if unconfigured or `TursoSchemaNotReadyError` (503) if schema
 * version / required tables / required indexes are missing.
 */
export async function ensureTursoSchemaReadOnlyReady(): Promise<TursoSchemaReadiness> {
  getTursoClient();
  const state = global._tursoSingleton!;

  if (state.config.mode !== 'memory' && state.schemaReadiness?.ready) {
    return state.schemaReadiness;
  }

  if (
    state.schemaReadiness &&
    !state.schemaReadiness.ready &&
    Date.now() - (state.schemaReadinessCheckedAtMs ?? 0) < SCHEMA_NEGATIVE_CACHE_TTL_MS
  ) {
    throw new TursoSchemaNotReadyError(
      state.schemaReadiness.reason ||
        'Turso database schema is not ready. Run `npm run turso:migrate` before handling requests.',
      state.schemaReadiness
    );
  }

  const readiness = await verifyTursoStartupReadiness({ forceRefresh: true });
  if (!readiness.ready) {
    throw new TursoSchemaNotReadyError(
      readiness.reason ||
        'Turso database schema is not ready. Run `npm run turso:migrate` before handling requests.',
      readiness
    );
  }

  return readiness;
}

export function invalidateTursoReadinessCache(): void {
  if (global._tursoSingleton) {
    global._tursoSingleton.schemaReadiness = undefined;
    global._tursoSingleton.schemaReadinessCheckedAtMs = undefined;
  }
}

export async function ensureTursoFoundationReady(): Promise<{
  client: Client;
  db: TursoDatabase;
  config: TursoConfig;
}> {
  const client = getTursoClient();
  const state = global._tursoSingleton!;
  if (!state.foundationReady || state.config.mode === 'memory') {
    if (!state.foundationInitPromise) {
      state.foundationInitPromise = (async () => {
        await configureTursoClientPragmas(client, state.config.mode);
        await initializeTursoFoundationSchema(client);
        state.foundationReady = true;
      })().finally(() => {
        if (global._tursoSingleton === state) {
          state.foundationInitPromise = undefined;
        }
      });
    }
    await state.foundationInitPromise;
  }
  return {
    client,
    db: state.completeDb,
    config: state.config,
  };
}

export async function ensureTursoCompleteSchemaReady(): Promise<{
  client: Client;
  db: TursoCompleteDatabase;
  config: TursoConfig;
  inspection: TursoCompleteSchemaInspection;
}> {
  const client = getTursoClient();
  const state = global._tursoSingleton!;
  if (state.completeInspection?.allReady && state.config.mode !== 'memory') {
    return {
      client,
      db: state.completeDb,
      config: state.config,
      inspection: state.completeInspection,
    };
  }
  if (!state.completeInitPromise) {
    state.completeInitPromise = (async () => {
      await configureTursoClientPragmas(client, state.config.mode);
      const inspection = await initializeTursoCompleteSchema(client);
      state.foundationReady = inspection.foundationReady;
      state.completeInspection = inspection;
      state.schemaReadiness = undefined;
      state.schemaReadinessCheckedAtMs = undefined;
      return inspection;
    })().finally(() => {
      if (global._tursoSingleton === state) {
        state.completeInitPromise = undefined;
      }
    });
  }
  const inspection = await state.completeInitPromise;
  return {
    client,
    db: state.completeDb,
    config: state.config,
    inspection,
  };
}

export async function closeTursoClient(): Promise<void> {
  if (!global._tursoSingleton) return;
  try {
    global._tursoSingleton.client.close();
  } finally {
    global._tursoSingleton = undefined;
  }
}
