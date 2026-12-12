import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import type { Client } from '@libsql/client';
import { desc, eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { getRuntimeTables, runWithTursoExecution } from '../src/db/runtime.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { createVelaCoreApp } from '../src/server/app.ts';
import { adminAuth } from '../src/server/firebase-admin.ts';
import { createSellerAccount, updateSellerAccount } from '../src/server/services/seller.service.ts';
import { hashSessionToken } from '../next-app/src/lib/auth/session.ts';
import { GET as nextBootstrapStatusGet } from '../next-app/src/app/api/auth/bootstrap-status/route.ts';
import { POST as nextBootstrapOwnerPost } from '../next-app/src/app/api/auth/bootstrap-owner/route.ts';
import { POST as nextLoginPost } from '../next-app/src/app/api/auth/login/route.ts';
import { POST as nextGooglePost } from '../next-app/src/app/api/auth/google/route.ts';
import { POST as nextGoogleVerifyPost } from '../next-app/src/app/api/auth/google-verify/route.ts';
import { GET as nextMeGet } from '../next-app/src/app/api/auth/me/route.ts';
import { POST as nextChangePasswordPost } from '../next-app/src/app/api/auth/change-password/route.ts';
import { POST as nextLogoutPost } from '../next-app/src/app/api/auth/logout/route.ts';
import { POST as nextLogoutAllPost } from '../next-app/src/app/api/auth/logout-all/route.ts';
import { GET as nextSessionsGet } from '../next-app/src/app/api/auth/sessions/route.ts';

function extractCookieToken(headers: Headers): string | null {
  const anyHeaders = headers as unknown as { getSetCookie?: () => string[] };
  const setCookies =
    typeof anyHeaders.getSetCookie === 'function'
      ? anyHeaders.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : [];

  for (const raw of setCookies) {
    const firstPart = raw.split(';')[0]?.trim() || '';
    if (firstPart.startsWith('velacore_session=')) {
      const value = firstPart.slice('velacore_session='.length);
      return value ? decodeURIComponent(value) : '';
    }
  }
  return null;
}

function getAllSetCookies(headers: Headers): string[] {
  const anyHeaders = headers as unknown as { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    return anyHeaders.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function makeNextRequest(
  urlPath: string,
  options?: {
    method?: string;
    host?: string;
    body?: unknown;
    cookieToken?: string | null;
    headers?: Record<string, string>;
    omitCsrfHeader?: boolean;
  }
): NextRequest {
  const method = options?.method || 'GET';
  const host = options?.host || '127.0.0.1:3001';
  const headers: Record<string, string> = {
    host,
    ...(options?.omitCsrfHeader ? {} : { 'x-requested-with': 'VelaCoreParityTest' }),
    ...(options?.cookieToken ? { cookie: `velacore_session=${encodeURIComponent(options.cookieToken)}` } : {}),
    ...(options?.headers || {}),
  };

  let bodyStr: string | undefined;
  if (options?.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    if (!headers['content-type'] && !headers['Content-Type']) {
      headers['content-type'] = 'application/json';
    }
  }

  return new NextRequest(`http://${host}${urlPath}`, {
    method,
    headers,
    body: bodyStr,
  });
}

async function readNextResponse(res: Response) {
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return {
    status: res.status,
    headers: res.headers,
    text,
    json,
    cookieToken: extractCookieToken(res.headers),
    setCookies: getAllSetCookies(res.headers),
  };
}

async function expressRequest(
  baseUrl: string,
  method: string,
  urlPath: string,
  options?: {
    body?: unknown;
    cookieToken?: string | null;
    headers?: Record<string, string>;
    omitCsrfHeader?: boolean;
  }
) {
  const headers: Record<string, string> = {
    ...(options?.omitCsrfHeader ? {} : { 'x-requested-with': 'VelaCoreParityTest' }),
    ...(options?.cookieToken ? { cookie: `velacore_session=${encodeURIComponent(options.cookieToken)}` } : {}),
    ...(options?.headers || {}),
  };
  let bodyStr: string | undefined;
  if (options?.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    if (!headers['content-type'] && !headers['Content-Type']) {
      headers['content-type'] = 'application/json';
    }
  }

  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: bodyStr,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return {
    status: res.status,
    headers: res.headers,
    text,
    json,
    cookieToken: extractCookieToken(res.headers),
    setCookies: getAllSetCookies(res.headers),
  };
}

describe('Phase 3: Next.js App Router Auth & Security Parity Suite', () => {
  let tmpDir = '';
  let dbPath = '';
  let client1: Client;
  let client2: Client;
  let db1: TursoCompleteDatabase;
  let db2: TursoCompleteDatabase;
  let tables1: ReturnType<typeof getRuntimeTables>;
  let expressServer: http.Server;
  let expressBaseUrl = '';

  const savedBootstrapSecret = process.env.OWNER_BOOTSTRAP_SECRET;
  const BOOTSTRAP_SECRET = 'phase3-parity-bootstrap-secret-2026';
  const OWNER_EMAIL = 'owner.parity@velacore.pk';
  const OWNER_USERNAME = 'owner.parity';
  const OWNER_PASSWORD = 'OwnerParity@2026!';
  const SELLER_USERNAME = 'seller.parity';
  const SELLER_EMAIL = 'seller.parity@velacore.pk';
  const SELLER_TEMP_PW = 'SellerTemp@2026!';
  const SELLER_NEW_PW = 'SellerStrong@2026!';

  let ownerUserId = 0;
  let sellerUserId = 0;
  let ownerCookie = '';
  let sellerCookie = '';

  async function withDb1<T>(fn: () => Promise<T>): Promise<T> {
    return runWithTursoExecution({ client: client1, db: db1 }, fn);
  }

  async function withDb2<T>(fn: () => Promise<T>): Promise<T> {
    return runWithTursoExecution({ client: client2, db: db2 }, fn);
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase3-auth-parity-'));
    dbPath = path.join(tmpDir, 'phase3-parity.db');
    const dbUrl = `file:${dbPath}`;

    const conn1 = await createTursoConnection({
      url: dbUrl,
      initCompleteSchema: true,
      busyTimeoutMs: 5000,
    });
    const conn2 = await createTursoConnection({
      url: dbUrl,
      initCompleteSchema: false,
      busyTimeoutMs: 5000,
    });

    client1 = conn1.client;
    db1 = conn1.completeDb;
    tables1 = getRuntimeTables();
    client2 = conn2.client;
    db2 = conn2.completeDb;

    const expressApp = createVelaCoreApp({ isProduction: false });
    expressServer = http.createServer((req, res) => {
      void runWithTursoExecution({ client: client1, db: db1 }, async () => {
        await new Promise<void>((resolve) => {
          res.on('finish', resolve);
          res.on('close', resolve);
          expressApp(req, res);
        });
      });
    });

    await new Promise<void>((resolve) => {
      expressServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = expressServer.address();
    assert(addr && typeof addr === 'object', 'Express server address should resolve');
    expressBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    mock.restoreAll();
    if (expressServer) {
      await new Promise<void>((resolve) => expressServer.close(() => resolve()));
    }
    try {
      client1?.close();
    } catch {
      // ignore
    }
    try {
      client2?.close();
    } catch {
      // ignore
    }
    if (savedBootstrapSecret === undefined) {
      delete process.env.OWNER_BOOTSTRAP_SECRET;
    } else {
      process.env.OWNER_BOOTSTRAP_SECRET = savedBootstrapSecret;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('1. fails securely with 503 if OWNER_BOOTSTRAP_SECRET is missing, and checks bootstrap-status', async () => {
    delete process.env.OWNER_BOOTSTRAP_SECRET;

    const statusRes = await withDb1(async () => readNextResponse(await nextBootstrapStatusGet()));
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.json.needsOwnerSetup, true);
    assert.equal(statusRes.json.requiresBootstrapSecret, false);
    assert.equal(statusRes.json.bootstrapConfigured, false);

    const missingSecretRes = await withDb1(async () =>
      readNextResponse(
        await nextBootstrapOwnerPost(
          makeNextRequest('/api/auth/bootstrap-owner', {
            method: 'POST',
            body: {
              fullName: 'Parity Owner',
              username: OWNER_USERNAME,
              email: OWNER_EMAIL,
              password: OWNER_PASSWORD,
              bootstrapSecret: 'anything',
            },
          })
        )
      )
    );
    assert.equal(missingSecretRes.status, 503);
    assert.equal(missingSecretRes.json.error.code, 'BOOTSTRAP_SECRET_NOT_CONFIGURED');

    process.env.OWNER_BOOTSTRAP_SECRET = BOOTSTRAP_SECRET;
  });

  it('2. rejects incorrect OWNER_BOOTSTRAP_SECRET identically in Express and Next.js', async () => {
    process.env.OWNER_BOOTSTRAP_SECRET = BOOTSTRAP_SECRET;
    const payload = {
      fullName: 'Parity Owner',
      username: OWNER_USERNAME,
      email: OWNER_EMAIL,
      password: OWNER_PASSWORD,
      bootstrapSecret: 'wrong-bootstrap-secret',
    };

    const [expRes, nextRes] = await Promise.all([
      expressRequest(expressBaseUrl, 'POST', '/api/auth/bootstrap-owner', {
        body: payload,
        headers: { 'x-forwarded-for': '198.51.100.10' },
      }),
      withDb1(async () =>
        readNextResponse(
          await nextBootstrapOwnerPost(
            makeNextRequest('/api/auth/bootstrap-owner', {
              method: 'POST',
              body: payload,
              headers: { 'x-forwarded-for': '198.51.100.11' },
            })
          )
        )
      ),
    ]);

    assert.equal(expRes.status, 403);
    assert.equal(nextRes.status, 403);
    assert.equal(expRes.json.error.code, 'INVALID_BOOTSTRAP_SECRET');
    assert.equal(nextRes.json.error.code, 'INVALID_BOOTSTRAP_SECRET');
  });

  it('3-5. handles concurrent Owner bootstrap atomically (only 1 succeeds), sets HttpOnly cookie, writes audit log, and blocks subsequent bootstrap', async () => {
    const validPayloadA = {
      fullName: 'Ayesha Parity Owner',
      username: OWNER_USERNAME,
      email: OWNER_EMAIL,
      password: OWNER_PASSWORD,
      bootstrapSecret: BOOTSTRAP_SECRET,
      shopName: 'VelaCore Parity Store',
    };
    const validPayloadB = {
      fullName: 'Ayesha Parity Owner B',
      username: OWNER_USERNAME,
      email: OWNER_EMAIL,
      password: OWNER_PASSWORD,
      bootstrapSecret: BOOTSTRAP_SECRET,
      shopName: 'VelaCore Parity Store',
    };

    // Concurrent race across 2 independent Turso connections
    const [raceA, raceB] = await Promise.all([
      withDb1(async () =>
        readNextResponse(
          await nextBootstrapOwnerPost(
            makeNextRequest('/api/auth/bootstrap-owner', {
              method: 'POST',
              body: validPayloadA,
              headers: { 'x-forwarded-for': '198.51.100.20' },
            })
          )
        )
      ),
      withDb2(async () =>
        readNextResponse(
          await nextBootstrapOwnerPost(
            makeNextRequest('/api/auth/bootstrap-owner', {
              method: 'POST',
              body: validPayloadB,
              headers: { 'x-forwarded-for': '198.51.100.21' },
            })
          )
        )
      ),
    ]);

    const sorted = [raceA, raceB].sort((a, b) => a.status - b.status);
    assert.equal(sorted[0].status, 201);
    assert.equal(sorted[1].status, 403);
    assert.equal(sorted[1].json.error.code, 'BOOTSTRAP_DISABLED');

    const winner = sorted[0];
    ownerUserId = winner.json.user.id;
    ownerCookie = winner.cookieToken || '';
    assert(ownerCookie.length > 20, 'Bootstrap must issue session cookie');
    assert.equal(winner.json.user.role, 'owner');
    assert.equal((winner.json.user as any).passwordHash, undefined);
    assert.equal(winner.text.includes(BOOTSTRAP_SECRET), false);
    assert.match(winner.setCookies.join('\n'), /HttpOnly/i);

    // Strictly 1 owner in DB + audit log written
    const ownersInDb = await withDb1(async () =>
      db1.select().from(tables1.users).where(eq(tables1.users.role, 'owner'))
    );
    assert.equal(ownersInDb.length, 1);

    const claimAudits = await withDb1(async () =>
      db1
        .select()
        .from(tables1.auditLogs)
        .where(eq(tables1.auditLogs.action, 'OWNER_ACCOUNT_CLAIMED'))
    );
    assert.equal(claimAudits.length, 1);

    // Subsequent bootstrap blocked in BOTH Express and Next.js
    const [expAfter, nextAfter, statusAfter] = await Promise.all([
      expressRequest(expressBaseUrl, 'POST', '/api/auth/bootstrap-owner', {
        body: validPayloadB,
        headers: { 'x-forwarded-for': '198.51.100.22' },
      }),
      withDb1(async () =>
        readNextResponse(
          await nextBootstrapOwnerPost(
            makeNextRequest('/api/auth/bootstrap-owner', {
              method: 'POST',
              body: validPayloadB,
              headers: { 'x-forwarded-for': '198.51.100.23' },
            })
          )
        )
      ),
      withDb1(async () => readNextResponse(await nextBootstrapStatusGet())),
    ]);

    assert.equal(expAfter.status, 403);
    assert.equal(nextAfter.status, 403);
    assert.equal(expAfter.json.error.code, 'BOOTSTRAP_DISABLED');
    assert.equal(nextAfter.json.error.code, 'BOOTSTRAP_DISABLED');
    assert.equal(statusAfter.json.needsOwnerSetup, false);
  });

  it('6. supports Owner login in Next.js and Express with identical cookie security attributes', async () => {
    const [expLogin, nextHttpLogin, nextHttpsLogin] = await Promise.all([
      expressRequest(expressBaseUrl, 'POST', '/api/auth/login', {
        body: { identifier: OWNER_USERNAME, password: OWNER_PASSWORD },
        headers: { 'x-forwarded-for': '198.51.100.30' },
      }),
      withDb1(async () =>
        readNextResponse(
          await nextLoginPost(
            makeNextRequest('/api/auth/login', {
              method: 'POST',
              body: { identifier: OWNER_EMAIL, password: OWNER_PASSWORD },
              headers: { 'x-forwarded-for': '198.51.100.31' },
            })
          )
        )
      ),
      withDb1(async () =>
        readNextResponse(
          await nextLoginPost(
            makeNextRequest('/api/auth/login', {
              method: 'POST',
              body: { identifier: OWNER_USERNAME, password: OWNER_PASSWORD },
              headers: {
                'x-forwarded-for': '198.51.100.32',
                'x-forwarded-proto': 'https',
              },
            })
          )
        )
      ),
    ]);

    assert.equal(expLogin.status, 200);
    assert.equal(nextHttpLogin.status, 200);
    assert.equal(nextHttpsLogin.status, 200);
    assert.equal(nextHttpLogin.json.user.id, expLogin.json.user.id);
    assert.equal((nextHttpLogin.json.user as any).passwordHash, undefined);

    // Verify local HTTP cookie attributes vs HTTPS proxy cookie attributes
    const httpCookieHeader = nextHttpLogin.setCookies.join('; ');
    assert.match(httpCookieHeader, /HttpOnly/i);
    assert.match(httpCookieHeader, /Path=\//i);
    assert.match(httpCookieHeader, /SameSite=Lax/i);

    const httpsCookieHeader = nextHttpsLogin.setCookies.join('; ');
    assert.match(httpsCookieHeader, /HttpOnly/i);
    assert.match(httpsCookieHeader, /Secure/i);
    assert.match(httpsCookieHeader, /SameSite=None/i);
    assert.match(httpsCookieHeader, /Partitioned/i);

    // Verify Express session works against Next.js /api/auth/me and vice versa (shared Turso DB!)
    const expressCookieForNext = await withDb1(async () =>
      readNextResponse(
        await nextMeGet(
          makeNextRequest('/api/auth/me', {
            cookieToken: expLogin.cookieToken,
          })
        )
      )
    );
    assert.equal(expressCookieForNext.status, 200);
    assert.equal(expressCookieForNext.json.user.role, 'owner');

    const nextCookieForExpress = await expressRequest(expressBaseUrl, 'GET', '/api/auth/me', {
      cookieToken: nextHttpLogin.cookieToken,
    });
    assert.equal(nextCookieForExpress.status, 200);
    assert.equal(nextCookieForExpress.json.user.role, 'owner');

    ownerCookie = nextHttpLogin.cookieToken!;
  });

  it('7. enforces mustChangePassword on Seller login, blocks protected routes, and revokes secondary sessions upon password change', async () => {
    const sellerCreate = await withDb1(async () =>
      createSellerAccount(
        { id: ownerUserId, role: 'owner' },
        {
          fullName: 'Sana Parity Seller',
          username: SELLER_USERNAME,
          email: SELLER_EMAIL,
          phone: '0300-9988776',
          password: SELLER_TEMP_PW,
        },
        '127.0.0.1'
      )
    );
    assert.equal(sellerCreate.ok, true);
    if (!sellerCreate.ok) throw new Error('Expected seller creation to succeed');
    sellerUserId = sellerCreate.seller.id;

    // Two concurrent seller sessions (device A + device B)
    const loginA = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: SELLER_USERNAME, password: SELLER_TEMP_PW },
            headers: { 'x-forwarded-for': '198.51.100.40' },
          })
        )
      )
    );
    const loginB = await expressRequest(expressBaseUrl, 'POST', '/api/auth/login', {
      body: { identifier: SELLER_USERNAME, password: SELLER_TEMP_PW },
      headers: { 'x-forwarded-for': '198.51.100.41' },
    });

    assert.equal(loginA.status, 200);
    assert.equal(loginB.status, 200);
    assert.equal(loginA.json.user.mustChangePassword, true);

    const tokenA = loginA.cookieToken!;
    const tokenB = loginB.cookieToken!;

    // /api/auth/me is allowed during password change
    const meDuringPwChange = await withDb1(async () =>
      readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: tokenA })))
    );
    assert.equal(meDuringPwChange.status, 200);

    // Other protected routes block with 403 PASSWORD_CHANGE_REQUIRED in both Express and Next.js
    const [expBlocked, nextBlocked] = await Promise.all([
      expressRequest(expressBaseUrl, 'GET', '/api/owner/security', { cookieToken: tokenA }),
      withDb1(async () =>
        readNextResponse(
          await nextSessionsGet(makeNextRequest('/api/auth/sessions', { cookieToken: tokenA }))
        )
      ),
    ]);
    assert.equal(expBlocked.status, 403);
    assert.equal(nextBlocked.status, 403);
    assert.equal(expBlocked.json.error.code, 'PASSWORD_CHANGE_REQUIRED');
    assert.equal(nextBlocked.json.error.code, 'PASSWORD_CHANGE_REQUIRED');

    // Change password via Next.js POST /api/auth/change-password
    const changeRes = await withDb1(async () =>
      readNextResponse(
        await nextChangePasswordPost(
          makeNextRequest('/api/auth/change-password', {
            method: 'POST',
            cookieToken: tokenA,
            body: {
              currentPassword: SELLER_TEMP_PW,
              newPassword: SELLER_NEW_PW,
            },
          })
        )
      )
    );
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.json.data.otherSessionsRevoked, true);

    // Device A remains valid & unlocked; Device B was revoked!
    const [meA, meB] = await Promise.all([
      withDb1(async () =>
        readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: tokenA })))
      ),
      withDb1(async () =>
        readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: tokenB })))
      ),
    ]);
    assert.equal(meA.status, 200);
    assert.equal(meA.json.user.mustChangePassword, false);
    assert.equal(meB.status, 401);
    assert.equal(meB.json.error.code, 'SESSION_EXPIRED');

    // Audit log recorded PASSWORD_CHANGED
    const pwAudits = await withDb1(async () =>
      db1
        .select()
        .from(tables1.auditLogs)
        .where(eq(tables1.auditLogs.action, 'PASSWORD_CHANGED'))
    );
    assert(pwAudits.some((a) => a.userId === sellerUserId));

    sellerCookie = tokenA;
  });

  it('8-9. rejects invalid passwords (401), enforces account lockout (423), and enforces persistent rate limit (429 + Retry-After)', async () => {
    // 1) Invalid password parity + LOGIN_FAILED audit log (sequential so attempt count increments deterministically)
    const expBad = await expressRequest(expressBaseUrl, 'POST', '/api/auth/login', {
      body: { identifier: SELLER_USERNAME, password: 'WrongPassword!1' },
      headers: { 'x-forwarded-for': '198.51.100.50' },
    });
    const nextBad = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: SELLER_USERNAME, password: 'WrongPassword!2' },
            headers: { 'x-forwarded-for': '198.51.100.51' },
          })
        )
      )
    );
    assert.equal(expBad.status, 401);
    assert.equal(nextBad.status, 401);
    assert.equal(expBad.json.error.code, 'INVALID_CREDENTIALS');
    assert.equal(nextBad.json.error.code, 'INVALID_CREDENTIALS');

    // 2) Trigger lockout after maxLoginAttempts (default 5: 2 already failed, 3 more -> locks)
    for (let i = 0; i < 3; i++) {
      await withDb1(async () =>
        nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: SELLER_USERNAME, password: 'WrongPassword!Lock' },
            headers: { 'x-forwarded-for': `198.51.100.6${i}` },
          })
        )
      );
    }

    const [expLocked, nextLocked] = await Promise.all([
      expressRequest(expressBaseUrl, 'POST', '/api/auth/login', {
        body: { identifier: SELLER_USERNAME, password: SELLER_NEW_PW },
        headers: { 'x-forwarded-for': '198.51.100.70' },
      }),
      withDb1(async () =>
        readNextResponse(
          await nextLoginPost(
            makeNextRequest('/api/auth/login', {
              method: 'POST',
              body: { identifier: SELLER_USERNAME, password: SELLER_NEW_PW },
              headers: { 'x-forwarded-for': '198.51.100.71' },
            })
          )
        )
      ),
    ]);
    assert.equal(expLocked.status, 423);
    assert.equal(nextLocked.status, 423);
    assert.equal(expLocked.json.error.code, 'ACCOUNT_LOCKED');
    assert.equal(nextLocked.json.error.code, 'ACCOUNT_LOCKED');

    // Clear lock so subsequent seller tests work cleanly
    await withDb1(async () => {
      await db1
        .update(tables1.users)
        .set({ failedLoginAttempts: 0, lockedUntil: null })
        .where(eq(tables1.users.id, sellerUserId));
    });

    // 3) Rate limit enforcement on repeated login from single IP
    const rateIp = '198.51.100.99';
    let lastRes: Awaited<ReturnType<typeof readNextResponse>> | null = null;
    for (let i = 0; i < 12; i++) {
      lastRes = await withDb1(async () =>
        readNextResponse(
          await nextLoginPost(
            makeNextRequest('/api/auth/login', {
              method: 'POST',
              body: { identifier: 'nonexistent.rate', password: 'WrongPassword!9' },
              headers: { 'x-forwarded-for': rateIp },
            })
          )
        )
      );
      if (lastRes.status === 429) break;
    }
    assert(lastRes && lastRes.status === 429, 'Expected 429 RATE_LIMITED after threshold');
    assert.equal(lastRes.json.error.code, 'RATE_LIMITED');

    // Also test Next.js Google endpoint rate limit (Retry-After header)
    const googleRateIp = '198.51.100.123';
    const verifyStub = mock.method(adminAuth, 'verifyIdToken', async () => {
      const err = Object.assign(new Error('Invalid token'), { code: 'auth/argument-error' });
      throw err;
    });
    try {
      let gRateRes: Awaited<ReturnType<typeof readNextResponse>> | null = null;
      for (let i = 0; i < 27; i++) {
        gRateRes = await withDb1(async () =>
          readNextResponse(
            await nextGooglePost(
              makeNextRequest('/api/auth/google', {
                method: 'POST',
                headers: {
                  'x-forwarded-for': googleRateIp,
                  authorization: 'Bearer fake-jwt-token-value',
                },
              })
            )
          )
        );
        if (gRateRes.status === 429) break;
      }
      assert(gRateRes && gRateRes.status === 429, 'Expected Google auth 429 RATE_LIMITED');
      assert(Number(gRateRes.headers.get('retry-after')) >= 1, 'Expected Retry-After header');
    } finally {
      verifyStub.mock.restore();
    }
  });

  it('10-14. verifies Firebase Google tokens (invalid/expired/revoked/unverified/uninvited/verified) & honors sessionTimeoutMinutes', async () => {
    // 10. Invalid Firebase token
    const invalidMock = mock.method(adminAuth, 'verifyIdToken', async () => {
      throw Object.assign(new Error('Decoding Firebase ID token failed'), {
        code: 'auth/argument-error',
      });
    });
    try {
      const [expInvalid, nextInvalid] = await Promise.all([
        expressRequest(expressBaseUrl, 'POST', '/api/auth/google-verify', {
          headers: { authorization: 'Bearer malformed-token-123456' },
        }),
        withDb1(async () =>
          readNextResponse(
            await nextGooglePost(
              makeNextRequest('/api/auth/google', {
                method: 'POST',
                headers: {
                  authorization: 'Bearer malformed-token-123456',
                  'x-forwarded-for': '203.0.113.10',
                },
              })
            )
          )
        ),
      ]);
      assert.equal(expInvalid.status, 401);
      assert.equal(nextInvalid.status, 401);
      assert.equal(nextInvalid.json.error.code, 'INVALID_FIREBASE_TOKEN');
    } finally {
      invalidMock.mock.restore();
    }

    // 11. Expired Firebase token
    const expiredMock = mock.method(adminAuth, 'verifyIdToken', async () => {
      throw Object.assign(new Error('Firebase ID token has expired'), {
        code: 'auth/id-token-expired',
      });
    });
    try {
      const [expExpired, nextExpired] = await Promise.all([
        expressRequest(expressBaseUrl, 'POST', '/api/auth/google-verify', {
          headers: { authorization: 'Bearer expired-token-123456' },
        }),
        withDb1(async () =>
          readNextResponse(
            await nextGooglePost(
              makeNextRequest('/api/auth/google', {
                method: 'POST',
                headers: {
                  authorization: 'Bearer expired-token-123456',
                  'x-forwarded-for': '203.0.113.11',
                },
              })
            )
          )
        ),
      ]);
      assert.equal(expExpired.status, 401);
      assert.equal(nextExpired.status, 401);
      assert.equal(nextExpired.json.error.code, 'FIREBASE_TOKEN_EXPIRED');
    } finally {
      expiredMock.mock.restore();
    }

    // 12. Revoked Firebase token
    const revokedMock = mock.method(adminAuth, 'verifyIdToken', async () => {
      throw Object.assign(new Error('Firebase ID token has been revoked'), {
        code: 'auth/id-token-revoked',
      });
    });
    try {
      const [expRevoked, nextRevoked] = await Promise.all([
        expressRequest(expressBaseUrl, 'POST', '/api/auth/google-verify', {
          headers: { authorization: 'Bearer revoked-token-123456' },
        }),
        withDb1(async () =>
          readNextResponse(
            await nextGoogleVerifyPost(
              makeNextRequest('/api/auth/google-verify', {
                method: 'POST',
                body: { idToken: 'revoked-token-123456' },
                headers: { 'x-forwarded-for': '203.0.113.12' },
              })
            )
          )
        ),
      ]);
      assert.equal(expRevoked.status, 401);
      assert.equal(nextRevoked.status, 401);
      assert.equal(nextRevoked.json.error.code, 'FIREBASE_TOKEN_REVOKED');
    } finally {
      revokedMock.mock.restore();
    }

    // 13a. Unverified email matching owner's email -> rejected (403) & never linked!
    const unverifiedMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
      uid: 'fb-owner-unverified-uid',
      email: OWNER_EMAIL,
      email_verified: false,
    }) as any);
    try {
      const [expUnverified, nextUnverified] = await Promise.all([
        expressRequest(expressBaseUrl, 'POST', '/api/auth/google-verify', {
          headers: { authorization: 'Bearer unverified-token-123456' },
        }),
        withDb1(async () =>
          readNextResponse(
            await nextGooglePost(
              makeNextRequest('/api/auth/google', {
                method: 'POST',
                headers: {
                  authorization: 'Bearer unverified-token-123456',
                  'x-forwarded-for': '203.0.113.13',
                },
              })
            )
          )
        ),
      ]);
      assert.equal(expUnverified.status, 403);
      assert.equal(nextUnverified.status, 403);
    } finally {
      unverifiedMock.mock.restore();
    }

    // 13b. Uninvited verified Google user -> 403 FORBIDDEN, zero auto-user creation
    const strangerMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
      uid: 'fb-stranger-uid',
      email: 'stranger@velacore.pk',
      email_verified: true,
    }) as any);
    try {
      const [expStranger, nextStranger] = await Promise.all([
        expressRequest(expressBaseUrl, 'POST', '/api/auth/google-verify', {
          headers: { authorization: 'Bearer stranger-token-123456' },
        }),
        withDb1(async () =>
          readNextResponse(
            await nextGooglePost(
              makeNextRequest('/api/auth/google', {
                method: 'POST',
                body: { idToken: 'stranger-token-123456' },
                headers: { 'x-forwarded-for': '203.0.113.14' },
              })
            )
          )
        ),
      ]);
      assert.equal(expStranger.status, 403);
      assert.equal(nextStranger.status, 403);
      assert.equal(expStranger.json.error.code, 'FORBIDDEN');
      assert.equal(nextStranger.json.error.code, 'FORBIDDEN');

      const strangerRows = await withDb1(async () =>
        db1.select().from(tables1.users).where(eq(tables1.users.email, 'stranger@velacore.pk'))
      );
      assert.equal(strangerRows.length, 0);
    } finally {
      strangerMock.mock.restore();
    }

    // 14 + 25. Verified existing Owner links UID, respects sessionTimeoutMinutes = 90, writes audit log
    await withDb1(async () => {
      await db1.update(tables1.shopSettings).set({ sessionTimeoutMinutes: 90 });
    });

    const verifiedOwnerMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
      uid: 'fb-owner-verified-uid',
      email: OWNER_EMAIL,
      email_verified: true,
    }) as any);
    try {
      const nextGoogleRes = await withDb1(async () =>
        readNextResponse(
          await nextGooglePost(
            makeNextRequest('/api/auth/google', {
              method: 'POST',
              body: { idToken: 'valid-owner-firebase-jwt-12345' },
              headers: { 'x-forwarded-for': '203.0.113.15' },
            })
          )
        )
      );
      assert.equal(nextGoogleRes.status, 200);
      assert.equal(nextGoogleRes.json.user.id, ownerUserId);
      assert(nextGoogleRes.cookieToken && nextGoogleRes.cookieToken.length > 20);
      const ttlMin = (new Date(nextGoogleRes.json.expiresAt).getTime() - Date.now()) / 60_000;
      assert(ttlMin > 85 && ttlMin <= 91, `Expected ~90m Google session TTL, got ${ttlMin}`);

      // Also verify alias route /api/auth/google-verify works identically
      const aliasRes = await withDb1(async () =>
        readNextResponse(
          await nextGoogleVerifyPost(
            makeNextRequest('/api/auth/google-verify', {
              method: 'POST',
              headers: {
                authorization: 'Bearer valid-owner-firebase-jwt-12345',
                'x-forwarded-for': '203.0.113.16',
              },
            })
          )
        )
      );
      assert.equal(aliasRes.status, 200);
      assert.equal(aliasRes.json.user.role, 'owner');
    } finally {
      verifiedOwnerMock.mock.restore();
      await withDb1(async () => {
        await db1.update(tables1.shopSettings).set({ sessionTimeoutMinutes: 720 });
      });
    }
  });

  it('15. blocks disabled users across password login, Google sign-in, and active cookies (revoking session & clearing cookie)', async () => {
    // Give seller an active cookie first
    const sellerActiveLogin = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: SELLER_USERNAME, password: SELLER_NEW_PW },
            headers: { 'x-forwarded-for': '203.0.113.20' },
          })
        )
      )
    );
    assert.equal(sellerActiveLogin.status, 200);
    const disabledSellerCookie = sellerActiveLogin.cookieToken!;

    // Deactivate seller via domain service
    await withDb1(async () =>
      updateSellerAccount(
        { id: ownerUserId, role: 'owner' },
        sellerUserId,
        { isActive: false },
        '127.0.0.1'
      )
    );

    // 1) Password login rejected with 403 ACCOUNT_INACTIVE
    const [expPwDisabled, nextPwDisabled] = await Promise.all([
      expressRequest(expressBaseUrl, 'POST', '/api/auth/login', {
        body: { identifier: SELLER_USERNAME, password: SELLER_NEW_PW },
        headers: { 'x-forwarded-for': '203.0.113.21' },
      }),
      withDb1(async () =>
        readNextResponse(
          await nextLoginPost(
            makeNextRequest('/api/auth/login', {
              method: 'POST',
              body: { identifier: SELLER_USERNAME, password: SELLER_NEW_PW },
              headers: { 'x-forwarded-for': '203.0.113.22' },
            })
          )
        )
      ),
    ]);
    assert.equal(expPwDisabled.status, 403);
    assert.equal(nextPwDisabled.status, 403);
    assert.equal(expPwDisabled.json.error.code, 'ACCOUNT_INACTIVE');
    assert.equal(nextPwDisabled.json.error.code, 'ACCOUNT_INACTIVE');

    // 2) Google login rejected with 403 ACCOUNT_INACTIVE
    const disabledFbMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
      uid: 'fb-disabled-seller-uid',
      email: SELLER_EMAIL,
      email_verified: true,
    }) as any);
    try {
      const nextGoogleDisabled = await withDb1(async () =>
        readNextResponse(
          await nextGooglePost(
            makeNextRequest('/api/auth/google', {
              method: 'POST',
              headers: {
                authorization: 'Bearer disabled-seller-jwt-12345',
                'x-forwarded-for': '203.0.113.23',
              },
            })
          )
        )
      );
      assert.equal(nextGoogleDisabled.status, 403);
      assert.equal(nextGoogleDisabled.json.error.code, 'ACCOUNT_INACTIVE');
    } finally {
      disabledFbMock.mock.restore();
    }

    // 3) updateSellerAccount({ isActive: false }) proactively revoked active sessions -> 401 SESSION_EXPIRED + cleared cookie
    const revokedOnDeactivate = await withDb1(async () =>
      readNextResponse(
        await nextMeGet(
          makeNextRequest('/api/auth/me', {
            cookieToken: disabledSellerCookie,
          })
        )
      )
    );
    assert.equal(revokedOnDeactivate.status, 401);
    assert.equal(revokedOnDeactivate.json.error.code, 'SESSION_EXPIRED');
    assert.match(revokedOnDeactivate.setCookies.join('; '), /Max-Age=0/i);

    // 4) Even if a non-revoked session exists for a deactivated account, auth middleware rejects with 403 ACCOUNT_INACTIVE and revokes it
    await withDb1(async () => {
      await db1
        .update(tables1.sessions)
        .set({ revokedAt: null })
        .where(eq(tables1.sessions.tokenHash, hashSessionToken(disabledSellerCookie)));
    });
    const nextCookieDisabled = await withDb1(async () =>
      readNextResponse(
        await nextMeGet(
          makeNextRequest('/api/auth/me', {
            cookieToken: disabledSellerCookie,
          })
        )
      )
    );
    assert.equal(nextCookieDisabled.status, 403);
    assert.equal(nextCookieDisabled.json.error.code, 'ACCOUNT_INACTIVE');
    assert.match(nextCookieDisabled.setCookies.join('; '), /Max-Age=0/i);

    const sessionRow = await withDb1(async () =>
      db1
        .select()
        .from(tables1.sessions)
        .where(eq(tables1.sessions.tokenHash, hashSessionToken(disabledSellerCookie)))
    );
    assert(sessionRow[0]?.revokedAt, 'Deactivated user session should be marked revoked in Turso');

    // Reactivate seller for RBAC tests
    await withDb1(async () =>
      updateSellerAccount(
        { id: ownerUserId, role: 'owner' },
        sellerUserId,
        { isActive: true },
        '127.0.0.1'
      )
    );
    const reactivatedLogin = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: SELLER_USERNAME, password: SELLER_NEW_PW },
            headers: { 'x-forwarded-for': '203.0.113.24' },
          })
        )
      )
    );
    assert.equal(reactivatedLogin.status, 200);
    sellerCookie = reactivatedLogin.cookieToken!;
  });

  it('16-18. rejects missing, invalid, and expired session cookies with 401 parity and cookie clearing', async () => {
    // 16. Missing cookie -> 401 UNAUTHORIZED
    const [expMissing, nextMissing] = await Promise.all([
      expressRequest(expressBaseUrl, 'GET', '/api/auth/me'),
      withDb1(async () => readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me')))),
    ]);
    assert.equal(expMissing.status, 401);
    assert.equal(nextMissing.status, 401);
    assert.equal(expMissing.json.error.code, 'UNAUTHORIZED');
    assert.equal(nextMissing.json.error.code, 'UNAUTHORIZED');

    // 17. Invalid cookie -> 401 SESSION_EXPIRED + clears cookie
    const [expInvalidCookie, nextInvalidCookie] = await Promise.all([
      expressRequest(expressBaseUrl, 'GET', '/api/auth/me', {
        cookieToken: 'totally-fake-session-token-xyz',
      }),
      withDb1(async () =>
        readNextResponse(
          await nextMeGet(
            makeNextRequest('/api/auth/me', {
              cookieToken: 'totally-fake-session-token-xyz',
            })
          )
        )
      ),
    ]);
    assert.equal(expInvalidCookie.status, 401);
    assert.equal(nextInvalidCookie.status, 401);
    assert.equal(expInvalidCookie.json.error.code, 'SESSION_EXPIRED');
    assert.equal(nextInvalidCookie.json.error.code, 'SESSION_EXPIRED');
    assert.match(nextInvalidCookie.setCookies.join('; '), /Max-Age=0/i);

    // 18. Expired DB session -> 401 SESSION_EXPIRED + clears cookie
    const expLogin = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: OWNER_USERNAME, password: OWNER_PASSWORD },
            headers: { 'x-forwarded-for': '203.0.113.30' },
          })
        )
      )
    );
    const expiredToken = expLogin.cookieToken!;
    await withDb1(async () => {
      await db1
        .update(tables1.sessions)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(tables1.sessions.tokenHash, hashSessionToken(expiredToken)));
    });

    const [expExpiredRes, nextExpiredRes] = await Promise.all([
      expressRequest(expressBaseUrl, 'GET', '/api/auth/me', { cookieToken: expiredToken }),
      withDb1(async () =>
        readNextResponse(
          await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: expiredToken }))
        )
      ),
    ]);
    assert.equal(expExpiredRes.status, 401);
    assert.equal(nextExpiredRes.status, 401);
    assert.equal(expExpiredRes.json.error.code, 'SESSION_EXPIRED');
    assert.equal(nextExpiredRes.json.error.code, 'SESSION_EXPIRED');
    assert.match(nextExpiredRes.setCookies.join('; '), /Max-Age=0/i);
  });

  it('19-20. enforces Owner-only RBAC parity on /api/auth/sessions vs Express /api/owner/security and never exposes tokenHash', async () => {
    const [expOwnerSec, nextOwnerSessions, expSellerSec, nextSellerSessions] = await Promise.all([
      expressRequest(expressBaseUrl, 'GET', '/api/owner/security', { cookieToken: ownerCookie }),
      withDb1(async () =>
        readNextResponse(
          await nextSessionsGet(
            makeNextRequest('/api/auth/sessions', { cookieToken: ownerCookie })
          )
        )
      ),
      expressRequest(expressBaseUrl, 'GET', '/api/owner/security', { cookieToken: sellerCookie }),
      withDb1(async () =>
        readNextResponse(
          await nextSessionsGet(
            makeNextRequest('/api/auth/sessions', { cookieToken: sellerCookie })
          )
        )
      ),
    ]);

    assert.equal(expOwnerSec.status, 200);
    assert.equal(nextOwnerSessions.status, 200);
    assert(Array.isArray(nextOwnerSessions.json.sessions));
    assert(nextOwnerSessions.json.sessions.length >= 1);
    assert.equal(nextOwnerSessions.text.includes('tokenHash'), false);

    assert.equal(expSellerSec.status, 403);
    assert.equal(nextSellerSessions.status, 403);
    assert.equal(expSellerSec.json.error.code, 'FORBIDDEN');
    assert.equal(nextSellerSessions.json.error.code, 'FORBIDDEN');
  });

  it('21-22. enforces CSRF Origin / Referer / X-Requested-With parity across Express and Next.js cookie mutations', async () => {
    // 21. Missing Origin, Referer, and X-Requested-With -> 403 CSRF_FAILED
    const [expMissingCsrf, nextMissingCsrf, nextLogoutMissingCsrf, nextLogoutAllMissingCsrf] =
      await Promise.all([
        expressRequest(expressBaseUrl, 'POST', '/api/auth/change-password', {
          cookieToken: sellerCookie,
          omitCsrfHeader: true,
          body: { currentPassword: SELLER_NEW_PW, newPassword: 'AnotherStrongPass@9' },
        }),
        withDb1(async () =>
          readNextResponse(
            await nextChangePasswordPost(
              makeNextRequest('/api/auth/change-password', {
                method: 'POST',
                cookieToken: sellerCookie,
                omitCsrfHeader: true,
                body: { currentPassword: SELLER_NEW_PW, newPassword: 'AnotherStrongPass@9' },
              })
            )
          )
        ),
        withDb1(async () =>
          readNextResponse(
            await nextLogoutPost(
              makeNextRequest('/api/auth/logout', {
                method: 'POST',
                cookieToken: sellerCookie,
                omitCsrfHeader: true,
              })
            )
          )
        ),
        withDb1(async () =>
          readNextResponse(
            await nextLogoutAllPost(
              makeNextRequest('/api/auth/logout-all', {
                method: 'POST',
                cookieToken: sellerCookie,
                omitCsrfHeader: true,
              })
            )
          )
        ),
      ]);

    assert.equal(expMissingCsrf.status, 403);
    assert.equal(nextMissingCsrf.status, 403);
    assert.equal(nextLogoutMissingCsrf.status, 403);
    assert.equal(nextLogoutAllMissingCsrf.status, 403);
    assert.equal(expMissingCsrf.json.error.code, 'CSRF_FAILED');
    assert.equal(nextMissingCsrf.json.error.code, 'CSRF_FAILED');

    // 22. Forged cross-site Origin -> 403 CSRF_FAILED even if X-Requested-With is set
    const [expBadOrigin, nextBadOrigin] = await Promise.all([
      expressRequest(expressBaseUrl, 'POST', '/api/auth/logout', {
        cookieToken: sellerCookie,
        headers: { origin: 'https://evil.example.com' },
      }),
      withDb1(async () =>
        readNextResponse(
          await nextLogoutPost(
            makeNextRequest('/api/auth/logout', {
              method: 'POST',
              cookieToken: sellerCookie,
              headers: { origin: 'https://evil.example.com' },
            })
          )
        )
      ),
    ]);
    assert.equal(expBadOrigin.status, 403);
    assert.equal(nextBadOrigin.status, 403);
    assert.equal(expBadOrigin.json.error.code, 'CSRF_FAILED');
    assert.equal(nextBadOrigin.json.error.code, 'CSRF_FAILED');

    // Valid same-host Origin without X-Requested-With is accepted!
    const validOriginMeLogout = await withDb1(async () =>
      readNextResponse(
        await nextChangePasswordPost(
          makeNextRequest('/api/auth/change-password', {
            method: 'POST',
            host: '127.0.0.1:3001',
            cookieToken: sellerCookie,
            omitCsrfHeader: true,
            headers: { origin: 'http://127.0.0.1:3001' },
            body: { currentPassword: SELLER_NEW_PW, newPassword: 'SellerUpdatedPass@2026!' },
          })
        )
      )
    );
    assert.equal(validOriginMeLogout.status, 200);
  });

  it('23-24. revokes single session on logout and revokes all user sessions on logout-all with audit logging', async () => {
    // Create 2 sessions for Owner via Next.js login
    const s1 = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: OWNER_USERNAME, password: OWNER_PASSWORD },
            headers: { 'x-forwarded-for': '203.0.113.40' },
          })
        )
      )
    );
    const s2 = await withDb1(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: OWNER_USERNAME, password: OWNER_PASSWORD },
            headers: { 'x-forwarded-for': '203.0.113.41' },
          })
        )
      )
    );
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);

    // 23. Logout s1 -> s1 fails on replay (both Express and Next.js), s2 stays active
    const logout1 = await withDb1(async () =>
      readNextResponse(
        await nextLogoutPost(
          makeNextRequest('/api/auth/logout', {
            method: 'POST',
            cookieToken: s1.cookieToken,
          })
        )
      )
    );
    assert.equal(logout1.status, 200);
    assert.match(logout1.setCookies.join('; '), /Max-Age=0/i);

    const [s1ReplayNext, s1ReplayExp, s2Check] = await Promise.all([
      withDb1(async () =>
        readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: s1.cookieToken })))
      ),
      expressRequest(expressBaseUrl, 'GET', '/api/auth/me', { cookieToken: s1.cookieToken }),
      withDb1(async () =>
        readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: s2.cookieToken })))
      ),
    ]);
    assert.equal(s1ReplayNext.status, 401);
    assert.equal(s1ReplayExp.status, 401);
    assert.equal(s2Check.status, 200);

    // 24. Logout-all using s2 -> revokes s2 AND any earlier ownerCookie
    const logoutAllRes = await withDb1(async () =>
      readNextResponse(
        await nextLogoutAllPost(
          makeNextRequest('/api/auth/logout-all', {
            method: 'POST',
            cookieToken: s2.cookieToken,
          })
        )
      )
    );
    assert.equal(logoutAllRes.status, 200);
    assert.match(logoutAllRes.setCookies.join('; '), /Max-Age=0/i);

    const [s2After, origOwnerAfter] = await Promise.all([
      withDb1(async () =>
        readNextResponse(await nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: s2.cookieToken })))
      ),
      expressRequest(expressBaseUrl, 'GET', '/api/auth/me', { cookieToken: ownerCookie }),
    ]);
    assert.equal(s2After.status, 401);
    assert.equal(origOwnerAfter.status, 401);

    const latestLogs = await withDb1(async () =>
      db1.select().from(tables1.auditLogs).orderBy(desc(tables1.auditLogs.id)).limit(10)
    );
    assert(latestLogs.some((l) => l.action === 'LOGOUT'));
    assert(latestLogs.some((l) => l.action === 'LOGOUT_ALL_SESSIONS'));
  });

  it('25. returns clean 503 TURSO_NOT_CONFIGURED parity when TURSO_DATABASE_URL is unset outside scoped DB context', async () => {
    const prevTursoUrl = process.env.TURSO_DATABASE_URL;
    const prevTursoToken = process.env.TURSO_AUTH_TOKEN;
    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_AUTH_TOKEN;

    const bareExpressApp = createVelaCoreApp({ isProduction: false });
    const bareServer = http.createServer(bareExpressApp);
    await new Promise<void>((resolve) => bareServer.listen(0, '127.0.0.1', () => resolve()));

    try {
      const addr = bareServer.address();
      assert(addr && typeof addr === 'object');
      const bareBaseUrl = `http://127.0.0.1:${addr.port}`;

      const [expRes, nextRes] = await Promise.all([
        expressRequest(bareBaseUrl, 'GET', '/api/auth/bootstrap-status'),
        readNextResponse(await nextBootstrapStatusGet()),
      ]);

      assert.equal(expRes.status, 503);
      assert.equal(nextRes.status, 503);
      assert.equal(expRes.json.error.code, 'TURSO_NOT_CONFIGURED');
      assert.equal(nextRes.json.error.code, 'TURSO_NOT_CONFIGURED');
    } finally {
      await new Promise<void>((resolve) => bareServer.close(() => resolve()));
      if (prevTursoUrl !== undefined) process.env.TURSO_DATABASE_URL = prevTursoUrl;
      if (prevTursoToken !== undefined) process.env.TURSO_AUTH_TOKEN = prevTursoToken;
    }
  });
});
