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
  journalEntries,
  journalEntryLines,
  orders,
  payments,
} from '../src/db/sqlite-schema.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { runTursoSchemaMigrations } from '../src/db/turso-migrations.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import { startMockR2Server, type MockR2ServerController } from './helpers/r2-mock-server.ts';
import { pkrToPaisa } from '../src/server/format.ts';
import { computeUdharLateCharge, formatCustomerCnic, shiftKarachiYmd, toKarachiYmd } from '../src/shared/udhar.ts';

interface HttpResponseBox {
  status: number;
  headers: Headers;
  text: string;
  json: any;
}

class UdharHttpClient {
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
      'X-Requested-With': 'VelaCoreUdharTest',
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

describe('Udhar Credit Rules, Customer CNIC Validation & Weekly/Monthly Late Charges', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let client: Client;
  let db: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;

  let ownerClient: UdharHttpClient;
  let sk1Client: UdharHttpClient;
  let sk2Client: UdharHttpClient;

  let ownerUserId = 0;
  let shop1Id = 1;
  let shop2Id = 0;
  let shop1ProdId = 0;
  let shop2ProdId = 0;

  const ownerPassword = 'VelaCore#Master2026!Secret';
  const skPassword = 'VelaCore#Seller2026!Secret';

  before(async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-udhar-'));
    const dbFile = path.join(tmpDir, 'udhar.db');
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
    process.env.OWNER_BOOTSTRAP_SECRET = 'udhar-bootstrap-secret-2026';
    cleanups.push(() => {
      if (prevBootSecret === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
      else process.env.OWNER_BOOTSTRAP_SECRET = prevBootSecret;
    });

    const server = await createNextApiHttpServer({ resolveTarget: () => ({ client, db }) });
    cleanups.push(() => server.close());

    ownerClient = new UdharHttpClient(server.baseUrl);
    sk1Client = new UdharHttpClient(server.baseUrl);
    sk2Client = new UdharHttpClient(server.baseUrl);

    const bootRes = await ownerClient.request('POST', '/api/auth/bootstrap-owner', {
      body: {
        fullName: 'Owner Udhar Master',
        username: 'ownerudhar',
        email: 'owner.udhar@velacore.pk',
        password: ownerPassword,
        bootstrapSecret: 'udhar-bootstrap-secret-2026',
        shopName: 'Lahore Main Branch',
        contactNumber: '03001112233',
        shopAddress: 'Gulberg III, Lahore',
      },
    });
    assert.equal(bootRes.status, 201, bootRes.text);
    ownerUserId = bootRes.json.user.id;
    shop1Id = bootRes.json.user.assignedShopId || 1;

    const tokShop = await ownerClient.confirmAction({
      password: ownerPassword,
      actionType: 'shop_manage',
      entityType: 'shop',
    });
    const s2Res = await ownerClient.request('POST', '/api/owner/shops', {
      headers: { 'X-Owner-Action-Token': tokShop },
      body: {
        name: 'Karachi Clifton Branch',
        city: 'Karachi',
        area: 'Clifton Block 4',
        phone: '+92 321 2223344',
        address: 'Clifton Block 4, Karachi',
      },
    });
    assert.equal(s2Res.status, 201, s2Res.text);
    shop2Id = s2Res.json.shop.id;

    const tempSkPw = 'TempSeller#2026!Pw';
    const sk1Res = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper Lahore',
        username: 'sklahore',
        email: 'sklahore@velacore.pk',
        password: tempSkPw,
        assignedShopId: shop1Id,
      },
    });
    assert.equal(sk1Res.status, 201, sk1Res.text);

    const sk2Res = await ownerClient.request('POST', '/api/owner/sellers', {
      body: {
        fullName: 'Shopkeeper Karachi',
        username: 'skkarachi',
        email: 'skkarachi@velacore.pk',
        password: tempSkPw,
        assignedShopId: shop2Id,
      },
    });
    assert.equal(sk2Res.status, 201, sk2Res.text);

    for (const [cli, ident] of [
      [sk1Client, 'sklahore'],
      [sk2Client, 'skkarachi'],
    ] as const) {
      assert.equal(
        (await cli.request('POST', '/api/auth/login', { body: { identifier: ident, password: tempSkPw } })).status,
        200
      );
      assert.equal(
        (
          await cli.request('POST', '/api/auth/change-password', {
            body: { currentPassword: tempSkPw, newPassword: skPassword },
          })
        ).status,
        200
      );
    }

    // Seed category & products with opening stock in both branches via API
    const cat1Res = await ownerClient.request('POST', '/api/categories', {
      shopScope: shop1Id,
      body: { name: 'Skincare' },
    });
    assert.equal(cat1Res.status, 201, cat1Res.text);
    const p1Res = await ownerClient.request('POST', '/api/products', {
      shopScope: shop1Id,
      body: {
        sku: 'LHR-SER-01',
        name: 'Hydra Serum 30ml',
        categoryId: cat1Res.json.category.id,
        unit: 'Piece',
        purchasePricePkr: 500,
        sellingPricePkr: 1000,
        openingQty: 50,
      },
    });
    assert.equal(p1Res.status, 201, p1Res.text);
    shop1ProdId = p1Res.json.product.id;

    const cat2Res = await ownerClient.request('POST', '/api/categories', {
      shopScope: shop2Id,
      body: { name: 'Skincare' },
    });
    assert.equal(cat2Res.status, 201, cat2Res.text);
    const p2Res = await ownerClient.request('POST', '/api/products', {
      shopScope: shop2Id,
      body: {
        sku: 'KHI-SER-01',
        name: 'Glow Cream 50ml',
        categoryId: cat2Res.json.category.id,
        unit: 'Piece',
        purchasePricePkr: 600,
        sellingPricePkr: 1200,
        openingQty: 50,
      },
    });
    assert.equal(p2Res.status, 201, p2Res.text);
    shop2ProdId = p2Res.json.product.id;
  });

  after(async () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      await cleanups[i]();
    }
  });

  it('computes 15-day free grace period and weekly/monthly percentage charges accurately', () => {
    const sold = '2026-01-01T08:00:00.000Z';
    const day15 = '2026-01-16T08:00:00.000Z';
    const day16 = '2026-01-17T08:00:00.000Z';
    const day23 = '2026-01-24T08:00:00.000Z';
    const day46 = '2026-02-16T08:00:00.000Z';

    const withinGrace = computeUdharLateCharge({
      grandTotalPaisa: 1_000_000, // Rs. 10,000
      paidAmountPaisa: 0,
      soldAt: sold,
      asOfDate: day15,
      policy: { enabled: true, graceDays: 15, frequency: 'weekly', rateBps: 500 },
    });
    assert.equal(withinGrace.daysElapsed, 15);
    assert.equal(withinGrace.graceRemainingDays, 0);
    assert.equal(withinGrace.isOverdue, false);
    assert.equal(withinGrace.calculatedGrossFeePaisa, 0);

    const oneWeekOverdue = computeUdharLateCharge({
      grandTotalPaisa: 1_000_000,
      paidAmountPaisa: 0,
      soldAt: sold,
      asOfDate: day16,
      policy: { enabled: true, graceDays: 15, frequency: 'weekly', rateBps: 500 },
    });
    assert.equal(oneWeekOverdue.overdueDays, 1);
    assert.equal(oneWeekOverdue.overduePeriods, 1);
    assert.equal(oneWeekOverdue.calculatedGrossFeePaisa, 50_000); // Rs. 500 (5%)

    const twoWeeksOverdue = computeUdharLateCharge({
      grandTotalPaisa: 1_000_000,
      paidAmountPaisa: 0,
      soldAt: sold,
      asOfDate: day23,
      policy: { enabled: true, graceDays: 15, frequency: 'weekly', rateBps: 500 },
    });
    assert.equal(twoWeeksOverdue.overdueDays, 8);
    assert.equal(twoWeeksOverdue.overduePeriods, 2);
    assert.equal(twoWeeksOverdue.calculatedGrossFeePaisa, 100_000); // Rs. 1,000 (10%)

    // Full return zeros principal -> zero fee even on day 46
    const fullyReturned = computeUdharLateCharge({
      grandTotalPaisa: 1_000_000,
      returnedAmountPaisa: 1_000_000,
      paidAmountPaisa: 0,
      soldAt: sold,
      asOfDate: day46,
      policy: { enabled: true, graceDays: 15, frequency: 'weekly', rateBps: 500 },
    });
    assert.equal(fullyReturned.isUdhar, false);
    assert.equal(fullyReturned.calculatedGrossFeePaisa, 0);

    // Partial return reduces principal to Rs. 4,000; monthly 10% for 31 overdue days = 2 periods = Rs. 800
    const partialReturnMonthly = computeUdharLateCharge({
      grandTotalPaisa: 1_000_000,
      returnedAmountPaisa: 600_000,
      paidAmountPaisa: 0,
      soldAt: sold,
      asOfDate: day46,
      policy: { enabled: true, graceDays: 15, frequency: 'monthly', rateBps: 1000 },
    });
    assert.equal(partialReturnMonthly.principalRemainingPaisa, 400_000);
    assert.equal(partialReturnMonthly.overdueDays, 31);
    assert.equal(partialReturnMonthly.overduePeriods, 2);
    assert.equal(partialReturnMonthly.calculatedGrossFeePaisa, 80_000);
  });

  it('allows normal cash customers with basic info only, while requiring Phone + 13-digit CNIC for Udhar', async () => {
    // 1. Create a basic cash customer with name only (no phone, no CNIC)
    const cashCustRes = await sk1Client.request('POST', '/api/customers', {
      body: { name: 'Cash Basic Customer' },
    });
    assert.equal(cashCustRes.status, 201, cashCustRes.text);
    const cashCustId = cashCustRes.json.customer.id as number;
    assert.equal(cashCustRes.json.customer.phone, null);
    assert.equal(cashCustRes.json.customer.cnic, null);

    // Paid-in-full checkout for Cash Basic Customer succeeds without phone/CNIC
    const fullSale = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        customerId: cashCustId,
        items: [{ productId: shop1ProdId, quantity: 1 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 1000,
      },
    });
    assert.equal(fullSale.status, 201, fullSale.text);

    // Paid-in-full Walk-in checkout also succeeds
    const walkInCashSale = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        items: [{ productId: shop1ProdId, quantity: 1 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 1000,
      },
    });
    assert.equal(walkInCashSale.status, 201, walkInCashSale.text);

    // 2. Udhar on Walk-in MUST be rejected
    const walkInUdhar = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        items: [{ productId: shop1ProdId, quantity: 2 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 0,
      },
    });
    assert.equal(walkInUdhar.status, 400, walkInUdhar.text);
    assert.equal(
      walkInUdhar.json.errorDetail?.code ?? walkInUdhar.json.error?.code,
      'UDHAR_CONTACT_CNIC_REQUIRED'
    );

    // 3. Udhar on Cash Basic Customer lacking phone & CNIC MUST be rejected
    const missingInfoUdhar = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        customerId: cashCustId,
        items: [{ productId: shop1ProdId, quantity: 2 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 500,
      },
    });
    assert.equal(missingInfoUdhar.status, 400, missingInfoUdhar.text);
    assert.equal(
      missingInfoUdhar.json.errorDetail?.code ?? missingInfoUdhar.json.error?.code,
      'UDHAR_CONTACT_CNIC_REQUIRED'
    );

    // 4. Invalid CNIC (not 13 digits) MUST be rejected by Zod validation
    const invalidCnicRes = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        customerId: cashCustId,
        customerUpdate: { phone: '03009998877', cnic: '42101-123' },
        items: [{ productId: shop1ProdId, quantity: 2 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 0,
      },
    });
    assert.equal(invalidCnicRes.status, 400, invalidCnicRes.text);

    // 5. Completing missing phone + valid 13-digit CNIC via customerUpdate succeeds & saves formatted CNIC
    const updatedUdhar = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        customerId: cashCustId,
        customerUpdate: { phone: '03009998877', cnic: '3520212345671' },
        items: [{ productId: shop1ProdId, quantity: 2 }],
        paymentMethod: 'Cash',
        paidAmountPkr: 0,
      },
    });
    assert.equal(updatedUdhar.status, 201, updatedUdhar.text);
    assert.equal(updatedUdhar.json.order.customerCnicSnapshot, '35202-1234567-1');

    // Duplicate CNIC in SAME shop -> 409 DUPLICATE_CNIC
    const dupCnicSameShop = await sk1Client.request('POST', '/api/customers', {
      body: { name: 'Another Person', phone: '03001119999', cnic: '35202-1234567-1' },
    });
    assert.equal(dupCnicSameShop.status, 409, dupCnicSameShop.text);
    assert.equal(
      dupCnicSameShop.json.code ??
        dupCnicSameShop.json.errorDetail?.code ??
        dupCnicSameShop.json.error?.code,
      'DUPLICATE_CNIC'
    );

    // Same CNIC in DIFFERENT branch (Shop #2) -> allowed cleanly
    const diffBranchUdhar = await sk2Client.request('POST', '/api/pos/checkout', {
      body: {
        newCustomer: {
          name: 'Karachi Credit Buyer',
          phone: '03331234567',
          cnic: '35202-1234567-1',
        },
        items: [{ productId: shop2ProdId, quantity: 5 }], // 5 * 1200 = Rs. 6,000
        paymentMethod: 'Cash',
        paidAmountPkr: 1000, // Rs. 5,000 unpaid Udhar
      },
    });
    assert.equal(diffBranchUdhar.status, 201, diffBranchUdhar.text);
    assert.equal(diffBranchUdhar.json.order.customerCnicSnapshot, '35202-1234567-1');
  });

  it('enforces Owner-only Udhar late charge configuration & applies changes across all branches', async () => {
    // Shopkeeper cannot update global Udhar settings via /api/settings
    const skSettingsPatch = await sk1Client.request('PATCH', '/api/settings', {
      body: {
        udharChargePercent: 10,
        udharChargeFrequency: 'monthly',
      },
    });
    assert.equal(skSettingsPatch.status, 403, skSettingsPatch.text);

    const skOwnerSettingsPatch = await sk1Client.request('PATCH', '/api/owner/settings', {
      body: {
        category: 'udhar',
        udharGraceDays: 15,
        udharChargeFrequency: 'weekly',
        udharChargePercent: 5,
      },
    });
    assert.equal(skOwnerSettingsPatch.status, 403, skOwnerSettingsPatch.text);

    // Owner updates global Udhar charge rate to 10% weekly after 15 days
    const ownerUpdate = await ownerClient.request('PATCH', '/api/owner/settings', {
      body: {
        category: 'udhar',
        udharLateChargeEnabled: true,
        udharGraceDays: 15,
        udharChargeFrequency: 'weekly',
        udharChargePercent: 10,
      },
    });
    assert.equal(ownerUpdate.status, 200, ownerUpdate.text);
    assert.equal(ownerUpdate.json.settings.udharChargePercent, 10);
    assert.equal(ownerUpdate.json.settings.udharGraceDays, 15);

    // Visible to Shopkeepers in both branches immediately
    const sk1Settings = await sk1Client.request('GET', '/api/settings');
    assert.equal(sk1Settings.status, 200);
    assert.equal(sk1Settings.json.settings.udharChargePercent, 10);

    const sk2Settings = await sk2Client.request('GET', '/api/settings');
    assert.equal(sk2Settings.status, 200);
    assert.equal(sk2Settings.json.settings.udharChargePercent, 10);
    assert.equal(sk2Settings.json.settings.udharChargeFrequency, 'weekly');
  });

  it('accrues late fees after 15 days, posts balanced GL (1100 + 4100), preserves immutable invoice, and keeps fee waiver Owner-only', async () => {
    // Ensure policy is 15 days grace, weekly @ 5% for clean arithmetic
    const policyRes = await ownerClient.request('PATCH', '/api/owner/settings', {
      body: {
        category: 'udhar',
        udharLateChargeEnabled: true,
        udharGraceDays: 15,
        udharChargeFrequency: 'weekly',
        udharChargePercent: 5,
      },
    });
    assert.equal(policyRes.status, 200, policyRes.text);

    // Create overdue Udhar order in Shop #1: Rs. 10,000 total, Rs. 0 paid
    const lhrOrderRes = await sk1Client.request('POST', '/api/pos/checkout', {
      body: {
        newCustomer: {
          name: 'Tariq Mahmood',
          phone: '03017778899',
          cnic: formatCustomerCnic('3520198765431'),
        },
        items: [{ productId: shop1ProdId, quantity: 10 }], // 10 * 1000 = Rs. 10,000
        paymentMethod: 'Cash',
        paidAmountPkr: 0,
      },
    });
    assert.equal(lhrOrderRes.status, 201, lhrOrderRes.text);
    const lhrOrderId = lhrOrderRes.json.order.id as number;
    const lhrCustomerId = lhrOrderRes.json.order.customerId as number;

    // Create second overdue Udhar order in Shop #2 for Owner waiver test: Rs. 6,000 total, Rs. 0 paid
    const khiOrderRes = await sk2Client.request('POST', '/api/pos/checkout', {
      body: {
        newCustomer: {
          name: 'Bilal Siddiqui',
          phone: '03457776655',
          cnic: formatCustomerCnic('4210155566671'),
        },
        items: [{ productId: shop2ProdId, quantity: 5 }], // 5 * 1200 = Rs. 6,000
        paymentMethod: 'Cash',
        paidAmountPkr: 0,
      },
    });
    assert.equal(khiOrderRes.status, 201, khiOrderRes.text);
    const khiOrderId = khiOrderRes.json.order.id as number;

    // Backdate both orders by 23 Karachi days (15 grace + 8 overdue = 2 weekly periods @ 5% = 10% late fee)
    const todayYmd = toKarachiYmd(new Date());
    const sold23DaysAgoYmd = shiftKarachiYmd(todayYmd, -23);
    const backdatedDate = new Date(`${sold23DaysAgoYmd}T07:00:00.000Z`);

    await runWithTursoExecution({ client, db }, async () => {
      await db.update(orders).set({ soldAt: backdatedDate }).where(eq(orders.id, lhrOrderId));
      await db.update(orders).set({ soldAt: backdatedDate }).where(eq(orders.id, khiOrderId));
    });

    // Check order detail calculates Rs. 1,000 late fee (2 weekly periods * 5% * 10,000)
    const detailRes = await sk1Client.request('GET', `/api/orders/${lhrOrderId}`);
    assert.equal(detailRes.status, 200, detailRes.text);
    assert.equal(detailRes.json.order.udhar.isOverdue, true);
    assert.equal(detailRes.json.order.udhar.overduePeriods, 2);
    assert.equal(detailRes.json.order.udhar.outstandingLateFeePaisa, pkrToPaisa(1000));
    assert.equal(detailRes.json.order.udhar.totalPayableWithFeePaisa, pkrToPaisa(11000));

    // Customer profile reflects late fee too
    const custDetailRes = await sk1Client.request('GET', `/api/customers/${lhrCustomerId}`);
    assert.equal(custDetailRes.status, 200, custDetailRes.text);
    assert.equal(custDetailRes.json.summary.totalLateFeesDuePaisa, pkrToPaisa(1000));
    assert.equal(custDetailRes.json.summary.totalPayableWithLateFeePaisa, pkrToPaisa(11000));

    // Shopkeeper cannot waive late fee
    const skWaiveAttempt = await sk1Client.request('POST', `/api/orders/${lhrOrderId}/payments`, {
      body: {
        amountPkr: 10000,
        entryType: 'payment',
        paymentMethod: 'Cash',
        waiveLateFee: true,
      },
    });
    assert.equal(skWaiveAttempt.status, 403, skWaiveAttempt.text);

    // Shopkeeper collects full settlement incl. late fee (Rs. 11,000)
    const payRes = await sk1Client.request('POST', `/api/orders/${lhrOrderId}/payments`, {
      body: {
        amountPkr: 11000,
        entryType: 'payment',
        paymentMethod: 'Cash',
      },
    });
    assert.equal(payRes.status, 201, payRes.text);
    assert.equal(payRes.json.paymentStatus, 'paid');
    assert.equal(payRes.json.paidAmountPaisa, pkrToPaisa(10000));
    assert.equal(payRes.json.receipt.remainingBalanceAfterPaisa, 0);
    assert.equal(payRes.json.lateFeePaidNowPaisa, pkrToPaisa(1000));
    assert.equal(payRes.json.outstandingLateFeePaisa, 0);

    // Verify GL entry splits Cash Debit (11,000) = 1100 Credit (10,000) + 4100 Credit (1,000), and invoice snapshot untouched
    await runWithTursoExecution({ client, db }, async () => {
      const [payRow] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, payRes.json.payment.id));
      assert.equal(payRow.lateFeePortionPaisa, pkrToPaisa(1000));

      const [inv] = await db.select().from(invoices).where(eq(invoices.orderId, lhrOrderId));
      assert.equal(inv.grandTotalPaisa, pkrToPaisa(10000));

      const [entry] = await db
        .select()
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.sourceType, 'order_payment'),
            eq(journalEntries.sourceId, String(payRow.id))
          )
        );
      assert.ok(entry);

      const paymentLines = await db
        .select()
        .from(journalEntryLines)
        .where(eq(journalEntryLines.journalEntryId, entry.id));
      const totalDr = paymentLines.reduce((s, l) => s + l.debitPaisa, 0);
      const totalCr = paymentLines.reduce((s, l) => s + l.creditPaisa, 0);
      assert.equal(totalDr, totalCr);
      assert.equal(totalDr, pkrToPaisa(11000));
      assert.ok(
        paymentLines.some(
          (l) => l.accountCodeSnapshot === '4100' && l.creditPaisa === pkrToPaisa(1000)
        )
      );
      assert.ok(
        paymentLines.some(
          (l) => l.accountCodeSnapshot === '1100' && l.creditPaisa === pkrToPaisa(10000)
        )
      );
    });

    // Owner waives accrued late fee on Shop #2 order & settles Rs. 6,000 principal
    const ownerWaivePay = await ownerClient.request('POST', `/api/orders/${khiOrderId}/payments`, {
      shopScope: shop2Id,
      body: {
        amountPkr: 6000,
        entryType: 'payment',
        paymentMethod: 'Cash',
        waiveLateFee: true,
      },
    });
    assert.equal(ownerWaivePay.status, 201, ownerWaivePay.text);
    assert.equal(ownerWaivePay.json.paymentStatus, 'paid');
    assert.equal(ownerWaivePay.json.udharFeeWaivedPaisa, pkrToPaisa(600)); // 2 * 5% * 6000 = 600
    assert.equal(ownerWaivePay.json.lateFeePaidNowPaisa, 0);
    assert.equal(ownerWaivePay.json.outstandingLateFeePaisa, 0);
  });
});
