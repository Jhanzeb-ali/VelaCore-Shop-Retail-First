import { getRuntimeDb, getRuntimeTables, type RuntimeDb } from '../db/runtime.ts';
import { hashPassword, verifyPassword } from './lib/auth/password.ts';
import { generateSessionToken, hashSessionToken } from './lib/auth/session.ts';
import { checkPersistentRateLimit } from './lib/auth/rate-limit.ts';

export { hashPassword, verifyPassword, generateSessionToken };

export function hashToken(token: string): string {
  return hashSessionToken(token);
}

export async function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  return checkPersistentRateLimit(key, maxRequests, windowMs);
}

export interface AuditEntryInput {
  userId?: number | null;
  userRole: string;
  action: string;
  entityType: string;
  entityId?: string | number | null;
  previousValues?: unknown;
  newValues?: unknown;
  ipAddress?: string | null;
}

type DbExecutor = Pick<RuntimeDb, 'insert'>;

export async function writeAuditLog(
  entry: AuditEntryInput,
  executor?: DbExecutor
): Promise<void> {
  try {
    const db = executor ?? getRuntimeDb();
    const { auditLogs } = getRuntimeTables();
    await db.insert(auditLogs).values({
      userId: entry.userId ?? null,
      userRole: entry.userRole,
      action: entry.action,
      entityType: entry.entityType,
      entityId: entry.entityId != null ? String(entry.entityId) : null,
      previousValues: entry.previousValues ?? null,
      newValues: entry.newValues ?? null,
      ipAddress: entry.ipAddress ?? null,
    });
  } catch (error) {
    console.error('Failed to write audit log:', error);
    throw new Error('Audit logging failed', { cause: error });
  }
}

export function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[\s\u0000-\u001F]*[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function sanitizeExcelCellValue(value: unknown): string | number | boolean | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  if (typeof value === 'boolean') return value;
  const str = String(value);
  if (/^[\s\u0000-\u001F]*[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}
