import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import {
  allocateProportionalPaisa,
  calcAmountPaisaForQty,
  calcWeightedAverageCostPaisaDecimal,
  compareQty,
  formatQty,
  parseQuantityStrict,
} from '../src/shared/catalog.ts';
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
      'X-Requested-With': 'VelaCoreDecimalTest',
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

describe('Decimal Quantities End-to-End (3 Decimal Precision)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let client: Client;
  let db: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;
  let ownerClient: TestHttpClient;
  let shopId = 1;

  before(async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-decimal-qty-'));
    const dbFile = path.join(tmpDir, 'decimal.db');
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
    process.env.OWNER_BOOTSTRAP_SECRET = 'decimal-qty-bootstrap-2026';
    cleanups.push(() => {
      if (prevBootSecret === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
      else process.env.OWNER_BOOTSTRAP_SECRET = prevBootSecret;
    });

    const server = await createNextApiHttpServer({ resolveTarget: () => ({ client, db }) });
    cleanups.push(() => server.close());

    ownerClient = new TestHttpClient(server.baseUrl);
    const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Tariq Fabric Owner',
        username: 'owner_decimal',
        email: 'owner.decimal@velacore.pk',
        password: 'DecimalOwner@2026!',
        bootstrapSecret: 'decimal-qty-bootstrap-2026',
        shopName: 'Lahore Silk & Lace',
        contactNumber: '+92 300 6111111',
        shopAddress: 'Anarkali Bazaar, Lahore',
      },
    });
    assert.equal(bootRes.status, 201, bootRes.text);
    shopId = bootRes.json.shop?.id ?? 1;
  });

  after(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('computes exact BigInt milli-unit math and rejects invalid fractional precision', () => {
    assert.equal(parseQuantityStrict('4.25'), 4.25);
    assert.equal(parseQuantityStrict('0.125'), 0.125);
    assert.equal(formatQty(4.25), '4.25');
    assert.equal(formatQty(10.0), '10');
    assert.equal(formatQty(0.125), '0.125');

    assert.throws(() => parseQuantityStrict('1.2345'), /3 decimal places/);
    assert.throws(() => parseQuantityStrict('0', { allowZero: false }), /greater than zero/);

    // 4.25 meters @ PKR 355.00 (35500 paisa) = PKR 1508.75 (150875 paisa) exact
    assert.equal(calcAmountPaisaForQty(35500, 4.25), 150875);
    // 0.125 meters @ PKR 355.00 = 4437.5 -> 4438 paisa
    assert.equal(calcAmountPaisaForQty(35500, 0.125), 4438);
    // Proportional partial refund for 1.25 out of 4.25 = (150875 * 1250) / 4250 = 44375 paisa
    assert.equal(allocateProportionalPaisa(150875, 1.25, 4.25), 44375);

    // Weighted Average Cost across decimal quantities:
    // 8.375 units @ 200.00 (20000 paisa) + 5.5 units @ 240.00 (total 132000 paisa)
    // = (20000 * 8.375 + 132000) / 13.875 = (167500 + 132000) / 13.875 = 21585.585... -> 21586 paisa
    assert.equal(calcWeightedAverageCostPaisaDecimal(8.375, 20000, 5.5, 132000), 21586);
  });

  it('supports decimal quantities across products, POS, purchases, adjustments, returns, stock counts, reports, exports, and accounting health', async () => {
    // 1. Create product with decimal opening stock & thresholds
    const prodRes = await ownerClient.request('POST', '/api/products', {
      shopScope: shopId,
      body: {
        name: 'Organza Lace Roll',
        sku: 'LACE-ORG-01',
        unit: 'Meter',
        purchasePricePkr: '200.00',
        sellingPricePkr: '355.00',
        openingQty: 12.75,
        minStockLevel: 2.5,
        targetStockLevel: 15.25,
      },
    });
    assert.equal(prodRes.status, 201, prodRes.text);
    const productId = prodRes.json.product.id as number;
    assert.equal(compareQty(prodRes.json.product.currentQty, 12.75), 0);
    assert.equal(compareQty(prodRes.json.product.minStockLevel, 2.5), 0);
    assert.equal(compareQty(prodRes.json.product.targetStockLevel, 15.25), 0);

    // Reject 4 decimal places & zero quantity on POS
    const badPrecisionSale = await ownerClient.request('POST', '/api/pos/checkout', {
      shopScope: shopId,
      body: {
        idempotencyKey: `bad-dec-${Date.now()}`,
        items: [{ productId, quantity: 1.2345 }],
        paymentMethod: 'Cash',
        paidAmountPkr: '500.00',
      },
    });
    assert.equal(badPrecisionSale.status, 400);

    const zeroSale = await ownerClient.request('POST', '/api/pos/checkout', {
      shopScope: shopId,
      body: {
        idempotencyKey: `zero-dec-${Date.now()}`,
        items: [{ productId, quantity: 0 }],
        paymentMethod: 'Cash',
        paidAmountPkr: '0',
      },
    });
    assert.equal(zeroSale.status, 400);

    // 2. POS Checkout #1: 4.25 meters @ 355.00 = PKR 1508.75 (150875 paisa)
    const sale1Res = await ownerClient.request('POST', '/api/pos/checkout', {
      shopScope: shopId,
      body: {
        idempotencyKey: `dec-sale1-${Date.now()}`,
        items: [{ productId, quantity: 4.25 }],
        paymentMethod: 'Cash',
        paidAmountPkr: '1508.75',
      },
    });
    assert.equal(sale1Res.status, 201, sale1Res.text);
    const order1Id = sale1Res.json.order.id as number;
    const invoice1Num = sale1Res.json.order.invoiceNumber as string;
    assert.equal(sale1Res.json.order.grandTotalPaisa, 150875);
    assert.equal(compareQty(sale1Res.json.items[0].quantity, 4.25), 0);

    // 3. POS Checkout #2: 0.125 meters @ 355.00 = PKR 44.38 (4438 paisa)
    const sale2Res = await ownerClient.request('POST', '/api/pos/checkout', {
      shopScope: shopId,
      body: {
        idempotencyKey: `dec-sale2-${Date.now()}`,
        items: [{ productId, quantity: 0.125 }],
        paymentMethod: 'Cash',
        paidAmountPkr: '44.38',
      },
    });
    assert.equal(sale2Res.status, 201, sale2Res.text);
    assert.equal(sale2Res.json.order.grandTotalPaisa, 4438);

    // Remaining stock should be 12.75 - 4.25 - 0.125 = 8.375
    const afterSalesProd = await ownerClient.request('GET', `/api/products/${productId}`, {
      shopScope: shopId,
    });
    assert.equal(afterSalesProd.status, 200, afterSalesProd.text);
    assert.equal(compareQty(afterSalesProd.json.product.currentQty, 8.375), 0);

    // 4. Purchase draft + receive 5.5 meters @ 240.00
    const purCreateRes = await ownerClient.request('POST', '/api/purchases', {
      shopScope: shopId,
      body: {
        supplierName: 'Azam Lace Wholesale',
        receiveImmediately: false,
        items: [
          {
            productId,
            quantity: 5.5,
            purchasePricePkr: '240.00',
            discountAmountPkr: '0',
          },
        ],
      },
    });
    assert.equal(purCreateRes.status, 201, purCreateRes.text);
    const purchaseId = purCreateRes.json.purchase.id as number;
    assert.equal(purCreateRes.json.purchase.totalAmountPaisa, 132000);

    const purRcvRes = await ownerClient.request('POST', `/api/purchases/${purchaseId}/receive`, {
      shopScope: shopId,
      body: {
        paidAmountPkr: '1320.00',
        paymentMethod: 'cash',
        idempotencyKey: `dec-rcv-${Date.now()}`,
      },
    });
    assert.equal(purRcvRes.status, 200, purRcvRes.text);

    // Stock = 8.375 + 5.5 = 13.875, WAC = 21586 paisa
    const afterPurProd = await ownerClient.request('GET', `/api/products/${productId}`, {
      shopScope: shopId,
    });
    assert.equal(afterPurProd.status, 200);
    assert.equal(compareQty(afterPurProd.json.product.currentQty, 13.875), 0);
    assert.equal(afterPurProd.json.product.purchasePricePaisa, 24000);
    assert.equal(afterPurProd.json.product.weightedAverageCostPaisa, 21586);

    // 5. Manual stock adjustment +2.75 -> 16.625
    const adjRes = await ownerClient.request('POST', '/api/inventory/adjustments', {
      shopScope: shopId,
      body: {
        productId,
        adjustmentType: 'manual_increase',
        quantity: 2.75,
        reason: 'Found extra 2.75m cut roll',
        idempotencyKey: `dec-adj-${Date.now()}`,
      },
    });
    assert.equal(adjRes.status, 201, adjRes.text);
    const afterAdjProd = await ownerClient.request('GET', `/api/products/${productId}`, {
      shopScope: shopId,
    });
    assert.equal(compareQty(afterAdjProd.json.product.currentQty, 16.625), 0);

    // 6. Partial customer return: 1.25 meters out of 4.25 sold on order1
    const lookupRes = await ownerClient.request(
      'GET',
      `/api/returns/lookup?q=${encodeURIComponent(invoice1Num)}`,
      { shopScope: shopId }
    );
    assert.equal(lookupRes.status, 200, lookupRes.text);
    const orderItemId = lookupRes.json.orders[0].items[0].id as number;

    const retRes = await ownerClient.request('POST', '/api/returns', {
      shopScope: shopId,
      body: {
        idempotencyKey: `dec-ret-${Date.now()}`,
        orderId: order1Id,
        reason: 'Customer changed mind',
        items: [
          {
            orderItemId,
            quantity: 1.25,
            disposition: 'restock',
          },
        ],
        initialRefund: {
          idempotencyKey: `dec-ret-rfd-${Date.now()}`,
          amountPkr: '443.75',
          refundMethod: 'cash',
        },
      },
    });
    assert.equal(retRes.status, 201, retRes.text);
    assert.equal(retRes.json.returnRecord.totalRefundPaisa, 44375);

    // Stock after restock return: 16.625 + 1.25 = 17.875; remaining returnable on order1 = 3
    const lookupAfterRet = await ownerClient.request(
      'GET',
      `/api/returns/lookup?q=${encodeURIComponent(invoice1Num)}`,
      { shopScope: shopId }
    );
    assert.equal(compareQty(lookupAfterRet.json.orders[0].items[0].remainingQty, 3), 0);

    // 7. Physical Stock Count to decimal 9.375
    const scCreate = await ownerClient.request('POST', '/api/inventory/stock-counts', {
      shopScope: shopId,
      body: {
        scopeType: 'custom',
        productIds: [productId],
        notes: 'Decimal fabric measurement audit',
      },
    });
    assert.equal(scCreate.status, 201, scCreate.text);
    const countId = scCreate.json.stockCount.id as number;
    const scDetail = await ownerClient.request('GET', `/api/inventory/stock-counts/${countId}`, {
      shopScope: shopId,
    });
    const scItems = scDetail.json.items as Array<{
      id: number;
      expectedQuantity: number;
      liveProductOnHandQty: number;
    }>;
    assert.ok(scItems.length >= 1, 'Expected at least 1 stock count line');
    const totalExpected = scItems.reduce(
      (sum, item) => parseQuantityStrict(sum + Number(item.expectedQuantity), { allowZero: true }),
      0
    );
    assert.equal(compareQty(totalExpected, 17.875), 0);
    assert.equal(compareQty(scItems[0].liveProductOnHandQty, 17.875), 0);

    const scPatch = await ownerClient.request('PATCH', `/api/inventory/stock-counts/${countId}`, {
      shopScope: shopId,
      body: {
        items: scItems.map((item, idx) => ({
          itemId: item.id,
          countedQuantity: idx === 0 ? 9.375 : 0,
          adjustmentReason: 'Roll trim shrinkage',
        })),
      },
    });
    assert.equal(scPatch.status, 200, scPatch.text);

    const scComplete = await ownerClient.request(
      'POST',
      `/api/inventory/stock-counts/${countId}/complete`,
      {
        shopScope: shopId,
        body: { acknowledgeConcurrentChanges: true },
      }
    );
    assert.equal(scComplete.status, 200, scComplete.text);

    const afterCountProd = await ownerClient.request('GET', `/api/products/${productId}`, {
      shopScope: shopId,
    });
    assert.equal(compareQty(afterCountProd.json.product.currentQty, 9.375), 0);

    // 8. Verify Reports & CSV Exports retain exact decimal values
    const salesReport = await ownerClient.request('GET', '/api/reports/sales?preset=today', {
      shopScope: shopId,
    });
    assert.equal(salesReport.status, 200, salesReport.text);
    assert.equal(compareQty(salesReport.json.summary.unitsSold, 4.375), 0);

    const invReport = await ownerClient.request('GET', '/api/reports/inventory', {
      shopScope: shopId,
    });
    assert.equal(invReport.status, 200, invReport.text);
    assert.equal(compareQty(invReport.json.summary.totalUnits, 9.375), 0);

    const prodCsv = await ownerClient.request('GET', '/api/exports/products', { shopScope: shopId });
    assert.equal(prodCsv.status, 200);
    assert.ok(prodCsv.text.includes('9.375'), `Expected 9.375 in products CSV:\n${prodCsv.text}`);

    const ordersCsv = await ownerClient.request('GET', '/api/exports/orders', { shopScope: shopId });
    assert.equal(ordersCsv.status, 200);
    assert.ok(
      ordersCsv.text.includes('4.25') || ordersCsv.text.includes('1508.75'),
      `Expected decimal sale details in orders CSV:\n${ordersCsv.text}`
    );

    // 9. Accounting Ledger Balance Health must remain zero unbalanced entries
    const healthRes = await ownerClient.request('GET', '/api/accounting/health', {
      shopScope: shopId,
    });
    assert.equal(healthRes.status, 200, healthRes.text);
    assert.equal(healthRes.json.unbalancedEntriesCount ?? 0, 0);
  });
});
