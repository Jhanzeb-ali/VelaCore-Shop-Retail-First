import { sql } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '../../../db/runtime.ts';

export async function checkPersistentRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const db = getRuntimeDb();
  const { authRateLimits } = getRuntimeTables();
  const nowMs = Date.now();
  const nextReset = new Date(nowMs + windowMs);

  const result = await db
    .insert(authRateLimits)
    .values({
      key,
      attempts: 1,
      resetAt: nextReset,
      updatedAt: new Date(nowMs),
    })
    .onConflictDoUpdate({
      target: authRateLimits.key,
      set: {
        attempts: sql`CASE WHEN ${authRateLimits.resetAt} <= ${nowMs} THEN 1 ELSE ${authRateLimits.attempts} + 1 END`,
        resetAt: sql`CASE WHEN ${authRateLimits.resetAt} <= ${nowMs} THEN ${nowMs + windowMs} ELSE ${authRateLimits.resetAt} END`,
        updatedAt: new Date(nowMs),
      },
    })
    .returning({
      attempts: authRateLimits.attempts,
      resetAt: authRateLimits.resetAt,
    });

  const row = result[0];
  if (!row) return { allowed: true, retryAfterSec: 0 };

  if (row.attempts > maxRequests) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((new Date(row.resetAt).getTime() - Date.now()) / 1000)
    );
    return { allowed: false, retryAfterSec };
  }

  return { allowed: true, retryAfterSec: 0 };
}
