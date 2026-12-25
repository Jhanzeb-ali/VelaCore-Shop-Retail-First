import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it, mock } from 'node:test';
import type { Client } from '@libsql/client';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { adminAuth } from '../src/server/firebase-admin.ts';
import { getKarachiDateParts, pkrToPaisa } from '../src/server/format.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import {
  createValidTestPdfBuffer,
  createValidTestPngBuffer,
  startMockR2Server,
  type MockR2ServerController,
} from './helpers/r2-mock-server.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  buffer: Buffer;
  json: any;
}

class CookieHttpClient {
  private readonly baseUrl: string;
  private cookiePair: string | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  clearCookie() {
    this.cookiePair = null;
  }

  getCookieHeader(): string | null {
    return this.cookiePair;
  }

  private captureCookies(headers: Headers) {
    const anyHeaders = headers as unknown as { getSetCookie?: () => string[] };
    const setCookies =
      typeof anyHeaders.getSetCookie === 'function'
        ? anyHeaders.getSetCookie()
        : headers.get('set-cookie')
          ? [headers.get('set-cookie')!]
          : [];

    for (const raw of setCookies) {
      const firstSeg = raw.split(';')[0]?.trim();
      if (!firstSeg) continue;
      if (firstSeg.startsWith('velacore_session=')) {
        const val = firstSeg.slice('velacore_session='.length);
        if (!val || val === '') {
          this.cookiePair = null;
        } else {
          this.cookiePair = firstSeg;
        }
      }
    }
  }

  async request(
    method: string,
    urlPath: string,
    options?: {
      body?: unknown;
      rawBody?: string;
      headers?: Record<string, string>;
      omitCsrfHeader?: boolean;
      captureCookie?: boolean;
      connectionSlot?: '1' | '2';
    }
  ): Promise<HttpResponseBox> {
    const reqHeaders: Record<string, string> = {
      ...(options?.omitCsrfHeader ? {} : { 'X-Requested-With': 'VelaCoreHttpTest' }),
      ...(this.cookiePair ? { Cookie: this.cookiePair } : {}),
      ...(options?.connectionSlot ? { 'X-Test-Conn': options.connectionSlot } : {}),
      ...(options?.headers || {}),
    };

    let payload: string | undefined;
    if (options?.rawBody !== undefined) {
      payload = options.rawBody;
      if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
    } else if (options?.body !== undefined) {
      payload = JSON.stringify(options.body);
      if (!reqHeaders['Content-Type'] && !reqHeaders['content-type']) {
        reqHeaders['Content-Type'] = 'application/json';
      }
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: reqHeaders,
      body: payload,
    });

    if (options?.captureCookie !== false) {
      this.captureCookies(res.headers);
    }

    const arrayBuf = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);
    const text = buffer.toString('utf8');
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
      buffer,
      json,
    };
  }

  async confirmAction(payload: {
    password: string;
    actionType: 'delete' | 'void' | 'edit' | 'archive' | 'shop_manage' | 'user_manage' | 'security_action';
    entityType: string;
    entityId?: number | string | null;
    shopId?: number | null;
  }): Promise<string> {
    const res = await this.request('POST', '/api/owner/security/confirm-action', {
      body: payload,
    });
    assert.equal(res.status, 200);
    assert.ok(res.json.confirmationToken);
    return String(res.json.confirmationToken);
  }
}

describe('Phase E: Complete Next.js HTTP + Turso + Mock-R2 Integration Verification', () => {
  let tmpDir = '';
  let dbPath = '';
  let client1: Client;
  let client2: Client;
  let db1: TursoCompleteDatabase;
  let db2: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;
  let restoreR2Env: (() => void) | null = null;
  let closeHttpServer: (() => Promise<void>) | null = null;
  let baseUrl = '';
  let ownerClient: CookieHttpClient;
  let sellerClient: CookieHttpClient;
  let anonClient: CookieHttpClient;

  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = [
    'OWNER_BOOTSTRAP_SECRET',
    'CRON_SECRET',
    'BACKUP_ENCRYPTION_KEY',
    'TURSO_DATABASE_URL',
  ] as const;

  // Shared cross-suite IDs built through HTTP calls only
  const ownerEmail = 'ayesha.owner@velacore.pk';
  const sellerUsername = 'sana.seller';
  const sellerTempPassword = 'SellerPass@2026!';
  const sellerNewPassword = 'SellerNewPass@2026!';
  let sellerUserId = 0;

  let productImageKey = '';
  let logoImageKey = '';
  let privateDocKey = '';
  let expenseReceiptKey = '';

  let categoryId = 0;
  let productId = 0;
  let secondProductId = 0;
  let supplierId = 0;
  let purchaseId = 0;
  let batchId = 0;

  let primaryCustomerId = 0;
  let duplicateCustomerId = 0;
  let creditOrderId = 0;
  let creditOrderItemId = 0;
  let creditInvoiceId = 0;
  let paymentReceiptId = 0;
  let returnId = 0;
  let expenseId = 0;
  let backupId = 0;

  before(async () => {
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }
    process.env.OWNER_BOOTSTRAP_SECRET = 'phase-e-bootstrap-secret-2026';
    process.env.CRON_SECRET = 'phase-e-cron-secret-2026';
    process.env.BACKUP_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    mockR2 = await startMockR2Server();
    restoreR2Env = mockR2.applyEnv();

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase-e-http-'));
    dbPath = path.join(tmpDir, 'velacore-phase-e.db');
    const dbUrl = `file:${dbPath}`;
    process.env.TURSO_DATABASE_URL = dbUrl;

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
    client2 = conn2.client;
    db2 = conn2.completeDb;

    const httpApp = await createNextApiHttpServer({
      resolveTarget: (req) => {
        const slot = req.headers['x-test-conn'] === '2' ? '2' : '1';
        return slot === '2' ? { client: client2, db: db2 } : { client: client1, db: db1 };
      },
    });
    closeHttpServer = httpApp.close;
    baseUrl = httpApp.baseUrl;

    ownerClient = new CookieHttpClient(baseUrl);
    sellerClient = new CookieHttpClient(baseUrl);
    anonClient = new CookieHttpClient(baseUrl);
  });

  after(async () => {
    mock.restoreAll();
    if (closeHttpServer) {
      await closeHttpServer();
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
    if (restoreR2Env) restoreR2Env();
    if (mockR2) await mockR2.close();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  describe('Suite 1: Security Headers, Auth Bootstrap, Google Auth Hardening, CSRF, Session TTL & Sellers', () => {
    it('serves /api/health with strict security headers, PKR currency, Asia/Karachi timezone, and handles 404/invalid JSON safely', async () => {
      const health = await anonClient.request('GET', '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.status, 'ok');
      assert.equal(health.json.app, 'VelaCore');
      assert.equal(health.json.currency, 'PKR');
      assert.equal(health.json.timezone, 'Asia/Karachi');
      assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(health.headers.get('x-dns-prefetch-control'), 'off');
      assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.match(health.headers.get('content-security-policy') || '', /default-src 'self'/);

      const missing = await anonClient.request('GET', '/api/nonexistent-route-phase-e');
      assert.equal(missing.status, 404);
      assert.equal(missing.json.success, false);

      const badJson = await anonClient.request('POST', '/api/auth/login', {
        rawBody: '{"identifier": ',
      });
      assert.equal(badJson.status, 400);
      assert.equal(badJson.json.error.code, 'INVALID_JSON');
    });

    it('enforces Google Sign-In zero auto-bootstrap BEFORE owner exists and rejects invalid OWNER_BOOTSTRAP_SECRET', async () => {
      const verifyMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
        uid: 'firebase-attacker-uid',
        email: 'attacker@velacore.pk',
        email_verified: true,
        name: 'Uninvited Google User',
      }) as any);

      try {
        const googleAttack = await anonClient.request('POST', '/api/auth/google-verify', {
          headers: { Authorization: 'Bearer fake-firebase-jwt' },
        });
        assert.equal(googleAttack.status, 403);
        assert.equal(googleAttack.json.error.code, 'FORBIDDEN');
      } finally {
        verifyMock.mock.restore();
      }

      const statusRes = await anonClient.request('GET', '/api/auth/bootstrap-status');
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.json.needsOwnerSetup, true);
      assert.equal(statusRes.json.requiresBootstrapSecret, true);

      const wrongSecret = await anonClient.request('POST', '/api/auth/bootstrap-owner', {
        body: {
          fullName: 'Ayesha Khan',
          username: 'owner.ayesha',
          email: ownerEmail,
          password: 'OwnerPassword@2026!',
          bootstrapSecret: 'wrong-secret',
          shopName: 'VelaCore Beauty Boutique',
        },
      });
      assert.equal(wrongSecret.status, 403);
      assert.equal(wrongSecret.json.error.code, 'INVALID_BOOTSTRAP_SECRET');
    });

    it('bootstraps Owner with HttpOnly cookie, blocks duplicate bootstrap, validates CSRF, and enforces Owner sessionTimeoutMinutes on Google Sign-In', async () => {
      const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
        body: {
          fullName: 'Ayesha Khan',
          username: 'owner.ayesha',
          email: ownerEmail,
          password: 'OwnerPassword@2026!',
          bootstrapSecret: 'phase-e-bootstrap-secret-2026',
          shopName: 'VelaCore Beauty Boutique',
          contactNumber: '+92 300 1234567',
          shopAddress: 'Clifton Block 4, Karachi',
        },
      });
      assert.equal(bootRes.status, 201);
      assert.equal(bootRes.json.user.role, 'owner');
      const setCookieRaw = bootRes.headers.get('set-cookie') || '';
      assert.match(setCookieRaw, /HttpOnly/i);
      assert(ownerClient.getCookieHeader()?.startsWith('velacore_session='));

      // Duplicate bootstrap blocked
      const repeatBoot = await anonClient.request('POST', '/api/auth/bootstrap-owner', {
        body: {
          fullName: 'Second Owner',
          username: 'owner.two',
          email: 'two@velacore.pk',
          password: 'OwnerPassword@2026!',
          bootstrapSecret: 'phase-e-bootstrap-secret-2026',
        },
      });
      assert.equal(repeatBoot.status, 403);

      // Missing CSRF header blocked on cookie-authenticated POST/PATCH
      const csrfFail = await ownerClient.request('PATCH', '/api/owner/settings', {
        omitCsrfHeader: true,
        body: { sessionTimeoutMinutes: 60 },
      });
      assert.equal(csrfFail.status, 403);
      assert.equal(csrfFail.json.error.code, 'CSRF_FAILED');

      // Update sessionTimeoutMinutes = 60 with valid CSRF header
      const updateTimeout = await ownerClient.request('PATCH', '/api/owner/settings', {
        body: { category: 'security', sessionTimeoutMinutes: 60 },
      });
      assert.equal(updateTimeout.status, 200);
      assert.equal(updateTimeout.json.settings.sessionTimeoutMinutes, 60);

      // Google Sign-In unverified email must be rejected
      const unverifiedMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
        uid: 'firebase-owner-uid',
        email: ownerEmail,
        email_verified: false,
      }) as any);
      try {
        const unverifiedRes = await anonClient.request('POST', '/api/auth/google-verify', {
          headers: { Authorization: 'Bearer fake-owner-token' },
          captureCookie: false,
        });
        assert.equal(unverifiedRes.status, 403);
      } finally {
        unverifiedMock.mock.restore();
      }

      // Google Sign-In verified existing owner respects sessionTimeoutMinutes = 60
      const verifiedClient = new CookieHttpClient(baseUrl);
      const verifiedMock = mock.method(adminAuth, 'verifyIdToken', async () => ({
        uid: 'firebase-owner-uid',
        email: ownerEmail,
        email_verified: true,
      }) as any);
      try {
        const verifiedRes = await verifiedClient.request('POST', '/api/auth/google-verify', {
          headers: { Authorization: 'Bearer fake-owner-token' },
        });
        assert.equal(verifiedRes.status, 200);
        const expiresMs = new Date(verifiedRes.json.expiresAt).getTime();
        const deltaMin = (expiresMs - Date.now()) / 60_000;
        assert(deltaMin > 55 && deltaMin <= 61, `Expected ~60m session TTL, got ${deltaMin}`);
      } finally {
        verifiedMock.mock.restore();
      }

      // Restore timeout to 720m and confirm logout revokes verifiedClient session
      await ownerClient.request('PATCH', '/api/owner/settings', {
        body: { category: 'security', sessionTimeoutMinutes: 720 },
      });
      const beforeLogout = await verifiedClient.request('GET', '/api/auth/me');
      assert.equal(beforeLogout.status, 200);
      const logoutRes = await verifiedClient.request('POST', '/api/auth/logout');
      assert.equal(logoutRes.status, 200);
      // Even replaying old cookie fails with 401
      const afterLogout = await anonClient.request('GET', '/api/auth/me', {
        headers: { Cookie: beforeLogout.headers.get('set-cookie') || '' },
      });
      assert.equal(afterLogout.status, 401);
    });

    it('creates a Seller, enforces mustChangePassword and password change, and rejects bad logins', async () => {
      const createSellerRes = await ownerClient.request('POST', '/api/owner/sellers', {
        body: {
          fullName: 'SanaTariq Counter',
          username: sellerUsername,
          email: 'sana.seller@velacore.pk',
          phone: '0301-2233445',
          password: sellerTempPassword,
        },
      });
      assert.equal(createSellerRes.status, 201);
      sellerUserId = createSellerRes.json.seller.id;
      assert.equal(createSellerRes.json.seller.mustChangePassword, true);

      const badLogin = await sellerClient.request('POST', '/api/auth/login', {
        body: { identifier: sellerUsername, password: 'WrongPassword123' },
      });
      assert.equal(badLogin.status, 401);

      const sellerLogin = await sellerClient.request('POST', '/api/auth/login', {
        body: { identifier: sellerUsername, password: sellerTempPassword },
      });
      assert.equal(sellerLogin.status, 200);
      assert.equal(sellerLogin.json.user.mustChangePassword, true);

      // Must change password enforced before Seller can sell or access POS
      const blockedPos = await sellerClient.request('GET', '/api/pos/products');
      assert.equal(blockedPos.status, 403);

      const changePw = await sellerClient.request('POST', '/api/auth/change-password', {
        body: {
          currentPassword: sellerTempPassword,
          newPassword: sellerNewPassword,
        },
      });
      assert.equal(changePw.status, 200);

      const unlockedPos = await sellerClient.request('GET', '/api/pos/products');
      assert.equal(unlockedPos.status, 200);
    });
  });

  describe('Suite 2: RBAC, Catalog, R2 Private Asset Security, Inventory, Purchases, Batches & Concurrency', () => {
    it('enforces RBAC denying Seller from Owner endpoints across domains', async () => {
      const ownerEndpoints: Array<[string, string, unknown?]> = [
        ['GET', '/api/owner/shops'],
        ['POST', '/api/owner/shops', { name: 'Forbidden Branch' }],
        ['GET', '/api/owner/sellers'],
        ['GET', '/api/owner/settings'],
        ['GET', '/api/owner/security'],
        ['GET', '/api/owner/backups'],
        ['GET', '/api/owner/system-health'],
        ['GET', '/api/accounting/summary'],
        ['GET', '/api/reports/profit-loss'],
        ['GET', '/api/dashboard/owner/summary'],
      ];

      for (const [method, urlPath, body] of ownerEndpoints) {
        const res = await sellerClient.request(method, urlPath, { body });
        assert.equal(res.status, 403, `Expected 403 for seller on ${method} ${urlPath}, got ${res.status}`);
      }
    });

    it('uploads product image, logo, and private document to R2, checks magic bytes/private RBAC/path traversal, and configures branding', async () => {
      const pngBase64 = createValidTestPngBuffer().toString('base64');
      const pdfBase64 = createValidTestPdfBuffer().toString('base64');

      // Fake executable magic bytes rejected
      const fakeExe = await ownerClient.request('POST', '/api/uploads/image', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          fileName: 'evil.png',
          mimeType: 'image/png',
          dataBase64: Buffer.from('MZ\x90\x00evil-payload-here').toString('base64'),
        },
      });
      assert.equal(fakeExe.status, 400);

      const prodUpload = await ownerClient.request('POST', '/api/uploads/image', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          fileName: 'serum-bottle.png',
          mimeType: 'image/png',
          dataBase64: `data:image/png;base64,${pngBase64}`,
        },
      });
      assert.equal(prodUpload.status, 201);
      assert.equal(prodUpload.json.storageBackend, 'r2');
      productImageKey = prodUpload.json.storageKey;
      assert(mockR2.objects.has(productImageKey), 'Product image must exist in R2');

      const logoUpload = await ownerClient.request('POST', '/api/uploads/logo', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          fileName: 'velacore-logo.png',
          mimeType: 'image/png',
          dataBase64: pngBase64,
        },
      });
      assert.equal(logoUpload.status, 201);
      logoImageKey = logoUpload.json.storageKey;

      // Save shopLogoUrl in shop settings so invoices embed R2 logo!
      const logoSetting = await ownerClient.request('PATCH', '/api/settings', {
        headers: { 'X-Shop-Id': '1' },
        body: { shopLogoUrl: logoUpload.json.url },
      });
      assert.equal(logoSetting.status, 200);

      const docUpload = await ownerClient.request('POST', '/api/uploads/document', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          fileName: 'tax-certificate.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfBase64,
        },
      });
      assert.equal(docUpload.status, 201);
      privateDocKey = docUpload.json.storageKey;

      // Private document RBAC: anon -> 401, seller -> 403, owner -> 200
      const docAnon = await anonClient.request('GET', `/api/images/${privateDocKey}`);
      assert.equal(docAnon.status, 401);
      const docSeller = await sellerClient.request('GET', `/api/images/${privateDocKey}`);
      assert.equal(docSeller.status, 403);
      const docOwner = await ownerClient.request('GET', `/api/images/${privateDocKey}`);
      assert.equal(docOwner.status, 200);
      assert.equal(docOwner.headers.get('content-type'), 'application/pdf');
      assert.match(docOwner.headers.get('cache-control') || '', /no-store/);

      // Public logo is readable anonymously once referenced in shopSettings
      const logoAnon = await anonClient.request('GET', `/api/images/${logoImageKey}`);
      assert.equal(logoAnon.status, 200);

      // Path traversal blocked
      const traversal = await ownerClient.request('GET', '/api/images/..%2F..%2Fetc%2Fpasswd');
      assert.equal(traversal.status, 400);
      assert.equal(traversal.json.error.code, 'INVALID_IMAGE_KEY');
    });

    it('manages categories & products, enforces 405 archive-only, hides purchase costs from Seller, and blocks SQLi searches', async () => {
      const catRes = await ownerClient.request('POST', '/api/categories', {
        headers: { 'X-Shop-Id': '1' },
        body: { name: 'Skincare Serums', description: 'Facial skincare & serums' },
      });
      assert.equal(catRes.status, 201);
      categoryId = catRes.json.category.id;

      // Create product 1 with batch & expiry tracking (PKR 1,250.50 buy, PKR 2,499.75 sell -> decimal paisa precision)
      const p1Res = await ownerClient.request('POST', '/api/products', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          sku: 'VC-SER-001',
          barcode: '896100000101',
          name: 'Vitamin C Radiance Serum',
          categoryId,
          brand: 'VelaDerma',
          imageUrl: `/api/images/${productImageKey}`,
          imageStorageKey: productImageKey,
          unit: 'Bottle',
          purchasePricePkr: '1250.50',
          sellingPricePkr: '2499.75',
          openingQty: 5,
          minStockLevel: 4,
          targetStockLevel: 20,
          batchTrackingEnabled: true,
          expiryTrackingEnabled: true,
          openingBatchNumber: 'BATCH-OPEN-01',
          openingExpiryDate: '2027-06-30',
        },
      });
      assert.equal(p1Res.status, 201);
      productId = p1Res.json.product.id;
      assert.equal(p1Res.json.product.purchasePricePaisa, 125050);
      assert.equal(p1Res.json.product.sellingPricePaisa, 249975);

      // Now that product references productImageKey, public GET succeeds
      const prodImgAnon = await anonClient.request('GET', `/api/images/${productImageKey}`);
      assert.equal(prodImgAnon.status, 200);

      // Create product 2 (for opening stock + purchase + stock count)
      const p2Res = await ownerClient.request('POST', '/api/products', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          sku: 'VC-CRM-002',
          name: 'Hyaluronic Barrier Cream',
          categoryId,
          unit: 'Jar',
          purchasePricePkr: '800',
          sellingPricePkr: '1500',
          openingQty: 0,
          minStockLevel: 3,
          batchTrackingEnabled: true,
          expiryTrackingEnabled: true,
        },
      });
      assert.equal(p2Res.status, 201);
      secondProductId = p2Res.json.product.id;

      // Seller cost masking + SQLi safety check
      const sellerList = await sellerClient.request(
        'GET',
        `/api/products?q=${encodeURIComponent("' OR 1=1;--")}`
      );
      assert.equal(sellerList.status, 200);
      assert.equal(sellerList.json.products.length, 0);

      const sellerProdDetail = await sellerClient.request('GET', `/api/products/${productId}`);
      assert.equal(sellerProdDetail.status, 200);
      assert.equal(sellerProdDetail.json.product.purchasePricePaisa, undefined);
      assert.equal(sellerProdDetail.json.product.sellingPricePaisa, 249975);

      // Delete category requires Owner reauth and refuses when products are assigned (409 CATEGORY_IN_USE)
      const delCatNoReauth = await ownerClient.request('DELETE', `/api/categories/${categoryId}`);
      assert.equal(delCatNoReauth.status, 403);
      const delCatToken = await ownerClient.confirmAction({
        password: 'OwnerPassword@2026!',
        actionType: 'delete',
        entityType: 'category',
        entityId: categoryId,
      });
      const delCat = await ownerClient.request('DELETE', `/api/categories/${categoryId}`, {
        headers: { 'X-Owner-Action-Token': delCatToken },
      });
      assert.equal(delCat.status, 409);
      assert.equal(delCat.json.error.code, 'CATEGORY_IN_USE');
    });

    it('processes Suppliers, Opening Stock, Purchases (draft -> receive -> payment), Batches (quarantine/release), and Stock Counts', async () => {
      const supRes = await ownerClient.request('POST', '/api/suppliers', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          name: 'Karachi Glow Distributors',
          contactPerson: 'Bilal Ahmed',
          phone: '0321-5556677',
          city: 'Karachi',
        },
      });
      assert.equal(supRes.status, 201);
      supplierId = supRes.json.supplier.id;

      // Opening stock for product 2
      const openRes = await ownerClient.request('POST', '/api/inventory/opening-stock', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          productId: secondProductId,
          quantity: 10,
          unitCostPkr: '800',
          batchNumber: 'BATCH-CRM-OPEN',
          expiryDate: '2027-12-31',
          notes: 'Initial shelf count',
        },
      });
      assert.equal(openRes.status, 201);

      // Create draft purchase for 3 more units of product 1 (partial payment on receive)
      const draftPur = await ownerClient.request('POST', '/api/purchases', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          supplierId,
          supplierInvoiceNumber: 'SUP-INV-9001',
          additionalExpensesPkr: '0',
          receiveImmediately: false,
          items: [
            {
              productId,
              quantity: 3,
              purchasePricePkr: '1250.50',
              batches: [
                {
                  batchNumber: 'BATCH-PUR-02',
                  expiryDate: '2027-09-30',
                  quantity: 3,
                },
              ],
            },
          ],
        },
      });
      assert.equal(draftPur.status, 201);
      purchaseId = draftPur.json.purchase.id;

      const patchDraft = await ownerClient.request('PATCH', `/api/purchases/${purchaseId}`, {
        headers: { 'X-Shop-Id': '1' },
        body: { notes: 'Verified batch lot via phone' },
      });
      assert.equal(patchDraft.status, 200);

      const receivePur = await ownerClient.request('POST', `/api/purchases/${purchaseId}/receive`, {
        headers: { 'X-Shop-Id': '1' },
        body: {
          paidAmountPkr: '2000',
          paymentMethod: 'cash',
          paymentNotes: 'Advance paid to rider',
        },
      });
      assert.equal(receivePur.status, 200);
      assert.equal(receivePur.json.purchase.purchaseStatus, 'received');

      // Settle remaining supplier balance
      const supPayRes = await ownerClient.request('POST', `/api/purchases/${purchaseId}/payments`, {
        headers: { 'X-Shop-Id': '1' },
        body: {
          amountPkr: '1751.50',
          paymentMethod: 'bank_transfer',
          referenceNumber: 'MBL-REF-7788',
        },
      });
      assert.equal(supPayRes.status, 201);
      assert.equal(supPayRes.json.purchase.paymentStatus, 'paid');

      // Batches: quarantine + release BATCH-PUR-02
      const batchesRes = await ownerClient.request('GET', `/api/inventory/batches?productId=${productId}`);
      assert.equal(batchesRes.status, 200);
      const purBatch = batchesRes.json.batches.find((b: any) => b.batchNumber === 'BATCH-PUR-02');
      assert(purBatch, 'Purchased batch should be present');
      batchId = purBatch.id;

      const quarantineRes = await ownerClient.request('POST', `/api/inventory/batches/${batchId}/quarantine`, {
        headers: { 'X-Shop-Id': '1' },
        body: { quantity: 1, reason: 'Seal inspection check' },
      });
      assert.equal(quarantineRes.status, 200);
      const quarantinedBatchId =
        quarantineRes.json.movement?.batchId ?? quarantineRes.json.quarantinedBatchId ?? batchId;

      const releaseRes = await ownerClient.request('POST', `/api/inventory/batches/${quarantinedBatchId}/release`, {
        headers: { 'X-Shop-Id': '1' },
        body: { quantity: 1, reason: 'Inspection passed' },
      });
      assert.equal(releaseRes.status, 200);

      // Physical stock count lifecycle (no variance for secondProductId)
      const scCreate = await ownerClient.request('POST', '/api/inventory/stock-counts', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          scopeType: 'custom',
          productIds: [secondProductId],
          notes: 'Cycle count verification',
        },
      });
      assert.equal(scCreate.status, 201);
      const countId = scCreate.json.stockCount.id;
      const scDetail = await ownerClient.request('GET', `/api/inventory/stock-counts/${countId}`);
      assert.equal(scDetail.status, 200);
      const lineItemId = scDetail.json.items[0].id;

      const scUpdate = await ownerClient.request('PATCH', `/api/inventory/stock-counts/${countId}`, {
        headers: { 'X-Shop-Id': '1' },
        body: {
          items: [
            {
              itemId: lineItemId,
              countedQuantity: 10,
              adjustmentReason: 'Exact match',
            },
          ],
        },
      });
      assert.equal(scUpdate.status, 200);

      const scComplete = await ownerClient.request('POST', `/api/inventory/stock-counts/${countId}/complete`, {
        headers: { 'X-Shop-Id': '1' },
        body: { acknowledgeConcurrentChanges: true },
      });
      assert.equal(scComplete.status, 200);
      assert.equal(scComplete.json.success, true);
      assert.equal(scComplete.json.stockCountId, countId);

      const scAfterComplete = await ownerClient.request('GET', `/api/inventory/stock-counts/${countId}`);
      assert.equal(scAfterComplete.status, 200);
      assert.equal(scAfterComplete.json.stockCount.status, 'completed');
    });

    it('prevents overselling under concurrent HTTP POST /api/pos/checkout across 2 independent Turso connections', async () => {
      // Product 1 currently has 8 units (5 opening + 3 purchased).
      // Fire 2 simultaneous HTTP checkouts of 6 units each across conn 1 & conn 2!
      // Only 1 may succeed (201) leaving 2 units; the other must abort cleanly (400/409).
      const [resA, resB] = await Promise.all([
        sellerClient.request('POST', '/api/pos/checkout', {
          connectionSlot: '1',
          body: {
            idempotencyKey: `race-checkout-a-${Date.now()}`,
            items: [{ productId, quantity: 6 }],
            paymentMethod: 'Cash',
            paidAmountPkr: '14998.50',
          },
        }),
        sellerClient.request('POST', '/api/pos/checkout', {
          connectionSlot: '2',
          body: {
            idempotencyKey: `race-checkout-b-${Date.now()}`,
            items: [{ productId, quantity: 6 }],
            paymentMethod: 'Cash',
            paidAmountPkr: '14998.50',
          },
        }),
      ]);

      const statuses = [resA.status, resB.status].sort((a, b) => a - b);
      assert.equal(statuses[0], 201, `Expected one 201 success, got ${resA.status} & ${resB.status}`);
      assert(
        statuses[1] === 400 || statuses[1] === 409,
        `Expected concurrent loser 400/409, got ${statuses[1]}`
      );

      // Verify inventory never went negative (remaining = 2 units)
      const invDetail = await ownerClient.request('GET', `/api/inventory/${productId}`);
      assert.equal(invDetail.status, 200);
      assert.equal(invDetail.json.inventory.quantityOnHand, 2);
    });
  });

  describe('Suite 3: CRM, Credit POS, Invoices/PDF, Returns Concurrency, Expenses/Accounting, Exports, Cron, Backups & Karachi/PKR', () => {
    it('runs CRM create/merge, Credit Sale, Payment + PDF Invoice (with R2 Logo) & Immutability', async () => {
      // Primary + duplicate customer (one with formula payload to verify CSV sanitization later)
      const cust1 = await sellerClient.request('POST', '/api/customers', {
        body: {
          name: 'Zainab Raza',
          phone: '0333-9988776',
          cnic: '42101-9988776-1',
          city: 'Karachi',
          notes: 'Regular skincare client',
        },
      });
      assert.equal(cust1.status, 201);
      primaryCustomerId = cust1.json.customer.id;

      const custDup = await ownerClient.request('POST', '/api/customers', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          name: '=CMD("calc") Formula Name',
          phone: '0334-1122334',
          city: 'Lahore',
        },
      });
      assert.equal(custDup.status, 201);
      duplicateCustomerId = custDup.json.customer.id;

      // Credit POS checkout (2 units of secondProductId @ PKR 1500 = 3000; pay 1000 now, 2000 balance)
      const checkout = await sellerClient.request('POST', '/api/pos/checkout', {
        body: {
          idempotencyKey: `credit-sale-${Date.now()}`,
          customerId: primaryCustomerId,
          items: [{ productId: secondProductId, quantity: 2 }],
          paymentMethod: 'Cash',
          paidAmountPkr: '1000',
        },
      });
      assert.equal(checkout.status, 201);
      creditOrderId = checkout.json.order.id;
      creditOrderItemId = checkout.json.items[0].id;
      creditInvoiceId = checkout.json.invoice.id;
      assert.equal(checkout.json.order.grandTotalPaisa, pkrToPaisa(3000));
      assert.equal(checkout.json.order.paidAmountPaisa, pkrToPaisa(1000));
      assert.equal(checkout.json.order.paymentStatus, 'partial');

      // Record remaining PKR 2,000 payment -> paid + receipt issued
      const payRes = await sellerClient.request('POST', `/api/orders/${creditOrderId}/payments`, {
        body: {
          idempotencyKey: `order-pay-${Date.now()}`,
          amountPkr: '2000',
          paymentMethod: 'Bank Transfer',
          referenceNumber: 'HBL-554433',
        },
      });
      assert.equal(payRes.status, 201);
      assert.equal(payRes.json.paymentStatus, 'paid');
      paymentReceiptId = payRes.json.receipt.id;

      // Download Invoice PDF (verifying embedded R2 logo renders cleanly into %PDF) & Receipt PDF
      const invPdf = await sellerClient.request('GET', `/api/invoices/${creditInvoiceId}/pdf?paperSize=A4`);
      assert.equal(invPdf.status, 200);
      assert.equal(invPdf.headers.get('content-type'), 'application/pdf');
      assert(invPdf.buffer.subarray(0, 5).toString('utf8') === '%PDF-');
      assert(invPdf.buffer.length > 1500);

      const recPdf = await sellerClient.request('GET', `/api/payment-receipts/${paymentReceiptId}/pdf`);
      assert.equal(recPdf.status, 200);
      assert(recPdf.buffer.subarray(0, 5).toString('utf8') === '%PDF-');

      // Immutable invoice DELETE blocked
      const delInv = await ownerClient.request('DELETE', `/api/invoices/${creditInvoiceId}`);
      assert.equal(delInv.status, 405);
      assert.equal(delInv.json.error.code, 'IMMUTABLE_INVOICE');

      // Merge duplicate customer into primaryCustomerId AFTER creating an extra customer to merge
      const cust3 = await ownerClient.request('POST', '/api/customers', {
        headers: { 'X-Shop-Id': '1' },
        body: { name: 'Zainab Dup', phone: '0335-7778889', city: 'Karachi' },
      });
      assert.equal(cust3.status, 201);
      const mergeRes = await ownerClient.request('POST', '/api/customers/merge', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          sourceCustomerId: cust3.json.customer.id,
          targetCustomerId: primaryCustomerId,
          confirmMerge: true,
          reason: 'Duplicate profile cleanup',
        },
      });
      assert.equal(mergeRes.status, 200);
      void duplicateCustomerId;
    });

    it('prevents over-returning under concurrent HTTP POST /api/returns across 2 connections and completes refund', async () => {
      const lookup = await sellerClient.request(
        'GET',
        `/api/returns/lookup?q=${encodeURIComponent('Zainab')}`
      );
      assert.equal(lookup.status, 200);
      assert(lookup.json.orders.some((o: any) => o.id === creditOrderId));

      const elig = await sellerClient.request('GET', `/api/orders/${creditOrderId}/return-eligibility`);
      assert.equal(elig.status, 200);
      assert.equal(elig.json.eligible, true);

      // Fire 2 simultaneous full returns for the 2 purchased units -> only 1 may succeed!
      const [retA, retB] = await Promise.all([
        sellerClient.request('POST', '/api/returns', {
          connectionSlot: '1',
          body: {
            idempotencyKey: `race-ret-a-${Date.now()}`,
            orderId: creditOrderId,
            reason: 'Customer changed mind',
            items: [{ orderItemId: creditOrderItemId, quantity: 2, disposition: 'restock' }],
          },
        }),
        sellerClient.request('POST', '/api/returns', {
          connectionSlot: '2',
          body: {
            idempotencyKey: `race-ret-b-${Date.now()}`,
            orderId: creditOrderId,
            reason: 'Customer changed mind',
            items: [{ orderItemId: creditOrderItemId, quantity: 2, disposition: 'restock' }],
          },
        }),
      ]);

      const statuses = [retA.status, retB.status].sort((a, b) => a - b);
      assert.equal(statuses[0], 201, `Expected one 201 return, got ${retA.status} & ${retB.status}`);
      assert(statuses[1] === 400 || statuses[1] === 409, `Expected concurrent return fail, got ${statuses[1]}`);

      const winner = retA.status === 201 ? retA : retB;
      returnId = winner.json.returnRecord.id;

      // Record cash refund against return
      const refundRes = await sellerClient.request('POST', `/api/returns/${returnId}/refunds`, {
        body: {
          idempotencyKey: `refund-${Date.now()}`,
          amountPkr: '3000',
          refundMethod: 'cash',
          notes: 'Full cash refund on counter',
        },
      });
      assert.equal(refundRes.status, 201);
      assert.equal(refundRes.json.returnRecord.refundStatus, 'refunded');

      // Stock of secondProductId restocked back to 10
      const invAfterReturn = await ownerClient.request('GET', `/api/inventory/${secondProductId}`);
      assert.equal(invAfterReturn.status, 200);
      assert.equal(invAfterReturn.json.inventory.quantityOnHand, 10);
    });

    it('processes Expense R2 attachments, Expense posting, Cash/Bank movements, Accounting Health & Ledger Integrity', async () => {
      const pdfBase64 = createValidTestPdfBuffer().toString('base64');
      const attRes = await ownerClient.request('POST', '/api/expenses/attachments', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          fileName: 'ke-bill-may.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfBase64,
        },
      });
      assert.equal(attRes.status, 201);
      expenseReceiptKey = attRes.json.attachment.storageKey;

      // Post Owner capital inflow before recording expense payment
      const capRes = await ownerClient.request('POST', '/api/accounting/cash-bank/movements', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          movementType: 'owner_capital',
          accountCode: '1000',
          direction: 'inflow',
          amountPkr: '25000',
          reason: 'Initial till float capital',
          idempotencyKey: `cap-in-${Date.now()}`,
        },
      });
      assert.equal(capRes.status, 201);

      // Create & post operating expense linked to R2 private attachment
      const expRes = await ownerClient.request('POST', '/api/expenses', {
        headers: { 'X-Shop-Id': '1' },
        body: {
          category: 'Electricity',
          description: 'Shop Electricity Bill',
          amountPkr: '4500.25',
          paymentMethod: 'Cash',
          status: 'posted',
          attachmentUrl: attRes.json.attachment.url,
          attachmentStorageKey: expenseReceiptKey,
          attachmentName: 'ke-bill-may.pdf',
          idempotencyKey: `exp-post-${Date.now()}`,
        },
      });
      assert.equal(expRes.status, 201);
      expenseId = expRes.json.expense.id;

      // Verify private expense receipt RBAC: anon blocked (401), same-shop Shopkeeper & Owner allowed (200, no-store)
      const expAttAnon = await anonClient.request('GET', `/api/images/${expenseReceiptKey}`);
      assert.equal(expAttAnon.status, 401);
      const expAttSeller = await sellerClient.request('GET', `/api/images/${expenseReceiptKey}`);
      assert.equal(expAttSeller.status, 200);
      const expAttOwner = await ownerClient.request('GET', `/api/images/${expenseReceiptKey}`);
      assert.equal(expAttOwner.status, 200);

      // Immutability: DELETE /api/expenses/:id requires Owner reauth -> blocks posted expense deletion with 409
      const delExpNoReauth = await ownerClient.request('DELETE', `/api/expenses/${expenseId}`);
      assert.equal(delExpNoReauth.status, 403);
      const delExpToken = await ownerClient.confirmAction({
        password: 'OwnerPassword@2026!',
        actionType: 'delete',
        entityType: 'expense',
        entityId: expenseId,
      });
      const delExp = await ownerClient.request('DELETE', `/api/expenses/${expenseId}`, {
        headers: { 'X-Shop-Id': '1', 'X-Owner-Action-Token': delExpToken },
      });
      assert.equal(delExp.status, 409);

      const healthRes = await ownerClient.request('GET', '/api/accounting/health');
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.json.overallStatus, 'healthy');
      assert.equal(healthRes.json.balancedEntriesCount, healthRes.json.totalJournalEntries);

      const pnlRes = await ownerClient.request('GET', '/api/accounting/profit-loss?preset=this_month');
      assert.equal(pnlRes.status, 200);
      assert.equal(pnlRes.json.statement.operatingExpensesPaisa, 450025);
    });

    it('serves Owner/Seller Analytics, Reports, Formula-Safe CSV, XLSX/PDF Exports, Notifications & Fail-Closed Cron Jobs', async () => {
      const ownerDash = await ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month');
      assert.equal(ownerDash.status, 200);

      const sellerDash = await sellerClient.request('GET', '/api/dashboard/seller/summary?preset=today');
      assert.equal(sellerDash.status, 200);
      assert.equal(sellerDash.json.profit, undefined);

      // CSV export formula-injection sanitization (=CMD("calc") must be quoted/prefixed with apostrophe)
      const csvExport = await ownerClient.request('GET', '/api/exports/customers');
      assert.equal(csvExport.status, 200);
      assert.match(csvExport.text, /'=CMD/);

      // Report export CSV/XLSX/PDF via POST /api/reports/export
      const xlsxRes = await ownerClient.request('POST', '/api/reports/export', {
        body: { reportType: 'sales', format: 'xlsx' },
      });
      assert.equal(xlsxRes.status, 200);
      assert.equal(xlsxRes.buffer.subarray(0, 2).toString('utf8'), 'PK'); // ZIP header for XLSX

      const pdfRes = await ownerClient.request('POST', '/api/reports/export', {
        body: { reportType: 'profit-loss', format: 'pdf' },
      });
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfRes.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

      // Cron fail-closed security check + valid execution
      const cronNoSecret = await anonClient.request('POST', '/api/internal/jobs/daily-scan');
      assert.equal(cronNoSecret.status, 401);

      const cronWrongSecret = await anonClient.request('POST', '/api/internal/jobs/daily-scan', {
        headers: { 'x-cron-secret': 'wrong-cron-token' },
      });
      assert.equal(cronWrongSecret.status, 401);

      const cronValid = await anonClient.request('POST', '/api/internal/jobs/daily-scan', {
        headers: { 'x-cron-secret': 'phase-e-cron-secret-2026' },
      });
      assert.equal(cronValid.status, 200);
      assert.equal(cronValid.json.success, true);

      // Notifications read + preferences update
      const notifList = await ownerClient.request('GET', '/api/notifications');
      assert.equal(notifList.status, 200);

      const prefRes = await sellerClient.request('PATCH', '/api/user/notification-preferences', {
        body: { inAppEnabled: true, lowStockEnabled: true },
      });
      assert.equal(prefRes.status, 200);
    });

    it('executes R2 AES-256-GCM Backup Create, Verify, Download, Isolated Schema Restore, Blocked Controlled Apply & System Health', async () => {
      const backupCreate = await ownerClient.request('POST', '/api/owner/backups', {
        body: { backupType: 'manual' },
      });
      assert.equal(backupCreate.status, 201);
      backupId = backupCreate.json.backup.id;
      assert.equal(backupCreate.json.backup.storageLocation, 'r2');
      assert(mockR2.objects.has(backupCreate.json.backup.objectKey), 'Encrypted backup must live in R2');

      const verifyRes = await ownerClient.request('POST', `/api/owner/backups/${backupId}/verify`);
      assert.equal(verifyRes.status, 200);
      assert.equal(verifyRes.json.backup.verificationStatus, 'verified');

      const dlRes = await ownerClient.request('GET', `/api/owner/backups/${backupId}/download`);
      assert.equal(dlRes.status, 200);
      const dlChecksum = dlRes.headers.get('x-backup-sha256') || '';
      const computedSha = crypto.createHash('sha256').update(dlRes.text, 'utf8').digest('hex');
      assert.equal(dlChecksum, computedSha);

      const backupNumber = String(backupCreate.json.backup.backupNumber);

      // Isolated SQLite schema restore drill (requires Owner action token)
      const isoRestoreToken = await ownerClient.confirmAction({
        password: 'OwnerPassword@2026!',
        actionType: 'security_action',
        entityType: 'database_backup',
        entityId: backupId,
      });
      const isoRestore = await ownerClient.request('POST', `/api/owner/backups/${backupId}/restore`, {
        headers: { 'X-Owner-Action-Token': isoRestoreToken },
        body: {
          mode: 'isolated_schema_verify',
          confirmationPhrase: `VERIFY RESTORE ${backupNumber}`,
        },
      });
      assert.equal(isoRestore.status, 200);
      assert.equal(isoRestore.json.summary.isolationMethod, 'sqlite_in_memory_relational_fk');
      assert.equal(isoRestore.json.summary.foreignKeysEnforced, true);
      assert.equal(isoRestore.json.summary.parityMatched, true);
      assert.equal(isoRestore.json.summary.productionOverwritten, false);

      // Controlled apply rejected with 409 safety guard (after passing Owner reauth)
      const controlledApplyToken = await ownerClient.confirmAction({
        password: 'OwnerPassword@2026!',
        actionType: 'security_action',
        entityType: 'database_backup',
        entityId: backupId,
      });
      const controlledApply = await ownerClient.request('POST', `/api/owner/backups/${backupId}/restore`, {
        headers: { 'X-Owner-Action-Token': controlledApplyToken },
        body: {
          mode: 'controlled_apply',
          confirmationPhrase: `RESTORE LIVE ${backupNumber}`,
        },
      });
      assert.equal(controlledApply.status, 409);
      assert.equal(controlledApply.json.error.code, 'MAINTENANCE_RUNBOOK_REQUIRED');

      // System health reports active_turso + healthy R2
      const sysHealth = await ownerClient.request('GET', '/api/owner/system-health');
      assert.equal(sysHealth.status, 200);
      assert.equal(sysHealth.json.application.timezone, 'Asia/Karachi');
      assert.equal(sysHealth.json.application.currency, 'PKR');
      assert.equal(sysHealth.json.database.role, 'active_turso');
      assert.equal(sysHealth.json.database.connected, true);
      assert.equal(sysHealth.json.storage.healthy, true);

      // Backup delete cleans up R2 object (requires Owner action token)
      const delToken = await ownerClient.confirmAction({
        password: 'OwnerPassword@2026!',
        actionType: 'delete',
        entityType: 'database_backup',
        entityId: backupId,
      });
      const delBackup = await ownerClient.request('DELETE', `/api/owner/backups/${backupId}`, {
        headers: { 'X-Owner-Action-Token': delToken },
      });
      assert.equal(delBackup.status, 200);

      // Verify Karachi timezone rollover helper directly (UTC 18:59 -> next Karachi day at 19:00 UTC)
      const beforeMidnightPk = getKarachiDateParts(new Date('2026-06-15T18:59:59.000Z'));
      const afterMidnightPk = getKarachiDateParts(new Date('2026-06-15T19:00:00.000Z'));
      assert.equal(beforeMidnightPk.ymdDashed, '2026-06-15');
      assert.equal(afterMidnightPk.ymdDashed, '2026-06-16');
    });
  });
});
