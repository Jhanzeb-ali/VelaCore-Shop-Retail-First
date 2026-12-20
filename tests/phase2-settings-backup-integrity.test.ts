import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import {
  authRateLimits,
  orders,
  platformSettings,
  shopSettings,
  shops,
  users,
} from '../src/db/sqlite-schema.ts';
import {
  EXPECTED_SCHEMA_VERSION,
  EXPECTED_SCHEMA_VERSION_KEY,
} from '../src/db/sqlite-init.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import {
  createValidTestPngBuffer,
  startMockR2Server,
  type MockR2ServerController,
} from './helpers/r2-mock-server.ts';
import { pkrToPaisa } from '../src/server/format.ts';
import { getBootstrapStatus, loginWithPassword } from '../src/server/services/auth.service.ts';
import {
  createPersistentBackup,
  decodeAndVerifyBackupBuffer,
  executeBackupRestoreWorkflow,
  verifyBackupById,
} from '../src/server/services/backup.service.ts';
import { createCategory } from '../src/server/services/category.service.ts';
import { createCustomerRecord } from '../src/server/services/customer.service.ts';
import { createExpense } from '../src/server/services/expense.service.ts';
import { reportFilterSchema } from '../src/server/lib/validations/reports.ts';
import { generateReportExport } from '../src/server/services/export.service.ts';
import { createProduct } from '../src/server/services/product.service.ts';
import { createPurchase } from '../src/server/services/purchase.service.ts';
import { processCheckout } from '../src/server/services/sales.service.ts';
import { createSupplier } from '../src/server/services/supplier.service.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  buffer: Buffer;
  json: any;
}

class Phase2HttpClient {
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
      'X-Requested-With': 'VelaCorePhase2Test',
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
    return res.json.confirmationToken as string;
  }
}

describe('Phase 2: Settings Separation, Ambiguous Query Removal & Backup/Restore Integrity', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let client: Client;
  let db: TursoCompleteDatabase;
  let baseUrl = '';
  let mockR2: MockR2ServerController;

  let ownerClient: Phase2HttpClient;
  let sk1Client: Phase2HttpClient;
  let ownerUserId = 0;
  let shop2Id = 0;

  const ownerPassword = 'OwnerPhase2@Password!';
  const skPassword = 'SellerPhase2@Password!';

  before(async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase2-'));
    const dbFile = path.join(tmpDir, 'phase2.db');
    cleanups.push(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const conn = await createTursoConnection({ url: `file:${dbFile}`, initCompleteSchema: false });
    client = conn.client;
    db = conn.db;
    await runTursoSchemaMigrations(client);
    cleanups.push(() => client.close());

    mockR2 = await startMockR2Server();
    const restoreR2 = mockR2.applyEnv();
    cleanups.push(() => restoreR2(), async () => mockR2.close());

    const prevBootSecret = process.env.OWNER_BOOTSTRAP_SECRET;
    process.env.OWNER_BOOTSTRAP_SECRET = 'phase2-bootstrap-secret-2026';
    cleanups.push(() => {
      if (prevBootSecret === undefined) {
        delete process.env.OWNER_BOOTSTRAP_SECRET;
      } else {
        process.env.OWNER_BOOTSTRAP_SECRET = prevBootSecret;
      }
    });

    const prevEncKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY = 'velacore-phase2-super-secret-backup-key-2026!';
    cleanups.push(() => {
      if (prevEncKey === undefined) {
        delete process.env.BACKUP_ENCRYPTION_KEY;
      } else {
        process.env.BACKUP_ENCRYPTION_KEY = prevEncKey;
      }
    });

    const server = await createNextApiHttpServer({ resolveTarget: () => ({ client, db }) });
    baseUrl = server.baseUrl;
    cleanups.push(() => server.close());

    ownerClient = new Phase2HttpClient(baseUrl);
    sk1Client = new Phase2HttpClient(baseUrl);

    // 1. Bootstrap Owner & Shop #1
    const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Owner Phase Two',
        username: 'ownerp2',
        email: 'ownerp2@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'phase2-bootstrap-secret-2026',
        shopName: 'Hyderabad Flagship',
        contactNumber: '+92 300 1000001',
        shopAddress: 'Latifabad Unit 7, Hyderabad',
      },
    });
    assert.equal(bootRes.status, 201, bootRes.text);
    ownerUserId = bootRes.json.user.id;

    // 2. Create Shop #2 (Karachi Branch)
    const tokShop = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
    });
    const shop2Res = await ownerClient.request('POST', '/api/owner/shops', {
      headers: { 'X-Owner-Action-Token': tokShop },
      body: {
        name: 'Karachi Clifton Branch',
        city: 'Karachi',
        area: 'Clifton Block 5',
        address: 'Block 5, Clifton, Karachi',
        phone: '+92 300 2000002',
      },
    });
    assert.equal(shop2Res.status, 201, shop2Res.text);
    shop2Id = shop2Res.json.shop.id;

    // 3. Create Shopkeeper for Shop #1
    const skTempPassword = 'SellerPhase2Temp@Password!';
    const skRes = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper Branch One',
        username: 'skp2one',
        email: 'skp2one@velacore.pk',
        password: skTempPassword,
        assignedShopId: 1,
      },
    });
    assert.equal(skRes.status, 201, skRes.text);

    const skLogin = await sk1Client.request('POST', '/api/auth/login', {
      body: { identifier: 'skp2one', password: skTempPassword },
    });
    assert.equal(skLogin.status, 200, skLogin.text);

    const skPassChange = await sk1Client.request('POST', '/api/auth/change-password', {
      body: { currentPassword: skTempPassword, newPassword: skPassword },
    });
    assert.equal(skPassChange.status, 200, skPassChange.text);

    // 4. Seed multi-shop business data (Shop 1 & Shop 2 purchases, sales, invoices, expenses, notifications, logo)
    const pngBase64 = `data:image/png;base64,${createValidTestPngBuffer().toString('base64')}`;
    const logoUpload = await ownerClient.request('POST', '/api/uploads/logo', {
      shopScope: 1,
      body: { fileName: 'hyd-logo.png', mimeType: 'image/png', dataBase64: pngBase64 },
    });
    assert.equal(logoUpload.status, 201, logoUpload.text);

    const actor1 = { id: ownerUserId, role: 'owner' as const, shopId: 1 };
    const actor2 = { id: ownerUserId, role: 'owner' as const, shopId: shop2Id };

    await runWithTursoExecution({ client, db }, async () => {
      const cat1 = await createCategory(actor1, { shopId: 1, name: 'Hyd Skincare' });
      assert.equal(cat1.ok, true);

      const cat2 = await createCategory(actor2, { shopId: shop2Id, name: 'Khi Makeup' });
      assert.equal(cat2.ok, true);

      const sup1 = await createSupplier(actor1, {
        shopId: 1,
        name: 'Sindh Distributors',
        phone: '+92 301 1111111',
      });
      assert.equal(sup1.ok, true);

      const sup2 = await createSupplier(actor2, {
        shopId: shop2Id,
        name: 'Clifton Traders',
        phone: '+92 301 2222222',
      });
      assert.equal(sup2.ok, true);

      const cust1 = await createCustomerRecord(actor1, {
        shopId: 1,
        name: 'Ayesha Hyd',
        phone: '+92 321 1111111',
      });
      assert.equal(cust1.ok, true);

      const cust2 = await createCustomerRecord(actor2, {
        shopId: shop2Id,
        name: 'Zara Khi',
        phone: '+92 321 2222222',
      });
      assert.equal(cust2.ok, true);

      const prod1 = await createProduct(actor1, {
        shopId: 1,
        sku: 'SKU-SHARED-001',
        name: 'Glow Serum 50ml',
        categoryId: cat1.category.id,
        unit: 'Bottle',
        purchasePricePkr: pkrToPaisa(600),
        sellingPricePkr: pkrToPaisa(1200),
        openingQty: 0,
        minStockLevel: 2,
        batchTrackingEnabled: true,
      });
      assert.equal(prod1.ok, true);

      const prod2 = await createProduct(actor2, {
        shopId: shop2Id,
        sku: 'SKU-SHARED-001',
        name: 'Matte Foundation',
        categoryId: cat2.category.id,
        unit: 'Bottle',
        purchasePricePkr: pkrToPaisa(800),
        sellingPricePkr: pkrToPaisa(1600),
        openingQty: 0,
        minStockLevel: 2,
        batchTrackingEnabled: true,
      });
      assert.equal(prod2.ok, true);

      const pur1 = await createPurchase(actor1, {
        shopId: 1,
        supplierId: sup1.supplier.id,
        discountAmountPkr: 0,
        additionalExpensesPkr: 0,
        paidAmountPkr: pkrToPaisa(6000),
        paymentMethod: 'Cash',
        receiveImmediately: true,
        items: [
          {
            productId: prod1.product.id,
            quantity: 10,
            purchasePricePkr: pkrToPaisa(600),
            discountAmountPkr: 0,
            batches: [{ batchNumber: 'B-HYD-01', quantity: 10 }],
          },
        ],
      });
      assert.equal(pur1.ok, true);

      const pur2 = await createPurchase(actor2, {
        shopId: shop2Id,
        supplierId: sup2.supplier.id,
        discountAmountPkr: 0,
        additionalExpensesPkr: 0,
        paidAmountPkr: pkrToPaisa(6400),
        paymentMethod: 'Cash',
        receiveImmediately: true,
        items: [
          {
            productId: prod2.product.id,
            quantity: 8,
            purchasePricePkr: pkrToPaisa(800),
            discountAmountPkr: 0,
            batches: [{ batchNumber: 'B-KHI-01', quantity: 8 }],
          },
        ],
      });
      assert.equal(pur2.ok, true);

      const sale1 = await processCheckout(actor1, {
        shopId: 1,
        customerId: cust1.customer.id,
        items: [{ productId: prod1.product.id, quantity: 2, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(2400),
      });
      assert.equal(sale1.ok, true);

      const sale2 = await processCheckout(actor2, {
        shopId: shop2Id,
        customerId: cust2.customer.id,
        items: [{ productId: prod2.product.id, quantity: 1, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(1600),
      });
      assert.equal(sale2.ok, true);

      const exp1 = await createExpense(actor1, {
        shopId: 1,
        category: 'Electricity',
        description: 'Hyd Electricity',
        amountPkr: pkrToPaisa(1500),
        paymentMethod: 'Cash',
        status: 'posted',
        paidAmountPkr: pkrToPaisa(1500),
      });
      assert.equal(exp1.ok, true, exp1.ok ? '' : exp1.error);

      // Add an authRateLimits row to verify ephemeral security state is excluded from backup/export
      await db
        .insert(authRateLimits)
        .values({
          key: 'login:ip:127.0.0.1:test',
          attempts: 2,
          resetAt: new Date(Date.now() + 60_000),
        })
        .onConflictDoNothing();
    });
  });

  after(async () => {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      await cleanups[i]();
    }
  });

  it('RISK-03: enforces strict separation between platform_settings and shop_settings across branches and rejects mixed scopes / non-owner writes', async () => {
    // Capture Shop #2 baseline footer & Shop #1 baseline app settings
    const beforeHub2 = await ownerClient.request('GET', '/api/owner/settings', { shopScope: shop2Id });
    assert.equal(beforeHub2.status, 200, beforeHub2.text);
    const beforeShop2Footer = beforeHub2.json.shopSettings.invoiceFooter;
    const beforeShop2Name = beforeHub2.json.shopSettings.shopName;

    // 1. Branch A (Shop 1) update MUST NOT mutate Shop 2 or platform_settings
    const shop1Patch = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 1,
      body: {
        category: 'invoice',
        invoiceFooter: 'Hyderabad Branch Exclusive Footer',
        thermalPaperWidth: '58mm',
      },
    });
    assert.equal(shop1Patch.status, 200, shop1Patch.text);
    assert.equal(shop1Patch.json.shopSettings.invoiceFooter, 'Hyderabad Branch Exclusive Footer');

    // Global update with loginWelcomeSubtitle & security policy in All Shops mode succeeds and never touches shop_settings
    const globalPatch = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: {
        category: 'general',
        appName: 'VelaCore Central Enterprise',
        loginWelcomeSubtitle: 'Unified Multi-Branch Retail ERP',
        defaultDashboardPreset: 'this_month',
      },
    });
    assert.equal(globalPatch.status, 200, globalPatch.text);
    assert.equal(globalPatch.json.platformSettings.appName, 'VelaCore Central Enterprise');
    assert.equal(
      globalPatch.json.platformSettings.loginWelcomeSubtitle,
      'Unified Multi-Branch Retail ERP'
    );

    const secPatch = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: {
        category: 'security',
        sessionTimeoutMinutes: 480,
        maxLoginAttempts: 7,
      },
    });
    assert.equal(secPatch.status, 200, secPatch.text);

    const backupPolicyPatch = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 'all',
      body: {
        category: 'backup',
        autoBackupEnabled: true,
        autoBackupFrequency: 'weekly',
        backupRetentionDays: 45,
      },
    });
    assert.equal(backupPolicyPatch.status, 200, backupPolicyPatch.text);

    await runWithTursoExecution({ client, db }, async () => {
      const [s1Row] = await db.select().from(shopSettings).where(eq(shopSettings.shopId, 1)).limit(1);
      const [s2Row] = await db.select().from(shopSettings).where(eq(shopSettings.shopId, shop2Id)).limit(1);
      const [pRow] = await db.select().from(platformSettings).limit(1);

      assert.equal(s1Row.invoiceFooter, 'Hyderabad Branch Exclusive Footer');
      assert.equal(s2Row.invoiceFooter, beforeShop2Footer);
      assert.equal(s2Row.shopName, beforeShop2Name);
      // Shop rows must NOT be silently overwritten with global values during branch or global updates
      assert.notEqual(s1Row.sessionTimeoutMinutes, 480);
      assert.notEqual(s2Row.sessionTimeoutMinutes, 480);
      assert.equal(pRow.appName, 'VelaCore Central Enterprise');
      assert.equal(pRow.sessionTimeoutMinutes, 480);
      assert.equal(pRow.maxLoginAttempts, 7);
      assert.equal(pRow.backupRetentionDays, 45);
    });

    // 2. Reject mixed global + branch fields in either direction (400 MIXED_SETTINGS_SCOPE)
    const mixedGlobalCat = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 1,
      body: {
        category: 'general',
        appName: 'Valid Global',
        shopName: 'Sneaky Branch Change',
      },
    });
    assert.equal(mixedGlobalCat.status, 400, mixedGlobalCat.text);
    assert.equal(mixedGlobalCat.json.error.code, 'MIXED_SETTINGS_SCOPE');

    const mixedBranchCat = await ownerClient.request('PATCH', '/api/owner/settings', {
      shopScope: 1,
      body: {
        category: 'shop_info',
        shopName: 'Hyderabad Flagship',
        loginWelcomeSubtitle: 'Should Not Be In Shop Info',
      },
    });
    assert.equal(mixedBranchCat.status, 400, mixedBranchCat.text);
    assert.equal(mixedBranchCat.json.error.code, 'MIXED_SETTINGS_SCOPE');

    const mixedLegacyRoute = await ownerClient.request('PATCH', '/api/settings', {
      shopScope: 1,
      body: {
        shopName: 'Hyderabad Flagship',
        sessionTimeoutMinutes: 30,
      },
    });
    assert.equal(mixedLegacyRoute.status, 400, mixedLegacyRoute.text);

    // 3. Shopkeeper CANNOT update global settings, branch settings, or notification settings (403)
    const skGlobal = await sk1Client.request('PATCH', '/api/owner/settings', {
      body: { category: 'security', sessionTimeoutMinutes: 1440 },
    });
    assert.equal(skGlobal.status, 403, skGlobal.text);

    const skLegacy = await sk1Client.request('PATCH', '/api/settings', {
      body: { shopName: 'Hacked Branch' },
    });
    assert.equal(skLegacy.status, 403, skLegacy.text);

    const skNotif = await sk1Client.request('PATCH', '/api/owner/notification-settings', {
      body: { retentionDays: 10 },
    });
    assert.equal(skNotif.status, 403, skNotif.text);
  });

  it('RISK-07: eliminates ambiguous shop_settings.limit(1) reads across auth, sessions, security, system health, and combined PDF exports', async () => {
    // Deliberately plant conflicting stale values into ALL shop_settings rows
    await runWithTursoExecution({ client, db }, async () => {
      await db
        .update(shopSettings)
        .set({
          appName: 'STALE_SHOP_APP_NAME',
          loginWelcomeSubtitle: 'STALE_SHOP_SUBTITLE',
          sessionTimeoutMinutes: 30,
          maxLoginAttempts: 3,
          autoBackupEnabled: false,
          autoBackupFrequency: 'daily',
          backupRetentionDays: 365,
        });
    });

    // 1. /api/owner/security must read 480 & 7 from platform_settings, NOT 30 & 3 from shop_settings
    const secRes = await ownerClient.request('GET', '/api/owner/security');
    assert.equal(secRes.status, 200, secRes.text);
    assert.equal(secRes.json.policy.sessionTimeoutMinutes, 480);
    assert.equal(secRes.json.policy.maxLoginAttempts, 7);

    // 2. /api/owner/system-health must read platform_settings cleanly
    const healthRes = await ownerClient.request('GET', '/api/owner/system-health');
    assert.equal(healthRes.status, 200, healthRes.text);
    assert.equal(healthRes.json.application.name, 'VelaCore Central Enterprise');
    assert.equal(healthRes.json.security.sessionTimeoutMinutes, 480);
    assert.equal(healthRes.json.security.maxLoginAttempts, 7);
    assert.equal(healthRes.json.backups.backupRetentionDays, 45);
    assert.equal(healthRes.json.backups.autoBackupFrequency, 'weekly');

    // 3. auth.service.ts getBootstrapStatus & loginWithPassword must follow platform_settings
    await runWithTursoExecution({ client, db }, async () => {
      const boot = await getBootstrapStatus();
      assert.equal(boot.appName, 'VelaCore Central Enterprise');
      assert.equal(boot.loginWelcomeSubtitle, 'Unified Multi-Branch Retail ERP');

      const loginRes = await loginWithPassword('ownerp2', ownerPassword, {
        ipAddress: '127.0.0.1',
        userAgent: 'Phase2Test',
      });
      assert.equal(loginRes.ok, true);
      if (loginRes.ok) {
        const ttlMinutes = Math.round((loginRes.expiresAt.getTime() - Date.now()) / 60_000);
        // Should be ~480 min from platform_settings, NOT ~30 min from shop_settings
        assert.ok(ttlMinutes >= 470 && ttlMinutes <= 485, `Expected ~480m TTL, got ${ttlMinutes}m`);
      }

      // All-Shops Combined PDF export resolves deterministic non-archived primary shop
      const pdfExport = await generateReportExport({
        reportType: 'sales',
        format: 'pdf',
        filters: reportFilterSchema.parse({ preset: 'this_month' }),
        actor: { id: ownerUserId, role: 'owner', fullName: 'Owner Phase Two' },
        shopId: null,
        shopIds: [1, shop2Id],
      });
      assert.equal(pdfExport.ok, true);
      if (pdfExport.ok) {
        assert.equal(pdfExport.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
      }
    });
  });

  it('RISK-04: exports complete multi-shop & configuration tables via GET /api/backup/export while strictly excluding auth credentials and ephemeral tables', async () => {
    // Non-owner blocked (403)
    const sellerExport = await sk1Client.request('GET', '/api/backup/export');
    assert.equal(sellerExport.status, 403, sellerExport.text);

    // Owner export succeeds with full multi-shop & config coverage
    const ownerExport = await ownerClient.request('GET', '/api/backup/export');
    assert.equal(ownerExport.status, 200, ownerExport.text);
    assert.ok(ownerExport.headers.get('x-backup-sha256'));

    const payload = ownerExport.json;
    assert.equal(payload.metadata.formatVersion, 2);
    assert.equal(payload.metadata.schemaVersion, EXPECTED_SCHEMA_VERSION);
    assert.equal(payload.metadata.schemaVersionKey, EXPECTED_SCHEMA_VERSION_KEY);

    const expectedKeys = [
      'sequenceCounters',
      'shops',
      'platformSettings',
      'users',
      'categories',
      'suppliers',
      'customers',
      'chartOfAccounts',
      'shopSettings',
      'uploadedAssets',
      'products',
      'supplierNotes',
      'expenseCategories',
      'auditLogs',
      'notifications',
      'shopNotificationSettings',
      'userNotificationPreferences',
      'scheduledJobRuns',
      'databaseBackups',
      'customerNotes',
      'inventoryBalances',
      'productPriceHistory',
      'productAlertStates',
      'notificationDeliveryLogs',
      'databaseRestoreLogs',
      'stockPurchases',
      'stockPurchaseItems',
      'purchasePayments',
      'inventoryBatches',
      'stockPurchaseBatchAllocations',
      'inventoryMovements',
      'stockCounts',
      'stockCountItems',
      'orders',
      'orderItems',
      'saleBatchAllocations',
      'returns',
      'returnItems',
      'returnBatchAllocations',
      'refunds',
      'payments',
      'invoices',
      'paymentReceipts',
      'expenses',
      'expensePayments',
      'journalEntries',
      'journalEntryLines',
      'cashAccountMovements',
    ];

    for (const k of expectedKeys) {
      assert.ok(Array.isArray(payload.data[k]), `Missing data.${k} array in export`);
      assert.equal(
        payload.metadata.counts[k],
        payload.data[k].length,
        `Count mismatch for ${k} in metadata.counts`
      );
    }

    // Verify multi-shop rows preserved cleanly
    assert.equal(payload.data.shops.length, 2);
    assert.equal(payload.data.shopSettings.length, 2);
    assert.equal(payload.data.shopNotificationSettings.length, 2);
    assert.ok(payload.data.userNotificationPreferences.length >= 2);
    assert.ok(payload.data.sequenceCounters.length >= 1);
    assert.ok(payload.data.uploadedAssets.length >= 1);
    assert.ok(payload.data.users.length >= 2);

    // Verify excluded security / ephemeral tables NEVER appear
    for (const forbiddenKey of [
      'sessions',
      'ownerActionConfirmations',
      'authRateLimits',
      'distributedLockLeases',
      'migrationMetadata',
      'maintenanceJobRuns',
      'databaseBackupBlobs',
    ]) {
      assert.equal(forbiddenKey in payload.data, false, `Forbidden table ${forbiddenKey} leaked!`);
      assert.equal(forbiddenKey in payload.metadata.counts, false);
    }

    // Verify sensitive columns NEVER appear in exported JSON
    for (const u of payload.data.users) {
      assert.equal('passwordHash' in u, false, 'passwordHash leaked in exported users!');
    }
    for (const asset of payload.data.uploadedAssets) {
      assert.equal('dataBase64' in asset, false, 'dataBase64 leaked in uploadedAssets!');
    }
    assert.equal(ownerExport.text.includes('tokenHash'), false, 'tokenHash appeared in export');
    assert.equal(
      ownerExport.text.includes(process.env.BACKUP_ENCRYPTION_KEY!),
      false,
      'Encryption key leaked in export'
    );
  });

  it('Backup & Restore Integrity: verifies encrypted R2 backup, rejects tampered/incompatible backups, performs real FK-enforced isolated restore verification, and isolates live DB on failure', async () => {
    await runWithTursoExecution({ client, db }, async () => {
      // 1. Create encrypted R2 backup
      const created = await createPersistentBackup({
        actorId: ownerUserId,
        actorRole: 'owner',
        actorUsername: 'ownerp2',
        backupType: 'manual',
        ipAddress: '127.0.0.1',
      });
      assert.equal(created.ok, true);
      if (!created.ok) return;

      assert.equal(created.backup.isEncrypted, true);
      assert.equal(created.backup.storageLocation, 'r2');

      const verified = await verifyBackupById({
        backupId: created.backup.id,
        actor: { id: ownerUserId, role: 'owner' },
      });
      assert.equal(verified.ok, true);

      // 2. Verify snapshot never contains ownerActionConfirmations or passwordHash
      const dl = await ownerClient.request('GET', `/api/owner/backups/${created.backup.id}/download`);
      assert.equal(dl.status, 200, dl.text);
      assert.equal('ownerActionConfirmations' in dl.json.data, false);
      assert.equal(dl.json.metadata.schemaVersion, EXPECTED_SCHEMA_VERSION);
      assert.equal(dl.json.metadata.schemaVersionKey, EXPECTED_SCHEMA_VERSION_KEY);
      for (const u of dl.json.data.users) {
        assert.equal('passwordHash' in u, false);
      }

      // 3. Reject corrupted / wrong-key / tampered / incompatible-schemaVersion payloads cleanly
      const rawR2Obj = mockR2.objects.get(created.backup.objectKey!);
      assert.ok(rawR2Obj);
      const envelope = JSON.parse(rawR2Obj.body.toString('utf8')) as {
        ivHex: string;
        authTagHex: string;
        dataBase64: string;
      };
      const encBuf = Buffer.from(envelope.dataBase64, 'base64');

      // Flip 1 byte in authTag -> checksum mismatch first, and if expected checksum skipped, decryption fails
      const tamperedTag = Buffer.from(envelope.authTagHex, 'hex');
      tamperedTag[0] ^= 0xff;
      const badDec = decodeAndVerifyBackupBuffer({
        storedBuffer: encBuf,
        expectedChecksumSha256: created.backup.checksumSha256,
        expectedPayloadChecksumSha256: created.backup.payloadChecksumSha256,
        expectedFileSizeBytes: encBuf.length,
        isEncrypted: true,
        ivHex: envelope.ivHex,
        authTagHex: tamperedTag.toString('hex'),
      });
      assert.equal(badDec.ok, false);
      if (!badDec.ok) assert.equal(badDec.code, 'DECRYPTION_FAILED');

      // Incompatible schemaVersion rejected cleanly
      const futureSnap = JSON.parse(dl.text);
      futureSnap.metadata.schemaVersion = EXPECTED_SCHEMA_VERSION + 99;
      const futureGz = zlib.gzipSync(Buffer.from(JSON.stringify(futureSnap), 'utf8'));
      const futureCheck = decodeAndVerifyBackupBuffer({
        storedBuffer: futureGz,
        expectedChecksumSha256: crypto.createHash('sha256').update(futureGz).digest('hex'),
        expectedPayloadChecksumSha256: crypto
          .createHash('sha256')
          .update(JSON.stringify(futureSnap))
          .digest('hex'),
        expectedFileSizeBytes: futureGz.length,
        isEncrypted: false,
        ivHex: null,
        authTagHex: null,
      });
      assert.equal(futureCheck.ok, false);
      if (!futureCheck.ok) assert.equal(futureCheck.code, 'INCOMPATIBLE_SCHEMA_VERSION');

      // 4. Real topological FK-enforced isolated_schema_verify succeeds with zero live DB mutation
      const beforeLiveOrders = (await db.select().from(orders)).length;
      const beforeLiveShops = (await db.select().from(shops)).length;

      const isoRes = await executeBackupRestoreWorkflow({
        backupId: created.backup.id,
        mode: 'isolated_schema_verify',
        confirmationPhrase: `VERIFY RESTORE ${created.backup.backupNumber}`,
        actor: { id: ownerUserId, role: 'owner' },
        ipAddress: '127.0.0.1',
      });
      assert.equal(isoRes.ok, true);
      if (isoRes.ok) {
        assert.ok('isolationMethod' in isoRes.summary);
        if ('isolationMethod' in isoRes.summary) {
          assert.equal(isoRes.summary.isolationMethod, 'sqlite_in_memory_relational_fk');
          assert.equal(isoRes.summary.foreignKeysEnforced, true);
          assert.equal(isoRes.summary.foreignKeyViolations, 0);
          assert.equal(isoRes.summary.accountingBalanced, true);
          assert.equal(isoRes.summary.productionOverwritten, false);
          assert.equal(isoRes.summary.counts.shops, 2);
          assert.equal(isoRes.summary.counts.orders, beforeLiveOrders);
        }
      }

      // Live DB counts completely untouched
      assert.equal((await db.select().from(orders)).length, beforeLiveOrders);
      assert.equal((await db.select().from(shops)).length, beforeLiveShops);

      // 5. Negative isolated restore: broken FK snapshot fails cleanly without mutating live DB
      const brokenSnap = JSON.parse(dl.text);
      brokenSnap.data.orders.push({
        ...brokenSnap.data.orders[0],
        id: 99999,
        shopId: 99999, // non-existent shop FK!
        orderNumber: 'ORD-BROKEN-FK-99999',
      });
      brokenSnap.metadata.counts.orders = brokenSnap.data.orders.length;
      const brokenJson = JSON.stringify(brokenSnap);
      const brokenGz = zlib.gzipSync(Buffer.from(brokenJson, 'utf8'));
      const brokenKey = 'vc_bkp_broken_fk_test.gz';
      mockR2.objects.set(brokenKey, {
        key: brokenKey,
        body: brokenGz,
        contentType: 'application/octet-stream',
        etag: 'broken-fk-etag',
      });

      const { databaseBackups } = await import('../src/db/sqlite-schema.ts');
      const [brokenRec] = await db
        .insert(databaseBackups)
        .values({
          backupNumber: 'BKP-BROKEN-FK-01',
          backupType: 'manual',
          backupStatus: 'completed',
          storageLocation: 'r2',
          objectKey: brokenKey,
          fileSizeBytes: brokenGz.length,
          checksumSha256: crypto.createHash('sha256').update(brokenGz).digest('hex'),
          payloadChecksumSha256: crypto.createHash('sha256').update(brokenJson).digest('hex'),
          isEncrypted: false,
          tableCountsJson: brokenSnap.metadata.counts,
          createdBy: ownerUserId,
          completedAt: new Date(),
        })
        .returning();

      const brokenRestore = await executeBackupRestoreWorkflow({
        backupId: brokenRec.id,
        mode: 'isolated_schema_verify',
        confirmationPhrase: 'VERIFY RESTORE BKP-BROKEN-FK-01',
        actor: { id: ownerUserId, role: 'owner' },
      });
      assert.equal(brokenRestore.ok, false);
      if (!brokenRestore.ok) {
        assert.equal(brokenRestore.code, 'ISOLATED_VERIFY_FAILED');
      }
      // Production DB remains completely unaffected
      assert.equal((await db.select().from(orders)).length, beforeLiveOrders);
    });
  });
});
