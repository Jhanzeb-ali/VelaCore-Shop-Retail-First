import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  TursoSchemaInitializationError,
  initializeTursoCompleteSchema,
  inspectTursoCompleteSchema,
  provisionCleanTursoDatabase,
} from '../src/db/sqlite-init.ts';
import { SQLITE_EXPECTED_BUSINESS_INDEXES } from '../src/db/sqlite-ddl.ts';
import {
  auditLogs,
  authRateLimits,
  cashAccountMovements,
  categories,
  chartOfAccounts,
  customerNotes,
  customers,
  databaseBackupBlobs,
  databaseBackups,
  expenseCategories,
  expensePayments,
  expenses,
  inventoryBalances,
  inventoryBatches,
  inventoryMovements,
  invoices,
  journalEntries,
  journalEntryLines,
  notificationDeliveryLogs,
  notifications,
  orderItems,
  orders,
  paymentReceipts,
  payments,
  productAlertStates,
  products,
  purchasePayments,
  refunds,
  returnBatchAllocations,
  returnItems,
  returns,
  saleBatchAllocations,
  sessions,
  shopSettings,
  shops,
  SQLITE_BUSINESS_TABLE_NAMES,
  stockPurchaseBatchAllocations,
  stockPurchaseItems,
  stockPurchases,
  suppliers,
  userNotificationPreferences,
  users,
} from '../src/db/sqlite-schema.ts';
import {
  closeTursoClient,
  createTursoConnection,
  ensureTursoCompleteSchemaReady,
} from '../src/db/turso.ts';

function createTempDbPath(prefix: string): { filePath: string; url: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const filePath = path.join(dir, 'phase-c.db');
  return {
    filePath,
    url: `file:${filePath}`,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function saveTursoEnv(): () => void {
  const prevUrl = process.env.TURSO_DATABASE_URL;
  const prevToken = process.env.TURSO_AUTH_TOKEN;
  return () => {
    if (prevUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevUrl;
    if (prevToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevToken;
  };
}

describe('Turso / libSQL 48-Table Business Schema Integration (Phase C)', () => {
  const cleanups: Array<() => void> = [];

  afterEach(async () => {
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

  it('initializes all 52 tables + indexes idempotently, detects incomplete schema, and guards clean provisioning', async () => {
    const restoreEnv = saveTursoEnv();
    const tmp = createTempDbPath('velacore-phase-c-init-');
    cleanups.push(restoreEnv, tmp.cleanup);

    process.env.TURSO_DATABASE_URL = tmp.url;
    delete process.env.TURSO_AUTH_TOKEN;

    const ready = await ensureTursoCompleteSchemaReady();
    assert.equal(ready.inspection.foreignKeysEnabled, true);
    assert.equal(ready.inspection.foundationReady, true);
    assert.equal(ready.inspection.businessReady, true);
    assert.equal(ready.inspection.allReady, true);
    assert.equal(ready.inspection.totalFoundationTables, 4);
    assert.equal(ready.inspection.totalBusinessTables, SQLITE_BUSINESS_TABLE_NAMES.length);
    assert.equal(ready.inspection.missingFoundationTables.length, 0);
    assert.equal(ready.inspection.missingBusinessTables.length, 0);
    assert.equal(ready.inspection.missingFoundationIndexes.length, 0);
    assert.equal(ready.inspection.missingBusinessIndexes.length, 0);
    assert.equal(ready.inspection.existingBusinessIndexesCount, SQLITE_EXPECTED_BUSINESS_INDEXES.length);

    // Idempotent provisioning on empty initialized DB succeeds cleanly
    const cleanProvision = await provisionCleanTursoDatabase(ready.client);
    assert.equal(cleanProvision.nonEmptyBusinessTables.length, 0);
    assert.equal(cleanProvision.inspection.allReady, true);

    // Insert a row and re-run initialization -> row must survive (no destructive DROP TABLE)
    const [owner] = await ready.db
      .insert(users)
      .values({
        username: 'owner_test',
        fullName: 'Owner Test',
        role: 'owner',
      })
      .returning();

    const reinit = await initializeTursoCompleteSchema(ready.client);
    assert.equal(reinit.allReady, true);

    const fetchedUsers = await ready.db.select().from(users).where(eq(users.id, owner.id));
    assert.equal(fetchedUsers.length, 1);
    assert.equal(fetchedUsers[0].username, 'owner_test');

    // Guarded clean provisioning MUST refuse once business data exists
    await assert.rejects(
      () => provisionCleanTursoDatabase(ready.client),
      (err: unknown) =>
        err instanceof TursoSchemaInitializationError && err.code === 'TURSO_DATABASE_NOT_EMPTY'
    );

    // Incomplete schema detection when an expected table/index is missing
    await ready.client.execute('DROP TABLE database_restore_logs');
    const brokenInspection = await inspectTursoCompleteSchema(ready.client);
    assert.equal(brokenInspection.allReady, false);
    assert.deepEqual(brokenInspection.missingBusinessTables, ['database_restore_logs']);
    assert.ok(brokenInspection.missingBusinessIndexes.includes('db_restore_logs_backup_idx'));

    // Re-running initialization heals missing table without losing existing user row
    const healed = await initializeTursoCompleteSchema(ready.client);
    assert.equal(healed.allReady, true);
    const survived = await ready.db.select().from(users).where(eq(users.id, owner.id));
    assert.equal(survived.length, 1);
  });

  it('enforces foreign keys, ON DELETE CASCADE, unique constraints, text PK, and non-autoincrement FK PKs', async () => {
    const tmp = createTempDbPath('velacore-phase-c-constraints-');
    cleanups.push(tmp.cleanup);

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });
    try {
      const hasConstraintError = (err: unknown, pattern: RegExp): boolean => {
        const msg = err instanceof Error ? `${err.message} ${err.cause instanceof Error ? err.cause.message : ''}` : String(err);
        return pattern.test(msg);
      };

      // 1. FK violation rejected
      await assert.rejects(
        () =>
          completeDb.insert(sessions).values({
            tokenHash: 'bad-token-hash',
            userId: 999999,
            expiresAt: new Date(Date.now() + 60_000),
          }),
        (err: unknown) => hasConstraintError(err, /FOREIGN KEY constraint failed/i)
      );

      // 2. Insert parent user + cascaded session + 1:1 non-autoincrement preference row
      const [seller] = await completeDb
        .insert(users)
        .values({
          username: 'seller_one',
          email: 'seller1@velacore.local',
          fullName: 'Seller One',
          role: 'seller',
        })
        .returning();

      await completeDb.insert(sessions).values({
        tokenHash: 'session-hash-1',
        userId: seller.id,
        expiresAt: new Date(Date.now() + 3_600_000),
      });

      await completeDb.insert(userNotificationPreferences).values({
        userId: seller.id,
        inventoryEnabled: true,
        securityEnabled: false,
      });

      const prefs = await completeDb
        .select()
        .from(userNotificationPreferences)
        .where(eq(userNotificationPreferences.userId, seller.id));
      assert.equal(prefs.length, 1);
      assert.equal(prefs[0].inventoryEnabled, true);
      assert.equal(prefs[0].securityEnabled, false);

      // Deleting parent user cascades to sessions and user_notification_preferences
      await completeDb.delete(users).where(eq(users.id, seller.id));
      const remainingSessions = await completeDb.select().from(sessions);
      const remainingPrefs = await completeDb.select().from(userNotificationPreferences);
      assert.equal(remainingSessions.length, 0);
      assert.equal(remainingPrefs.length, 0);

      // 3. Unique constraints rejected
      await completeDb.insert(shops).values({
        id: 1,
        code: 'SHP001',
        name: 'Primary Shop',
        normalizedName: 'primary shop',
        address: 'Karachi',
        status: 'active',
        isPrimary: true,
      });
      await completeDb.insert(categories).values({
        shopId: 1,
        name: 'Beverages',
        normalizedName: 'beverages',
        slug: 'beverages',
      });
      await assert.rejects(
        () =>
          completeDb.insert(categories).values({
            shopId: 1,
            name: 'Beverages Dup',
            normalizedName: 'beverages',
            slug: 'beverages-2',
          }),
        (err: unknown) => hasConstraintError(err, /UNIQUE constraint failed/i)
      );

      // 4. Text primary key on auth_rate_limits
      const resetAt = new Date('2026-12-07T12:00:00.250Z');
      await completeDb.insert(authRateLimits).values({
        key: 'ip:127.0.0.1:login',
        attempts: 3,
        resetAt,
      });
      await assert.rejects(
        () =>
          completeDb.insert(authRateLimits).values({
            key: 'ip:127.0.0.1:login',
            attempts: 1,
            resetAt,
          }),
        (err: unknown) => hasConstraintError(err, /UNIQUE constraint failed|PRIMARY KEY/i)
      );
      const [rateRow] = await completeDb
        .select()
        .from(authRateLimits)
        .where(eq(authRateLimits.key, 'ip:127.0.0.1:login'));
      assert.equal(rateRow.attempts, 3);
      assert.equal(rateRow.resetAt.toISOString(), resetAt.toISOString());

      // 5. Cascade on database_backups -> database_backup_blobs
      const [backup] = await completeDb
        .insert(databaseBackups)
        .values({
          backupNumber: 'BKP-2026-0001',
          storageLocation: 'r2',
          objectKey: 'backups/2026/bkp-1.gz',
          fileSizeBytes: 1048576,
          backupStatus: 'completed',
          verificationStatus: 'verified',
        })
        .returning();

      await completeDb.insert(databaseBackupBlobs).values({
        backupId: backup.id,
        contentEncoding: 'gzip',
        dataBase64: 'H4sIAAAAAAAA/w==',
      });
      await completeDb.delete(databaseBackups).where(eq(databaseBackups.id, backup.id));
      const remainingBlobs = await completeDb.select().from(databaseBackupBlobs);
      assert.equal(remainingBlobs.length, 0);
    } finally {
      client.close();
    }
  });

  it('supports full retail relational workflows, timestamp_ms precision, JSON payloads, booleans, and exact integer paisa arithmetic', async () => {
    const tmp = createTempDbPath('velacore-phase-c-workflow-');
    cleanups.push(tmp.cleanup);

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });

    try {
      const exactTimestamp = new Date('2026-12-07T08:15:30.456Z');

      const [shop] = await completeDb
        .insert(shops)
        .values({
          id: 1,
          code: 'SHP001',
          name: 'VelaCore Flagship',
          normalizedName: 'velacore flagship',
          address: 'Karachi, Pakistan',
          status: 'active',
          isPrimary: true,
        })
        .returning();

      // Settings with JSON defaults & custom array override
      const [settings] = await completeDb
        .insert(shopSettings)
        .values({
          shopId: shop.id,
          shopName: 'VelaCore Flagship',
          paymentMethods: ['Cash', 'Bank Transfer', 'Mobile Wallet'],
          allowNegativeStock: false,
          showSkuOnInvoice: true,
        })
        .returning();
      assert.deepEqual(settings.paymentMethods, ['Cash', 'Bank Transfer', 'Mobile Wallet']);
      assert.equal(settings.allowNegativeStock, false);
      assert.equal(settings.showSkuOnInvoice, true);
      assert.ok(settings.updatedAt instanceof Date);

      // Users, Category, Supplier, Product
      const [owner] = await completeDb
        .insert(users)
        .values({
          username: 'owner_main',
          fullName: 'Amina Owner',
          role: 'owner',
          isActive: true,
        })
        .returning();

      const [category] = await completeDb
        .insert(categories)
        .values({
          shopId: shop.id,
          name: 'Tea & Coffee',
          normalizedName: 'tea & coffee',
          slug: 'tea-coffee',
        })
        .returning();

      const [supplier] = await completeDb
        .insert(suppliers)
        .values({
          shopId: shop.id,
          supplierCode: 'SUP-001',
          name: 'Karachi Roasters',
          normalizedName: 'karachi roasters',
        })
        .returning();

      // Test large exact 64-bit integer paisa values (no float truncation)
      const purchaseCostPaisa = 125_000_50; // Rs 125,000.50 in paisa
      const sellingPricePaisa = 150_000_75; // Rs 150,000.75 in paisa

      const [product] = await completeDb
        .insert(products)
        .values({
          shopId: shop.id,
          sku: 'ESP-PRO-01',
          normalizedSku: 'esp-pro-01',
          name: 'Commercial Espresso Machine',
          categoryId: category.id,
          preferredSupplierId: supplier.id,
          purchasePricePaisa: purchaseCostPaisa,
          sellingPricePaisa,
          currentQty: 10,
          batchTrackingEnabled: true,
          expiryTrackingEnabled: false,
        })
        .returning();
      assert.equal(product.purchasePricePaisa, purchaseCostPaisa);
      assert.equal(product.sellingPricePaisa, sellingPricePaisa);
      assert.equal(product.batchTrackingEnabled, true);
      assert.equal(product.expiryTrackingEnabled, false);

      await completeDb.insert(productAlertStates).values({
        productId: product.id,
        lowStockAlertActive: false,
        outOfStockAlertActive: false,
        alertCycle: 1,
      });

      // Purchasing -> Batches -> Inventory Balance & Movement
      const [purchase] = await completeDb
        .insert(stockPurchases)
        .values({
          shopId: shop.id,
          purchaseNumber: 'PUR-2026-0001',
          supplierId: supplier.id,
          purchaseDate: exactTimestamp,
          subtotalPaisa: purchaseCostPaisa * 10,
          totalAmountPaisa: purchaseCostPaisa * 10,
          paidAmountPaisa: purchaseCostPaisa * 10,
          paymentStatus: 'paid',
          purchaseStatus: 'received',
          createdBy: owner.id,
          receivedBy: owner.id,
          receivedAt: exactTimestamp,
        })
        .returning();

      const [purchaseItem] = await completeDb
        .insert(stockPurchaseItems)
        .values({
          purchaseId: purchase.id,
          productId: product.id,
          quantity: 10,
          purchasePricePaisa: purchaseCostPaisa,
          lineTotalPaisa: purchaseCostPaisa * 10,
        })
        .returning();

      await completeDb.insert(purchasePayments).values({
        shopId: shop.id,
        paymentNumber: 'PPAY-2026-0001',
        purchaseId: purchase.id,
        amountPaisa: purchaseCostPaisa * 10,
        paymentMethod: 'bank_transfer',
        recordedBy: owner.id,
        paidAt: exactTimestamp,
      });

      const [batch] = await completeDb
        .insert(inventoryBatches)
        .values({
          shopId: shop.id,
          batchNumber: 'BATCH-ESP-01',
          productId: product.id,
          purchaseId: purchase.id,
          purchaseItemId: purchaseItem.id,
          supplierId: supplier.id,
          receivedDate: exactTimestamp,
          initialQuantity: 10,
          remainingQuantity: 8,
          unitCostSnapshotPaisa: purchaseCostPaisa,
          createdBy: owner.id,
        })
        .returning();

      await completeDb.insert(stockPurchaseBatchAllocations).values({
        purchaseId: purchase.id,
        purchaseItemId: purchaseItem.id,
        productId: product.id,
        batchId: batch.id,
        batchNumber: batch.batchNumber,
        quantity: 10,
      });

      await completeDb.insert(inventoryBalances).values({
        shopId: shop.id,
        productId: product.id,
        quantityOnHand: 8,
        weightedAverageCostPaisa: purchaseCostPaisa,
        openingStockInitialized: true,
      });

      await completeDb.insert(inventoryMovements).values({
        shopId: shop.id,
        productId: product.id,
        batchId: batch.id,
        batchNumberSnapshot: batch.batchNumber,
        movementType: 'purchase_receive',
        quantityChange: 10,
        previousQty: 0,
        newQty: 10,
        unitCostSnapshotPaisa: purchaseCostPaisa,
        totalCostPaisa: purchaseCostPaisa * 10,
        referenceType: 'stock_purchase',
        referenceId: purchase.id,
        reason: 'Stock received',
        userId: owner.id,
      });

      // Customer + Customer Notes
      const [customer] = await completeDb
        .insert(customers)
        .values({
          shopId: shop.id,
          customerCode: 'CUST-001',
          name: 'Cafe Clifton',
          phone: '03001234567',
          normalizedPhone: '03001234567',
        })
        .returning();

      await completeDb.insert(customerNotes).values({
        customerId: customer.id,
        note: 'Prefers bank transfer receipts via email',
        isPrivate: true,
        relatedProductId: product.id,
        createdBy: owner.id,
      });

      // Order -> Order Item -> Sale Batch Allocation -> Invoice -> Payment -> Receipt
      const orderTotalPaisa = sellingPricePaisa * 2;
      const [order] = await completeDb
        .insert(orders)
        .values({
          shopId: shop.id,
          orderNumber: 'ORD-2026-0001',
          invoiceNumber: 'INV-2026-0001',
          customerId: customer.id,
          sellerId: owner.id,
          subtotalPaisa: orderTotalPaisa,
          grandTotalPaisa: orderTotalPaisa,
          paidAmountPaisa: orderTotalPaisa,
          paymentStatus: 'paid',
          soldAt: exactTimestamp,
        })
        .returning();

      const [orderItem] = await completeDb
        .insert(orderItems)
        .values({
          orderId: order.id,
          productId: product.id,
          productNameSnapshot: product.name,
          skuSnapshot: product.sku,
          unitSnapshot: product.unit,
          quantity: 2,
          unitSellingPricePaisa: sellingPricePaisa,
          unitPurchaseCostPaisa: purchaseCostPaisa,
          totalCostSnapshotPaisa: purchaseCostPaisa * 2,
          lineSubtotalPaisa: orderTotalPaisa,
          netLineTotalPaisa: orderTotalPaisa,
        })
        .returning();

      const [saleBatchAlloc] = await completeDb
        .insert(saleBatchAllocations)
        .values({
          orderId: order.id,
          orderItemId: orderItem.id,
          productId: product.id,
          batchId: batch.id,
          batchNumberSnapshot: batch.batchNumber,
          quantityAllocated: 2,
          unitCostSnapshotPaisa: purchaseCostPaisa,
        })
        .returning();

      const [invoice] = await completeDb
        .insert(invoices)
        .values({
          shopId: shop.id,
          invoiceNumber: order.invoiceNumber,
          orderId: order.id,
          orderNumberSnapshot: order.orderNumber,
          sellerId: owner.id,
          customerId: customer.id,
          shopNameSnapshot: settings.shopName,
          shopAddressSnapshot: settings.shopAddress,
          shopPhoneSnapshot: settings.contactNumber,
          invoiceFooterSnapshot: settings.invoiceFooter,
          returnPolicySnapshot: settings.returnPolicy,
          thankYouMessageSnapshot: settings.thankYouMessage,
          customerNameSnapshot: customer.name,
          sellerNameSnapshot: owner.fullName,
          subtotalPaisa: orderTotalPaisa,
          grandTotalPaisa: orderTotalPaisa,
          paidAtIssuancePaisa: orderTotalPaisa,
          issuedAt: exactTimestamp,
        })
        .returning();

      const [payment] = await completeDb
        .insert(payments)
        .values({
          shopId: shop.id,
          paymentNumber: 'PAY-2026-0001',
          referenceType: 'order',
          referenceId: order.id,
          orderId: order.id,
          customerId: customer.id,
          paymentMethod: 'Bank Transfer',
          transactionType: 'sale_payment',
          amountPaisa: orderTotalPaisa,
          sellerId: owner.id,
          userId: owner.id,
          receivedAt: exactTimestamp,
        })
        .returning();

      await completeDb.insert(paymentReceipts).values({
        shopId: shop.id,
        receiptNumber: 'RCP-2026-0001',
        paymentId: payment.id,
        orderId: order.id,
        invoiceId: invoice.id,
        sellerId: owner.id,
        invoiceNumberSnapshot: invoice.invoiceNumber,
        orderNumberSnapshot: order.orderNumber,
        customerNameSnapshot: customer.name,
        shopNameSnapshot: settings.shopName,
        shopAddressSnapshot: settings.shopAddress,
        shopPhoneSnapshot: settings.contactNumber,
        amountReceivedPaisa: orderTotalPaisa,
        paymentMethod: 'Bank Transfer',
        receivedByNameSnapshot: owner.fullName,
        receivedAt: exactTimestamp,
      });

      // Return -> Return Item -> Return Batch Allocation -> Refund
      const [ret] = await completeDb
        .insert(returns)
        .values({
          shopId: shop.id,
          returnNumber: 'RET-2026-0001',
          orderId: order.id,
          invoiceNumber: order.invoiceNumber,
          sellerId: owner.id,
          customerId: customer.id,
          reason: 'Customer changed mind',
          refundMethod: 'bank_transfer',
          refundStatus: 'refunded',
          totalRefundPaisa: sellingPricePaisa,
          refundedAmountPaisa: sellingPricePaisa,
        })
        .returning();

      const [retItem] = await completeDb
        .insert(returnItems)
        .values({
          returnId: ret.id,
          orderItemId: orderItem.id,
          productId: product.id,
          productNameSnapshot: product.name,
          skuSnapshot: product.sku,
          unitSnapshot: product.unit,
          quantity: 1,
          unitSellingPricePaisa: sellingPricePaisa,
          unitPurchaseCostPaisa: purchaseCostPaisa,
          refundAmountPaisa: sellingPricePaisa,
          disposition: 'restock',
        })
        .returning();

      await completeDb.insert(returnBatchAllocations).values({
        returnId: ret.id,
        returnItemId: retItem.id,
        orderItemId: orderItem.id,
        productId: product.id,
        saleBatchAllocationId: saleBatchAlloc.id,
        batchId: batch.id,
        batchNumberSnapshot: batch.batchNumber,
        quantity: 1,
        disposition: 'restock',
        restockStatus: 'restocked',
      });

      await completeDb.insert(refunds).values({
        shopId: shop.id,
        refundNumber: 'RFND-2026-0001',
        returnId: ret.id,
        orderId: order.id,
        customerId: customer.id,
        amountPaisa: sellingPricePaisa,
        refundMethod: 'bank_transfer',
        processedByUserId: owner.id,
        refundedAt: exactTimestamp,
      });

      // Accounting: Chart of Accounts, Expense Category, Expense, Expense Payment, Journal Entry + Lines, Cash Movement
      const [cashAcct] = await completeDb
        .insert(chartOfAccounts)
        .values({
          code: '1010',
          name: 'Cash in Hand',
          normalizedName: 'cash in hand',
          accountType: 'asset',
          normalBalance: 'debit',
          isSystem: true,
        })
        .returning();

      const [rentAcct] = await completeDb
        .insert(chartOfAccounts)
        .values({
          code: '5010',
          name: 'Shop Rent',
          normalizedName: 'shop rent',
          accountType: 'expense',
          normalBalance: 'debit',
        })
        .returning();

      const [expCat] = await completeDb
        .insert(expenseCategories)
        .values({
          name: 'Utilities & Rent',
          normalizedName: 'utilities & rent',
          accountId: rentAcct.id,
        })
        .returning();

      const [expense] = await completeDb
        .insert(expenses)
        .values({
          shopId: shop.id,
          expenseNumber: 'EXP-2026-0001',
          category: expCat.name,
          categoryId: expCat.id,
          accountId: rentAcct.id,
          description: 'December shop rent',
          amountPaisa: 75_000_00,
          paymentMethod: 'cash',
          paidAmountPaisa: 75_000_00,
          createdBy: owner.id,
          expenseDate: exactTimestamp,
        })
        .returning();

      await completeDb.insert(expensePayments).values({
        shopId: shop.id,
        paymentNumber: 'EPAY-2026-0001',
        expenseId: expense.id,
        amountPaisa: 75_000_00,
        paymentMethod: 'cash',
        accountId: cashAcct.id,
        recordedBy: owner.id,
        paidAt: exactTimestamp,
      });

      const [je] = await completeDb
        .insert(journalEntries)
        .values({
          shopId: shop.id,
          entryNumber: 'JE-2026-0001',
          entryDate: exactTimestamp,
          description: 'Shop rent payment',
          sourceType: 'expense',
          sourceId: String(expense.id),
          sourceEvent: 'posted',
          totalDebitPaisa: 75_000_00,
          totalCreditPaisa: 75_000_00,
          createdBy: owner.id,
        })
        .returning();

      await completeDb.insert(journalEntryLines).values([
        {
          journalEntryId: je.id,
          accountId: rentAcct.id,
          accountCodeSnapshot: rentAcct.code,
          accountNameSnapshot: rentAcct.name,
          debitPaisa: 75_000_00,
          creditPaisa: 0,
          lineOrder: 1,
        },
        {
          journalEntryId: je.id,
          accountId: cashAcct.id,
          accountCodeSnapshot: cashAcct.code,
          accountNameSnapshot: cashAcct.name,
          debitPaisa: 0,
          creditPaisa: 75_000_00,
          lineOrder: 2,
        },
      ]);

      await completeDb.insert(cashAccountMovements).values({
        shopId: shop.id,
        movementNumber: 'CMOV-2026-0001',
        accountId: cashAcct.id,
        counterAccountId: rentAcct.id,
        movementType: 'manual_adjustment',
        direction: 'outflow',
        amountPaisa: 75_000_00,
        reason: 'Rent disbursement',
        journalEntryId: je.id,
        createdBy: owner.id,
      });

      // Notifications & Audit Log JSON round-trip (nested object + explicit null)
      const [notif] = await completeDb
        .insert(notifications)
        .values({
          shopId: shop.id,
          recipientUserId: owner.id,
          title: 'Order Completed',
          message: 'Order ORD-2026-0001 paid in full',
          notificationType: 'sales',
          metadataJson: { orderId: order.id, amountPaisa: orderTotalPaisa },
          deduplicationKey: `sale:${order.id}`,
        })
        .returning();

      await completeDb.insert(notificationDeliveryLogs).values({
        notificationId: notif.id,
        channel: 'in_app',
        status: 'delivered',
      });

      const [auditRow] = await completeDb
        .insert(auditLogs)
        .values({
          userId: owner.id,
          userRole: 'owner',
          action: 'ORDER_CREATED',
          entityType: 'order',
          entityId: String(order.id),
          previousValues: null,
          newValues: { invoiceNumber: order.invoiceNumber, grandTotalPaisa: orderTotalPaisa },
        })
        .returning();

      // Verify exact timestamp_ms millisecond preservation & JSON round-trips
      assert.equal(order.soldAt.getTime(), exactTimestamp.getTime());
      assert.equal(order.soldAt.toISOString(), '2026-12-07T08:15:30.456Z');
      assert.deepEqual(notif.metadataJson, { orderId: order.id, amountPaisa: orderTotalPaisa });
      assert.equal(auditRow.previousValues, null);
      assert.deepEqual(auditRow.newValues, {
        invoiceNumber: 'INV-2026-0001',
        grandTotalPaisa: orderTotalPaisa,
      });

      // Verify Drizzle relational query builder works across converted schema + relations
      const hydratedOrder = await completeDb.query.orders.findFirst({
        where: eq(orders.id, order.id),
        with: {
          customer: true,
          seller: true,
          invoice: true,
          items: true,
          returns: true,
        },
      });
      assert.ok(hydratedOrder);
      assert.equal(hydratedOrder.customer.name, 'Cafe Clifton');
      assert.equal(hydratedOrder.seller.username, 'owner_main');
      assert.equal(hydratedOrder.invoice?.invoiceNumber, 'INV-2026-0001');
      assert.equal(hydratedOrder.items.length, 1);
      assert.equal(hydratedOrder.returns.length, 1);

      const hydratedJe = await completeDb.query.journalEntries.findFirst({
        where: eq(journalEntries.id, je.id),
        with: { lines: true },
      });
      assert.ok(hydratedJe);
      assert.equal(hydratedJe.lines.length, 2);

      const hydratedExpense = await completeDb.query.expenses.findFirst({
        where: eq(expenses.id, expense.id),
        with: { expenseCategory: true, account: true, payments: true },
      });
      assert.ok(hydratedExpense);
      assert.equal(hydratedExpense.payments.length, 1);

      // Verify raw SQLite storage types confirm integer epoch ms & 0/1 booleans
      const rawOrder = await client.execute({
        sql: 'SELECT typeof(sold_at) AS sold_type, grand_total_paisa FROM orders WHERE id = ?',
        args: [order.id],
      });
      assert.equal((rawOrder.rows[0] as Record<string, unknown>).sold_type, 'integer');
      assert.equal(
        Number((rawOrder.rows[0] as Record<string, unknown>).grand_total_paisa),
        orderTotalPaisa
      );
    } finally {
      client.close();
    }
  });
});
