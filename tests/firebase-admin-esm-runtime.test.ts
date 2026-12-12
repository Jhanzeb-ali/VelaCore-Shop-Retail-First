import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { Client } from '@libsql/client';
import { NextRequest } from 'next/server';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import {
  adminAuth,
  isFirebaseAdminCredentialConfigured,
  normalizeFirebasePrivateKey,
} from '../src/server/firebase-admin.ts';
import { createSellerAccount } from '../src/server/services/seller.service.ts';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

import { GET as nextHealthGet } from '../next-app/src/app/api/health/route.ts';
import { POST as nextBootstrapOwnerPost } from '../next-app/src/app/api/auth/bootstrap-owner/route.ts';
import { POST as nextLoginPost } from '../next-app/src/app/api/auth/login/route.ts';
import { GET as nextMeGet } from '../next-app/src/app/api/auth/me/route.ts';
import { POST as nextLogoutPost } from '../next-app/src/app/api/auth/logout/route.ts';
import { POST as nextGooglePost } from '../next-app/src/app/api/auth/google/route.ts';
import { GET as nextOutstandingBalancesGet } from '../next-app/src/app/api/internal/jobs/outstanding-balances/route.ts';
import { GET as nextOwnerSecurityGet } from '../next-app/src/app/api/owner/security/route.ts';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signRs256Jwt(
  payload: Record<string, unknown>,
  privateKeyPem: string,
  kid: string
): string {
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = crypto
    .createSign('RSA-SHA256')
    .update(signingInput)
    .sign(privateKeyPem);
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

function makeUnsecuredFirebaseEmulatorJwt(payload: Record<string, unknown>): string {
  const header = { alg: 'none', typ: 'JWT' };
  return `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(
    JSON.stringify(payload)
  )}.`;
}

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

function makeNextRequest(
  urlPath: string,
  options?: {
    method?: string;
    body?: unknown;
    cookieToken?: string | null;
    headers?: Record<string, string>;
  }
): NextRequest {
  const host = '127.0.0.1:3001';
  const headers: Record<string, string> = {
    host,
    'x-requested-with': 'VelaCoreRuntimeVerification',
    ...(options?.cookieToken
      ? { cookie: `velacore_session=${encodeURIComponent(options.cookieToken)}` }
      : {}),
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
    method: options?.method || 'GET',
    headers,
    body: bodyStr,
  });
}

describe('Firebase Admin / jwks-rsa / jose CJS+ESM Runtime & Route Verification', () => {
  let tmpDir = '';
  let client: Client;
  let db: TursoCompleteDatabase;
  let jwksServer: http.Server;
  let jwksUrl = '';

  const savedBootstrapSecret = process.env.OWNER_BOOTSTRAP_SECRET;
  const savedCronSecret = process.env.CRON_SECRET;
  const savedClientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const savedPrivateKey = process.env.FIREBASE_PRIVATE_KEY;
  const savedTursoUrl = process.env.TURSO_DATABASE_URL;

  const BOOTSTRAP_SECRET = 'runtime-verify-bootstrap-secret-2026';
  const CRON_SECRET = 'runtime-verify-cron-secret-2026-value';
  const OWNER_EMAIL = 'owner.runtime@velacore.pk';
  const OWNER_USERNAME = 'owner.runtime';
  const OWNER_PASSWORD = 'OwnerRuntime@2026!';
  const SELLER_USERNAME = 'seller.runtime';
  const SELLER_EMAIL = 'seller.runtime@velacore.pk';
  const SELLER_PASSWORD = 'SellerRuntime@2026!';

  let ownerUserId = 0;
  let ownerCookie = '';
  let sellerCookie = '';
  let testRsaPublicJwk: crypto.JsonWebKey & { kid?: string; use?: string; alg?: string };
  let testRsaPrivatePem = '';

  async function withDb<T>(fn: () => Promise<T>): Promise<T> {
    return runWithTursoExecution({ client, db }, fn);
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-firebase-runtime-'));
    const dbPath = path.join(tmpDir, 'runtime.db');
    const dbUrl = `file:${dbPath}`;

    const conn = await createTursoConnection({
      url: dbUrl,
      initCompleteSchema: true,
      busyTimeoutMs: 5000,
    });
    client = conn.client;
    db = conn.completeDb;

    process.env.TURSO_DATABASE_URL = dbUrl;
    process.env.OWNER_BOOTSTRAP_SECRET = BOOTSTRAP_SECRET;
    process.env.CRON_SECRET = CRON_SECRET;

    // Ephemeral RSA test keypair for real JWKS + RS256 verification (zero hardcoded private keys)
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    testRsaPrivatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const exportedJwk = publicKey.export({ format: 'jwk' }) as crypto.JsonWebKey;
    testRsaPublicJwk = {
      ...exportedJwk,
      kid: 'test-runtime-kid-1',
      use: 'sig',
      alg: 'RS256',
    };

    jwksServer = http.createServer((req, res) => {
      if (req.url === '/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [testRsaPublicJwk] }));
        return;
      }
      if (req.url?.includes('accounts:lookup')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            kind: 'identitytoolkit#GetAccountInfoResponse',
            users: [
              {
                localId: 'fb-emulator-uid-1',
                email: OWNER_EMAIL,
                emailVerified: true,
                validSince: '0',
                disabled: false,
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => jwksServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = jwksServer.address();
    assert(addr && typeof addr === 'object');
    jwksUrl = `http://127.0.0.1:${addr.port}/jwks.json`;
  });

  after(async () => {
    if (jwksServer) {
      await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
    }
    try {
      client?.close();
    } catch {
      // ignore
    }
    if (savedBootstrapSecret === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
    else process.env.OWNER_BOOTSTRAP_SECRET = savedBootstrapSecret;
    if (savedCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = savedCronSecret;
    if (savedClientEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = savedClientEmail;
    if (savedPrivateKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = savedPrivateKey;
    if (savedTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = savedTursoUrl;
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('1-2. loads firebase-admin/app, firebase-admin/auth, jwks-rsa, and jose cleanly even with --no-experimental-require-module (no ERR_REQUIRE_ESM)', () => {
    const firebaseAdminPkg = JSON.parse(
      fs.readFileSync(path.resolve('node_modules/firebase-admin/package.json'), 'utf8')
    ) as { version: string };
    const jwksRsaPkg = JSON.parse(
      fs.readFileSync(path.resolve('node_modules/jwks-rsa/package.json'), 'utf8')
    ) as { version: string };
    const josePkg = JSON.parse(
      fs.readFileSync(path.resolve('node_modules/jose/package.json'), 'utf8')
    ) as { version: string; main?: string };

    assert(firebaseAdminPkg.version.startsWith('13.'), `Expected 13.x, got ${firebaseAdminPkg.version}`);
    assert(jwksRsaPkg.version.startsWith('3.'), `Expected 3.x, got ${jwksRsaPkg.version}`);
    assert(josePkg.version.startsWith('4.'), `Expected 4.x, got ${josePkg.version}`);
    assert.equal(josePkg.main, './dist/node/cjs/index.js');

    // Simulate Vercel / Node CJS external loader without require(ESM) support
    const proc = spawnSync(
      process.execPath,
      [
        '--no-experimental-require-module',
        '-e',
        [
          "const app = require('firebase-admin/app');",
          "const auth = require('firebase-admin/auth');",
          "const jwks = require('jwks-rsa');",
          "const jose = require('jose');",
          "if (typeof app.initializeApp !== 'function') throw new Error('missing initializeApp');",
          "if (typeof auth.getAuth !== 'function') throw new Error('missing getAuth');",
          "if (typeof jwks !== 'function') throw new Error('missing jwks-rsa');",
          "if (typeof jose.importJWK !== 'function') throw new Error('missing jose.importJWK');",
          "console.log('STRICT_CJS_EXTERNAL_LOAD_OK');",
        ].join(' '),
      ],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
      }
    );

    assert.equal(
      proc.status,
      0,
      `Strict CJS load failed: stderr=${proc.stderr}\nstdout=${proc.stdout}`
    );
    assert.match(proc.stdout, /STRICT_CJS_EXTERNAL_LOAD_OK/);
  });

  it('3. initializes Firebase Admin cleanly from normalized env credentials without leaking private keys', () => {
    const { getApps, initializeApp, cert, deleteApp } = require('firebase-admin/app') as typeof import('firebase-admin/app');
    const { getAuth } = require('firebase-admin/auth') as typeof import('firebase-admin/auth');

    assert(getApps().length >= 1, 'Default Firebase Admin app must initialize');

    // Verify cert() initialization with escaped newline env format & dynamic RSA private key
    const escapedPem = `"${testRsaPrivatePem.replace(/\n/g, '\\n')}"`;
    const normalized = normalizeFirebasePrivateKey(escapedPem);
    assert(normalized.includes('-----BEGIN PRIVATE KEY-----'));
    assert(normalized.includes('-----END PRIVATE KEY-----'));

    process.env.FIREBASE_CLIENT_EMAIL = 'runtime-check@responsive-nation-sf900.iam.gserviceaccount.com';
    process.env.FIREBASE_PRIVATE_KEY = escapedPem;
    assert.equal(isFirebaseAdminCredentialConfigured(), true);

    const isolatedAppName = `runtime-verify-${Date.now()}`;
    const isolatedApp = initializeApp(
      {
        projectId: firebaseConfig.projectId,
        credential: cert({
          projectId: firebaseConfig.projectId,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: normalized,
        }),
      },
      isolatedAppName
    );
    const isolatedAuth = getAuth(isolatedApp);
    assert.equal(isolatedAuth.app.options.projectId, firebaseConfig.projectId);
    return deleteApp(isolatedApp);
  });

  it('4-5. verifies valid JWTs via firebase-admin + jwks-rsa + jose chain and rejects invalid & expired tokens', async () => {
    // A. Exercise the exact firebase-admin JwksFetcher -> jwks-rsa -> jose CJS chain with real RS256 signature verification
    const { JwksFetcher, verifyJwtSignature } = require(
      path.resolve('node_modules/firebase-admin/lib/utils/jwt.js')
    ) as {
      JwksFetcher: new (url: string) => { fetchPublicKeys: () => Promise<Record<string, string>> };
      verifyJwtSignature: (
        token: string,
        secretOrPublicKey: string,
        options?: Record<string, unknown>
      ) => Promise<void>;
    };

    const fetcher = new JwksFetcher(jwksUrl);
    const keys = await fetcher.fetchPublicKeys();
    const fetchedPem = keys['test-runtime-kid-1'];
    assert(fetchedPem && fetchedPem.includes('BEGIN PUBLIC KEY'), 'jwks-rsa + jose must return SPKI PEM');

    const nowSec = Math.floor(Date.now() / 1000);
    const validRs256Token = signRs256Jwt(
      {
        iss: `https://securetoken.google.com/${firebaseConfig.projectId}`,
        aud: firebaseConfig.projectId,
        sub: 'fb-runtime-uid-1',
        email: OWNER_EMAIL,
        email_verified: true,
        iat: nowSec - 10,
        exp: nowSec + 300,
      },
      testRsaPrivatePem,
      'test-runtime-kid-1'
    );
    await verifyJwtSignature(validRs256Token, fetchedPem, {
      algorithms: ['RS256'],
      audience: firebaseConfig.projectId,
      issuer: `https://securetoken.google.com/${firebaseConfig.projectId}`,
    });

    const expiredRs256Token = signRs256Jwt(
      {
        iss: `https://securetoken.google.com/${firebaseConfig.projectId}`,
        aud: firebaseConfig.projectId,
        sub: 'fb-runtime-uid-1',
        iat: nowSec - 600,
        exp: nowSec - 60,
      },
      testRsaPrivatePem,
      'test-runtime-kid-1'
    );
    await assert.rejects(
      verifyJwtSignature(expiredRs256Token, fetchedPem, { algorithms: ['RS256'] }),
      (err: any) => err?.code === 'token-expired'
    );

    // B. Verify adminAuth.verifyIdToken() rejects invalid tokens cleanly and accepts/verifies emulator tokens in isolated subprocess
    await assert.rejects(
      adminAuth.verifyIdToken('not-a-valid-firebase-jwt'),
      (err: any) => err?.code === 'auth/argument-error'
    );

    const validEmulatorToken = makeUnsecuredFirebaseEmulatorJwt({
      iss: `https://securetoken.google.com/${firebaseConfig.projectId}`,
      aud: firebaseConfig.projectId,
      sub: 'fb-emulator-uid-1',
      email: OWNER_EMAIL,
      email_verified: true,
      auth_time: nowSec - 5,
      iat: nowSec - 5,
      exp: nowSec + 300,
    });
    const expiredEmulatorToken = makeUnsecuredFirebaseEmulatorJwt({
      iss: `https://securetoken.google.com/${firebaseConfig.projectId}`,
      aud: firebaseConfig.projectId,
      sub: 'fb-emulator-uid-1',
      auth_time: nowSec - 600,
      iat: nowSec - 600,
      exp: nowSec - 60,
    });

    const emulatorHost = new URL(jwksUrl).host;
    const { stdout: emulatorStdout } = await execFileAsync(
      process.execPath,
      [
        '--no-experimental-require-module',
        '-e',
        [
          `process.env.FIREBASE_AUTH_EMULATOR_HOST = ${JSON.stringify(emulatorHost)};`,
          `const { initializeApp } = require('firebase-admin/app');`,
          `const { getAuth } = require('firebase-admin/auth');`,
          `const app = initializeApp({ projectId: ${JSON.stringify(firebaseConfig.projectId)} });`,
          `const auth = getAuth(app);`,
          `(async () => {`,
          `  const decoded = await auth.verifyIdToken(${JSON.stringify(validEmulatorToken)});`,
          `  if (decoded.uid !== 'fb-emulator-uid-1') throw new Error('uid mismatch');`,
          `  let expiredRejected = false;`,
          `  try { await auth.verifyIdToken(${JSON.stringify(expiredEmulatorToken)}); } catch (e) { expiredRejected = e.code === 'auth/id-token-expired'; }`,
          `  if (!expiredRejected) throw new Error('expected auth/id-token-expired');`,
          `  console.log('FIREBASE_ADMIN_VERIFY_ID_TOKEN_OK');`,
          `})().catch((e) => { console.error(e); process.exit(1); });`,
        ].join(' '),
      ],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    assert.match(emulatorStdout, /FIREBASE_ADMIN_VERIFY_ID_TOKEN_OK/);
  });

  it('6-9. verifies /api/health, /api/auth/login, /api/auth/me, /api/auth/google, /api/auth/logout, RBAC, and /api/internal/jobs/outstanding-balances without secret leaks', async () => {
    const capturedLogs: string[] = [];
    const origLog = console.log;
    const origError = console.error;
    const origWarn = console.warn;
    console.log = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
    console.error = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));
    console.warn = (...args: unknown[]) => capturedLogs.push(args.map(String).join(' '));

    try {
      // 1) /api/health
      const healthRes = await withDb(() => nextHealthGet());
      const healthJson = await healthRes.json();
      assert.equal(healthRes.status, 200);
      assert.equal(healthJson.status, 'ok');
      assert.equal(healthJson.auth.adminInitialized, true);

      // 2) Bootstrap owner & login
      const bootRes = await withDb(() =>
        nextBootstrapOwnerPost(
          makeNextRequest('/api/auth/bootstrap-owner', {
            method: 'POST',
            body: {
              fullName: 'Runtime Owner',
              username: OWNER_USERNAME,
              email: OWNER_EMAIL,
              password: OWNER_PASSWORD,
              bootstrapSecret: BOOTSTRAP_SECRET,
              shopName: 'VelaCore Runtime Store',
            },
          })
        )
      );
      assert.equal(bootRes.status, 201);
      const bootJson = await bootRes.json();
      ownerUserId = bootJson.user.id;

      const loginRes = await withDb(() =>
        nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: OWNER_USERNAME, password: OWNER_PASSWORD },
          })
        )
      );
      assert.equal(loginRes.status, 200);
      ownerCookie = extractCookieToken(loginRes.headers) || '';
      assert(ownerCookie.length > 20);

      // 3) /api/auth/me
      const meOwnerRes = await withDb(() =>
        nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: ownerCookie }))
      );
      assert.equal(meOwnerRes.status, 200);
      const meOwnerJson = await meOwnerRes.json();
      assert.equal(meOwnerJson.user.role, 'owner');

      // 4) Unauthenticated /api/auth/google invalid token rejection via real firebase-admin path
      const invalidGoogleRes = await withDb(() =>
        nextGooglePost(
          makeNextRequest('/api/auth/google', {
            method: 'POST',
            headers: {
              authorization: 'Bearer invalid.jwt.token',
              'x-forwarded-for': '198.51.100.200',
            },
          })
        )
      );
      assert.equal(invalidGoogleRes.status, 401);
      const invalidGoogleJson = await invalidGoogleRes.json();
      assert.equal(invalidGoogleJson.error.code, 'INVALID_FIREBASE_TOKEN');

      // 5) Seller RBAC check (403 on owner-only route)
      const sellerCreated = await withDb(() =>
        createSellerAccount(
          { id: ownerUserId, role: 'owner' },
          {
            fullName: 'Runtime Seller',
            username: SELLER_USERNAME,
            email: SELLER_EMAIL,
            password: SELLER_PASSWORD,
          },
          '127.0.0.1'
        )
      );
      assert.equal(sellerCreated.ok, true);

      const sellerLoginRes = await withDb(() =>
        nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: SELLER_USERNAME, password: SELLER_PASSWORD },
          })
        )
      );
      assert.equal(sellerLoginRes.status, 200);
      sellerCookie = extractCookieToken(sellerLoginRes.headers) || '';

      const sellerForbiddenRes = await withDb(() =>
        nextOwnerSecurityGet(
          makeNextRequest('/api/owner/security', { cookieToken: sellerCookie })
        )
      );
      assert.equal(sellerForbiddenRes.status, 403);

      const ownerAllowedRes = await withDb(() =>
        nextOwnerSecurityGet(
          makeNextRequest('/api/owner/security', { cookieToken: ownerCookie })
        )
      );
      assert.equal(ownerAllowedRes.status, 200);

      // 6) Cron route /api/internal/jobs/outstanding-balances (unauth rejected + authorized succeeds)
      const unauthCronRes = await withDb(() =>
        nextOutstandingBalancesGet(
          makeNextRequest('/api/internal/jobs/outstanding-balances')
        )
      );
      assert.equal(unauthCronRes.status, 401);

      const authCronRes = await withDb(() =>
        nextOutstandingBalancesGet(
          makeNextRequest('/api/internal/jobs/outstanding-balances', {
            headers: { authorization: `Bearer ${CRON_SECRET}` },
          })
        )
      );
      assert.equal(authCronRes.status, 200);
      const authCronJson = await authCronRes.json();
      assert.equal(authCronJson.success, true);

      // 7) Logout revokes session
      const logoutRes = await withDb(() =>
        nextLogoutPost(
          makeNextRequest('/api/auth/logout', {
            method: 'POST',
            cookieToken: sellerCookie,
          })
        )
      );
      assert.equal(logoutRes.status, 200);

      const meAfterLogout = await withDb(() =>
        nextMeGet(makeNextRequest('/api/auth/me', { cookieToken: sellerCookie }))
      );
      assert.equal(meAfterLogout.status, 401);

      const joinedLogs = capturedLogs.join('\n');
      assert.equal(joinedLogs.includes('BEGIN PRIVATE KEY'), false);
      assert.equal(joinedLogs.includes(CRON_SECRET), false);
      assert.equal(joinedLogs.includes(BOOTSTRAP_SECRET), false);
      assert.equal(joinedLogs.includes('ERR_REQUIRE_ESM'), false);
    } finally {
      console.log = origLog;
      console.error = origError;
      console.warn = origWarn;
    }
  });
});
