import { checkPersistentRateLimit } from '@velacore/server/lib/auth/rate-limit.ts';
import type { NextResponse } from 'next/server';
import { safeJsonError } from './request-meta.ts';

export { checkPersistentRateLimit };

export async function enforceRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  messagePrefix = 'Too many requests'
): Promise<
  | { allowed: true }
  | { allowed: false; retryAfterSec: number; response: NextResponse }
> {
  const rate = await checkPersistentRateLimit(key, maxRequests, windowMs);
  if (rate.allowed) {
    return { allowed: true };
  }

  return {
    allowed: false,
    retryAfterSec: rate.retryAfterSec,
    response: safeJsonError(
      429,
      'RATE_LIMITED',
      `${messagePrefix}. Try again in ${rate.retryAfterSec}s.`,
      { 'Retry-After': String(rate.retryAfterSec) }
    ),
  };
}
