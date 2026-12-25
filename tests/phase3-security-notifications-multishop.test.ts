import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { and, eq } from 'drizzle-orm';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import {
  invoices,
  notifications,
  payments,
  returns,
  shopNotificationSettings,
  shops,
  users,
} from '../src/db/sqlite-schema.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import { startMockR2Server, type MockR2ServerController } from './helpers/r2-mock-server.ts';
import { pkrToPaisa } from '../src/server/format.ts';
import {
  cleanupNotifications,
  createNotification,
} from '../src/server/services/notification.service.ts';
import {
  generateDailySummary,
  runPendingRefundsScan,
} from '../src/server/services/automation.service.ts';
import { updateInvoiceSettings } from '../src/server/services/invoice.service.ts';
import { createCategory } from '../src/server/services/category.service.ts';
import { createCustomerRecord } from '../src/server/services/customer.service.ts';
import { createExpense } from '../src/server/services/expense.service.ts';
import { createProduct } from '../src/server/services/product.service.ts';
import { createPurchase } from '../src/server/services/purchase.service.ts';
import { processCheckout } from '../src/server/services/sales.service.ts';
import { createReturn } from '../src/server/services/return.service.ts';
import { createSupplier } from '../src/server/services/supplier.service.ts';
import { listShops } from '../src/server/services/shop.service.ts';
import { resolveEffectiveShopScope } from '../src/server/services/shop-scope.service.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

class Phase3HttpClient {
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
      'X-Requested-With': 'VelaCorePhase3Test',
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

    return { status: res.status, headers: res.headers, text, json };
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

function collectObjectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (!value || typeof value !== 'object') return keys;
  if (Array.isArray(value)) {
    for (const item of value) collectObjectKeys(item, keys);
    return keys;
  }
  for (const [k, v] of Object.entries(value)) {
    keys.add(k);
    collectObjectKeys(v, keys);
  }
  return keys;
}

describe('Phase 3: Remaining Audit Findings, Shopkeeper Security & Multi-Shop Notifications', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let client: Client;
  let db: TursoCompleteDatabase;
  let baseUrl = '';
  let mockR2: MockR2ServerController;

  let ownerClient: Phase3HttpClient;
  let sk1Client: Phase3HttpClient;
  let sk2Client: Phase3HttpClient;

  let ownerUserId = 0;
  let sk1UserId = 0;
  let sk2UserId = 0;
  let shop2Id = 0;
  let shop3InactiveId = 0;

  let shop1OrderId = 0;
  let shop1InvoiceId = 0;
  let shop2OrderId = 0;
  let shop1LowStockProdId = 0;
  let shop1FlaggedReturnId = 0;
  let shop1PendingReturnId = 0;

  const ownerPassword = 'OwnerPhase3@Password!';
  const skPassword = 'SellerPhase3@Password!';

  before(async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase3-'));
    const dbFile = path.join(tmpDir, 'phase3.db');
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
    process.env.OWNER_BOOTSTRAP_SECRET = 'phase3-bootstrap-secret-2026';
    cleanups.push(() => {
      if (prevBootSecret === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
      else process.env.OWNER_BOOTSTRAP_SECRET = prevBootSecret;
    });

    const prevEncKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY = 'velacore-phase3-backup-key-secret-2026!';
    cleanups.push(() => {
      if (prevEncKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
      else process.env.BACKUP_ENCRYPTION_KEY = prevEncKey;
    });

    const prevCronSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 'phase3-cron-secret-2026';
    cleanups.push(() => {
      if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCronSecret;
    });

    const server = await createNextApiHttpServer({ resolveTarget: () => ({ client, db }) });
    baseUrl = server.baseUrl;
    cleanups.push(() => server.close());

    ownerClient = new Phase3HttpClient(baseUrl);
    sk1Client = new Phase3HttpClient(baseUrl);
    sk2Client = new Phase3HttpClient(baseUrl);

    // 1. Bootstrap Owner & Shop #1
    const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Owner Phase Three',
        username: 'ownerp3',
        email: 'ownerp3@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'phase3-bootstrap-secret-2026',
        shopName: 'Hyderabad Flagship',
        contactNumber: '+92 300 1000001',
        shopAddress: 'Auto Bhan Road, Hyderabad',
      },
    });
    assert.equal(bootRes.status, 201, bootRes.text);
    ownerUserId = bootRes.json.user.id;

    // 2. Create Shop #2 & Shop #3 (later archived/inactive)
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
        address: 'Clifton Block 5, Karachi',
        phone: '+92 300 2000002',
      },
    });
    assert.equal(shop2Res.status, 201, shop2Res.text);
    shop2Id = shop2Res.json.shop.id;

    const tokShop3 = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
    });
    const shop3Res = await ownerClient.request('POST', '/api/owner/shops', {
      headers: { 'X-Owner-Action-Token': tokShop3 },
      body: {
        name: 'Sukkur Dormant Branch',
        city: 'Sukkur',
        area: 'Barrage Road',
        address: 'Barrage Road, Sukkur',
        phone: '+92 300 3000003',
      },
    });
    assert.equal(shop3Res.status, 201, shop3Res.text);
    shop3InactiveId = shop3Res.json.shop.id;

    // Deactivate Shop #3
    const tokDeact = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
      entityId: shop3InactiveId,
    });
    const deactRes = await ownerClient.request('PATCH', `/api/owner/shops/${shop3InactiveId}`, {
      headers: { 'X-Owner-Action-Token': tokDeact },
      body: { status: 'inactive' },
    });
    assert.equal(deactRes.status, 200, deactRes.text);

    // 3. Create Shopkeepers 1 & 2 and sign them in
    const tempPw = 'SellerTempP3@2026!';
    const sk1Create = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper One',
        username: 'skp3one',
        email: 'skp3one@velacore.pk',
        password: tempPw,
        assignedShopId: 1,
      },
    });
    assert.equal(sk1Create.status, 201, sk1Create.text);
    sk1UserId = sk1Create.json.seller.id;

    const sk2Create = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper Two',
        username: 'skp3two',
        email: 'skp3two@velacore.pk',
        password: tempPw,
        assignedShopId: shop2Id,
      },
    });
    assert.equal(sk2Create.status, 201, sk2Create.text);
    sk2UserId = sk2Create.json.seller.id;

    for (const [cli, ident] of [
      [sk1Client, 'skp3one'],
      [sk2Client, 'skp3two'],
    ] as const) {
      const loginRes = await cli.request('POST', '/api/auth/login', {
        body: { identifier: ident, password: tempPw },
      });
      assert.equal(loginRes.status, 200, loginRes.text);
      const cpRes = await cli.request('POST', '/api/auth/change-password', {
        body: { currentPassword: tempPw, newPassword: skPassword },
      });
      assert.equal(cpRes.status, 200, cpRes.text);
    }

    // 4. Seed operational data across Shop 1 and Shop 2
    await runWithTursoExecution({ client, db }, async () => {
      const actorOwner1 = { id: ownerUserId, role: 'owner' as const, shopId: 1 };
      const actorOwner2 = { id: ownerUserId, role: 'owner' as const, shopId: shop2Id };
      const actorSk1 = { id: sk1UserId, role: 'seller' as const, shopId: 1 };
      const actorSk2 = { id: sk2UserId, role: 'seller' as const, shopId: shop2Id };

      const cat1 = await createCategory(actorOwner1, { shopId: 1, name: 'Hyd Cosmetics' });
      assert.equal(cat1.ok, true);
      const cat2 = await createCategory(actorOwner2, { shopId: shop2Id, name: 'Khi Fragrances' });
      assert.equal(cat2.ok, true);

      const sup1 = await createSupplier(actorOwner1, {
        shopId: 1,
        name: 'Latifabad Wholesale Supply',
        phone: '+92 311 1111111',
      });
      assert.equal(sup1.ok, true);
      const sup2 = await createSupplier(actorOwner2, {
        shopId: shop2Id,
        name: 'Saddar Scent Traders',
        phone: '+92 311 2222222',
      });
      assert.equal(sup2.ok, true);

      const cust1 = await createCustomerRecord(actorOwner1, {
        shopId: 1,
        name: 'Amina Hyd',
        phone: '+92 321 1111111',
        cnic: '41304-1111111-1',
      });
      assert.equal(cust1.ok, true);
      const cust2 = await createCustomerRecord(actorOwner2, {
        shopId: shop2Id,
        name: 'Bilal Khi',
        phone: '+92 321 2222222',
        cnic: '42101-2222222-2',
      });
      assert.equal(cust2.ok, true);

      // Low-stock product in Shop 1 (min 10, target 25, will have 3 units remaining -> triggers reorder suggestion with purchase ref!)
      const p1 = await createProduct(actorOwner1, {
        shopId: 1,
        sku: 'HYD-SERUM-01',
        name: 'Vitamin C Brightening Serum',
        categoryId: cat1.category.id,
        preferredSupplierId: sup1.supplier.id,
        unit: 'Bottle',
        purchasePricePkr: pkrToPaisa(950),
        sellingPricePkr: pkrToPaisa(1850),
        openingQty: 0,
        minStockLevel: 10,
        targetStockLevel: 25,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: true,
      });
      assert.equal(p1.ok, true);
      shop1LowStockProdId = p1.product.id;

      const p1Regular = await createProduct(actorOwner1, {
        shopId: 1,
        sku: 'HYD-CREAM-02',
        name: 'Moisturizing Barrier Cream',
        categoryId: cat1.category.id,
        unit: 'Jar',
        purchasePricePkr: pkrToPaisa(600),
        sellingPricePkr: pkrToPaisa(3000),
        openingQty: 0,
        minStockLevel: 3,
        targetStockLevel: 20,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: false,
      });
      assert.equal(p1Regular.ok, true);

      const p2 = await createProduct(actorOwner2, {
        shopId: shop2Id,
        sku: 'KHI-OUD-01',
        name: 'Royal Amber Mist',
        categoryId: cat2.category.id,
        preferredSupplierId: sup2.supplier.id,
        unit: 'Bottle',
        purchasePricePkr: pkrToPaisa(1200),
        sellingPricePkr: pkrToPaisa(2600),
        openingQty: 0,
        minStockLevel: 5,
        targetStockLevel: 15,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: false,
      });
      assert.equal(p2.ok, true);

      const pur1 = await createPurchase(actorOwner1, {
        shopId: 1,
        supplierId: sup1.supplier.id,
        discountAmountPkr: 0,
        additionalExpensesPkr: 0,
        receiveImmediately: true,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(6000),
        items: [
          {
            productId: shop1LowStockProdId,
            quantity: 5,
            purchasePricePkr: pkrToPaisa(950),
            discountAmountPkr: 0,
            batches: [{ batchNumber: 'B-HYD-01', quantity: 5, expiryDate: '2028-12-31' }],
          },
          {
            productId: p1Regular.product.id,
            quantity: 12,
            purchasePricePkr: pkrToPaisa(600),
            discountAmountPkr: 0,
            batches: [{ batchNumber: 'B-HYD-02', quantity: 12 }],
          },
        ],
      });
      assert.equal(pur1.ok, true);

      const pur2 = await createPurchase(actorOwner2, {
        shopId: shop2Id,
        supplierId: sup2.supplier.id,
        discountAmountPkr: 0,
        additionalExpensesPkr: 0,
        receiveImmediately: true,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(12000),
        items: [
          {
            productId: p2.product.id,
            quantity: 10,
            purchasePricePkr: pkrToPaisa(1200),
            discountAmountPkr: 0,
            batches: [{ batchNumber: 'B-KHI-01', quantity: 10 }],
          },
        ],
      });
      assert.equal(pur2.ok, true);

      // Expense in Shop 1 (restricted from Shopkeeper audit logs)
      const exp1 = await createExpense(actorOwner1, {
        shopId: 1,
        category: 'Electricity',
        description: 'Monthly Electricity Bill',
        amountPkr: pkrToPaisa(18000),
        paidAmountPkr: pkrToPaisa(18000),
        paymentMethod: 'Cash',
        status: 'posted',
      });
      assert.equal(exp1.ok, true);

      // POS checkout by Owner in Shop 1 (for Owner attribution in Shop 1)
      const ownerCheckout = await processCheckout(actorOwner1, {
        shopId: 1,
        customerId: cust1.customer.id,
        items: [{ productId: p1Regular.product.id, quantity: 2, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(3000),
        idempotencyKey: 'p3-owner-sale-1',
      });
      assert.equal(ownerCheckout.ok, true);
      shop1OrderId = ownerCheckout.order.id;
      const [inv1] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.orderId, shop1OrderId))
        .limit(1);
      assert.ok(inv1);
      shop1InvoiceId = inv1.id;

      // POS checkout by Shopkeeper 1 in Shop 1 (reduces Vitamin C Serum from 5 -> 3 -> below min 10)
      const sk1Checkout = await processCheckout(actorSk1, {
        shopId: 1,
        customerId: cust1.customer.id,
        items: [
          { productId: shop1LowStockProdId, quantity: 2, lineDiscountPkr: 0 },
          { productId: p1Regular.product.id, quantity: 4, lineDiscountPkr: 0 },
        ],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(15700),
        idempotencyKey: 'p3-sk1-sale-1',
      });
      assert.equal(sk1Checkout.ok, true);

      // POS checkout by Shopkeeper 2 in Shop 2 (Owner has ZERO activity in Shop 2!)
      const sk2Checkout = await processCheckout(actorSk2, {
        shopId: shop2Id,
        customerId: cust2.customer.id,
        items: [{ productId: p2.product.id, quantity: 3, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(7800),
        idempotencyKey: 'p3-sk2-sale-1',
      });
      assert.equal(sk2Checkout.ok, true);
      shop2OrderId = sk2Checkout.order.id;

      // High-value return in Shop 1 (>= Rs. 5,000 -> flaggedForReview) with pending refund for overdue scan
      const orderItemsRes = await db.query.orderItems.findMany({
        where: (oi, { eq: eqFn }) => eqFn(oi.orderId, sk1Checkout.order.id),
      });
      const creamOrderItem = orderItemsRes.find((oi) => oi.productId === p1Regular.product.id)!;
      assert.ok(creamOrderItem);

      const retFlagged = await createReturn(actorSk1, {
        shopId: 1,
        orderId: sk1Checkout.order.id,
        reason: 'Damaged product',
        items: [
          {
            orderItemId: creamOrderItem.id,
            quantity: 4, // 4 * 3000 = Rs. 12,000 >= Rs. 10,000 threshold -> flaggedForReview = true, initialRefund omitted -> pending Rs. 12,000
            disposition: 'damaged',
          },
        ],
      });
      assert.equal(retFlagged.ok, true);
      shop1FlaggedReturnId = retFlagged.returnRecord.id;
      shop1PendingReturnId = retFlagged.returnRecord.id;
    });
  });

  after(async () => {
    for (const fn of [...cleanups].reverse()) {
      await fn();
    }
  });

  describe('RISK-06: Shopkeeper Audit Log & Reorder Cost/Provenance Redaction', () => {
    it('restricts GET /api/audit-logs to operational entities for Shopkeeper and deep-strips cost/IP/security fields', async () => {
      const skLogsRes = await sk1Client.request('GET', '/api/audit-logs?entityType=all');
      assert.equal(skLogsRes.status, 200, skLogsRes.text);
      const logs: any[] = skLogsRes.json.logs;
      assert.ok(logs.length > 0, 'Expected at least some operational logs in Shop 1');

      const allowedEntities = new Set([
        'order',
        'return',
        'refund',
        'invoice',
        'payment',
        'payment_receipt',
        'customer',
        'product',
        'category',
        'stock_count',
        'inventory_movement',
      ]);
      const forbiddenKeys = [
        'unitCostPaisa',
        'unitCostSnapshotPaisa',
        'totalCostPaisa',
        'purchasePricePaisa',
        'costPricePaisa',
        'weightedAverageCostPaisa',
        'supplierId',
        'supplierName',
        'purchaseId',
        'purchaseNumber',
        'passwordHash',
        'sessionTokenHash',
      ];

      for (const row of logs) {
        assert.equal(
          allowedEntities.has(row.entityType),
          true,
          `Shopkeeper leaked forbidden audit entityType: ${row.entityType} (${row.action})`
        );
        assert.equal(row.ipAddress, null, 'Shopkeeper must not receive audit ipAddress');
        const payloadKeys = collectObjectKeys([row.previousValues, row.newValues]);
        for (const fk of forbiddenKeys) {
          assert.equal(payloadKeys.has(fk), false, `Audit log leaked forbidden key "${fk}" in ${row.action}`);
        }
        assert.notEqual(row.shopId, shop2Id, 'Shopkeeper 1 must not see Shop 2 audit logs');
      }

      // Explicitly requesting restricted entityTypes returns 403 FORBIDDEN for Shopkeepers
      for (const restricted of ['stock_purchase', 'expense', 'user', 'session', 'shop_settings', 'backup']) {
        const denyRes = await sk1Client.request('GET', `/api/audit-logs?entityType=${restricted}`);
        assert.equal(
          denyRes.status,
          403,
          `Expected 403 for Shopkeeper audit entityType=${restricted}, got ${denyRes.status}`
        );
      }

      // Owner still sees restricted entities & IP addresses
      const ownerExpenseLogs = await ownerClient.request('GET', '/api/audit-logs?entityType=expense', {
        shopScope: 1,
      });
      assert.equal(ownerExpenseLogs.status, 200);
      assert.ok(ownerExpenseLogs.json.logs.some((r: any) => r.entityType === 'expense'));
    });

    it('redacts cost and purchase provenance fields on GET /api/inventory/reorder-suggestions for Shopkeepers while keeping Owner access', async () => {
      const skRes = await sk1Client.request('GET', '/api/inventory/reorder-suggestions?urgency=all');
      assert.equal(skRes.status, 200, skRes.text);
      assert.equal('estimatedOrderCostPaisa' in skRes.json.summary, false, 'Shopkeeper summary leaked estimatedOrderCostPaisa');
      const skRow = skRes.json.suggestions.find((s: any) => s.productId === shop1LowStockProdId);
      assert.ok(skRow, 'Expected low-stock product in Shopkeeper reorder suggestions');
      assert.equal('lastPurchasePricePaisa' in skRow, false);
      assert.equal('lastPurchaseNumber' in skRow, false);
      assert.equal('referenceUnitCostPaisa' in skRow, false);
      assert.equal('estimatedLineCostPaisa' in skRow, false);
      assert.ok(skRow.suggestedOrderQty > 0);
      assert.equal(skRow.preferredSupplierName, 'Latifabad Wholesale Supply');

      const ownerRes = await ownerClient.request('GET', '/api/inventory/reorder-suggestions?urgency=all', {
        shopScope: 1,
      });
      assert.equal(ownerRes.status, 200, ownerRes.text);
      assert.ok(ownerRes.json.summary.estimatedOrderCostPaisa > 0);
      const ownerRow = ownerRes.json.suggestions.find((s: any) => s.productId === shop1LowStockProdId);
      assert.ok(ownerRow);
      assert.ok(ownerRow.referenceUnitCostPaisa > 0);
      assert.ok(ownerRow.estimatedLineCostPaisa > 0);
      assert.ok(ownerRow.lastPurchaseNumber);

      // CSV export still works for Owner
      const csvRes = await ownerClient.request('GET', '/api/exports/reorder_suggestions', {
        shopScope: 1,
      });
      assert.equal(csvRes.status, 200);
      assert.match(csvRes.text, /Ref Unit Cost \(PKR\)/);
      assert.match(csvRes.text, /HYD-SERUM-01/);
    });
  });

  describe('RISK-08: Shop Name Normalized Uniqueness, Prefix Isolation & Invoice Immutability', () => {
    it('rejects whitespace/case-normalized duplicate shop names across create, rename, and settings routes', async () => {
      const tokCreate = await ownerClient.confirmAction({
        password: ownerPassword,
        actionType: 'shop_manage',
        entityType: 'shop',
      });
      const dupCreate = await ownerClient.request('POST', '/api/owner/shops', {
        headers: { 'X-Owner-Action-Token': tokCreate },
        body: {
          name: '  hyderabad   FLAGSHIP  ',
          city: 'Hyderabad',
          area: 'Qasimabad',
          address: 'Qasimabad Main Road',
          phone: '+92 300 9998887',
        },
      });
      assert.equal(dupCreate.status, 409, dupCreate.text);
      assert.equal(dupCreate.json?.error?.code ?? dupCreate.json?.code, 'DUPLICATE_SHOP_NAME');

      const tokRename = await ownerClient.confirmAction({
        password: ownerPassword,
        actionType: 'shop_manage',
        entityType: 'shop',
        entityId: shop2Id,
      });
      const dupRename = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
        headers: { 'X-Owner-Action-Token': tokRename },
        body: { name: ' HYDERABAD   flagship ' },
      });
      assert.equal(dupRename.status, 409, dupRename.text);
      assert.equal(dupRename.json?.error?.code ?? dupRename.json?.code, 'DUPLICATE_SHOP_NAME');

      const dupSettings = await ownerClient.request('PATCH', '/api/settings', {
        shopScope: shop2Id,
        body: { shopName: '  Hyderabad    Flagship ' },
      });
      assert.equal(dupSettings.status, 409, dupSettings.text);
      assert.match(String(dupSettings.json?.error || ''), /already exists/i);

      const dupOwnerHub = await ownerClient.request('PATCH', '/api/owner/settings', {
        shopScope: shop2Id,
        body: {
          category: 'shop_info',
          shopName: 'HYDERABAD    FLAGSHIP',
          contactNumber: '+92 300 2000002',
          shopAddress: 'Clifton Block 5, Karachi',
        },
      });
      assert.equal(dupOwnerHub.status, 409, dupOwnerHub.text);
      assert.equal(dupOwnerHub.json?.error?.code ?? dupOwnerHub.json?.code, 'DUPLICATE_SHOP_NAME');

      await runWithTursoExecution({ client, db }, async () => {
        const dupInvoiceSvc = await updateInvoiceSettings(
          { id: ownerUserId, role: 'owner', shopId: shop2Id },
          { shopId: shop2Id, shopName: '  hyderabad   flagship  ' }
        );
        assert.equal(dupInvoiceSvc.ok, false);
        if (!dupInvoiceSvc.ok) {
          assert.equal(dupInvoiceSvc.status, 409);
          assert.equal(dupInvoiceSvc.code, 'DUPLICATE_SHOP_NAME');
        }
      });
    });

    it('keeps per-shop invoice sequences isolated and preserves historical invoice snapshots when shop settings change', async () => {
      const [inv1BeforeRes, inv2Res] = await Promise.all([
        ownerClient.request('GET', `/api/invoices/${shop1InvoiceId}`, { shopScope: 1 }),
        ownerClient.request('GET', '/api/invoices?pageSize=20', { shopScope: shop2Id }),
      ]);
      assert.equal(inv1BeforeRes.status, 200, inv1BeforeRes.text);
      assert.equal(inv2Res.status, 200, inv2Res.text);

      const inv1Before = inv1BeforeRes.json.invoice;
      assert.equal(inv1Before.shopNameSnapshot, 'Hyderabad Flagship');
      assert.match(inv1Before.invoiceNumber, /^INV-SHP001-/);

      const inv2Row = inv2Res.json.invoices.find((r: any) => r.orderId === shop2OrderId);
      assert.ok(inv2Row, 'Expected Shop 2 invoice row');
      assert.match(inv2Row.invoiceNumber, /^INV-SHP002-/);

      // Update Shop 1 name, phone, and footer
      const updRes = await ownerClient.request('PATCH', '/api/owner/settings', {
        shopScope: 1,
        body: {
          category: 'shop_info',
          shopName: 'Hyderabad Flagship Renovated',
          contactNumber: '+92 311 7776665',
          shopAddress: 'New Latifabad Boulevard',
        },
      });
      assert.equal(updRes.status, 200, updRes.text);

      // Historical invoice snapshot must remain unchanged!
      const inv1AfterRes = await ownerClient.request('GET', `/api/invoices/${shop1InvoiceId}`, {
        shopScope: 1,
      });
      assert.equal(inv1AfterRes.status, 200);
      assert.equal(inv1AfterRes.json.invoice.shopNameSnapshot, 'Hyderabad Flagship');
      assert.equal(inv1AfterRes.json.invoice.shopPhoneSnapshot, '+92 300 1000001');
    });
  });

  describe('RISK-09: Deep-Link Return Notifications & Owner POS Attribution Consistency', () => {
    it('routes return notifications directly to /owner/returns/[id] and /seller/returns/[id]', async () => {
      // Flagged return created during before() should already have an owner notification pointing to /owner/returns/:id
      const ownerNotifRes = await ownerClient.request('GET', '/api/notifications?limit=50', {
        shopScope: 1,
      });
      assert.equal(ownerNotifRes.status, 200, ownerNotifRes.text);
      const flaggedNotif = ownerNotifRes.json.notifications.find(
        (n: any) =>
          n.relatedEntityType === 'return' &&
          Number(n.relatedEntityId) === shop1FlaggedReturnId &&
          String(n.title).includes('Flagged Return')
      );
      assert.ok(flaggedNotif, 'Expected flagged return notification for Owner');
      assert.equal(flaggedNotif.actionUrl, `/owner/returns/${shop1FlaggedReturnId}`);

      // Trigger pending refund scan with return backdated > 25 hours ago
      await runWithTursoExecution({ client, db }, async () => {
        const backdate = new Date(Date.now() - 26 * 3_600_000);
        await db
          .update(returns)
          .set({ createdAt: backdate })
          .where(eq(returns.id, shop1PendingReturnId));
        const scanRes = await runPendingRefundsScan();
        assert.ok((scanRes as any).overdueReturnsCount >= 1);

        const pendingAlerts = await db
          .select()
          .from(notifications)
          .where(
            and(
              eq(notifications.relatedEntityType, 'return'),
              eq(notifications.relatedEntityId, String(shop1PendingReturnId)),
              eq(notifications.notificationType, 'refunds')
            )
          );
        const ownerPendingAlert = pendingAlerts.find((n) => n.recipientUserId === ownerUserId);
        const sellerPendingAlert = pendingAlerts.find((n) => n.recipientUserId === sk1UserId);
        assert.ok(ownerPendingAlert, 'Expected Owner pending-refund notification');
        assert.ok(sellerPendingAlert, 'Expected Seller pending-refund notification');
        assert.equal(ownerPendingAlert.actionUrl, `/owner/returns/${shop1PendingReturnId}`);
        assert.equal(sellerPendingAlert.actionUrl, `/seller/returns/${shop1PendingReturnId}`);
      });
    });

    it('attributes Owner POS sales/collections consistently across dashboard, analytics, and reports, and omits zero-activity Owners per shop', async () => {
      // Shop 1 has Owner POS activity (Rs. 3,000 sale + cash collection) -> Owner MUST appear in all 3 endpoints
      const [dash1, perf1, rep1] = await Promise.all([
        ownerClient.request('GET', '/api/dashboard/owner?preset=today', { shopScope: 1 }),
        ownerClient.request('GET', '/api/dashboard/owner/seller-performance?preset=today', {
          shopScope: 1,
        }),
        ownerClient.request('GET', '/api/reports/sellers?preset=today', { shopScope: 1 }),
      ]);
      assert.equal(dash1.status, 200, dash1.text);
      assert.equal(perf1.status, 200, perf1.text);
      assert.equal(rep1.status, 200, rep1.text);

      const dashOwner1 = dash1.json.sellerPerformance.find((u: any) => u.sellerId === ownerUserId);
      const perfOwner1 = perf1.json.sellers.find((u: any) => u.sellerId === ownerUserId);
      const repOwner1 = rep1.json.sellers.find((u: any) => u.sellerId === ownerUserId);

      assert.ok(dashOwner1, 'Active POS Owner must appear in Owner Dashboard Shop 1');
      assert.ok(perfOwner1, 'Active POS Owner must appear in Seller Analytics Shop 1');
      assert.ok(repOwner1, 'Active POS Owner must appear in Seller Reports Shop 1');
      assert.equal(perfOwner1.paymentsCollectedPaisa, pkrToPaisa(3000));
      assert.equal(repOwner1.paymentReceiptsCollectedPaisa, pkrToPaisa(3000));

      // Shop 2 has ZERO Owner activity -> Owner MUST BE EXCLUDED across all 3 endpoints
      const [dash2, perf2, rep2] = await Promise.all([
        ownerClient.request('GET', '/api/dashboard/owner?preset=today', { shopScope: shop2Id }),
        ownerClient.request('GET', '/api/dashboard/owner/seller-performance?preset=today', {
          shopScope: shop2Id,
        }),
        ownerClient.request('GET', '/api/reports/sellers?preset=today', { shopScope: shop2Id }),
      ]);
      assert.equal(dash2.status, 200);
      assert.equal(perf2.status, 200);
      assert.equal(rep2.status, 200);

      assert.equal(
        dash2.json.sellerPerformance.some((u: any) => u.sellerId === ownerUserId),
        false,
        'Zero-activity Owner leaked into Shop 2 dashboard'
      );
      assert.equal(
        perf2.json.sellers.some((u: any) => u.sellerId === ownerUserId),
        false,
        'Zero-activity Owner leaked into Shop 2 seller analytics'
      );
      assert.equal(
        rep2.json.sellers.some((u: any) => u.sellerId === ownerUserId),
        false,
        'Zero-activity Owner leaked into Shop 2 seller report'
      );
    });
  });

  describe('RISK-10 & Notification/Cron Hardening', () => {
    it('does not leak Shop #1 data on All-Shops settings endpoints and never resurrects Shop #1 when all shops are inactive', async () => {
      const [sAll, invAll, hubAll] = await Promise.all([
        ownerClient.request('GET', '/api/settings', { shopScope: 'all' }),
        ownerClient.request('GET', '/api/settings/invoice', { shopScope: 'all' }),
        ownerClient.request('GET', '/api/owner/settings', { shopScope: 'all' }),
      ]);
      assert.equal(sAll.status, 200, sAll.text);
      assert.equal(invAll.status, 200, invAll.text);
      assert.equal(hubAll.status, 200, hubAll.text);

      assert.equal(sAll.json.scopeMode, 'all');
      assert.equal(sAll.json.shopId, null);
      assert.equal(sAll.json.settings?.shopId ?? null, null);
      assert.notEqual(sAll.json.settings?.shopName, 'Hyderabad Flagship Renovated');
      assert.notEqual(sAll.json.settings?.contactNumber, '+92 311 7776665');
      assert.equal(invAll.json.scopeMode, 'all');
      assert.equal(invAll.json.shopId, null);
      assert.equal(invAll.json.settings, null);
      assert.equal(hubAll.json.scopeMode, 'all');
      assert.equal(hubAll.json.shopId, null);
      assert.equal(hubAll.json.shopSettings, null);
      assert.notEqual(hubAll.json.settings.shopName, 'Hyderabad Flagship Renovated');
      assert.notEqual(hubAll.json.settings.contactNumber, '+92 311 7776665');

      // Temporarily mark Shop 1 and Shop 2 inactive -> verify Shop 1 is NOT auto-reactivated/recreated
      await runWithTursoExecution({ client, db }, async () => {
        await db.update(shops).set({ status: 'inactive' }).where(eq(shops.id, 1));
        await db.update(shops).set({ status: 'inactive' }).where(eq(shops.id, shop2Id));

        try {
          const allShopsList = await listShops({ includeArchived: true });
          assert.equal(allShopsList.filter((s) => s.status === 'active').length, 0);

          await assert.rejects(
            () =>
              resolveEffectiveShopScope(
                { id: ownerUserId, role: 'owner', assignedShopId: null },
                '1',
                { requireSingleShopForWrite: true, executor: db }
              ),
            /inactive|archived/i
          );

          const dailyNoActive = await generateDailySummary();
          assert.equal((dailyNoActive as any).shopsProcessed, 0);
        } finally {
          await db.update(shops).set({ status: 'active' }).where(eq(shops.id, 1));
          await db.update(shops).set({ status: 'active' }).where(eq(shops.id, shop2Id));
        }
      });
    });

    it('strictly isolates Shopkeeper notifications by shopId and userId, returns accurate mark-all-read counts, and applies per-shop retentionDays cleanup', async () => {
      let shop2NotifId = 0;
      let globalSystemNotifId = 0;
      let ownerShop1NotifId = 0;
      let sk1NotifA = 0;
      let sk1NotifB = 0;

      await runWithTursoExecution({ client, db }, async () => {
        // Seed cross-shop & global notifications
        const nSk1A = await createNotification({
          recipientUserId: sk1UserId,
          shopId: 1,
          title: 'SK1 Stock Alert',
          message: 'Shop 1 low stock reminder',
          notificationType: 'inventory',
          bypassUserPreference: true,
        });
        assert.ok(nSk1A.notification);
        sk1NotifA = nSk1A.notification.id;

        const nSk1B = await createNotification({
          recipientUserId: sk1UserId,
          shopId: 1,
          title: 'SK1 Refund Task',
          message: 'Shop 1 refund task',
          notificationType: 'refunds',
          bypassUserPreference: true,
        });
        assert.ok(nSk1B.notification);
        sk1NotifB = nSk1B.notification.id;

        const nOwnerShop1 = await createNotification({
          recipientUserId: ownerUserId,
          shopId: 1,
          title: 'Owner Shop 1 Summary',
          message: 'Owner-only branch report',
          notificationType: 'accounting',
          bypassUserPreference: true,
        });
        assert.ok(nOwnerShop1.notification);
        ownerShop1NotifId = nOwnerShop1.notification.id;

        const nShop2 = await createNotification({
          recipientUserId: sk2UserId,
          shopId: shop2Id,
          title: 'Shop 2 Secret Alert',
          message: 'Only Shop 2 may see this',
          notificationType: 'inventory',
          bypassUserPreference: true,
        });
        assert.ok(nShop2.notification);
        shop2NotifId = nShop2.notification.id;

        const nGlobal = await createNotification({
          recipientUserId: ownerUserId,
          shopId: null,
          title: 'Global Cron Failure',
          message: 'Platform-level system event',
          notificationType: 'system',
          bypassUserPreference: true,
        });
        assert.ok(nGlobal.notification);
        globalSystemNotifId = nGlobal.notification.id;
      });

      const listRes = await sk1Client.request('GET', '/api/notifications?limit=100');
      assert.equal(listRes.status, 200, listRes.text);
      const ids = new Set(listRes.json.notifications.map((n: any) => n.id));
      assert.equal(ids.has(sk1NotifA), true);
      assert.equal(ids.has(sk1NotifB), true);
      assert.equal(ids.has(shop2NotifId), false, 'Shopkeeper 1 leaked Shop 2 notification');
      assert.equal(ids.has(globalSystemNotifId), false, 'Shopkeeper 1 leaked global system notification');
      assert.equal(ids.has(ownerShop1NotifId), false, 'Shopkeeper 1 leaked Owner-addressed notification');
      for (const n of listRes.json.notifications) {
        assert.equal(n.shopId, 1);
      }

      // Cross-shop / Owner-notification mark-read must return 403 FORBIDDEN
      const denyCross = await sk1Client.request('PATCH', `/api/notifications/${shop2NotifId}/read`);
      assert.equal(denyCross.status, 403, denyCross.text);
      const denyOwner = await sk1Client.request('PATCH', `/api/notifications/${ownerShop1NotifId}/read`);
      assert.equal(denyOwner.status, 403, denyOwner.text);

      // Filtered mark-all-read for inventory only leaves 'refunds' unread -> returns real remaining count > 0
      const markInventoryOnly = await sk1Client.request('POST', '/api/notifications/mark-all-read', {
        body: { category: 'inventory' },
      });
      assert.equal(markInventoryOnly.status, 200, markInventoryOnly.text);
      assert.ok(markInventoryOnly.json.unreadCount >= 1, 'Expected real remaining unread count after category-filtered mark-all-read');

      // Per-shop retentionDays cleanup test: Shop 1 = 10 days, Shop 2 = 60 days; seed 30-day-old read alerts in both
      const ret1Set = await ownerClient.request('PATCH', '/api/owner/notification-settings', {
        shopScope: 1,
        body: { retentionDays: 10 },
      });
      assert.equal(ret1Set.status, 200, ret1Set.text);
      const ret2Set = await ownerClient.request('PATCH', '/api/owner/notification-settings', {
        shopScope: shop2Id,
        body: { retentionDays: 60 },
      });
      assert.equal(ret2Set.status, 200, ret2Set.text);

      await runWithTursoExecution({ client, db }, async () => {
        const age30Date = new Date(Date.now() - 30 * 86_400_000);
        const [oldS1] = await db
          .insert(notifications)
          .values({
            recipientUserId: ownerUserId,
            shopId: 1,
            title: 'Old Read Shop 1',
            message: '30 days old',
            notificationType: 'accounting',
            severity: 'info',
            isRead: true,
            readAt: age30Date,
            createdAt: age30Date,
          })
          .returning();
        const [oldS2] = await db
          .insert(notifications)
          .values({
            recipientUserId: ownerUserId,
            shopId: shop2Id,
            title: 'Old Read Shop 2',
            message: '30 days old',
            notificationType: 'accounting',
            severity: 'info',
            isRead: true,
            readAt: age30Date,
            createdAt: age30Date,
          })
          .returning();

        // Ensure createdAt uses exact 30-day-old epoch ms
        await db
          .update(notifications)
          .set({ createdAt: age30Date })
          .where(eq(notifications.id, oldS1.id));
        await db
          .update(notifications)
          .set({ createdAt: age30Date })
          .where(eq(notifications.id, oldS2.id));

        await cleanupNotifications({
          mode: 'read_older',
          scope: 'global',
          triggeredBy: 'cron',
        });

        const [remS1, remS2] = await Promise.all([
          db.select().from(notifications).where(eq(notifications.id, oldS1.id)),
          db.select().from(notifications).where(eq(notifications.id, oldS2.id)),
        ]);
        assert.equal(remS1.length, 0, 'Shop 1 (10d retention) 30-day-old read notification should be purged');
        assert.equal(remS2.length, 1, 'Shop 2 (60d retention) 30-day-old read notification must be preserved');

        // Verify cron daily-summary processes Shop 1 & Shop 2 and skips inactive Shop 3
        const summaryRes = await generateDailySummary();
        const processedShopIds = new Set(
          ((summaryRes as any).shops || []).map((s: any) => s.shopId)
        );
        assert.equal(processedShopIds.has(1), true);
        assert.equal(processedShopIds.has(shop2Id), true);
        assert.equal(processedShopIds.has(shop3InactiveId), false, 'Inactive Shop 3 must be excluded from automation');
      });
    });
  });
});
