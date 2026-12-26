import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { desc, eq } from 'drizzle-orm';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import {
  auditLogs,
  inventoryBalances,
  inventoryMovements,
  notifications,
  products,
  users,
} from '../src/db/sqlite-schema.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import { startMockR2Server, type MockR2ServerController } from './helpers/r2-mock-server.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

class TestHttpClient {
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
      'X-Requested-With': 'VelaCoreAntiFraudTest',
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
    const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }
}

describe('Per-Shop Visibility & Shopkeeper Anti-Fraud Controls', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let client: Client;
  let db: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;

  let ownerClient: TestHttpClient;
  let sk1Client: TestHttpClient;

  const ownerPassword = 'OwnerAntiFraud@2026!';
  const skPassword = 'SellerAntiFraud@2026!';

  let shop1Id = 1;
  let shop2Id = 0;
  let shop1Code = '';
  let shop2Code = '';
  let ownerUserId = 0;
  let s1ProductId = 0;
  let s1ArchivedProductId = 0;
  let s2ProductId = 0;
  const initialWacPaisa = 50000; // PKR 500.00

  before(async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-antifraud-'));
    const dbFile = path.join(tmpDir, 'antifraud.db');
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
    process.env.OWNER_BOOTSTRAP_SECRET = 'antifraud-bootstrap-secret-2026';
    cleanups.push(() => {
      if (prevBootSecret === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
      else process.env.OWNER_BOOTSTRAP_SECRET = prevBootSecret;
    });

    const server = await createNextApiHttpServer({ resolveTarget: () => ({ client, db }) });
    cleanups.push(() => server.close());

    ownerClient = new TestHttpClient(server.baseUrl);
    sk1Client = new TestHttpClient(server.baseUrl);

    // Bootstrap Owner + Shop #1
    const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Bilal Owner',
        username: 'owner_af',
        email: 'owner.af@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'antifraud-bootstrap-secret-2026',
        shopName: 'Lahore Liberty Branch',
        contactNumber: '+92 300 5111111',
        shopAddress: 'Liberty Market, Lahore',
      },
    });
    assert.equal(bootRes.status, 201, bootRes.text);
    ownerUserId = bootRes.json.user.id;
    shop1Id = bootRes.json.shop?.id ?? 1;
    shop1Code = bootRes.json.shop?.code ?? 'SHP-001';

    // Create Shopkeeper for Shop #1
    const sk1CreateRes = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Usman Liberty Keeper',
        username: 'usman_liberty',
        password: skPassword,
        assignedShopId: shop1Id,
      },
    });
    assert.equal(sk1CreateRes.status, 201, sk1CreateRes.text);
    const sk1UserId = sk1CreateRes.json.seller.id as number;
    await runWithTursoExecution({ client, db }, async () => {
      await db.update(users).set({ mustChangePassword: false }).where(eq(users.id, sk1UserId));
    });

    // Create Shop #2
    const shop2Res = await ownerClient.request('POST', '/api/owner/shops', {
      body: {
        name: 'Islamabad F-7 Branch',
        city: 'Islamabad',
        area: 'F-7 Markaz',
        address: 'Jinnah Super, F-7, Islamabad',
        phone: '+92 300 5222222',
        email: 'f7@velacore.pk',
      },
    });
    assert.equal(shop2Res.status, 201, shop2Res.text);
    shop2Id = shop2Res.json.shop.id;
    shop2Code = shop2Res.json.shop.code;

    // Sign in Shopkeeper #1
    const sk1LoginRes = await sk1Client.request('POST', '/api/auth/login', {
      body: { identifier: 'usman_liberty', password: skPassword },
    });
    assert.equal(sk1LoginRes.status, 200, sk1LoginRes.text);

    // Owner creates Product in Shop #1 with opening stock 10 @ PKR 500
    const p1Res = await ownerClient.request('POST', '/api/products', {
      shopScope: shop1Id,
      body: {
        name: 'Hydra Serum',
        sku: 'LHR-SERUM-01',
        brand: 'VelaDerma',
        unit: 'Piece',
        purchasePricePkr: '500.00',
        sellingPricePkr: '1200.00',
        openingQty: 10,
        minStockLevel: 3,
      },
    });
    assert.equal(p1Res.status, 201, p1Res.text);
    s1ProductId = p1Res.json.product.id;

    // Owner creates a second Product in Shop #1 and archives it
    const p1ArchRes = await ownerClient.request('POST', '/api/products', {
      shopScope: shop1Id,
      body: {
        name: 'Old Retired Cream',
        sku: 'LHR-OLD-01',
        unit: 'Piece',
        purchasePricePkr: '200.00',
        sellingPricePkr: '400.00',
      },
    });
    assert.equal(p1ArchRes.status, 201, p1ArchRes.text);
    s1ArchivedProductId = p1ArchRes.json.product.id;
    const archRes = await ownerClient.request('POST', `/api/products/${s1ArchivedProductId}/archive`, {
      shopScope: shop1Id,
    });
    assert.equal(archRes.status, 200, archRes.text);

    // Owner creates Product in Shop #2
    const p2Res = await ownerClient.request('POST', '/api/products', {
      shopScope: shop2Id,
      body: {
        name: 'Glow Toner',
        sku: 'ISB-TONER-01',
        brand: 'VelaDerma',
        unit: 'Piece',
        purchasePricePkr: '400.00',
        sellingPricePkr: '950.00',
        openingQty: 5,
        minStockLevel: 2,
      },
    });
    assert.equal(p2Res.status, 201, p2Res.text);
    s2ProductId = p2Res.json.product.id;
  });

  after(async () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      await cleanups[i]!();
    }
  });

  it('Owner All-Shops products and inventory responses include accurate shopId, shopCode, and shopName', async () => {
    const prodRes = await ownerClient.request('GET', '/api/products?status=active&pageSize=50', {
      shopScope: 'all',
    });
    assert.equal(prodRes.status, 200, prodRes.text);
    const lhr = prodRes.json.products.find((p: any) => p.id === s1ProductId);
    const isb = prodRes.json.products.find((p: any) => p.id === s2ProductId);
    assert.ok(lhr && isb, 'Expected products from both shops');
    assert.equal(lhr.shopId, shop1Id);
    assert.equal(lhr.shopCode, shop1Code);
    assert.equal(lhr.shopName, 'Lahore Liberty Branch');
    assert.equal(isb.shopId, shop2Id);
    assert.equal(isb.shopCode, shop2Code);
    assert.equal(isb.shopName, 'Islamabad F-7 Branch');

    const invRes = await ownerClient.request('GET', '/api/inventory?pageSize=50', {
      shopScope: 'all',
    });
    assert.equal(invRes.status, 200, invRes.text);
    const inv1 = invRes.json.items.find((i: any) => i.id === s1ProductId);
    const inv2 = invRes.json.items.find((i: any) => i.id === s2ProductId);
    assert.equal(inv1?.shopName, 'Lahore Liberty Branch');
    assert.equal(inv2?.shopName, 'Islamabad F-7 Branch');
  });

  it('Shopkeeper can edit safe descriptive fields, writes audit trail, and notifies Owner', async () => {
    const patchRes = await sk1Client.request('PATCH', `/api/products/${s1ProductId}`, {
      body: {
        name: 'Hydra Serum 30ml',
        brand: 'VelaDerma Pro',
        barcode: '8901234567890',
        description: 'Updated bottle label text',
      },
    });
    assert.equal(patchRes.status, 200, patchRes.text);
    assert.equal(patchRes.json.product.name, 'Hydra Serum 30ml');
    assert.equal(patchRes.json.product.brand, 'VelaDerma Pro');
    assert.equal(patchRes.json.product.barcode, '8901234567890');
    assert.equal(patchRes.json.product.purchasePricePaisa, undefined, 'Cost must remain redacted');

    await runWithTursoExecution({ client, db }, async () => {
      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'PRODUCT_UPDATED_BY_SHOPKEEPER'))
        .orderBy(desc(auditLogs.id));
      assert.ok(logs.length >= 1, 'Expected PRODUCT_UPDATED_BY_SHOPKEEPER audit log');

      const ownerNotifs = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientUserId, ownerUserId))
        .orderBy(desc(notifications.id));
      const editNotif = ownerNotifs.find(
        (n) =>
          n.title.includes('Shopkeeper Updated Product') &&
          n.message.includes('Usman Liberty Keeper')
      );
      assert.ok(editNotif, 'Expected Owner notification on Shopkeeper safe product edit');
      assert.ok(editNotif.title.includes('Lahore Liberty Branch'));
    });
  });

  it('Shopkeeper is blocked from editing sensitive price/SKU/min-stock fields and triggers critical Owner alert', async () => {
    const attempts = [
      { sellingPricePkr: '9999.00' },
      { purchasePricePkr: '10.00' },
      { sku: 'FAKE-SKU-999' },
      { minStockLevel: 99 },
    ];

    for (const payload of attempts) {
      const res = await sk1Client.request('PATCH', `/api/products/${s1ProductId}`, {
        body: payload,
      });
      assert.equal(res.status, 403, `Expected 403 for ${JSON.stringify(payload)}, got ${res.status}`);
      assert.equal(res.json.error?.code, 'OWNER_ONLY_PRODUCT_FIELD');
    }

    await runWithTursoExecution({ client, db }, async () => {
      const [prod] = await db.select().from(products).where(eq(products.id, s1ProductId));
      assert.equal(prod?.sellingPricePaisa, 120000, 'Selling price must remain unchanged');
      assert.equal(prod?.purchasePricePaisa, initialWacPaisa, 'Purchase price must remain unchanged');
      assert.equal(prod?.sku, 'LHR-SERUM-01', 'SKU must remain unchanged');

      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'SHOPKEEPER_FORBIDDEN_PRODUCT_EDIT'));
      assert.ok(logs.length >= 4, 'Expected audit log for every blocked sensitive edit');

      const ownerNotifs = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientUserId, ownerUserId));
      const secAlert = ownerNotifs.find(
        (n) =>
          n.severity === 'critical' &&
          n.title.includes('Lahore Liberty Branch') &&
          n.title.toLowerCase().includes('blocked')
      );
      assert.ok(secAlert, 'Expected critical security notification to Owner');
    });
  });

  it('Shopkeeper cannot edit archived products or archive/restore active products', async () => {
    const editArchRes = await sk1Client.request('PATCH', `/api/products/${s1ArchivedProductId}`, {
      body: { name: 'Should Not Work' },
    });
    assert.equal(editArchRes.status, 403, editArchRes.text);
    assert.equal(editArchRes.json.error?.code, 'ARCHIVED_PRODUCT_LOCKED');

    const archRes = await sk1Client.request('POST', `/api/products/${s1ProductId}/archive`);
    assert.equal(archRes.status, 403, archRes.text);
    assert.equal(archRes.json.error?.code, 'OWNER_ONLY_ARCHIVE');

    const restoreRes = await sk1Client.request('POST', `/api/products/${s1ArchivedProductId}/restore`);
    assert.equal(restoreRes.status, 403, restoreRes.text);
    assert.equal(restoreRes.json.error?.code, 'OWNER_ONLY_ARCHIVE');

    await runWithTursoExecution({ client, db }, async () => {
      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'SHOPKEEPER_FORBIDDEN_ARCHIVE_ATTEMPT'));
      assert.ok(logs.length >= 2, 'Expected audit logs for blocked archive/restore attempts');
    });
  });

  it('Shopkeeper is blocked from manual_decrease and lost stock reductions', async () => {
    for (const adjType of ['manual_decrease', 'lost']) {
      const res = await sk1Client.request('POST', '/api/inventory/adjustments', {
        body: {
          productId: s1ProductId,
          adjustmentType: adjType,
          quantity: 1,
          reason: 'Trying to reduce silently',
          idempotencyKey: `blocked_${adjType}_${Date.now()}`,
        },
      });
      assert.equal(res.status, 403, `Expected 403 for ${adjType}, got ${res.status}: ${res.text}`);
      assert.equal(res.json.error?.code, 'OWNER_ONLY_STOCK_REDUCTION');
    }

    await runWithTursoExecution({ client, db }, async () => {
      const [bal] = await db
        .select()
        .from(inventoryBalances)
        .where(eq(inventoryBalances.productId, s1ProductId));
      assert.equal(bal?.quantityOnHand, 10, 'Stock quantity must remain untouched');

      const logs = await db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, 'SHOPKEEPER_FORBIDDEN_STOCK_REDUCTION'));
      assert.ok(logs.length >= 2, 'Expected audit logs for blocked stock reductions');
    });
  });

  it('Shopkeeper can add new stock, spoofed unitCostPkr is ignored (WAC preserved), and Owner is always notified even for +2 units', async () => {
    const res = await sk1Client.request('POST', '/api/inventory/adjustments', {
      body: {
        productId: s1ProductId,
        adjustmentType: 'manual_increase',
        quantity: 2,
        unitCostPkr: '9999.00', // spoofed cost attempt
        reason: 'Small morning delivery',
        idempotencyKey: `sk_add_${Date.now()}`,
      },
    });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.newQty, 12);
    assert.equal(res.json.weightedAverageCostPaisa, undefined, 'WAC must be redacted for shopkeeper');
    assert.equal(res.json.unitCostSnapshotPaisa, undefined, 'Unit cost must be redacted for shopkeeper');

    await runWithTursoExecution({ client, db }, async () => {
      const [bal] = await db
        .select()
        .from(inventoryBalances)
        .where(eq(inventoryBalances.productId, s1ProductId));
      assert.equal(bal?.quantityOnHand, 12);
      assert.equal(
        bal?.weightedAverageCostPaisa,
        initialWacPaisa,
        'Spoofed unitCostPkr MUST be ignored so WAC remains PKR 500'
      );

      const moves = await db
        .select()
        .from(inventoryMovements)
        .where(eq(inventoryMovements.productId, s1ProductId))
        .orderBy(desc(inventoryMovements.id));
      const addMove = moves.find((m) => m.movementType === 'manual_increase' && m.quantityChange === 2);
      assert.ok(addMove, 'Expected immutable manual_increase movement row');
      assert.equal(addMove.unitCostSnapshotPaisa, initialWacPaisa);

      const ownerNotifs = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientUserId, ownerUserId))
        .orderBy(desc(notifications.id));
      const stockNotif = ownerNotifs.find(
        (n) =>
          n.message.includes('Usman Liberty Keeper') &&
          n.message.includes('Hydra Serum 30ml') &&
          n.message.includes('+2')
      );
      assert.ok(stockNotif, 'Owner MUST receive notification even for a small +2 unit shopkeeper addition');
    });
  });

  it('DELETE /api/products/[id]/image redacts cost fields for Shopkeeper and alerts Owner', async () => {
    // Seed a dummy image URL on product so removeProductImage runs its full alert path
    await runWithTursoExecution({ client, db }, async () => {
      await db
        .update(products)
        .set({
          imageUrl: '/api/media/products/dummy-image.webp',
          imageStorageKey: 'products/dummy-image.webp',
        })
        .where(eq(products.id, s1ProductId));
    });

    const delRes = await sk1Client.request('DELETE', `/api/products/${s1ProductId}/image`);
    assert.equal(delRes.status, 200, delRes.text);
    assert.equal(delRes.json.product.imageUrl, null);
    assert.equal(delRes.json.product.purchasePricePaisa, undefined, 'Cost must be redacted on image DELETE');
    assert.equal(delRes.json.product.weightedAverageCostPaisa, undefined, 'WAC must be redacted on image DELETE');

    await runWithTursoExecution({ client, db }, async () => {
      const ownerNotifs = await db
        .select()
        .from(notifications)
        .where(eq(notifications.recipientUserId, ownerUserId))
        .orderBy(desc(notifications.id));
      const imgNotif = ownerNotifs.find(
        (n) =>
          n.title.includes('Shopkeeper Removed Image') &&
          n.title.includes('Lahore Liberty Branch')
      );
      assert.ok(imgNotif, 'Expected Owner notification when Shopkeeper removes a product image');
    });
  });
});
