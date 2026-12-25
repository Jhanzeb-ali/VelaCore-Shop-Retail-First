import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { desc, eq } from 'drizzle-orm';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import { auditLogs, shops } from '../src/db/sqlite-schema.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { EXPECTED_SCHEMA_VERSION } from '../src/db/sqlite-init.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import { startMockR2Server, type MockR2ServerController } from './helpers/r2-mock-server.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  buffer: Buffer;
  json: any;
}

class MultiShopHttpClient {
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
      captureCookie?: boolean;
    }
  ): Promise<HttpResponseBox> {
    const reqHeaders: Record<string, string> = {
      'X-Requested-With': 'VelaCoreMultiShopTest',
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
    assert.ok(res.json?.confirmationToken);
    return String(res.json.confirmationToken);
  }
}

describe('VelaCore Multi-Shop Architecture, Strict Branch Isolation & Security Suite', () => {
  let tmpDir = '';
  let dbUrl = '';
  let client: Client;
  let db: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;
  let restoreR2Env: () => void = () => {};
  let closeHttpServer: (() => Promise<void>) | null = null;
  let baseUrl = '';

  const savedEnv: Record<string, string | undefined> = {};
  const ownerPassword = 'OwnerMultiShop@2026!';
  const sk1TempPass = 'Shop1Keeper@2026!';
  const sk1Pass = 'Shop1KeeperNew@2026!';
  const sk2TempPass = 'Shop2Keeper@2026!';
  const sk2Pass = 'Shop2KeeperNew@2026!';

  let ownerClient: MultiShopHttpClient;
  let sk1Client: MultiShopHttpClient;
  let sk2Client: MultiShopHttpClient;

  let shop1Id = 1;
  let shop2Id = 0;
  let emptyShopId = 0;

  let cat1Id = 0;
  let cat2Id = 0;
  let prod1Id = 0;
  let prod2Id = 0;
  let soldOutProd2Id = 0;
  let sup1Id = 0;
  let sup2Id = 0;
  let pur1Id = 0;
  let pur2Id = 0;
  let cust1Id = 0;
  let cust2Id = 0;
  let order1Id = 0;
  let order2Id = 0;
  let invoice2Id = 0;
  let exp1Id = 0;
  let exp2Id = 0;

  before(async () => {
    for (const k of ['OWNER_BOOTSTRAP_SECRET', 'CRON_SECRET', 'TURSO_DATABASE_URL']) {
      savedEnv[k] = process.env[k];
    }
    process.env.OWNER_BOOTSTRAP_SECRET = 'multishop-bootstrap-secret';
    process.env.CRON_SECRET = 'multishop-cron-secret';

    mockR2 = await startMockR2Server();
    restoreR2Env = mockR2.applyEnv();

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-multishop-'));
    dbUrl = `file:${path.join(tmpDir, 'multishop.db')}`;
    process.env.TURSO_DATABASE_URL = dbUrl;

    const conn = await createTursoConnection({
      url: dbUrl,
      initCompleteSchema: false,
      busyTimeoutMs: 5000,
    });
    client = conn.client;
    db = conn.completeDb;

    // Initialize via versioned migration lifecycle (verifies schema v003_multi_shop)
    const mig = await runTursoSchemaMigrations(client, { holderLabel: 'multishop-test-init' });
    assert.equal(mig.schemaVersion, EXPECTED_SCHEMA_VERSION);
    assert.equal(mig.readiness.ready, true);

    const httpApp = await createNextApiHttpServer({
      resolveTarget: () => ({ client, db }),
    });
    closeHttpServer = httpApp.close;
    baseUrl = httpApp.baseUrl;

    ownerClient = new MultiShopHttpClient(baseUrl);
    sk1Client = new MultiShopHttpClient(baseUrl);
    sk2Client = new MultiShopHttpClient(baseUrl);
  });

  after(async () => {
    if (closeHttpServer) await closeHttpServer();
    try {
      client?.close();
    } catch {
      // ignore
    }
    restoreR2Env();
    if (mockR2) await mockR2.close();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('1. verifies idempotent schema migration, Owner bootstrap of Primary Shop, and Multi-Shop CRUD + safe delete', async () => {
    // Re-running schema migration is an idempotent no-op
    const rerun = await runTursoSchemaMigrations(client, { holderLabel: 'multishop-test-rerun' });
    assert.equal(rerun.applied, false);
    assert.equal(rerun.noop, true);

    // Bootstrap Owner & Primary Shop (Hyderabad Branch)
    const boot = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Central Owner',
        username: 'central.owner',
        email: 'owner@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'multishop-bootstrap-secret',
        shopName: 'Hyderabad Branch',
        contactNumber: '0300-1111111',
        shopAddress: 'Auto Bhan Road, Hyderabad',
      },
    });
    assert.equal(boot.status, 201);

    const list1 = await ownerClient.request('GET', '/api/owner/shops');
    assert.equal(list1.status, 200);
    assert.equal(list1.json.shops.length, 1);
    shop1Id = list1.json.shops[0].id;
    assert.equal(list1.json.shops[0].code, 'SHP-001');
    assert.equal(list1.json.shops[0].isPrimary, true);

    // Create Shopkeeper 1 for Hyderabad Branch (Shop 1)
    const sk1Create = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Bilal Hyderabad',
        username: 'hyderabad.sk',
        email: 'hyderabad@velacore.pk',
        password: sk1TempPass,
        assignedShopId: shop1Id,
      },
    });
    assert.equal(sk1Create.status, 201);
    assert.equal(sk1Create.json.seller.assignedShopId, shop1Id);

    // Owner creates Shop 2 (Karachi Branch) together with initialShopkeeper
    const shop2Res = await ownerClient.request('POST', '/api/owner/shops', {
      body: {
        name: 'Karachi Branch',
        city: 'Karachi',
        area: 'Clifton',
        address: 'Block 4, Clifton, Karachi',
        phone: '0321-2222222',
        initialShopkeeper: {
          fullName: 'Ayesha Karachi',
          username: 'karachi.sk',
          email: 'karachi@velacore.pk',
          password: sk2TempPass,
        },
      },
    });
    assert.equal(shop2Res.status, 201);
    shop2Id = shop2Res.json.shop.id;
    assert.equal(shop2Res.json.shop.code, 'SHP-002');
    assert.equal(shop2Res.json.shop.status, 'active');
    assert.equal(shop2Res.json.shopkeeper.assignedShopId, shop2Id);

    // Create Empty Shop 3 (Sukkur Branch), edit details, then test safe delete reauth guard
    const shop3Res = await ownerClient.request('POST', '/api/owner/shops', {
      body: {
        name: 'Sukkur Temp',
        city: 'Sukkur',
        address: 'Station Road, Sukkur',
      },
    });
    assert.equal(shop3Res.status, 201);
    emptyShopId = shop3Res.json.shop.id;
    assert.equal(shop3Res.json.shop.code, 'SHP-003');

    const editShop3 = await ownerClient.request('PATCH', `/api/owner/shops/${emptyShopId}`, {
      body: { name: 'Sukkur Express Branch', area: 'Barrage Colony' },
    });
    assert.equal(editShop3.status, 200);
    assert.equal(editShop3.json.shop.name, 'Sukkur Express Branch');

    // Delete without X-Owner-Action-Token rejected 403
    const delNoReauth = await ownerClient.request('DELETE', `/api/owner/shops/${emptyShopId}`);
    assert.equal(delNoReauth.status, 403);

    // Wrong password rejected on confirm-action
    const badConfirm = await ownerClient.request('POST', '/api/owner/security/confirm-action', {
      body: {
        password: 'WrongOwnerPassword!',
        actionType: 'delete',
        entityType: 'shop',
        entityId: emptyShopId,
      },
    });
    assert.ok(badConfirm.status === 401 || badConfirm.status === 403);

    // Delete with valid token succeeds
    const delToken = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'delete',
      entityType: 'shop',
      entityId: emptyShopId,
      shopId: emptyShopId,
    });
    const delShop3 = await ownerClient.request('DELETE', `/api/owner/shops/${emptyShopId}`, {
      headers: { 'X-Owner-Action-Token': delToken },
    });
    assert.equal(delShop3.status, 200);

    // Reusing single-use token must fail (403)
    const reuseRes = await ownerClient.request('DELETE', `/api/owner/shops/${shop2Id}`, {
      headers: { 'X-Owner-Action-Token': delToken },
    });
    assert.equal(reuseRes.status, 403);

    // Log in both Shopkeepers and satisfy mustChangePassword
    const login1 = await sk1Client.request('POST', '/api/auth/login', {
      body: { identifier: 'hyderabad.sk', password: sk1TempPass },
    });
    assert.equal(login1.status, 200);
    const chg1 = await sk1Client.request('POST', '/api/auth/change-password', {
      body: { currentPassword: sk1TempPass, newPassword: sk1Pass },
    });
    assert.equal(chg1.status, 200);

    const login2 = await sk2Client.request('POST', '/api/auth/login', {
      body: { identifier: 'karachi.sk', password: sk2TempPass },
    });
    assert.equal(login2.status, 200);
    const chg2 = await sk2Client.request('POST', '/api/auth/change-password', {
      body: { currentPassword: sk2TempPass, newPassword: sk2Pass },
    });
    assert.equal(chg2.status, 200);
  });

  it('2. enforces Owner X-Shop-Id single-shop write guard and creates isolated catalogs, purchases, expenses & sales with shop-prefixed sequences', async () => {
    // Owner writes under X-Shop-Id: all must reject with 400 SHOP_REQUIRED_FOR_WRITE
    const allScopeCat = await ownerClient.request('POST', '/api/categories', {
      shopScope: 'all',
      body: { name: 'Ambiguous Category' },
    });
    assert.equal(allScopeCat.status, 400);
    assert.equal(allScopeCat.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    const allScopeProd = await ownerClient.request('POST', '/api/products', {
      shopScope: 'all',
      body: {
        sku: 'AMB-01',
        name: 'Ambiguous Product',
        unit: 'Piece',
        purchasePricePkr: 100,
        sellingPricePkr: 200,
      },
    });
    assert.equal(allScopeProd.status, 400);
    assert.equal(allScopeProd.json.error.code, 'SHOP_REQUIRED_FOR_WRITE');

    // ---------------- SHOP 1 (Hyderabad) DATA ----------------
    const c1 = await ownerClient.request('POST', '/api/categories', {
      shopScope: shop1Id,
      body: { name: 'HYD Skincare' },
    });
    assert.equal(c1.status, 201);
    cat1Id = c1.json.category.id;

    const p1 = await ownerClient.request('POST', '/api/products', {
      shopScope: shop1Id,
      body: {
        sku: 'SHARED-SKU-01',
        name: 'Hyderabad Rose Serum',
        categoryId: cat1Id,
        unit: 'Bottle',
        purchasePricePkr: 1000,
        sellingPricePkr: 2000,
        openingQty: 5,
      },
    });
    assert.equal(p1.status, 201);
    prod1Id = p1.json.product.id;

    const s1 = await ownerClient.request('POST', '/api/suppliers', {
      shopScope: shop1Id,
      body: { name: 'Sindh Distributors', phone: '0300-8881111', city: 'Hyderabad' },
    });
    assert.equal(s1.status, 201);
    sup1Id = s1.json.supplier.id;

    const pur1 = await ownerClient.request('POST', '/api/purchases', {
      shopScope: shop1Id,
      body: {
        supplierId: sup1Id,
        receiveImmediately: true,
        paidAmountPkr: 2000,
        paymentMethod: 'cash',
        items: [{ productId: prod1Id, quantity: 5, purchasePricePkr: 1000 }], // total 5000, payable 3000
      },
    });
    assert.equal(pur1.status, 201);
    pur1Id = pur1.json.purchase.id;
    assert.match(pur1.json.purchase.purchaseNumber, /^PUR-SHP001-/);

    const cu1 = await sk1Client.request('POST', '/api/customers', {
      body: { name: 'Hyderabad Client', phone: '0301-9991111', cnic: '41304-9991111-1', city: 'Hyderabad' },
    });
    assert.equal(cu1.status, 201);
    cust1Id = cu1.json.customer.id;

    // Shop 1 Sale: 2 units @ 2000 = 4000 PKR (paid 3000 cash, receivable 1000 PKR)
    const ord1 = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        customerId: cust1Id,
        items: [{ productId: prod1Id, quantity: 2 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 3000,
        idempotencyKey: 'ms-ord-1',
      },
    });
    assert.equal(ord1.status, 201);
    order1Id = ord1.json.order.id;
    assert.match(ord1.json.order.orderNumber, /^VEL-SHP001-/);
    assert.match(ord1.json.order.invoiceNumber, /^INV-SHP001-/);
    assert.match(ord1.json.payments[0].paymentNumber, /^PAY-SHP001-/);

    const ex1 = await ownerClient.request('POST', '/api/expenses', {
      shopScope: shop1Id,
      body: {
        category: 'Electricity',
        description: 'Hyderabad Electricity',
        amountPkr: 500,
        paymentMethod: 'Cash',
        status: 'posted',
      },
    });
    assert.equal(ex1.status, 201);
    exp1Id = ex1.json.expense.id;
    assert.match(ex1.json.expense.expenseNumber, /^EXP-SHP001-/);

    // ---------------- SHOP 2 (Karachi) DATA ----------------
    const c2 = await ownerClient.request('POST', '/api/categories', {
      shopScope: shop2Id,
      body: { name: 'KHI Fragrances' },
    });
    assert.equal(c2.status, 201);
    cat2Id = c2.json.category.id;

    // Notice same SKU 'SHARED-SKU-01' is allowed cleanly in a different shop!
    const p2 = await ownerClient.request('POST', '/api/products', {
      shopScope: shop2Id,
      body: {
        sku: 'SHARED-SKU-01',
        name: 'Karachi Oud Perfume',
        categoryId: cat2Id,
        unit: 'Bottle',
        purchasePricePkr: 3000,
        sellingPricePkr: 5000,
        openingQty: 4,
      },
    });
    assert.equal(p2.status, 201);
    prod2Id = p2.json.product.id;

    // Zero-stock product in Shop 2 (must show isSoldOut & block POS checkout)
    const pSoldOut = await ownerClient.request('POST', '/api/products', {
      shopScope: shop2Id,
      body: {
        sku: 'KHI-ZERO-01',
        name: 'Out of Stock Mist',
        categoryId: cat2Id,
        unit: 'Bottle',
        purchasePricePkr: 400,
        sellingPricePkr: 900,
        openingQty: 0,
      },
    });
    assert.equal(pSoldOut.status, 201);
    soldOutProd2Id = pSoldOut.json.product.id;

    const sk2PosList = await sk2Client.request('GET', '/api/pos/products');
    assert.equal(sk2PosList.status, 200);
    const soldOutItem = sk2PosList.json.products.find((p: any) => p.id === soldOutProd2Id);
    assert.ok(soldOutItem);
    assert.equal(soldOutItem.isSoldOut, true);
    assert.equal(soldOutItem.purchasePricePaisa, undefined);

    const soldOutAttempt = await sk2Client.request('POST', '/api/pos/checkout', {
      body: {
        items: [{ productId: soldOutProd2Id, quantity: 1 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 900,
      },
    });
    assert.equal(soldOutAttempt.status, 400);

    const s2 = await ownerClient.request('POST', '/api/suppliers', {
      shopScope: shop2Id,
      body: { name: 'Karachi Perfume House', phone: '0321-7772222', city: 'Karachi' },
    });
    assert.equal(s2.status, 201);
    sup2Id = s2.json.supplier.id;

    const pur2 = await ownerClient.request('POST', '/api/purchases', {
      shopScope: shop2Id,
      body: {
        supplierId: sup2Id,
        receiveImmediately: true,
        paidAmountPkr: 4000,
        paymentMethod: 'cash',
        items: [{ productId: prod2Id, quantity: 2, purchasePricePkr: 3000 }], // total 6000, payable 2000
      },
    });
    assert.equal(pur2.status, 201);
    pur2Id = pur2.json.purchase.id;
    assert.match(pur2.json.purchase.purchaseNumber, /^PUR-SHP002-/);

    const cu2 = await sk2Client.request('POST', '/api/customers', {
      body: { name: 'Karachi Client', phone: '0322-6662222', cnic: '42101-6662222-2', city: 'Karachi' },
    });
    assert.equal(cu2.status, 201);
    cust2Id = cu2.json.customer.id;

    // Shop 2 Sale: 2 units @ 5000 = 10000 PKR (paid 6000 cash, receivable 4000 PKR)
    const ord2 = await sk2Client.request('POST', '/api/pos/checkout', {
      body: {
        customerId: cust2Id,
        items: [{ productId: prod2Id, quantity: 2 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 6000,
        idempotencyKey: 'ms-ord-2',
      },
    });
    assert.equal(ord2.status, 201);
    order2Id = ord2.json.order.id;
    invoice2Id = ord2.json.invoice.id;
    assert.match(ord2.json.order.orderNumber, /^VEL-SHP002-/);
    assert.match(ord2.json.order.invoiceNumber, /^INV-SHP002-/);
    assert.match(ord2.json.payments[0].paymentNumber, /^PAY-SHP002-/);

    const ex2 = await ownerClient.request('POST', '/api/expenses', {
      shopScope: shop2Id,
      body: {
        category: 'Shop Rent',
        description: 'Karachi Store Rent',
        amountPkr: 1500,
        paymentMethod: 'Cash',
        status: 'posted',
      },
    });
    assert.equal(ex2.status, 201);
    exp2Id = ex2.json.expense.id;
    assert.match(ex2.json.expense.expenseNumber, /^EXP-SHP002-/);

    // Shop 2 invoice PDF works for Shop 2 Shopkeeper
    const inv2Pdf = await sk2Client.request('GET', `/api/invoices/${invoice2Id}/pdf?paperSize=A4`);
    assert.equal(inv2Pdf.status, 200);
    assert.equal(inv2Pdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
  });

  it('3. strictly blocks cross-shop access for Shopkeepers (403 CROSS_SHOP_ACCESS_DENIED + audit logs) and redacts costs', async () => {
    // Shopkeeper 1 normal reads return strictly Shop 1 items and redact costs
    const sk1Products = await sk1Client.request('GET', '/api/products');
    assert.equal(sk1Products.status, 200);
    assert.ok(sk1Products.json.products.every((p: any) => p.shopId === shop1Id));
    assert.equal(sk1Products.json.products[0].purchasePricePaisa, undefined);

    const sk1InvList = await sk1Client.request('GET', '/api/inventory');
    assert.equal(sk1InvList.status, 200);
    assert.ok(sk1InvList.json.items.every((i: any) => i.shopId === shop1Id));
    assert.equal(sk1InvList.json.items[0].purchasePricePaisa, undefined);
    assert.equal(sk1InvList.json.items[0].weightedAverageCostPaisa, undefined);
    assert.equal(sk1InvList.json.items[0].inventoryValuePaisa, undefined);

    // Spoofing X-Shop-Id: 2 or X-Shop-Id: all as Shopkeeper 1 immediately blocks with 403 CROSS_SHOP_ACCESS_DENIED
    for (const spoofScope of [shop2Id, 'all'] as const) {
      const spoofProd = await sk1Client.request('GET', '/api/products', { shopScope: spoofScope });
      assert.equal(spoofProd.status, 403);
      assert.equal(spoofProd.json.error.code, 'CROSS_SHOP_ACCESS_DENIED');

      const spoofInv = await sk1Client.request('GET', '/api/inventory', { shopScope: spoofScope });
      assert.equal(spoofInv.status, 403);
      assert.equal(spoofInv.json.error.code, 'CROSS_SHOP_ACCESS_DENIED');
    }

    // Direct cross-shop ID access by Shopkeeper 1 targeting Shop 2 records -> 403
    const crossReads: Array<[string, string]> = [
      ['GET', `/api/products/${prod2Id}`],
      ['GET', `/api/inventory/${prod2Id}`],
      ['GET', `/api/orders/${order2Id}`],
      ['GET', `/api/invoices/${invoice2Id}/pdf`],
      ['GET', `/api/customers/${cust2Id}`],
      ['GET', `/api/suppliers/${sup2Id}`],
      ['GET', `/api/purchases/${pur2Id}`],
      ['GET', `/api/expenses/${exp2Id}`],
    ];
    for (const [method, urlPath] of crossReads) {
      const res = await sk1Client.request(method, urlPath, { shopScope: shop2Id });
      assert.equal(
        res.status,
        403,
        `Expected 403 cross-shop block on ${method} ${urlPath}, got ${res.status}: ${res.text}`
      );
    }

    // Cross-shop write attempts by Shopkeeper 1 using Shop 2 entities -> 403
    const crossCheckout = await sk1Client.request('POST', '/api/pos/checkout', {
      shopScope: shop2Id,
      body: {
        items: [{ productId: prod2Id, quantity: 1 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 5000,
      },
    });
    assert.equal(crossCheckout.status, 403);

    const crossPay = await sk1Client.request('POST', `/api/orders/${order2Id}/payments`, {
      body: { amountPkr: 500, paymentMethod: 'Cash' },
    });
    assert.equal(crossPay.status, 403);

    // Confirm CROSS_SHOP_ACCESS_DENIED entries exist in audit_logs
    await runWithTursoExecution({ client, db }, async () => {
      const denyLogs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'CROSS_SHOP_ACCESS_DENIED'))
        .orderBy(desc(auditLogs.id));
      assert.ok(
        denyLogs.length >= 4,
        `Expected audit logs for CROSS_SHOP_ACCESS_DENIED, got ${denyLogs.length}`
      );
    });
  });

  it('4. separates Owner Dashboards, P&L, Receivables, Payables & Cash/Bank by shop and combines cleanly under X-Shop-Id: all', async () => {
    const [sum1, sum2, sumAll] = await Promise.all([
      ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month', {
        shopScope: shop1Id,
      }),
      ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month', {
        shopScope: shop2Id,
      }),
      ownerClient.request('GET', '/api/dashboard/owner/summary?preset=this_month', {
        shopScope: 'all',
      }),
    ]);

    assert.equal(sum1.status, 200);
    assert.equal(sum2.status, 200);
    assert.equal(sumAll.status, 200);

    // Shop 1: 4000 PKR (400000 paisa) sales, 500 PKR (50000 paisa) expense
    assert.equal(sum1.json.kpis.netSalesPaisa, 400000);
    assert.equal(sum1.json.kpis.operatingExpensesPaisa, 50000);

    // Shop 2: 10000 PKR (1000000 paisa) sales, 1500 PKR (150000 paisa) expense
    assert.equal(sum2.json.kpis.netSalesPaisa, 1000000);
    assert.equal(sum2.json.kpis.operatingExpensesPaisa, 150000);

    // All Shops combined = Shop 1 + Shop 2 + shopComparison rows for both branches
    assert.equal(sumAll.json.kpis.netSalesPaisa, 1400000);
    assert.equal(sumAll.json.kpis.operatingExpensesPaisa, 200000);
    assert.ok(Array.isArray(sumAll.json.shopComparison));
    assert.equal(sumAll.json.shopComparison.length, 2);

    // Accounting P&L separation
    const [pnl1, pnl2, pnlAll] = await Promise.all([
      ownerClient.request('GET', '/api/accounting/profit-loss?preset=this_month', {
        shopScope: shop1Id,
      }),
      ownerClient.request('GET', '/api/accounting/profit-loss?preset=this_month', {
        shopScope: shop2Id,
      }),
      ownerClient.request('GET', '/api/accounting/profit-loss?preset=this_month', {
        shopScope: 'all',
      }),
    ]);
    assert.equal(pnl1.status, 200);
    assert.equal(pnl2.status, 200);
    assert.equal(pnlAll.status, 200);
    assert.equal(pnl1.json.statement.operatingExpensesPaisa, 50000);
    assert.equal(pnl2.json.statement.operatingExpensesPaisa, 150000);
    assert.equal(pnlAll.json.statement.operatingExpensesPaisa, 200000);

    // Receivables separation (Shop 1 = 1000 PKR, Shop 2 = 4000 PKR, All = 5000 PKR)
    const [rec1, rec2, recAll] = await Promise.all([
      ownerClient.request('GET', '/api/accounting/receivables', { shopScope: shop1Id }),
      ownerClient.request('GET', '/api/accounting/receivables', { shopScope: shop2Id }),
      ownerClient.request('GET', '/api/accounting/receivables', { shopScope: 'all' }),
    ]);
    assert.equal(rec1.status, 200);
    assert.equal(rec2.status, 200);
    assert.equal(recAll.status, 200);
    assert.equal(rec1.json.summary.totalReceivablesPaisa, 100000);
    assert.equal(rec2.json.summary.totalReceivablesPaisa, 400000);
    assert.equal(recAll.json.summary.totalReceivablesPaisa, 500000);

    // Payables separation (Shop 1 = 3000 PKR, Shop 2 = 2000 PKR, All = 5000 PKR)
    const [pay1, pay2, payAll] = await Promise.all([
      ownerClient.request('GET', '/api/accounting/payables', { shopScope: shop1Id }),
      ownerClient.request('GET', '/api/accounting/payables', { shopScope: shop2Id }),
      ownerClient.request('GET', '/api/accounting/payables', { shopScope: 'all' }),
    ]);
    assert.equal(pay1.status, 200);
    assert.equal(pay2.status, 200);
    assert.equal(payAll.status, 200);
    assert.equal(pay1.json.summary.totalPayablesPaisa, 300000);
    assert.equal(pay2.json.summary.totalPayablesPaisa, 200000);
    assert.equal(payAll.json.summary.totalPayablesPaisa, 500000);

    // Cash/Bank separation (Shop 1 Cash: 3000 - 2000 - 500 = 500 PKR; Shop 2 Cash: 6000 - 4000 - 1500 = 500 PKR)
    const [cb1, cb2, cbAll] = await Promise.all([
      ownerClient.request('GET', '/api/accounting/cash-bank', { shopScope: shop1Id }),
      ownerClient.request('GET', '/api/accounting/cash-bank', { shopScope: shop2Id }),
      ownerClient.request('GET', '/api/accounting/cash-bank', { shopScope: 'all' }),
    ]);
    assert.equal(cb1.status, 200);
    assert.equal(cb2.status, 200);
    assert.equal(cbAll.status, 200);
    const cash1 = cb1.json.accounts.find((a: any) => a.code === '1000');
    const cash2 = cb2.json.accounts.find((a: any) => a.code === '1000');
    const cashAll = cbAll.json.accounts.find((a: any) => a.code === '1000');
    assert.equal(cash1.balancePaisa, 50000);
    assert.equal(cash2.balancePaisa, 50000);
    assert.equal(cashAll.balancePaisa, 100000);
  });

  it('5. blocks deletion of active shop with data and immediately revokes Shopkeeper sessions upon deactivation, blocking login until reactivated', async () => {
    // Active Shopkeeper 2 session works beforehand
    const meBefore = await sk2Client.request('GET', '/api/auth/me');
    assert.equal(meBefore.status, 200);

    // Safe delete on Shop 2 (which has data & users) must reject (409)
    const delShop2Token = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'delete',
      entityType: 'shop',
      entityId: shop2Id,
      shopId: shop2Id,
    });
    const delShop2 = await ownerClient.request('DELETE', `/api/owner/shops/${shop2Id}`, {
      headers: { 'X-Owner-Action-Token': delShop2Token },
    });
    assert.equal(delShop2.status, 409);

    // Deactivating Shop 2 without Owner action token rejects 403
    const deactNoToken = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      body: { status: 'inactive' },
    });
    assert.equal(deactNoToken.status, 403);

    // Deactivate Shop 2 with valid token
    const deactToken = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
      entityId: shop2Id,
      shopId: shop2Id,
    });
    const deactRes = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      headers: { 'X-Owner-Action-Token': deactToken },
      body: { status: 'inactive' },
    });
    assert.equal(deactRes.status, 200);
    assert.equal(deactRes.json.shop.status, 'inactive');

    // Shopkeeper 2's active session is IMMEDIATELY invalidated
    const meRevoked = await sk2Client.request('GET', '/api/auth/me');
    assert.equal(meRevoked.status, 401);
    const posRevoked = await sk2Client.request('GET', '/api/pos/products');
    assert.equal(posRevoked.status, 401);

    // Fresh login for Shopkeeper 2 while Shop 2 is inactive is blocked
    const loginBlocked = await sk2Client.request('POST', '/api/auth/login', {
      body: { identifier: 'karachi.sk', password: sk2Pass },
    });
    assert.equal(loginBlocked.status, 403);

    // Meanwhile Shop 1 Shopkeeper continues operating uninterrupted
    const sk1StillActive = await sk1Client.request('GET', '/api/auth/me');
    assert.equal(sk1StillActive.status, 200);

    // Reactivate Shop 2 -> Shopkeeper 2 can log in again
    const reactivateRes = await ownerClient.request('PATCH', `/api/owner/shops/${shop2Id}`, {
      body: { status: 'active' },
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.json.shop.status, 'active');

    const loginRestored = await sk2Client.request('POST', '/api/auth/login', {
      body: { identifier: 'karachi.sk', password: sk2Pass },
    });
    assert.equal(loginRestored.status, 200);

    // Primary Shop 1 remains protected
    await runWithTursoExecution({ client, db }, async () => {
      const [s1Row] = await db.select().from(shops).where(eq(shops.id, shop1Id)).limit(1);
      assert.equal(s1Row.isPrimary, true);
      assert.equal(s1Row.status, 'active');
    });
  });
});
