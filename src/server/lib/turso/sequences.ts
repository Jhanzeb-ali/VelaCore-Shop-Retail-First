import type { Client, Transaction } from '@libsql/client';
import { nowUtcIso } from '../../../db/turso-schema.ts';
import { getKarachiDateParts } from '../../format.ts';
import { withTursoImmediateTransaction } from './transactions.ts';

/**
 * VelaCore Phase B — Atomic Sequence Counter Foundation for Turso / libSQL
 *
 * Replaces PostgreSQL `pg_advisory_xact_lock` + `LIKE ... ORDER BY id DESC LIMIT 1`
 * scans with atomic single-row counter increments in `sequence_counters`.
 *
 * Preserves existing VelaCore visible numbering formats:
 * - Daily Karachi-date codes: `INV-YYYYMMDD-000001`, `RCP-...`, `ORD-...`, `PAY-...`,
 *   `RET-...`, `RFD-...`, `PUR-...`, `PPAY-...`, `EXP-...`, `EPAY-...`, `JE-...`,
 *   `CASH-...`, `CNT-...`, `BKP-...`
 * - Global entity codes: `CUS-000001`, `SUP-000001`
 *
 * NOTE: Active PostgreSQL runtime keeps using `src/server/format.ts` unchanged in Phase B.
 */

const SAFE_SEQUENCE_NAME = /^[A-Za-z0-9:_-]{1,80}$/;
const SAFE_PREFIX = /^[A-Z0-9_]{1,20}$/;

function validateSequenceName(name: string): string {
  const trimmed = name.trim();
  if (!SAFE_SEQUENCE_NAME.test(trimmed)) {
    throw new Error(`Invalid sequenceName "${name}".`);
  }
  return trimmed;
}

function validatePrefix(prefix: string): string {
  const normalized = prefix.trim().toUpperCase();
  if (!SAFE_PREFIX.test(normalized)) {
    throw new Error(`Invalid sequence prefix "${prefix}".`);
  }
  return normalized;
}

export interface SequenceCounterState {
  sequenceName: string;
  prefix: string;
  scopeKey: string;
  currentValue: number;
  minSeedValue: number;
  createdAt: string;
  updatedAt: string;
}

export function normalizeShopTagForCode(shopCodeOrTag?: string | null): string | null {
  if (!shopCodeOrTag) return null;
  const cleaned = shopCodeOrTag
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return cleaned ? cleaned.slice(0, 12) : null;
}

export function formatDailyDocumentCode(
  prefix: string,
  ymdCompact: string,
  sequenceValue: number,
  padWidth = 6,
  shopTag?: string | null
): string {
  const cleanPrefix = validatePrefix(prefix);
  if (!/^\d{8}$/.test(ymdCompact)) {
    throw new Error(`Invalid ymdCompact "${ymdCompact}". Expected 8 digits (YYYYMMDD).`);
  }
  if (!Number.isInteger(sequenceValue) || sequenceValue < 1) {
    throw new Error(`Invalid sequenceValue "${sequenceValue}". Expected positive integer.`);
  }
  const cleanShopTag = normalizeShopTagForCode(shopTag);
  const seqStr = String(sequenceValue).padStart(padWidth, '0');
  return cleanShopTag
    ? `${cleanPrefix}-${cleanShopTag}-${ymdCompact}-${seqStr}`
    : `${cleanPrefix}-${ymdCompact}-${seqStr}`;
}

export function formatEntitySequenceCode(
  prefix: 'CUS' | 'SUP',
  sequenceValue: number,
  padWidth = 6
): string {
  const cleanPrefix = validatePrefix(prefix);
  if (!Number.isInteger(sequenceValue) || sequenceValue < 1) {
    throw new Error(`Invalid sequenceValue "${sequenceValue}". Expected positive integer.`);
  }
  return `${cleanPrefix}-${String(sequenceValue).padStart(padWidth, '0')}`;
}

/**
 * Atomically increments a named sequence counter by 1 inside a `BEGIN IMMEDIATE`
 * write transaction (or the caller's existing transaction).
 *
 * If `initialMinSeed` is supplied (for example when initializing from an existing
 * max sequence), guarantees the returned value is strictly greater than
 * both the stored `current_value` and `initialMinSeed`, and never resets backward.
 */
export async function allocateTursoSequence(
  client: Client,
  params: {
    sequenceName: string;
    prefix: string;
    scopeKey?: string;
    initialMinSeed?: number;
    existingTx?: Transaction;
  }
): Promise<number> {
  const sequenceName = validateSequenceName(params.sequenceName);
  const prefix = validatePrefix(params.prefix);
  const scopeKey = (params.scopeKey || 'global').trim() || 'global';
  const seed = Math.max(0, Math.floor(params.initialMinSeed ?? 0));

  return withTursoImmediateTransaction(
    client,
    async (tx) => {
      const now = nowUtcIso();
      await tx.execute({
        sql: `
          INSERT INTO sequence_counters (
            sequence_name, prefix, scope_key, current_value, min_seed_value, created_at, updated_at
          )
          VALUES (?, ?, ?, ? + 1, ?, ?, ?)
          ON CONFLICT(sequence_name) DO UPDATE SET
            current_value = CASE
              WHEN sequence_counters.current_value + 1 > excluded.min_seed_value + 1
                THEN sequence_counters.current_value + 1
              ELSE excluded.min_seed_value + 1
            END,
            min_seed_value = CASE
              WHEN sequence_counters.min_seed_value >= excluded.min_seed_value
                THEN sequence_counters.min_seed_value
              ELSE excluded.min_seed_value
            END,
            updated_at = excluded.updated_at
        `,
        args: [sequenceName, prefix, scopeKey, seed, seed, now, now],
      });

      const res = await tx.execute({
        sql: 'SELECT current_value FROM sequence_counters WHERE sequence_name = ?',
        args: [sequenceName],
      });
      const val = Number((res.rows[0] as Record<string, unknown> | undefined)?.current_value ?? 0);
      if (!Number.isInteger(val) || val < 1) {
        throw new Error(`Sequence counter "${sequenceName}" returned invalid value: ${val}`);
      }
      return val;
    },
    {
      existingTx: params.existingTx,
      operationName: `allocate_sequence:${sequenceName}`,
    }
  );
}

/**
 * Seeds or raises a sequence counter to at least `minimumValue` without decrementing
 * an already-higher counter (prevents silent resets during re-runs or partial cutovers).
 */
export async function seedTursoSequenceCounter(
  client: Client,
  params: {
    sequenceName: string;
    prefix: string;
    scopeKey?: string;
    minimumValue: number;
    existingTx?: Transaction;
  }
): Promise<SequenceCounterState> {
  const sequenceName = validateSequenceName(params.sequenceName);
  const prefix = validatePrefix(params.prefix);
  const scopeKey = (params.scopeKey || 'global').trim() || 'global';
  const minVal = Math.max(0, Math.floor(params.minimumValue));

  return withTursoImmediateTransaction(
    client,
    async (tx) => {
      const now = nowUtcIso();
      await tx.execute({
        sql: `
          INSERT INTO sequence_counters (
            sequence_name, prefix, scope_key, current_value, min_seed_value, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(sequence_name) DO UPDATE SET
            current_value = CASE
              WHEN sequence_counters.current_value >= excluded.current_value
                THEN sequence_counters.current_value
              ELSE excluded.current_value
            END,
            min_seed_value = CASE
              WHEN sequence_counters.min_seed_value >= excluded.min_seed_value
                THEN sequence_counters.min_seed_value
              ELSE excluded.min_seed_value
            END,
            updated_at = excluded.updated_at
        `,
        args: [sequenceName, prefix, scopeKey, minVal, minVal, now, now],
      });

      const res = await tx.execute({
        sql: `
          SELECT sequence_name, prefix, scope_key, current_value, min_seed_value, created_at, updated_at
          FROM sequence_counters
          WHERE sequence_name = ?
        `,
        args: [sequenceName],
      });
      const row = res.rows[0] as Record<string, unknown>;
      return {
        sequenceName: String(row.sequence_name),
        prefix: String(row.prefix),
        scopeKey: String(row.scope_key),
        currentValue: Number(row.current_value),
        minSeedValue: Number(row.min_seed_value),
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      };
    },
    {
      existingTx: params.existingTx,
      operationName: `seed_sequence:${sequenceName}`,
    }
  );
}

/**
 * Generates the next daily Karachi-timezone prefixed document number.
 * When `shopCode` / `shopTag` is supplied, emits `INV-SHP001-20261214-000001`.
 */
export async function nextTursoDocumentCode(
  client: Client,
  prefix: string,
  options: {
    date?: Date;
    ymdCompact?: string;
    shopId?: number | null;
    shopCode?: string | null;
    initialMinSeed?: number;
    existingTx?: Transaction;
  } = {}
): Promise<string> {
  const cleanPrefix = validatePrefix(prefix);
  const ymdCompact = options.ymdCompact || getKarachiDateParts(options.date).ymdCompact;
  const shopTag = normalizeShopTagForCode(options.shopCode);
  const scopeKey =
    options.shopId && options.shopId > 0
      ? `shop:${options.shopId}:${ymdCompact}`
      : shopTag
        ? `${shopTag}:${ymdCompact}`
        : ymdCompact;
  const sequenceName =
    options.shopId && options.shopId > 0
      ? `${cleanPrefix}:S${options.shopId}:${ymdCompact}`
      : shopTag
        ? `${cleanPrefix}:${shopTag}:${ymdCompact}`
        : `${cleanPrefix}:${ymdCompact}`;
  const seqVal = await allocateTursoSequence(client, {
    sequenceName,
    prefix: cleanPrefix,
    scopeKey,
    initialMinSeed: options.initialMinSeed,
    existingTx: options.existingTx,
  });
  return formatDailyDocumentCode(cleanPrefix, ymdCompact, seqVal, 6, shopTag);
}

/**
 * Generates the next customer or supplier entity code (`CUS-000001`, `SUP-000001`),
 * scoped per shop when `shopId` is provided.
 */
export async function nextTursoEntityCode(
  client: Client,
  prefix: 'CUS' | 'SUP',
  options: {
    shopId?: number | null;
    initialMinSeed?: number;
    existingTx?: Transaction;
  } = {}
): Promise<string> {
  const hasShop = Boolean(options.shopId && options.shopId > 0);
  const scopeKey = hasShop ? `shop:${options.shopId}` : 'global';
  const sequenceName = hasShop ? `${prefix}:S${options.shopId}` : `${prefix}:global`;
  const seqVal = await allocateTursoSequence(client, {
    sequenceName,
    prefix,
    scopeKey,
    initialMinSeed: options.initialMinSeed,
    existingTx: options.existingTx,
  });
  return formatEntitySequenceCode(prefix, seqVal);
}

export async function inspectTursoSequenceCounter(
  client: Client,
  sequenceName: string
): Promise<SequenceCounterState | null> {
  const cleanName = validateSequenceName(sequenceName);
  const res = await client.execute({
    sql: `
      SELECT sequence_name, prefix, scope_key, current_value, min_seed_value, created_at, updated_at
      FROM sequence_counters
      WHERE sequence_name = ?
    `,
    args: [cleanName],
  });
  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    sequenceName: String(row.sequence_name),
    prefix: String(row.prefix),
    scopeKey: String(row.scope_key),
    currentValue: Number(row.current_value),
    minSeedValue: Number(row.min_seed_value),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
