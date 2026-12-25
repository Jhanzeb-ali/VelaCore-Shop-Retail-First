import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { eq, sql } from 'drizzle-orm';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import { journalEntries, journalEntryLines, products, users } from '../src/db/sqlite-schema.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import { startMockR2Server, type MockR2ServerController } from './helpers/r2-mock-server.ts';
import {
  createPersistentBackup,
  executeBackupRestoreWorkflow,
  verifyBackupById,
} from '../src/server/services/backup.service.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

class Phase4HttpClient {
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
      'X-Requested-With': 'VelaCorePhase4Test',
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

describe('Phase 4: Complete Local Multi-Shop Functionality & End-to-End Workflows', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let client: Client;
  let db: TursoCompleteDatabase;
  let baseUrl = '';
  let mockR2: MockR2ServerController;

  let ownerClient: Phase4HttpClient;
  let sk1Client: Phase4HttpClient;
  let sk2Client: Phase4HttpClient;

  const ownerPassword = 'OwnerPhase4@Password!';
  const skPassword = 'SellerPhase4@Password!';

  let shop1Id = 1;
  let shop2Id = 0;
  let shop3Id = 0;
  let ownerUserId = 0;
  let sk1UserId = 0;
  let sk2UserId = 0;

  let s1ProductId = 0;
  let s1ZeroStockProductId = 0;
  let s2ProductId = 0;
  let s2SupplierId = 0;
  let s2CustomerId = 0;
  let s2OrderId = 0;

  before(async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase4-'));
    const dbFile = path.join(tmpDir, 'phase4.db');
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
    process.env.OWNER_BOOTSTRAP_SECRET = 'phase4-bootstrap-secret-2026';
    cleanups.push(() => {
      if (prevBootSecret === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
      else process.env.OWNER_BOOTSTRAP_SECRET = prevBootSecret;
    });

    const prevEncKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY = 'velacore-phase4-backup-key-secret-2026!';
    cleanups.push(() => {
      if (prevEncKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
      else process.env.BACKUP_ENCRYPTION_KEY = prevEncKey;
    });

    const server = await createNextApiHttpServer({ resolveTarget: () => ({ client, db }) });
    baseUrl = server.baseUrl;
    cleanups.push(() => server.close());

    ownerClient = new Phase4HttpClient(baseUrl);
    sk1Client = new Phase4HttpClient(baseUrl);
    sk2Client = new Phase4HttpClient(baseUrl);

    // 1. Bootstrap Owner & Shop #1
    const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Ahsan Owner',
        username: 'ownerp4',
        email: 'ownerp4@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'phase4-bootstrap-secret-2026',
        shopName: 'Lahore Gulberg Flagship',
        contactNumber: '+92 300 4111111',
        shopAddress: 'MM Alam Road, Gulberg III, Lahore',
      },
    });
    assert.equal(bootRes.status, 201, bootRes.text);
    ownerUserId = bootRes.json.user.id;
    shop1Id = bootRes.json.shop?.id ?? 1;

    // 2. Create Shop #2 with initial shopkeeper + Shop #3
    const shop2Res = await ownerClient.request('POST', '/api/owner/shops', {
      body: {
        name: 'Karachi DHA Branch',
        city: 'Karachi',
        area: 'DHA Phase 6',
        address: 'Bukhari Commercial, DHA Phase 6, Karachi',
        phone: '+92 300 4222222',
        email: 'dha@velacore.pk',
        notes: 'Flagship South branch',
        initialShopkeeper: {
          fullName: 'Kamran DHA',
          username: 'kamran_dha',
          password: skPassword,
        },
      },
    });
    assert.equal(shop2Res.status, 201, shop2Res.text);
    shop2Id = shop2Res.json.shop.id;

    const shop3Res = await ownerClient.request('POST', '/api/owner/shops', {
      body: {
        name: 'Islamabad F-7 Branch',
        city: 'Islamabad',
        area: 'F-7 Markaz',
        address: 'Jinnah Super Market, F-7, Islamabad',
        phone: '+92 300 4333333',
      },
    });
    assert.equal(shop3Res.status, 201, shop3Res.text);
    shop3Id = shop3Res.json.shop.id;

    // Create Shopkeeper for Shop #1
    const sk1Res = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Zainab Gulberg',
        username: 'zainab_lhr',
        password: skPassword,
        assignedShopId: shop1Id,
      },
    });
    assert.equal(sk1Res.status, 201, sk1Res.text);
    sk1UserId = sk1Res.json.seller.id;

    // Clear mustChangePassword for local test shopkeepers & sign in
    await runWithTursoExecution({ client, db }, async () => {
      const [sk2Row] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, 'kamran_dha'))
        .limit(1);
      sk2UserId = sk2Row!.id;
      await db.update(users).set({ mustChangePassword: false }).where(eq(users.id, sk1UserId));
      await db.update(users).set({ mustChangePassword: false }).where(eq(users.id, sk2UserId));
    });

    const sk1Login = await sk1Client.request('POST', '/api/auth/login', {
      body: { identifier: 'zainab_lhr', password: skPassword },
    });
    assert.equal(sk1Login.status, 200, sk1Login.text);

    const sk2Login = await sk2Client.request('POST', '/api/auth/login', {
      body: { identifier: 'kamran_dha', password: skPassword },
    });
    assert.equal(sk2Login.status, 200, sk2Login.text);
  });

  after(async () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      await cleanups[i]();
    }
  });

  it('1. GET /api/owner/shops/[id] returns full branch profile, settings, assigned shopkeepers & counts', async () => {
    const detailRes = await ownerClient.request('GET', `/api/owner/shops/${shop2Id}`);
    assert.equal(detailRes.status, 200, detailRes.text);
    const shop = detailRes.json.shop ?? detailRes.json.data?.shop;
    assert.equal(shop.id, shop2Id);
    assert.equal(shop.name, 'Karachi DHA Branch');
    assert.equal(shop.city, 'Karachi');
    assert.equal(shop.notes, 'Flagship South branch');
    assert.ok(shop.settings, 'Branch settings should be initialized');
    assert.equal(shop.settings.currency, 'PKR');
    assert.equal(shop.settings.timezone, 'Asia/Karachi');
    assert.equal(shop.assignedShopkeepers.length, 1);
    assert.equal(shop.assignedShopkeepers[0].username, 'kamran_dha');
    assert.equal(shop.counts.shopkeepers, 1);
  });

  it('2. Shopkeeper completes full isolated operations in Shop #2 (Catalog, Purchase, POS, Payment, Return, Expense) with Shop #2 invoice branding', async () => {
    // Same SKU in Shop #1 and Shop #2 proves per-shop uniqueness without collision
    const s1Cat = await sk1Client.request('POST', '/api/categories', {
      body: { name: 'Serums', description: 'Lahore serums' },
    });
    assert.equal(s1Cat.status, 201, s1Cat.text);

    const s1ProdRes = await sk1Client.request('POST', '/api/products', {
      body: {
        name: 'Lahore Hydra Serum',
        sku: 'SHARED-SERUM-01',
        categoryId: s1Cat.json.category.id,
        unit: 'Piece',
        purchasePricePkr: 1000,
        sellingPricePkr: 1800,
        minStockLevel: 2,
      },
    });
    assert.equal(s1ProdRes.status, 201, s1ProdRes.text);
    s1ProductId = s1ProdRes.json.product.id;

    // Also create a zero-stock product in Shop #1 to test zero-stock POS & SOLD OUT state
    const s1ZeroRes = await sk1Client.request('POST', '/api/products', {
      body: {
        name: 'Out Of Stock Balm',
        sku: 'OOS-BALM-01',
        categoryId: s1Cat.json.category.id,
        unit: 'Piece',
        purchasePricePkr: 300,
        sellingPricePkr: 600,
        minStockLevel: 3,
      },
    });
    assert.equal(s1ZeroRes.status, 201, s1ZeroRes.text);
    s1ZeroStockProductId = s1ZeroRes.json.product.id;

    // Shop #2 Shopkeeper creates matching category & same SKU cleanly
    const s2Cat = await sk2Client.request('POST', '/api/categories', {
      body: { name: 'Serums', description: 'Karachi serums' },
    });
    assert.equal(s2Cat.status, 201, s2Cat.text);

    const s2ProdRes = await sk2Client.request('POST', '/api/products', {
      body: {
        name: 'Karachi Hydra Serum',
        sku: 'SHARED-SERUM-01',
        categoryId: s2Cat.json.category.id,
        unit: 'Piece',
        purchasePricePkr: 900,
        sellingPricePkr: 2000,
        minStockLevel: 2,
      },
    });
    assert.equal(s2ProdRes.status, 201, s2ProdRes.text);
    s2ProductId = s2ProdRes.json.product.id;

    // Update Shop #2 settings to distinct branding to verify invoice snapshots
    const brandRes = await ownerClient.request('PATCH', '/api/settings', {
      shopScope: shop2Id,
      body: {
        shopName: 'VelaCore DHA Studio',
        invoicePrefix: 'DHA',
        shopAddress: 'Plot 12C, Bukhari Commercial, DHA Phase 6',
      },
    });
    assert.equal(brandRes.status, 200, brandRes.text);

    // Supplier & Customer in Shop #2
    const supRes = await sk2Client.request('POST', '/api/suppliers', {
      body: {
        name: 'Sindh Beauty Logistics',
        phone: '0300-9998877',
      },
    });
    assert.equal(supRes.status, 201, supRes.text);
    s2SupplierId = supRes.json.supplier.id;

    const custRes = await sk2Client.request('POST', '/api/customers', {
      body: {
        name: 'Ayesha Siddiqui',
        phone: '0321-7776655',
        cnic: '42101-7776655-1',
      },
    });
    assert.equal(custRes.status, 201, custRes.text);
    s2CustomerId = custRes.json.customer.id;

    // Purchase 10 units @ Rs. 900 = Rs. 9,000, paying Rs. 4,000 up front (partial)
    const purchRes = await sk2Client.request('POST', '/api/purchases', {
      body: {
        idempotencyKey: 'p4-purch-s2-1',
        supplierId: s2SupplierId,
        receiveImmediately: true,
        paidAmountPkr: 4000,
        paymentMethod: 'bank_transfer',
        items: [
          {
            productId: s2ProductId,
            quantity: 10,
            purchasePricePkr: 900,
            batches: [{ batchNumber: 'DHA-B1', quantity: 10, expiryDate: '2028-12-31' }],
          },
        ],
      },
    });
    assert.equal(purchRes.status, 201, purchRes.text);

    // Shop #1 receives 5 units @ Rs. 1,000 = Rs. 5,000
    const s1Sup = await sk1Client.request('POST', '/api/suppliers', {
      body: { name: 'Punjab Pharma Supply', phone: '0300-5554433' },
    });
    assert.equal(s1Sup.status, 201, s1Sup.text);
    const s1Purch = await sk1Client.request('POST', '/api/purchases', {
      body: {
        idempotencyKey: 'p4-purch-s1-1',
        supplierId: s1Sup.json.supplier.id,
        receiveImmediately: true,
        paidAmountPkr: 5000,
        paymentMethod: 'cash',
        items: [
          {
            productId: s1ProductId,
            quantity: 5,
            purchasePricePkr: 1000,
            batches: [{ batchNumber: 'LHR-B1', quantity: 5, expiryDate: '2028-12-31' }],
          },
        ],
      },
    });
    assert.equal(s1Purch.status, 201, s1Purch.text);

    // Shop #1 tries POS checkout on zero-stock product -> rejected
    const zeroSaleRes = await sk1Client.request('POST', '/api/orders', {
      body: {
        idempotencyKey: 'p4-oos-fail',
        customerId: null,
        items: [{ productId: s1ZeroStockProductId, quantity: 1 }],
        paidAmountPkr: 600,
        paymentMethod: 'Cash',
      },
    });
    assert.ok(zeroSaleRes.status >= 400 && zeroSaleRes.status < 500, zeroSaleRes.text);

    // Concurrent checkout race in Shop #1: two buyers simultaneously request 4 units out of 5 available -> only 1 succeeds
    const [raceA, raceB] = await Promise.all([
      sk1Client.request('POST', '/api/orders', {
        body: {
          idempotencyKey: 'p4-race-a',
          customerId: null,
          items: [{ productId: s1ProductId, quantity: 4 }],
          paidAmountPkr: 7200,
          paymentMethod: 'Cash',
        },
      }),
      sk1Client.request('POST', '/api/orders', {
        body: {
          idempotencyKey: 'p4-race-b',
          customerId: null,
          items: [{ productId: s1ProductId, quantity: 4 }],
          paidAmountPkr: 7200,
          paymentMethod: 'Cash',
        },
      }),
    ]);
    const statuses = [raceA.status, raceB.status].sort();
    assert.equal(statuses[0], 201, `Expected one concurrent checkout to win: ${raceA.status}, ${raceB.status}`);
    assert.ok(statuses[1] >= 400 && statuses[1] < 500, `Expected second concurrent checkout to fail cleanly: ${statuses[1]}`);

    // Shop #2 POS Checkout: 3 units @ Rs. 2,000 = Rs. 6,000, partial payment Rs. 2,500
    const saleRes = await sk2Client.request('POST', '/api/orders', {
      body: {
        idempotencyKey: 'p4-sale-s2-1',
        customerId: s2CustomerId,
        items: [{ productId: s2ProductId, quantity: 3 }],
        paidAmountPkr: 2500,
        paymentMethod: 'Cash',
      },
    });
    assert.equal(saleRes.status, 201, saleRes.text);
    s2OrderId = saleRes.json.order.id;
    assert.equal(saleRes.json.invoice.shopNameSnapshot, 'VelaCore DHA Studio');
    assert.ok(
      String(saleRes.json.invoice.invoiceNumber).startsWith('INV-SHP002-'),
      saleRes.json.invoice.invoiceNumber
    );

    // Follow-up payment of Rs. 3,500 on Shop #2 order -> marks paid & creates receipt
    const payRes = await sk2Client.request('POST', `/api/orders/${s2OrderId}/payments`, {
      body: {
        idempotencyKey: 'p4-pay-s2-1',
        amountPkr: 3500,
        paymentMethod: 'EasyPaisa',
        referenceNumber: 'EP-9911',
      },
    });
    assert.equal(payRes.status, 201, payRes.text);
    assert.equal(payRes.json.paymentStatus, 'paid');
    assert.ok(payRes.json.receipt?.receiptNumber, 'Expected payment receipt generated');

    // Return 1 unit in Shop #2 with immediate Cash refund Rs. 2,000
    const ordDetail = await sk2Client.request('GET', `/api/orders/${s2OrderId}`);
    assert.equal(ordDetail.status, 200, ordDetail.text);
    const itemsList = ordDetail.json.items ?? ordDetail.json.order?.items;
    const firstOrderItemId = itemsList[0].id;

    const retRes = await sk2Client.request('POST', '/api/returns', {
      body: {
        idempotencyKey: 'p4-ret-s2-1',
        orderId: s2OrderId,
        reason: 'Customer changed mind',
        items: [{ orderItemId: firstOrderItemId, quantity: 1, disposition: 'restock' }],
        initialRefund: {
          idempotencyKey: 'p4-ret-s2-1-rfd',
          amountPkr: 2000,
          refundMethod: 'cash',
        },
      },
    });
    assert.equal(retRes.status, 201, retRes.text);

    // Shop #2 Shopkeeper posts an operating expense Rs. 500
    const catList = await sk2Client.request('GET', '/api/expense-categories');
    assert.equal(catList.status, 200, catList.text);
    const expCatId = catList.json.categories[0].id;
    const expRes = await sk2Client.request('POST', '/api/expenses', {
      body: {
        idempotencyKey: 'p4-exp-s2-1',
        categoryId: expCatId,
        description: 'DHA Branch Electricity',
        amountPkr: 500,
        mode: 'posted',
        settlementChoice: 'full',
        paymentMethod: 'Cash',
      },
    });
    assert.equal(expRes.status, 201, expRes.text);
  });

  it('3. Multi-shop Owner combined analytics accurately aggregate Shop #1 + Shop #2 without double-counting', async () => {
    const [allRes, s1Res, s2Res] = await Promise.all([
      ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month', { shopScope: 'all' }),
      ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month', { shopScope: shop1Id }),
      ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month', { shopScope: shop2Id }),
    ]);
    assert.equal(allRes.status, 200, allRes.text);
    assert.equal(s1Res.status, 200, s1Res.text);
    assert.equal(s2Res.status, 200, s2Res.text);

    const allK = allRes.json.kpis;
    const s1K = s1Res.json.kpis;
    const s2K = s2Res.json.kpis;

    // Shop 1: 4 * 1800 = 7200 PKR (720000 paisa). Shop 2: (3-1) * 2000 = 4000 PKR (400000 paisa).
    assert.equal(s1K.netSalesPaisa, 720_000);
    assert.equal(s2K.netSalesPaisa, 400_000);
    assert.equal(allK.netSalesPaisa, s1K.netSalesPaisa + s2K.netSalesPaisa);
    assert.equal(allK.inventoryCostValuePaisa, s1K.inventoryCostValuePaisa + s2K.inventoryCostValuePaisa);
    assert.equal(allK.operatingExpensesPaisa, s1K.operatingExpensesPaisa + s2K.operatingExpensesPaisa);
    assert.equal(allK.estimatedGrossProfitPaisa, s1K.estimatedGrossProfitPaisa + s2K.estimatedGrossProfitPaisa);

    // Branch comparison array lists all registered shops with independent stats
    const comp = allRes.json.shopComparison as Array<any>;
    assert.ok(comp.length >= 3, 'Expected all 3 shops in comparison table');
    const c2 = comp.find((r) => r.shopId === shop2Id);
    assert.equal(c2.netSalesPaisa, 400_000);
    assert.equal(c2.operatingExpensesPaisa, 50_000);
  });

  it('4. Inactive/Archived shops retain historical read visibility while rejecting all new writes, and Shopkeeper revocation immediately blocks access', async () => {
    const tok = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
      entityId: shop2Id,
      shopId: shop2Id,
    });
    const deactRes = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      headers: { 'X-Owner-Action-Token': tok },
      body: { status: 'inactive' },
    });
    assert.equal(deactRes.status, 200, deactRes.text);

    // Shopkeeper 2 session must now be revoked on next request
    const sk2AfterDeact = await sk2Client.request('GET', '/api/orders');
    assert.ok(
      sk2AfterDeact.status === 401 || sk2AfterDeact.status === 403,
      `Expected deactivated branch shopkeeper blocked, got ${sk2AfterDeact.status}`
    );

    // Owner cannot write POS/expenses to inactive Shop #2
    const writeBlocked = await ownerClient.request('POST', '/api/orders', {
      shopScope: shop2Id,
      body: {
        idempotencyKey: 'p4-inactive-write-block',
        customerId: null,
        items: [{ productId: s2ProductId, quantity: 1 }],
        paidAmountPkr: 2000,
        paymentMethod: 'Cash',
      },
    });
    assert.ok([400, 403].includes(writeBlocked.status), writeBlocked.text);
    assert.equal(
      writeBlocked.json?.errorDetail?.code ?? writeBlocked.json?.error?.code,
      'SHOP_NOT_ACTIVE'
    );

    // Owner STILL reads historical Shop #2 orders & analytics cleanly
    const histOrders = await ownerClient.request('GET', '/api/orders?preset=this_month', {
      shopScope: shop2Id,
    });
    assert.equal(histOrders.status, 200, histOrders.text);
    assert.equal(histOrders.json.orders.length, 1);

    // Reactivate Shop #2 for clean end state
    const reactRes = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      body: { status: 'active' },
    });
    assert.equal(reactRes.status, 200, reactRes.text);
  });

  it('5. Accounting double-entry ledger balances & Local encrypted R2 backup restores cleanly with valid FK and balanced journals', async () => {
    // Verify current DB journals are strictly balanced per entry
    await runWithTursoExecution({ client, db }, async () => {
      const entries = await db.select().from(journalEntries);
      assert.ok(entries.length >= 4, 'Expected multiple double-entry journal entries');
      for (const je of entries) {
        assert.equal(
          je.totalDebitPaisa,
          je.totalCreditPaisa,
          `Unbalanced journal entry ${je.entryNumber}: Dr ${je.totalDebitPaisa} vs Cr ${je.totalCreditPaisa}`
        );
      }
    });

    // Create encrypted backup to mock R2 and verify checksum + isolated restore workflow
    let backupId = 0;
    let backupNumber = '';
    await runWithTursoExecution({ client, db }, async () => {
      const created = await createPersistentBackup({
        actorId: ownerUserId,
        actorRole: 'owner',
        actorUsername: 'ownerp4',
        backupType: 'manual',
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      backupId = created.backup.id;
      backupNumber = created.backup.backupNumber;

      const verified = await verifyBackupById({
        backupId,
        actor: { id: ownerUserId, role: 'owner' },
      });
      assert.equal(verified.ok, true, JSON.stringify(verified));

      const isoVerify = await executeBackupRestoreWorkflow({
        backupId,
        mode: 'isolated_schema_verify',
        confirmationPhrase: `VERIFY RESTORE ${backupNumber}`,
        actor: { id: ownerUserId, role: 'owner' },
      });
      assert.equal(isoVerify.ok, true, JSON.stringify(isoVerify));

      // Verify journal entry lines sum cleanly and FK check passes
      const fkCheck = await client.execute('PRAGMA foreign_key_check');
      assert.equal(fkCheck.rows.length, 0, `Foreign key violations: ${JSON.stringify(fkCheck.rows)}`);

      const [prodCountRow] = await db
        .select({ count: sql<number>`COUNT(*)` })
        .from(products);
      assert.ok(Number(prodCountRow?.count ?? 0) >= 3, 'Expected multi-shop products');

      const [jlSum] = await db
        .select({
          totalDebit: sql<number>`COALESCE(SUM(${journalEntryLines.debitPaisa}), 0)`,
          totalCredit: sql<number>`COALESCE(SUM(${journalEntryLines.creditPaisa}), 0)`,
        })
        .from(journalEntryLines);
      assert.equal(Number(jlSum?.totalDebit ?? 0), Number(jlSum?.totalCredit ?? 0));
      assert.ok(Number(jlSum?.totalDebit ?? 0) > 0);
    });
  });
});
