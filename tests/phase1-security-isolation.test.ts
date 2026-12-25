import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import { shopSettings, shops, users } from '../src/db/sqlite-schema.ts';
import { EXPECTED_SCHEMA_VERSION } from '../src/db/sqlite-init.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import {
  createValidTestPdfBuffer,
  createValidTestPngBuffer,
  startMockR2Server,
  type MockR2ServerController,
} from './helpers/r2-mock-server.ts';
import { pkrToPaisa } from '../src/server/format.ts';
import { createCategory } from '../src/server/services/category.service.ts';
import { createCustomerRecord } from '../src/server/services/customer.service.ts';
import { createExpense } from '../src/server/services/expense.service.ts';
import {
  getShopNotificationSettings,
  updateShopNotificationSettings,
} from '../src/server/services/notification.service.ts';
import { createProduct } from '../src/server/services/product.service.ts';
import { createPurchase } from '../src/server/services/purchase.service.ts';
import { createReturn } from '../src/server/services/return.service.ts';
import { processCheckout, recordOrderPayment } from '../src/server/services/sales.service.ts';
import { createSupplier } from '../src/server/services/supplier.service.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  buffer: Buffer;
  json: any;
}

class Phase1HttpClient {
  private readonly baseUrl: string;
  private cookiePair: string | null = null;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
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
        this.cookiePair = !val ? null : firstSeg;
      }
    }
  }

  async request(
    method: string,
    urlPath: string,
    options?: {
      body?: unknown;
      headers?: Record<string, string>;
      shopScope?: number | 'all';
    }
  ): Promise<HttpResponseBox> {
    const reqHeaders: Record<string, string> = {
      'X-Requested-With': 'VelaCorePhase1SecurityTest',
      ...(this.cookiePair ? { Cookie: this.cookiePair } : {}),
      ...(options?.shopScope !== undefined ? { 'X-Shop-Id': String(options.shopScope) } : {}),
      ...(options?.headers || {}),
    };

    let payload: string | undefined;
    if (options?.body !== undefined) {
      payload = JSON.stringify(options.body);
      reqHeaders['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers: reqHeaders,
      body: payload,
    });

    this.captureCookies(res.headers);
    const buffer = Buffer.from(await res.arrayBuffer());
    const text = buffer.toString('utf8');
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }

    return { status: res.status, headers: res.headers, text, buffer, json };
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
    assert.equal(res.status, 200, `Expected confirm-action 200, got ${res.status}: ${res.text}`);
    return String(res.json.confirmationToken);
  }
}

describe('Phase 1 Security & Tenant Isolation Remediation Suite', () => {
  let tmpDir = '';
  let dbUrl = '';
  let client: Client;
  let db: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;
  let restoreR2Env: () => void = () => {};
  let closeHttpServer: (() => Promise<void>) | null = null;
  let baseUrl = '';

  const savedEnv: Record<string, string | undefined> = {};
  const ownerPassword = 'OwnerPhase1@2026!';
  const sk1TempPass = 'Keeper1Temp@2026!';
  const sk1Pass = 'Keeper1Final@2026!';
  const sk2TempPass = 'Keeper2Temp@2026!';
  const sk2Pass = 'Keeper2Final@2026!';

  let ownerClient: Phase1HttpClient;
  let sk1Client: Phase1HttpClient;
  let sk2Client: Phase1HttpClient;

  let ownerUserId = 0;
  let sk1UserId = 0;
  let sk2UserId = 0;
  let shop2Id = 0;
  let prod1Id = 0;
  let batch1Id = 0;
  let stockCount1Id = 0;
  let order1Id = 0;

  before(async () => {
    for (const k of ['OWNER_BOOTSTRAP_SECRET', 'CRON_SECRET', 'TURSO_DATABASE_URL']) {
      savedEnv[k] = process.env[k];
    }
    process.env.OWNER_BOOTSTRAP_SECRET = 'phase1-bootstrap-secret';
    process.env.CRON_SECRET = 'phase1-cron-secret';

    mockR2 = await startMockR2Server();
    restoreR2Env = mockR2.applyEnv();

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase1-sec-'));
    dbUrl = `file:${path.join(tmpDir, 'phase1-sec.db')}`;
    process.env.TURSO_DATABASE_URL = dbUrl;

    const conn = await createTursoConnection({
      url: dbUrl,
      initCompleteSchema: false,
      busyTimeoutMs: 5000,
    });
    client = conn.client;
    db = conn.completeDb;

    const mig = await runTursoSchemaMigrations(client, { holderLabel: 'phase1-sec-init' });
    assert.equal(mig.schemaVersion, EXPECTED_SCHEMA_VERSION);

    const httpApp = await createNextApiHttpServer({
      resolveTarget: () => ({ client, db }),
    });
    closeHttpServer = httpApp.close;
    baseUrl = httpApp.baseUrl;

    ownerClient = new Phase1HttpClient(baseUrl);
    sk1Client = new Phase1HttpClient(baseUrl);
    sk2Client = new Phase1HttpClient(baseUrl);

    // 1. Bootstrap owner
    const boot = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Owner Phase1',
        username: 'owner_phase1',
        email: 'owner.p1@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'phase1-bootstrap-secret',
        shopName: 'Hyderabad Flagship',
      },
    });
    assert.equal(boot.status, 201, boot.text);
    ownerUserId = Number(boot.json.user.id);

    // 2. Create Shop #2 (Lahore)
    const s2 = await ownerClient.request('POST', '/api/owner/shops', {
      body: {
        name: 'Lahore Branch',
        code: 'LHR',
        city: 'Lahore',
        area: 'Gulberg',
        phone: '03211112222',
        address: 'Main Boulevard Gulberg',
      },
    });
    assert.equal(s2.status, 201, s2.text);
    shop2Id = Number(s2.json.shop.id);

    // 3. Create Shopkeepers for Shop 1 & Shop 2 and activate sessions
    const k1 = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper One',
        username: 'keeper_one',
        email: 'keeper1@velacore.pk',
        password: sk1TempPass,
        assignedShopId: 1,
      },
    });
    assert.equal(k1.status, 201, k1.text);
    sk1UserId = Number(k1.json.seller.id);

    const k2 = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper Two',
        username: 'keeper_two',
        email: 'keeper2@velacore.pk',
        password: sk2TempPass,
        assignedShopId: shop2Id,
      },
    });
    assert.equal(k2.status, 201, k2.text);
    sk2UserId = Number(k2.json.seller.id);

    assert.equal(
      (
        await sk1Client.request('POST', '/api/auth/login', {
          body: { identifier: 'keeper_one', password: sk1TempPass },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await sk1Client.request('POST', '/api/auth/change-password', {
          body: { currentPassword: sk1TempPass, newPassword: sk1Pass },
        })
      ).status,
      200
    );

    assert.equal(
      (
        await sk2Client.request('POST', '/api/auth/login', {
          body: { identifier: 'keeper_two', password: sk2TempPass },
        })
      ).status,
      200
    );
    assert.equal(
      (
        await sk2Client.request('POST', '/api/auth/change-password', {
          body: { currentPassword: sk2TempPass, newPassword: sk2Pass },
        })
      ).status,
      200
    );

    // 4. Seed supplier, product, purchase receipt (creates batch with cost + supplier provenance), stock count, and order in Shop #1
    const supRes = await ownerClient.request('POST', '/api/suppliers', {
      shopScope: 1,
      body: { name: 'Secret Supplier Co', phone: '03009876543', city: 'Karachi' },
    });
    assert.equal(supRes.status, 201, supRes.text);
    const sup1Id = Number(supRes.json.supplier.id);

    const catRes = await ownerClient.request('POST', '/api/categories', {
      shopScope: 1,
      body: { name: 'Skincare' },
    });
    assert.equal(catRes.status, 201, catRes.text);
    const cat1Id = Number(catRes.json.category.id);

    const prodRes = await ownerClient.request('POST', '/api/products', {
      shopScope: 1,
      body: {
        sku: 'P1-SERUM-01',
        name: 'Phase1 Brightening Serum',
        categoryId: cat1Id,
        unit: 'Bottle',
        purchasePricePkr: 900,
        sellingPricePkr: 1650,
        openingQty: 0,
        minStockLevel: 2,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: true,
      },
    });
    assert.equal(prodRes.status, 201, prodRes.text);
    prod1Id = Number(prodRes.json.product.id);

    const purRes = await ownerClient.request('POST', '/api/purchases', {
      shopScope: 1,
      body: {
        supplierId: sup1Id,
        supplierInvoiceNumber: 'SUP-P1-001',
        receiveImmediately: true,
        paidAmountPkr: 9000,
        paymentMethod: 'cash',
        items: [
          {
            productId: prod1Id,
            quantity: 10,
            purchasePricePkr: 900,
            batches: [
              { batchNumber: 'BATCH-P1-SECRET', quantity: 10, expiryDate: '2028-06-30' },
            ],
          },
        ],
      },
    });
    assert.equal(purRes.status, 201, purRes.text);

    const batchList = await ownerClient.request('GET', `/api/inventory/batches?productId=${prod1Id}`, {
      shopScope: 1,
    });
    assert.equal(batchList.status, 200, batchList.text);
    batch1Id = Number(batchList.json.batches[0].id);

    // Create + complete stock count with variance so wacPaisa and varianceCostImpactPaisa exist
    const scCreate = await ownerClient.request('POST', '/api/inventory/stock-counts', {
      shopScope: 1,
      body: { scopeType: 'custom', productIds: [prod1Id], notes: 'Audit count' },
    });
    assert.equal(scCreate.status, 201, scCreate.text);
    stockCount1Id = Number(scCreate.json.stockCount.id);

    const scDetail = await ownerClient.request('GET', `/api/inventory/stock-counts/${stockCount1Id}`, {
      shopScope: 1,
    });
    assert.equal(scDetail.status, 200, scDetail.text);
    const scItemId = Number(scDetail.json.items[0].id);

    const scPatch = await ownerClient.request('PATCH', `/api/inventory/stock-counts/${stockCount1Id}`, {
      shopScope: 1,
      body: {
        items: [{ itemId: scItemId, countedQuantity: 8, adjustmentReason: 'Damaged display unit' }],
      },
    });
    assert.equal(scPatch.status, 200, scPatch.text);

    const scComplete = await ownerClient.request(
      'POST',
      `/api/inventory/stock-counts/${stockCount1Id}/complete`,
      {
        shopScope: 1,
        body: { acknowledgeConcurrentChanges: true },
      }
    );
    assert.equal(scComplete.status, 200, scComplete.text);

    // Create an order in Shop #1 for unassigned-seller tests (partial payment / Udhar requires phone + CNIC)
    const saleRes = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        items: [{ productId: prod1Id, quantity: 2, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: 2000,
        newCustomer: {
          name: 'Phase1 Credit Customer',
          phone: '03001112223',
          cnic: '42101-1112223-1',
        },
      },
    });
    assert.equal(saleRes.status, 201, saleRes.text);
    order1Id = Number(saleRes.json.order.id);
  });

  after(async () => {
    if (closeHttpServer) await closeHttpServer();
    try {
      client?.close();
    } catch {
      // ignore
    }
    restoreR2Env();
    await mockR2?.close();
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('RISK-01: redacts batch unitCostSnapshotPaisa, remainingCostValuePaisa, supplier and purchase provenance for Shopkeepers while preserving them for Owner', async () => {
    const ownerRes = await ownerClient.request('GET', `/api/inventory/batches/${batch1Id}`, {
      shopScope: 1,
    });
    assert.equal(ownerRes.status, 200, ownerRes.text);
    assert.equal(ownerRes.json.batch.unitCostSnapshotPaisa, pkrToPaisa(900));
    assert.equal(typeof ownerRes.json.batch.remainingCostValuePaisa, 'number');
    assert.ok(ownerRes.json.batch.supplierId > 0);
    assert.equal(ownerRes.json.batch.supplierName, 'Secret Supplier Co');
    assert.ok(ownerRes.json.batch.purchaseId > 0);
    assert.ok(ownerRes.json.batch.purchaseNumber);

    const sellerRes = await sk1Client.request('GET', `/api/inventory/batches/${batch1Id}`);
    assert.equal(sellerRes.status, 200, sellerRes.text);
    const sb = sellerRes.json.batch;
    for (const key of [
      'unitCostSnapshotPaisa',
      'remainingCostValuePaisa',
      'supplierId',
      'supplierName',
      'purchaseId',
      'purchaseNumber',
    ]) {
      assert.equal(key in sb, false, `Shopkeeper batch response leaked sensitive field "${key}"`);
    }
    for (const mov of sellerRes.json.movements || []) {
      assert.equal('unitCostPaisa' in mov, false);
      assert.equal('totalCostPaisa' in mov, false);
    }

    // Also inspect sibling inventory endpoints
    const sellerBatches = await sk1Client.request('GET', '/api/inventory/batches');
    assert.equal(sellerBatches.status, 200);
    for (const b of sellerBatches.json.batches || []) {
      assert.equal('unitCostSnapshotPaisa' in b, false);
      assert.equal('remainingCostValuePaisa' in b, false);
      assert.equal('supplierId' in b, false);
      assert.equal('purchaseId' in b, false);
    }

    const sellerExpiry = await sk1Client.request('GET', '/api/inventory/expiry');
    assert.equal(sellerExpiry.status, 200);
    for (const b of sellerExpiry.json.batches || []) {
      assert.equal('unitCostSnapshotPaisa' in b, false);
      assert.equal('remainingCostValuePaisa' in b, false);
      assert.equal('supplierId' in b, false);
    }
  });

  it('RISK-02: redacts stock count wacPaisa and varianceCostImpactPaisa for Shopkeepers while preserving them for Owner', async () => {
    const ownerRes = await ownerClient.request('GET', `/api/inventory/stock-counts/${stockCount1Id}`, {
      shopScope: 1,
    });
    assert.equal(ownerRes.status, 200, ownerRes.text);
    assert.equal(ownerRes.json.items[0].wacPaisa, pkrToPaisa(900));
    assert.equal(ownerRes.json.items[0].varianceCostImpactPaisa, -pkrToPaisa(1800));

    const sellerRes = await sk1Client.request('GET', `/api/inventory/stock-counts/${stockCount1Id}`);
    assert.equal(sellerRes.status, 200, sellerRes.text);
    assert.equal('totalVarianceCostImpactPaisa' in sellerRes.json.stockCount, false);
    for (const item of sellerRes.json.items || []) {
      assert.equal('wacPaisa' in item, false, 'Shopkeeper stock-count item leaked wacPaisa');
      assert.equal(
        'varianceCostImpactPaisa' in item,
        false,
        'Shopkeeper stock-count item leaked varianceCostImpactPaisa'
      );
    }
  });

  it('RISK-05 Settings & Uploads: global platform settings succeed without X-Shop-Id without mutating Shop #1, while branch settings/notifications/uploads strictly require explicit shop scope', async () => {
    // Capture Shop #1 settings before global security update
    const beforeShop1 = await ownerClient.request('GET', '/api/owner/settings', { shopScope: 1 });
    assert.equal(beforeShop1.status, 200);
    const beforeFooter = beforeShop1.json.settings.invoiceFooter;
    const beforeShopName = beforeShop1.json.settings.shopName;

    // 1. Global security settings save WITHOUT X-Shop-Id must succeed
    const secPatch = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: { category: 'security', sessionTimeoutMinutes: 360 },
    });
    assert.equal(secPatch.status, 200, secPatch.text);
    assert.equal(secPatch.json.platformSettings.sessionTimeoutMinutes, 360);

    // Shop #1 shop_settings row remains untouched
    await runWithTursoExecution({ client, db }, async () => {
      const [s1Row] = await db.select().from(shopSettings).where(eq(shopSettings.shopId, 1)).limit(1);
      assert.equal(s1Row.invoiceFooter, beforeFooter);
      assert.equal(s1Row.shopName, beforeShopName);
    });

    // 2. Branch-scoped settings WITHOUT X-Shop-Id must return 400 SHOP_REQUIRED_FOR_WRITE
    const branchSettingsNoShop = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: { category: 'invoice', invoiceFooter: 'Unauthorized All-Shops Override' },
    });
    assert.equal(branchSettingsNoShop.status, 400, branchSettingsNoShop.text);
    assert.equal(branchSettingsNoShop.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    const brandingLogoNoShop = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: { category: 'branding', shopLogoUrl: '/api/images/fake.png', themePreference: 'dark' },
    });
    assert.equal(brandingLogoNoShop.status, 400, brandingLogoNoShop.text);
    assert.equal(brandingLogoNoShop.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    // Theme-only branding save without shopLogoUrl succeeds globally
    const themeOnly = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: { category: 'branding', themePreference: 'dark' },
    });
    assert.equal(themeOnly.status, 200, themeOnly.text);

    // 3. Notification settings PATCH without X-Shop-Id returns 400 SHOP_REQUIRED_FOR_WRITE
    const notifNoShop = await ownerClient.request('PATCH', '/api/owner/notification-settings', {
      shopScope: 'all',
      body: { retentionDays: 60 },
    });
    assert.equal(notifNoShop.status, 400, notifNoShop.text);
    assert.equal(notifNoShop.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    // 4. Upload endpoints without X-Shop-Id return 400 SHOP_REQUIRED_FOR_WRITE (including purpose='document')
    const pdfBase64 = `data:application/pdf;base64,${createValidTestPdfBuffer().toString('base64')}`;
    const pngBase64 = `data:image/png;base64,${createValidTestPngBuffer().toString('base64')}`;

    const docUploadNoShop = await ownerClient.request('POST', '/api/uploads/document', {
      shopScope: 'all',
      body: { fileName: 'policy.pdf', mimeType: 'application/pdf', dataBase64: pdfBase64 },
    });
    assert.equal(docUploadNoShop.status, 400, docUploadNoShop.text);
    assert.equal(docUploadNoShop.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    const presignDocNoShop = await ownerClient.request('POST', '/api/uploads/presign', {
      shopScope: 'all',
      body: {
        purpose: 'document',
        fileName: 'policy.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 1024,
      },
    });
    assert.equal(presignDocNoShop.status, 400, presignDocNoShop.text);
    assert.equal(presignDocNoShop.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    const logoNoShop = await ownerClient.request('POST', '/api/uploads/logo', {
      shopScope: 'all',
      body: { fileName: 'logo.png', mimeType: 'image/png', dataBase64: pngBase64 },
    });
    assert.equal(logoNoShop.status, 400, logoNoShop.text);
    assert.equal(logoNoShop.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    const expAttNoShop = await ownerClient.request('POST', '/api/expenses/attachments', {
      shopScope: 'all',
      body: { fileName: 'bill.pdf', mimeType: 'application/pdf', dataBase64: pdfBase64 },
    });
    assert.equal(expAttNoShop.status, 400, expAttNoShop.text);
    assert.equal(expAttNoShop.json.code, 'SHOP_REQUIRED_FOR_WRITE');
  });

  it('Enforces inactive/archived shop write lock for Owner and Seller while preserving Owner historical GET reads', async () => {
    // Deactivate Shop #2
    const tok = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
      entityId: shop2Id,
      shopId: shop2Id,
    });
    const deact = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      headers: { 'X-Owner-Action-Token': tok },
      body: { status: 'inactive' },
    });
    assert.equal(deact.status, 200, deact.text);

    // Owner historical GETs on inactive shop remain allowed
    assert.equal(
      (await ownerClient.request('GET', '/api/orders', { shopScope: shop2Id })).status,
      200
    );
    assert.equal(
      (await ownerClient.request('GET', '/api/products', { shopScope: shop2Id })).status,
      200
    );
    assert.equal(
      (await ownerClient.request('GET', '/api/inventory', { shopScope: shop2Id })).status,
      200
    );

    // Owner business writes against inactive Shop #2 are rejected (400 SHOP_NOT_ACTIVE)
    const ownerCatWrite = await ownerClient.request('POST', '/api/categories', {
      shopScope: shop2Id,
      body: { name: 'Blocked Category' },
    });
    assert.equal(ownerCatWrite.status, 400, ownerCatWrite.text);
    assert.equal(ownerCatWrite.json.error.code, 'SHOP_NOT_ACTIVE');

    const ownerExpWrite = await ownerClient.request('POST', '/api/expenses', {
      shopScope: shop2Id,
      body: {
        category: 'Other',
        description: 'Blocked expense',
        amountPkr: 500,
        paymentMethod: 'Cash',
        status: 'posted',
      },
    });
    assert.equal(ownerExpWrite.status, 400, ownerExpWrite.text);
    assert.equal(ownerExpWrite.json.code, 'SHOP_NOT_ACTIVE');

    const ownerSettingsWrite = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: shop2Id,
      body: { category: 'invoice', invoiceFooter: 'Blocked inactive edit' },
    });
    assert.equal(ownerSettingsWrite.status, 400, ownerSettingsWrite.text);
    assert.equal(ownerSettingsWrite.json.error.code, 'SHOP_NOT_ACTIVE');

    const ownerNotifWrite = await ownerClient.request('PATCH', '/api/owner/notification-settings', {
      shopScope: shop2Id,
      body: { retentionDays: 45 },
    });
    assert.equal(ownerNotifWrite.status, 400, ownerNotifWrite.text);
    assert.equal(ownerNotifWrite.json.error.code, 'SHOP_NOT_ACTIVE');

    const pngBase64 = `data:image/png;base64,${createValidTestPngBuffer().toString('base64')}`;
    const ownerUploadBlocked = await ownerClient.request('POST', '/api/uploads/logo', {
      shopScope: shop2Id,
      body: { fileName: 'logo.png', mimeType: 'image/png', dataBase64: pngBase64 },
    });
    assert.equal(ownerUploadBlocked.status, 400, ownerUploadBlocked.text);
    assert.equal(ownerUploadBlocked.json.error.code, 'SHOP_NOT_ACTIVE');

    // Shopkeeper #2's active session is immediately revoked on deactivation (401 SESSION_EXPIRED),
    // and re-login is denied while assigned shop is inactive (403 ASSIGNED_SHOP_INACTIVE)
    const sk2Blocked = await sk2Client.request('GET', '/api/products');
    assert.equal(sk2Blocked.status, 401, sk2Blocked.text);
    assert.equal(sk2Blocked.json.error.code, 'SESSION_EXPIRED');

    const sk2ReloginDenied = await sk2Client.request('POST', '/api/auth/login', {
      body: { identifier: 'keeper_two', password: sk2Pass },
    });
    assert.equal(sk2ReloginDenied.status, 403, sk2ReloginDenied.text);
    assert.equal(sk2ReloginDenied.json.error.code, 'ASSIGNED_SHOP_INACTIVE');

    // Reactivate Shop #2 cleanly
    const tokReact = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
      entityId: shop2Id,
      shopId: shop2Id,
    });
    const react = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      headers: { 'X-Owner-Action-Token': tokReact },
      body: { status: 'active' },
    });
    assert.equal(react.status, 200, react.text);
  });

  it('Direct service calls reject missing shopId and unassigned sellers without silently defaulting to Shop #1', async () => {
    await runWithTursoExecution({ client, db }, async () => {
      const ownerNoShop = { id: ownerUserId, role: 'owner' as const };
      const unassignedSeller = { id: sk1UserId, role: 'seller' as const, shopId: null };

      // Unscoped owner write calls must fail cleanly instead of selecting Shop #1
      const cRes = await createCategory(ownerNoShop, { name: 'NoShop Cat' });
      assert.equal(cRes.ok, false);
      assert.equal(cRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      const pRes = await createProduct(ownerNoShop, {
        sku: 'NOSHOP-1',
        name: 'NoShop Product',
        unit: 'Piece',
        purchasePricePkr: 10000,
        sellingPricePkr: 20000,
        openingQty: 0,
        minStockLevel: 0,
      });
      assert.equal(pRes.ok, false);
      assert.equal(pRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      const custRes = await createCustomerRecord(ownerNoShop, { name: 'NoShop Cust' });
      assert.equal(custRes.ok, false);
      assert.equal(custRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      const supRes = await createSupplier(ownerNoShop, { name: 'NoShop Sup' });
      assert.equal(supRes.ok, false);
      assert.equal(supRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      const expRes = await createExpense(ownerNoShop, {
        category: 'Other',
        description: 'NoShop Exp',
        amountPkr: 10000,
        paymentMethod: 'Cash',
        status: 'draft',
      });
      assert.equal(expRes.ok, false);
      assert.equal(expRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      const purRes = await createPurchase(ownerNoShop, {
        supplierId: 1,
        discountAmountPkr: 0,
        additionalExpensesPkr: 0,
        paymentMethod: 'cash',
        receiveImmediately: false,
        items: [{ productId: prod1Id, quantity: 1, purchasePricePkr: 10000, discountAmountPkr: 0 }],
      });
      assert.equal(purRes.ok, false);
      assert.equal(purRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      const saleRes = await processCheckout(ownerNoShop, {
        items: [{ productId: prod1Id, quantity: 1, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: 10000,
      });
      assert.equal(saleRes.ok, false);
      assert.equal(saleRes.code, 'SHOP_REQUIRED_FOR_WRITE');

      await assert.rejects(
        () => getShopNotificationSettings(null),
        (err: any) => err?.code === 'SHOP_REQUIRED_FOR_WRITE'
      );
      await assert.rejects(
        () => updateShopNotificationSettings(ownerNoShop, { retentionDays: 30 }, null, null),
        (err: any) => err?.code === 'SHOP_REQUIRED_FOR_WRITE'
      );

      // Unassigned seller is rejected across services even on own order/shop
      const retUnassigned = await createReturn(unassignedSeller, {
        orderId: order1Id,
        reason: 'Other',
        items: [],
      });
      assert.equal(retUnassigned.ok, false);
      assert.equal(retUnassigned.status, 403);
      assert.equal(retUnassigned.code, 'SHOP_NOT_ASSIGNED');

      const payUnassigned = await recordOrderPayment(unassignedSeller, order1Id, {
        amountPkr: 5000,
        entryType: 'payment',
        paymentMethod: 'Cash',
      });
      assert.equal(payUnassigned.ok, false);
      assert.equal(payUnassigned.status, 403);
      assert.equal(payUnassigned.code, 'SHOP_NOT_ASSIGNED');

      const expUnassigned = await createExpense(unassignedSeller, {
        category: 'Other',
        description: 'Unassigned',
        amountPkr: 5000,
        paymentMethod: 'Cash',
        status: 'draft',
      });
      assert.equal(expUnassigned.ok, false);
      assert.equal(expUnassigned.status, 403);
      assert.equal(expUnassigned.code, 'SHOP_NOT_ASSIGNED');

      // Re-login Shopkeeper #2 after prior deactivation revoked its session, then verify cross-shop access is denied
      assert.equal(
        (
          await sk2Client.request('POST', '/api/auth/login', {
            body: { identifier: 'keeper_two', password: sk2Pass },
          })
        ).status,
        200
      );
      const crossBatch = await sk2Client.request('GET', `/api/inventory/batches/${batch1Id}`, {
        shopScope: 1,
      });
      assert.equal(crossBatch.status, 403);
      assert.equal(crossBatch.json.error.code, 'CROSS_SHOP_ACCESS_DENIED');

      // Verify Shop #2 still exists cleanly without unrequested mutations
      const [s2After] = await db.select().from(shops).where(eq(shops.id, shop2Id)).limit(1);
      assert.equal(s2After.status, 'active');
      assert.ok(sk2UserId > 0);
    });
  });
});
