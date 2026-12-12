import { sql, type AnyColumn, type SQL, type SQLWrapper } from 'drizzle-orm';

/**
 * VelaCore Turso (libSQL / SQLite) SQL Dialect Helpers
 */

/**
 * Case-insensitive LIKE using SQLite `LOWER(column) LIKE pattern.toLowerCase()`.
 */
export function ciLike(column: AnyColumn, pattern: string): SQL {
  return sql`LOWER(${column}) LIKE ${pattern.toLowerCase()}`;
}

export function sqlCastInt(expr: SQLWrapper | SQL): SQL<number> {
  return sql<number>`CAST(${expr} AS INTEGER)`;
}

export function sqlGreatestZero(expr: SQLWrapper | SQL): SQL<number> {
  return sql<number>`MAX(0, ${expr})`;
}

export function sqlCountAllInt(): SQL<number> {
  return sql<number>`CAST(COUNT(*) AS INTEGER)`;
}

export function sqlCountFilterInt(condition: SQL): SQL<number> {
  return sql<number>`CAST(COUNT(*) FILTER (WHERE ${condition}) AS INTEGER)`;
}

export function sqlNullsLastAsc(column: AnyColumn): SQL {
  return sql`${column} ASC NULLS LAST`;
}

export function sqlNullsFirstDesc(column: AnyColumn): SQL {
  return sql`${column} DESC NULLS FIRST`;
}

/**
 * Asia/Karachi (UTC+05:00, no DST) SQL bucket helpers.
 * SQLite stores timestamps in `timestamp_ms` (UTC epoch milliseconds).
 */
export function sqlKarachiDayExpr(column: AnyColumn): SQL<string> {
  return sql<string>`strftime('%Y-%m-%d', (${column} + 18000000) / 1000.0, 'unixepoch')`;
}

export function sqlKarachiWeekExpr(column: AnyColumn): SQL<string> {
  return sql<string>`date((${column} + 18000000) / 1000.0, 'unixepoch', 'weekday 0', '-6 days')`;
}

export function sqlKarachiMonthExpr(column: AnyColumn): SQL<string> {
  return sql<string>`strftime('%Y-%m', (${column} + 18000000) / 1000.0, 'unixepoch')`;
}

export function sqlInIntList(columnSql: SQL, ids: number[]): SQL {
  const cleanIds = ids.filter((id) => Number.isInteger(id));
  if (cleanIds.length === 0) {
    return sql`1 = 0`;
  }
  return sql`${columnSql} IN (${sql.join(
    cleanIds.map((id) => sql`${id}`),
    sql`, `
  )})`;
}

export function toBool(val: unknown): boolean {
  return val === true || val === 1 || val === '1' || val === 'true';
}

export function toDateValue(val: unknown): Date {
  if (val instanceof Date) return val;
  if (typeof val === 'number') return new Date(val);
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d+$/.test(trimmed)) return new Date(Number(trimmed));
    return new Date(trimmed);
  }
  return new Date();
}

export function toNullableDateValue(val: unknown): Date | null {
  if (val === null || val === undefined || val === '') return null;
  const d = toDateValue(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isUniqueConstraintError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const obj = current as { code?: unknown; rawCode?: unknown; message?: unknown; cause?: unknown };
    const code = typeof obj.code === 'string' ? obj.code.toUpperCase() : '';
    const rawCode = typeof obj.rawCode === 'string' ? obj.rawCode.toUpperCase() : '';
    if (
      code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
      rawCode === 'SQLITE_CONSTRAINT_UNIQUE' ||
      rawCode === 'SQLITE_CONSTRAINT_PRIMARYKEY'
    ) {
      return true;
    }
    if (typeof obj.message === 'string') {
      const msg = obj.message.toLowerCase();
      if (msg.includes('unique constraint failed')) {
        return true;
      }
    }
    current = obj.cause;
  }
  return false;
}
