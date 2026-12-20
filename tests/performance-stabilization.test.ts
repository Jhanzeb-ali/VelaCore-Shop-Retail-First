import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createClient, type Client } from '@libsql/client';
import { eq } from 'drizzle-orm';
import {
  ALL_EXPECTED_SCHEMA_INDEXES,
  ALL_EXPECTED_SCHEMA_TABLES,
  EXPECTED_SCHEMA_VERSION,
  EXPECTED_SCHEMA_VERSION_KEY,
  SCHEMA_MIGRATION_BATCH_KEY,
} from '../src/db/sqlite-init.ts';
import {
  SQLITE_BUSINESS_DDL_STATEMENTS,
} from '../src/db/sqlite-ddl.ts';
import { TURSO_FOUNDATION_DDL_STATEMENTS } from '../src/db/turso-schema.ts';
import {
  checkTursoSchemaReadiness,
  runTursoSchemaMigrations,
} from '../src/db/turso-migrations.ts';
import {
  closeTursoClient,
  createTursoConnection,
  invalidateTursoReadinessCache,
} from '../src/db/turso.ts';
import { runInRuntimeTransaction, runWithTursoExecution } from '../src/db/runtime.ts';
import {
  categories,
  customers,
  expenses,
  inventoryBalances,
  inventoryBatches,
  orderItems,
  orders,
  payments,
  products,
  purchasePayments,
  returnItems,
  returns,
  sessions,
  shops,
  stockCounts,
  stockPurchases,
  suppliers,
  users,
} from '../src/db/sqlite-schema.ts';
import {
  createSessionRecord,
  lookupActiveSessionByToken,
  resetSessionTouchCache,
  revokeSessionByHash,
} from '../src/server/lib/auth/session.ts';
import {
  ensureLegacyStockBatches,
  resetLegacyStockBatchThrottle,
} from '../src/server/services/batch.service.ts';
import { getOwnerSummaryAnalytics } from '../src/server/services/analytics.service.ts';
import {
  ensureAccountingDefaults,
  getAccountingOverviewSummary,
  getCashBankOverview,
  getCustomerReceivablesReport,
  getSupplierPayablesReport,
  invalidateAccountingDefaultsCache,
  postOrderPaymentJournalInTx,
  postOrderSaleJournalInTx,
  recordCashBankMovement,
} from '../src/server/services/accounting.service.ts';
import { shiftKarachiDays, todayKarachiYmd } from '../src/server/format.ts';

function createTempDbPath(prefix: string): { filePath: string; url: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const filePath = path.join(dir, 'perf.db');
  return {
    filePath,
    url: `file:${filePath}`,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function instrumentClientSql(client: Client): {
  statements: string[];
  reset: () => void;
  restore: () => void;
} {
  const statements: string[] = [];
  const origExecute = client.execute.bind(client);
  const origBatch = client.batch.bind(client);
  const clientAny = client as unknown as {
    execute: Client['execute'];
    batch: Client['batch'];
  };

  const extractSql = (stmt: unknown) =>
    typeof stmt === 'string'
      ? stmt
      : typeof stmt === 'object' && stmt !== null && 'sql' in stmt
        ? String((stmt as { sql: string }).sql)
        : String(stmt);

  clientAny.execute = ((stmt: unknown, ...rest: unknown[]) => {
    statements.push(extractSql(stmt).trim());
    return (origExecute as (...args: unknown[]) => ReturnType<Client['execute']>)(stmt, ...rest);
  }) as Client['execute'];

  clientAny.batch = ((stmts: unknown, ...rest: unknown[]) => {
    if (Array.isArray(stmts)) {
      for (const s of stmts) statements.push(extractSql(s).trim());
    }
    return (origBatch as (...args: unknown[]) => ReturnType<Client['batch']>)(stmts, ...rest);
  }) as Client['batch'];

  return {
    statements,
    reset: () => {
      statements.length = 0;
    },
    restore: () => {
      clientAny.execute = origExecute;
      clientAny.batch = origBatch;
    },
  };
}

const NEW_V2_INDEXES = [
  'inv_batches_status_expiry_idx',
  'payments_user_received_at_idx',
  'payments_tx_type_received_at_idx',
  'payments_tx_type_order_idx',
  'je_status_entry_date_idx',
] as const;

describe('VelaCore Production Performance Stabilization & Finalization', () => {
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
    resetSessionTouchCache();
    resetLegacyStockBatchThrottle();
    invalidateTursoReadinessCache();
    invalidateAccountingDefaultsCache();
    await closeTursoClient();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
  });

  it('prevents concurrent session lastActivityAt write contention while enforcing expiry and revocation', async () => {
    const tmp = createTempDbPath('velacore-perf-session-');
    cleanups.push(tmp.cleanup);

    const conn = await createTursoConnection({ url: tmp.url });
    try {
      await runTursoSchemaMigrations(conn.client, { holderLabel: 'session-test' });

      await runWithTursoExecution({ client: conn.client, db: conn.completeDb }, async () => {
        const [owner] = await conn.completeDb
          .insert(users)
          .values({
            username: 'sess_owner',
            fullName: 'Session Owner',
            role: 'owner',
          })
          .returning();

        const created = await createSessionRecord({ userId: owner.id, ttlMinutes: 720 });
        const staleDate = new Date(Date.now() - 10 * 60_000);
        await conn.completeDb
          .update(sessions)
          .set({ lastActivityAt: staleDate })
          .where(eq(sessions.tokenHash, created.tokenHash));

        const spy = instrumentClientSql(conn.client);
        try {
          // 9 parallel requests (mirroring Overview initial batch) must produce at most 1 UPDATE sessions
          const results = await Promise.all(
            Array.from({ length: 9 }, () => lookupActiveSessionByToken(created.rawToken))
          );
          for (const res of results) {
            assert.ok(res !== null);
            assert.equal(res.userId, owner.id);
          }
          const updateCount = spy.statements.filter((s) =>
            /^update\s+[`"]?sessions[`"]?/i.test(s)
          ).length;
          assert.equal(
            updateCount,
            1,
            `Expected strictly 1 session activity UPDATE across 9 parallel lookups, got ${updateCount}`
          );

          // Subsequent lookups within the 5-minute activity interval trigger 0 session UPDATEs
          spy.reset();
          const seqResults = await Promise.all([
            lookupActiveSessionByToken(created.rawToken),
            lookupActiveSessionByToken(created.rawToken),
          ]);
          assert.equal(seqResults.filter(Boolean).length, 2);
          const warmUpdates = spy.statements.filter((s) =>
            /^update\s+[`"]?sessions[`"]?/i.test(s)
          ).length;
          assert.equal(warmUpdates, 0);

          // Revocation still blocks immediately
          await revokeSessionByHash(created.tokenHash);
          const afterRevoke = await lookupActiveSessionByToken(created.rawToken);
          assert.equal(afterRevoke, null);

          // Expiry still blocks immediately
          const expSession = await createSessionRecord({ userId: owner.id, ttlMinutes: 720 });
          await conn.completeDb
            .update(sessions)
            .set({ expiresAt: new Date(Date.now() - 60_000) })
            .where(eq(sessions.tokenHash, expSession.tokenHash));
          const afterExpiry = await lookupActiveSessionByToken(expSession.rawToken);
          assert.equal(afterExpiry, null);
        } finally {
          spy.restore();
        }
      });
    } finally {
      conn.client.close();
    }
  });

  it('deduplicates dashboard summary & batch queries and preserves exact KPIs, alerts, and filters', async () => {
    const tmp = createTempDbPath('velacore-perf-dashboard-');
    cleanups.push(tmp.cleanup);

    const conn = await createTursoConnection({ url: tmp.url });
    try {
      await runTursoSchemaMigrations(conn.client, { holderLabel: 'dash-test' });

      await runWithTursoExecution({ client: conn.client, db: conn.completeDb }, async () => {
        await ensureAccountingDefaults();

        const [shop] = await conn.completeDb
          .insert(shops)
          .values({
            id: 1,
            code: 'SHP001',
            name: 'Primary Shop',
            normalizedName: 'primary shop',
            address: 'Karachi',
            status: 'active',
            isPrimary: true,
          })
          .returning();

        const [owner, seller] = await conn.completeDb
          .insert(users)
          .values([
            { username: 'dash_owner', fullName: 'Dash Owner', role: 'owner' },
            { username: 'dash_seller', fullName: 'Dash Seller', role: 'seller', assignedShopId: shop.id },
          ])
          .returning();

        const [catA, catB] = await conn.completeDb
          .insert(categories)
          .values([
            { shopId: shop.id, name: 'Electronics', normalizedName: 'electronics', slug: 'electronics' },
            { shopId: shop.id, name: 'Groceries', normalizedName: 'groceries', slug: 'groceries' },
          ])
          .returning();

        const [prodA, prodB, prodOut] = await conn.completeDb
          .insert(products)
          .values([
            {
              shopId: shop.id,
              sku: 'SKU-A',
              name: 'Headphones',
              categoryId: catA.id,
              purchasePricePaisa: 100_00,
              sellingPricePaisa: 180_00,
              currentQty: 20,
              minStockLevel: 5,
              targetStockLevel: 25,
            },
            {
              shopId: shop.id,
              sku: 'SKU-B',
              name: 'Coffee Beans',
              categoryId: catB.id,
              purchasePricePaisa: 50_00,
              sellingPricePaisa: 90_00,
              currentQty: 3,
              minStockLevel: 5,
              targetStockLevel: 15,
            },
            {
              shopId: shop.id,
              sku: 'SKU-OUT',
              name: 'Out Item',
              categoryId: catB.id,
              purchasePricePricePaisa: undefined,
              purchasePricePaisa: 20_00,
              sellingPricePaisa: 40_00,
              currentQty: 0,
              minStockLevel: 3,
              targetStockLevel: 10,
            },
          ].map(({ purchasePricePricePaisa: _ignore, ...row }) => row))
          .returning();

        await conn.completeDb.insert(inventoryBalances).values([
          { shopId: shop.id, productId: prodA.id, quantityOnHand: 20, weightedAverageCostPaisa: 100_00 },
          { shopId: shop.id, productId: prodB.id, quantityOnHand: 3, weightedAverageCostPaisa: 50_00 },
          { shopId: shop.id, productId: prodOut.id, quantityOnHand: 0, weightedAverageCostPaisa: 20_00 },
        ]);

        const todayYmd = todayKarachiYmd();
        const pastYmd = shiftKarachiDays(todayYmd, -10);
        const soonYmd = shiftKarachiDays(todayYmd, 10);

        await conn.completeDb.insert(inventoryBatches).values([
          {
            shopId: shop.id,
            batchNumber: 'B-A-ACT',
            productId: prodA.id,
            initialQuantity: 20,
            remainingQuantity: 15,
            unitCostSnapshotPaisa: 100_00,
            expiryDate: soonYmd,
            status: 'active',
          },
          {
            shopId: shop.id,
            batchNumber: 'B-A-EXP',
            productId: prodA.id,
            initialQuantity: 5,
            remainingQuantity: 5,
            unitCostSnapshotPaisa: 100_00,
            expiryDate: pastYmd,
            status: 'active',
          },
          {
            shopId: shop.id,
            batchNumber: 'B-B-QUAR',
            productId: prodB.id,
            initialQuantity: 3,
            remainingQuantity: 3,
            unitCostSnapshotPaisa: 50_00,
            status: 'quarantined',
          },
        ]);

        const [cust] = await conn.completeDb
          .insert(customers)
          .values({ shopId: shop.id, name: 'Walk-in Buyer', status: 'active' })
          .returning();

        const now = new Date();
        const prevDate = new Date(Date.now() - 10 * 86_400_000);

        // Current period partially paid order by seller
        const [ord1] = await conn.completeDb
          .insert(orders)
          .values({
            shopId: shop.id,
            orderNumber: 'ORD-1',
            invoiceNumber: 'INV-1',
            customerId: cust.id,
            sellerId: seller.id,
            subtotalPaisa: 500_00,
            discountPaisa: 50_00,
            grandTotalPaisa: 450_00,
            paidAmountPaisa: 300_00,
            returnedAmountPaisa: 90_00,
            paymentStatus: 'partial',
            paymentMethodSummary: 'Cash',
            orderStatus: 'completed',
            soldAt: now,
          })
          .returning();

        const [oi1] = await conn.completeDb
          .insert(orderItems)
          .values({
            orderId: ord1.id,
            productId: prodA.id,
            productNameSnapshot: prodA.name,
            skuSnapshot: prodA.sku,
            unitSnapshot: 'Piece',
            categoryIdSnapshot: catA.id,
            categoryNameSnapshot: catA.name,
            quantity: 3,
            unitSellingPricePaisa: 180_00,
            unitPurchaseCostPaisa: 100_00,
            totalCostSnapshotPaisa: 300_00,
            lineSubtotalPaisa: 540_00,
            allocatedDiscountPaisa: 90_00,
            netLineTotalPaisa: 450_00,
          })
          .returning();

        // Previous period paid order by owner
        const [ordPrev] = await conn.completeDb
          .insert(orders)
          .values({
            shopId: shop.id,
            orderNumber: 'ORD-PREV',
            invoiceNumber: 'INV-PREV',
            customerId: cust.id,
            sellerId: owner.id,
            subtotalPaisa: 180_00,
            grandTotalPaisa: 180_00,
            paidAmountPaisa: 180_00,
            paymentStatus: 'paid',
            paymentMethodSummary: 'Bank Transfer',
            orderStatus: 'completed',
            soldAt: prevDate,
          })
          .returning();

        await conn.completeDb.insert(orderItems).values({
          orderId: ordPrev.id,
          productId: prodB.id,
          productNameSnapshot: prodB.name,
          skuSnapshot: prodB.sku,
          unitSnapshot: 'Piece',
          categoryIdSnapshot: catB.id,
          categoryNameSnapshot: catB.name,
          quantity: 2,
          unitSellingPricePaisa: 90_00,
          unitPurchaseCostPaisa: 50_00,
          totalCostSnapshotPaisa: 100_00,
          lineSubtotalPaisa: 180_00,
          netLineTotalPaisa: 180_00,
        });

        await conn.completeDb.insert(payments).values([
          {
            shopId: shop.id,
            paymentNumber: 'PAY-1',
            referenceType: 'order',
            referenceId: ord1.id,
            orderId: ord1.id,
            customerId: cust.id,
            paymentMethod: 'Cash',
            transactionType: 'partial_payment',
            entryType: 'payment',
            amountPaisa: 300_00,
            sellerId: seller.id,
            userId: seller.id,
            receivedAt: now,
          },
          {
            shopId: shop.id,
            paymentNumber: 'PAY-PREV',
            referenceType: 'order',
            referenceId: ordPrev.id,
            orderId: ordPrev.id,
            customerId: cust.id,
            paymentMethod: 'Bank Transfer',
            transactionType: 'sale_payment',
            entryType: 'payment',
            amountPaisa: 180_00,
            sellerId: owner.id,
            userId: owner.id,
            receivedAt: prevDate,
          },
        ]);

        const [ret1] = await conn.completeDb
          .insert(returns)
          .values({
            shopId: shop.id,
            returnNumber: 'RET-1',
            orderId: ord1.id,
            invoiceNumber: ord1.invoiceNumber,
            sellerId: seller.id,
            customerId: cust.id,
            reason: 'defective',
            refundMethod: 'cash',
            refundStatus: 'pending',
            totalRefundPaisa: 90_00,
            refundedAmountPaisa: 0,
            createdAt: now,
          })
          .returning();

        await conn.completeDb.insert(returnItems).values({
          returnId: ret1.id,
          orderItemId: oi1.id,
          productId: prodA.id,
          productNameSnapshot: prodA.name,
          skuSnapshot: prodA.sku,
          unitSnapshot: 'Piece',
          quantity: 1,
          unitSellingPricePaisa: 180_00,
          unitPurchaseCostPaisa: 100_00,
          refundAmountPaisa: 90_00,
          disposition: 'restock',
        });

        await conn.completeDb.insert(stockCounts).values({
          shopId: shop.id,
          countNumber: 'SC-1',
          status: 'in_progress',
          startedBy: owner.id,
        });

        // Concurrent ensureLegacyStockBatches deduplicates to 1 DB check
        resetLegacyStockBatchThrottle();
        const spy = instrumentClientSql(conn.client);
        try {
          await Promise.all([
            ensureLegacyStockBatches(),
            ensureLegacyStockBatches(),
            ensureLegacyStockBatches(),
          ]);
          assert.equal(
            spy.statements.length,
            1,
            `Concurrent ensureLegacyStockBatches should run 1 SQL query, got ${spy.statements.length}`
          );

          // Unfiltered summary (last 30 days)
          resetLegacyStockBatchThrottle();
          spy.reset();
          const summaryAll = await getOwnerSummaryAnalytics({
            preset: 'last30days',
            viewMode: 'transaction_date',
            granularity: 'daily',
            transactionStatus: 'all',
          });
          const queryCountAll = spy.statements.length;
          assert.ok(
            queryCountAll <= 20,
            `Expected <= 20 SQL queries in getOwnerSummaryAnalytics (was ~29), got ${queryCountAll}`
          );

          // Exact math verification
          assert.equal(summaryAll.kpis.grossSalesPaisa, 450_00 + 180_00);
          assert.equal(summaryAll.kpis.returnsPaisa, 90_00);
          assert.equal(summaryAll.kpis.netSalesPaisa, 450_00 + 180_00 - 90_00);
          assert.equal(summaryAll.kpis.paymentsReceivedPaisa, 480_00);
          // Outstanding: ord1 net=450-90=360, paid=300 => 60_00 balance due
          assert.equal(summaryAll.kpis.outstandingCustomerBalancesPaisa, 60_00);
          assert.equal(summaryAll.kpis.unpaidOrdersCount, 1);
          assert.equal(summaryAll.kpis.retainedCogsPaisa, 400_00 - 100_00);
          assert.equal(summaryAll.reconciliation.netSalesReconciles, true);
          assert.equal(summaryAll.reconciliation.grossProfitReconciles, true);
          assert.equal(summaryAll.kpis.expiredBatchesCount, 1);
          assert.equal(summaryAll.kpis.expiringSoonBatchesCount, 1);
          assert.equal(summaryAll.kpis.quarantinedUnitsCount, 3);
          assert.equal(summaryAll.kpis.pendingStockCountsCount, 1);
          assert.ok(summaryAll.alerts.some((a) => a.id.startsWith('expired-batches')));
          assert.ok(summaryAll.alerts.some((a) => a.id.startsWith('outstanding-balances')));
          assert.ok(summaryAll.alerts.some((a) => a.id.startsWith('pending-refunds')));

          // Category + seller filtered summary still keeps shop-wide alerts & filtered KPIs
          spy.reset();
          const summaryFiltered = await getOwnerSummaryAnalytics({
            preset: 'today',
            viewMode: 'original_order',
            granularity: 'daily',
            sellerId: seller.id,
            categoryId: catA.id,
            transactionStatus: 'all',
          });
          assert.ok(spy.statements.length <= 18);
          assert.equal(summaryFiltered.kpis.grossSalesPaisa, 450_00);
          assert.equal(summaryFiltered.kpis.returnsPaisa, 90_00);
          assert.equal(summaryFiltered.kpis.netSalesPaisa, 360_00);
          assert.equal(summaryFiltered.kpis.activeProductsCount, 1);
          assert.equal(summaryFiltered.kpis.quarantinedUnitsCount, 0);
          // Alert still reports shop-wide quarantined batch from catB
          assert.ok(summaryFiltered.alerts.some((a) => a.id.startsWith('quarantined-stock')));
        } finally {
          spy.restore();
        }
      });
    } finally {
      conn.client.close();
    }
  });

  it('matches getAccountingOverviewSummary bit-for-bit against detailed receivables, payables, and cashBank reports without fetching unbounded rows', async () => {
    const tmp = createTempDbPath('velacore-perf-acct-');
    cleanups.push(tmp.cleanup);

    const conn = await createTursoConnection({ url: tmp.url });
    try {
      await runTursoSchemaMigrations(conn.client, { holderLabel: 'acct-overview-test' });

      await runWithTursoExecution({ client: conn.client, db: conn.completeDb }, async () => {
        await ensureAccountingDefaults();

        const [shop] = await conn.completeDb
          .insert(shops)
          .values({
            id: 1,
            code: 'SHP001',
            name: 'Primary Shop',
            normalizedName: 'primary shop',
            address: 'Karachi',
            status: 'active',
            isPrimary: true,
          })
          .returning();

        const [owner] = await conn.completeDb
          .insert(users)
          .values({ username: 'acct_owner', fullName: 'Acct Owner', role: 'owner' })
          .returning();
        const [cust] = await conn.completeDb
          .insert(customers)
          .values({ shopId: shop.id, name: 'Credit Customer', phone: '03001112222', status: 'active' })
          .returning();
        const [sup] = await conn.completeDb
          .insert(suppliers)
          .values({ shopId: shop.id, name: 'Acme Distributors', status: 'active' })
          .returning();

        // 1. Capital opening + account transfer
        await recordCashBankMovement(
          { id: owner.id, role: owner.role, shopId: shop.id },
          {
            movementType: 'opening_balance',
            accountCode: '1000',
            direction: 'inflow',
            amountPkr: 100_000_00,
            reason: 'Initial float',
            idempotencyKey: 'open-1',
          }
        );
        await recordCashBankMovement(
          { id: owner.id, role: owner.role, shopId: shop.id },
          {
            movementType: 'account_transfer',
            accountCode: '1000',
            counterAccountCode: '1010',
            direction: 'outflow',
            amountPkr: 25_000_00,
            reason: 'Bank deposit',
            idempotencyKey: 'xfer-1',
          }
        );

        // 2. Partial order + return + refund payout
        const [ord] = await conn.completeDb
          .insert(orders)
          .values({
            shopId: shop.id,
            orderNumber: 'ORD-A1',
            invoiceNumber: 'INV-A1',
            customerId: cust.id,
            sellerId: owner.id,
            subtotalPaisa: 1000_00,
            grandTotalPaisa: 1000_00,
            paidAmountPaisa: 700_00,
            returnedAmountPaisa: 200_00,
            paymentStatus: 'partial',
            paymentMethodSummary: 'Cash',
            orderStatus: 'completed',
          })
          .returning();

        const [pay1] = await conn.completeDb.insert(payments).values([
          {
            shopId: shop.id,
            paymentNumber: 'PAY-A1',
            referenceType: 'order',
            referenceId: ord.id,
            orderId: ord.id,
            customerId: cust.id,
            paymentMethod: 'Cash',
            transactionType: 'partial_payment',
            entryType: 'payment',
            amountPaisa: 700_00,
            sellerId: owner.id,
            userId: owner.id,
          },
          {
            shopId: shop.id,
            paymentNumber: 'PAY-RF1',
            referenceType: 'return',
            referenceId: 1,
            orderId: ord.id,
            customerId: cust.id,
            paymentMethod: 'Cash',
            transactionType: 'refund',
            entryType: 'refund',
            amountPaisa: 100_00,
            sellerId: owner.id,
            userId: owner.id,
          },
        ]).returning();

        // Post order sale + payment journals inside tx
        await runInRuntimeTransaction(async (tx) => {
          await postOrderSaleJournalInTx(tx, {
            shopId: shop.id,
            orderId: ord.id,
            orderNumber: ord.orderNumber,
            invoiceNumber: ord.invoiceNumber,
            soldAt: new Date(),
            subtotalPaisa: 1000_00,
            discountPaisa: 0,
            extraChargesPaisa: 0,
            grandTotalPaisa: 1000_00,
            totalCogsPaisa: 600_00,
            createdBy: owner.id,
          });
          await postOrderPaymentJournalInTx(tx, {
            shopId: shop.id,
            paymentId: pay1.id,
            paymentNumber: pay1.paymentNumber,
            orderId: ord.id,
            invoiceNumber: ord.invoiceNumber,
            paymentMethod: 'Cash',
            entryType: 'payment',
            transactionType: 'partial_payment',
            amountPaisa: 700_00,
            receivedAt: new Date(),
            createdBy: owner.id,
          });
        });

        // 3. Supplier payable (received + partially paid with reversal)
        const [pur] = await conn.completeDb
          .insert(stockPurchases)
          .values({
            shopId: shop.id,
            purchaseNumber: 'PUR-1',
            supplierId: sup.id,
            supplierName: sup.name,
            subtotalPaisa: 800_00,
            totalAmountPaisa: 800_00,
            paidAmountPaisa: 350_00,
            paymentStatus: 'partial',
            purchaseStatus: 'received',
            createdBy: owner.id,
            receivedBy: owner.id,
            receivedAt: new Date(),
          })
          .returning();

        await conn.completeDb.insert(purchasePayments).values([
          {
            shopId: shop.id,
            paymentNumber: 'PP-1',
            purchaseId: pur.id,
            amountPaisa: 450_00,
            entryType: 'payment',
            paymentMethod: 'Bank Transfer',
            recordedBy: owner.id,
          },
          {
            shopId: shop.id,
            paymentNumber: 'PP-REV',
            purchaseId: pur.id,
            amountPaisa: -100_00,
            entryType: 'reversal',
            paymentMethod: 'Bank Transfer',
            recordedBy: owner.id,
          },
        ]);

        // 4. Unpaid posted expense
        await conn.completeDb.insert(expenses).values({
          shopId: shop.id,
          expenseNumber: 'EXP-U1',
          category: 'Shop Rent',
          description: 'Monthly Rent',
          amountPaisa: 500_00,
          paymentMethod: 'cash',
          paidStatus: 'unpaid',
          paidAmountPaisa: 0,
          status: 'posted',
          createdBy: owner.id,
        });

        // Compare optimized getAccountingOverviewSummary() against detailed reference functions
        const [refReceivables, refPayables, refCashBank] = await Promise.all([
          getCustomerReceivablesReport(),
          getSupplierPayablesReport(),
          getCashBankOverview(),
        ]);

        const spy = instrumentClientSql(conn.client);
        try {
          const overview = await getAccountingOverviewSummary({
            preset: 'last30days',
            granularity: 'daily',
          });

          assert.equal(
            overview.kpis.customerReceivablesPaisa,
            refReceivables.summary.totalReceivablesPaisa
          );
          assert.equal(overview.kpis.customerReceivablesPaisa, 200_00); // (1000-200) - (700-100) = 200_00
          assert.equal(
            overview.kpis.supplierPayablesPaisa,
            refPayables.summary.totalPayablesPaisa
          );
          assert.equal(overview.kpis.supplierPayablesPaisa, 450_00); // 800 - 350 = 450_00
          assert.equal(overview.kpis.cashPositionPaisa, refCashBank.totalCashPositionPaisa);
          assert.deepEqual(overview.cashAccounts, refCashBank.accounts);
          assert.equal(overview.kpis.expensePayablesPaisa, 500_00);
          assert.equal(overview.kpis.unpaidExpensesCount, 1);

          // Confirm overview never fetches raw cash_account_movements/journal_entry_lines LIMIT lists or customers/suppliers lists
          const scannedForbiddenLists = spy.statements.filter(
            (s) =>
              /limit\s+(40|60|25|30)\b/i.test(s) ||
              /from\s+[`"]?(customers|suppliers)[`"]?/i.test(s)
          );
          assert.deepEqual(scannedForbiddenLists, []);
        } finally {
          spy.restore();
        }
      });
    } finally {
      conn.client.close();
    }
  });

  it('upgrades an existing populated v1 database non-destructively to v2 indexes and improves EXPLAIN QUERY PLAN', async () => {
    const tmp = createTempDbPath('velacore-perf-v1v2-');
    cleanups.push(tmp.cleanup);

    const client = createClient({ url: tmp.url, concurrency: 1 });
    try {
      await client.execute('PRAGMA foreign_keys = ON');

      // Apply v1 DDL without the 5 new v2 indexes
      const v1BusinessDdl = SQLITE_BUSINESS_DDL_STATEMENTS.filter(
        (s) => !NEW_V2_INDEXES.some((idx) => s.includes(`\`${idx}\``))
      );
      for (const stmt of [...TURSO_FOUNDATION_DDL_STATEMENTS, ...v1BusinessDdl]) {
        await client.execute(stmt);
      }

      // Record v1 metadata + insert real user row to verify data preservation
      await client.execute({
        sql: `
          INSERT INTO migration_metadata (
            migration_batch_key, table_name, dependency_order, status,
            source_row_count, migrated_row_count, batch_size, attempt_count,
            target_checksum_sha256, checksum_verified, started_at, completed_at, updated_at
          ) VALUES (?, 'v001_complete_schema', 1, 'verified', 52, 52, 1, 1, 'legacy-v1', 1, '2026-01-01', '2026-01-01', '2026-01-01')
        `,
        args: [SCHEMA_MIGRATION_BATCH_KEY],
      });
      await client.execute(
        "INSERT INTO users (username, full_name, role) VALUES ('legacy_owner', 'Legacy Owner', 'owner')"
      );

      // v1 DB fails v2 readiness check cleanly without auto-mutating
      const preCheck = await checkTursoSchemaReadiness(client);
      assert.equal(preCheck.ready, false);
      assert.equal(preCheck.tablesReady, true);
      assert.equal(preCheck.indexesReady, false);
      assert.equal(preCheck.versionVerified, false);
      assert.deepEqual(new Set(preCheck.missingIndexes), new Set(NEW_V2_INDEXES));

      // Run v2 migration -> applies missing 5 indexes, bumps metadata to v002_perf_indexes, keeps all rows
      const upgradeRes = await runTursoSchemaMigrations(client, { holderLabel: 'v1-to-v2' });
      assert.equal(upgradeRes.applied, true);
      assert.equal(upgradeRes.schemaVersion, EXPECTED_SCHEMA_VERSION);
      assert.equal(upgradeRes.versionKey, EXPECTED_SCHEMA_VERSION_KEY);
      assert.equal(upgradeRes.readiness.ready, true);
      assert.equal(upgradeRes.readiness.existingTablesCount, ALL_EXPECTED_SCHEMA_TABLES.length);
      assert.equal(upgradeRes.readiness.existingIndexesCount, ALL_EXPECTED_SCHEMA_INDEXES.length);

      const userCheck = await client.execute(
        "SELECT username FROM users WHERE username = 'legacy_owner'"
      );
      assert.equal(userCheck.rows.length, 1);

      // Second run is a clean noop
      const secondRun = await runTursoSchemaMigrations(client, { holderLabel: 'v2-noop' });
      assert.equal(secondRun.applied, false);
      assert.equal(secondRun.noop, true);

      // Verify EXPLAIN QUERY PLAN picks the new composite indexes
      const eqp1 = await client.execute(
        "EXPLAIN QUERY PLAN SELECT SUM(amount_paisa) FROM payments WHERE received_at >= 1000 AND received_at <= 2000 AND transaction_type IN ('sale_payment', 'partial_payment')"
      );
      assert.ok(
        eqp1.rows.some((r) => String(r.detail).includes('payments_tx_type_received_at_idx')),
        `Expected payments_tx_type_received_at_idx in plan: ${JSON.stringify(eqp1.rows)}`
      );

      const eqp2 = await client.execute(
        "EXPLAIN QUERY PLAN SELECT SUM(amount_paisa) FROM payments WHERE user_id = 1 AND received_at >= 1000 AND received_at <= 2000 AND transaction_type IN ('sale_payment', 'partial_payment')"
      );
      assert.ok(
        eqp2.rows.some((r) => String(r.detail).includes('payments_user_received_at_idx')),
        `Expected payments_user_received_at_idx in plan: ${JSON.stringify(eqp2.rows)}`
      );

      const eqp3 = await client.execute(
        "EXPLAIN QUERY PLAN SELECT SUM(amount_paisa) FROM payments WHERE transaction_type IN ('refund', 'store_credit') AND order_id = 1"
      );
      assert.ok(
        eqp3.rows.some((r) => String(r.detail).includes('payments_tx_type_order_idx')),
        `Expected payments_tx_type_order_idx in plan: ${JSON.stringify(eqp3.rows)}`
      );

      const eqp4 = await client.execute(
        "EXPLAIN QUERY PLAN SELECT * FROM journal_entries WHERE status = 'posted' AND entry_date >= 1000 AND entry_date <= 2000 ORDER BY entry_date DESC LIMIT 20"
      );
      assert.ok(
        eqp4.rows.some((r) => String(r.detail).includes('je_status_entry_date_idx')),
        `Expected je_status_entry_date_idx in plan: ${JSON.stringify(eqp4.rows)}`
      );

      const eqp5 = await client.execute(
        "EXPLAIN QUERY PLAN SELECT * FROM inventory_batches WHERE status = 'active' AND remaining_quantity > 0 AND expiry_date >= '2026-12-01' AND expiry_date <= '2026-12-31'"
      );
      assert.ok(
        eqp5.rows.some((r) => String(r.detail).includes('inv_batches_status_expiry_idx')),
        `Expected inv_batches_status_expiry_idx in plan: ${JSON.stringify(eqp5.rows)}`
      );
    } finally {
      client.close();
    }
  });

  it('guards OwnerDashboardPage against preset double-fetch and parallelizes AuthContext startup requests', () => {
    const ownerDashSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/pages/OwnerDashboardPage.tsx'),
      'utf8'
    );
    const authCtxSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/context/AuthContext.tsx'),
      'utf8'
    );

    assert.match(ownerDashSrc, /loading:\s*authLoading/);
    assert.match(ownerDashSrc, /const \[presetInitialized,\s*setPresetInitialized\] = useState<boolean>\(\(\)\s*=>\s*!authLoading\)/);
    assert.match(ownerDashSrc, /if\s*\(!presetInitialized\)\s*return;\s*void loadAll\(\)/);
    assert.match(ownerDashSrc, /requestSeqRef/);

    assert.match(authCtxSrc, /Promise\.allSettled\(\[bootPromise,\s*mePromise\]\)/);
  });
});
