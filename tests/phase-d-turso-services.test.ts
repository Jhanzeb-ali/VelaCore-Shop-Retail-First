import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  assertNoActiveRuntimeTransaction,
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  runWithTursoExecution,
} from '../src/db/runtime.ts';
import {
  TursoConfigError,
  closeTursoClient,
  createTursoConnection,
  getTursoConfigStatus,
} from '../src/db/turso.ts';
import { initializeTursoCompleteSchema } from '../src/db/sqlite-init.ts';
import {
  createValidTestPdfBuffer,
  createValidTestPngBuffer,
  startMockR2Server,
} from './helpers/r2-mock-server.ts';
import {
  getKarachiDateParts,
  nextEntityCode,
  nextSequenceCode,
  pkrToPaisa,
  todayKarachiYmd,
} from '../src/server/format.ts';
import { checkPersistentRateLimit } from '../src/server/lib/auth/rate-limit.ts';
import {
  listActiveSessionsForSecurity,
  lookupActiveSessionByToken,
  revokeSessionByHash,
} from '../src/server/lib/auth/session.ts';
import { withLockLease } from '../src/server/lib/turso/primitives.ts';
import { reportFilterSchema } from '../src/server/lib/validations/reports.ts';
import { updateOwnerSettingsSchema } from '../src/server/lib/validations/settings.ts';
import {
  bootstrapOwner,
  changeUserPassword,
  getBootstrapStatus,
  loginWithPassword,
  logoutSingleSession,
} from '../src/server/services/auth.service.ts';
import {
  createSellerAccount,
  getSellerDetail,
  listSellersWithStats,
  updateSellerAccount,
} from '../src/server/services/seller.service.ts';
import { getOwnerSettingsHub, updateOwnerSettings } from '../src/server/services/settings.service.ts';
import {
  createCategory,
  getCategoryById,
  listCategories,
  setCategoryStatus,
  updateCategory,
} from '../src/server/services/category.service.ts';
import {
  createProduct,
  getProductDetail,
  getProductPriceHistory,
  listProducts,
  removeProductImage,
  setProductStatus,
  updateProduct,
} from '../src/server/services/product.service.ts';
import {
  addSupplierNote,
  createSupplier,
  getSupplierById,
  getSupplierReports,
  listSuppliers,
  setSupplierStatus,
  updateSupplier,
} from '../src/server/services/supplier.service.ts';
import {
  loadAssetBufferForPdf,
  resolveAndReadAuthorizedAsset,
  storeValidatedDocument,
  storeValidatedExpenseAttachment,
  storeValidatedProductImage,
} from '../src/server/services/image.service.ts';
import {
  createPurchase,
  getPurchaseById,
  listPurchasePayments,
  listPurchases,
  receivePurchase,
  recordPurchasePayment,
  updateDraftPurchase,
} from '../src/server/services/purchase.service.ts';
import {
  getBatchAndInventoryReports,
  getBatchDetail,
  getExpirySummaryAndList,
  getReorderSuggestions,
  listBatches,
  quarantineBatch,
  releaseBatchFromQuarantine,
  writeOffBatch,
} from '../src/server/services/batch.service.ts';
import {
  getInventorySummary,
  getProductInventoryDetail,
  listInventory,
  listInventoryMovements,
  recordInventoryAdjustment,
  recordOpeningStock,
} from '../src/server/services/inventory.service.ts';
import {
  cancelStockCount,
  completeStockCount,
  createStockCountSession,
  getStockCountDetail,
  listStockCounts,
  updateStockCountItems,
} from '../src/server/services/stock-count.service.ts';
import {
  addCustomerNote,
  createCustomerRecord,
  getCustomerProfile,
  getCustomerReportsAndInsights,
  listCustomersWithStats,
  mergeCustomers,
  setCustomerStatus,
  updateCustomerRecord,
} from '../src/server/services/customer.service.ts';
import {
  cancelOrder,
  getOrderDetail,
  getPosCatalog,
  getPosCategories,
  listOrders,
  processCheckout,
  recordOrderPayment,
} from '../src/server/services/sales.service.ts';
import {
  getInvoiceDetail,
  getInvoiceSettings,
  getPaymentReceiptDetail,
  listInvoices,
  listPaymentReceipts,
  recordInvoiceReprint,
  updateInvoiceSettings,
} from '../src/server/services/invoice.service.ts';
import {
  generateFinancialStatementPdfBuffer,
  generateInvoicePdfBuffer,
  generatePaymentReceiptPdfBuffer,
} from '../src/server/services/pdf.service.ts';
import {
  createReturn,
  getOrderReturnEligibility,
  getReturnDetail,
  getReturnsDashboardSummary,
  listOrderReturns,
  listReturnRefunds,
  listReturns,
  lookupEligibleOrders,
  recordReturnRefund,
} from '../src/server/services/return.service.ts';
import {
  createExpense,
  createExpenseCategory,
  getExpenseDetail,
  listExpenseCategories,
  listExpenses,
  postDraftExpense,
  recordExpensePayment,
  reverseExpense,
  updateDraftExpense,
  updateExpenseCategory,
} from '../src/server/services/expense.service.ts';
import {
  createChartAccount,
  ensureAccountingDefaults,
  executeControlledAccountingBackfill,
  getAccountingBackfillMaintenanceStatus,
  getAccountingHealthReport,
  getAccountingOverviewSummary,
  getCashBankOverview,
  getCashFlowReport,
  getCustomerReceivablesReport,
  getFinancialProfitAndLoss,
  getSupplierPayablesReport,
  listChartOfAccounts,
  listJournalEntries,
  recordCashBankMovement,
  updateChartAccount,
} from '../src/server/services/accounting.service.ts';
import {
  getOwnerCategoryPerformance,
  getOwnerInventorySummary,
  getOwnerPaymentMethods,
  getOwnerProductPerformance,
  getOwnerProfitSummary,
  getOwnerRecentActivity,
  getOwnerSalesTrends,
  getOwnerSellerDetailAnalytics,
  getOwnerSellerPerformance,
  getOwnerSummaryAnalytics,
  getSellerProductPerformance,
  getSellerRecentActivity,
  getSellerSalesTrends,
  getSellerSummaryAnalytics,
} from '../src/server/services/analytics.service.ts';
import {
  getCategoryPerformanceReportData,
  getCustomerReportData,
  getExpenseReportData,
  getExpiryReportData,
  getInventoryMovementsReportData,
  getInventoryStockReportData,
  getPayablesAgingReportData,
  getPaymentCashReportData,
  getProductPerformanceReportData,
  getProfitLossReportData,
  getPurchaseReportData,
  getReceivablesAgingReportData,
  getRefundsReportData,
  getReportFilterOptions,
  getReturnsReportData,
  getSalesReportData,
  getSellerPerformanceReportData,
  getSupplierReportData,
  getTaxReportStatus,
} from '../src/server/services/report.service.ts';
import { generateReportExport } from '../src/server/services/export.service.ts';
import {
  cleanupNotifications,
  createNotification,
  getShopNotificationSettings,
  getUnreadNotificationCount,
  getUserNotificationPreferences,
  listUserNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
  notifyOwners,
  updateShopNotificationSettings,
  updateUserNotificationPreferences,
} from '../src/server/services/notification.service.ts';
import {
  listScheduledJobRuns,
  runScheduledJob,
} from '../src/server/services/automation.service.ts';
import {
  createPersistentBackup,
  deleteBackupById,
  executeBackupRestoreWorkflow,
  getBackupDownloadArtifact,
  listBackupsAndRestoreLogs,
  verifyBackupById,
} from '../src/server/services/backup.service.ts';
import { getSystemHealthOverview } from '../src/server/services/system-health.service.ts';

function createTempFileDb(prefix: string): { url: string; dir: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbFile = path.join(dir, 'velacore-phase-d.db');
  return {
    url: `file:${dbFile}`,
    dir,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function pngDataUrl(buf: Buffer): string {
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function pdfDataUrl(buf: Buffer): string {
  return `data:application/pdf;base64,${buf.toString('base64')}`;
}

describe('VelaCore Phase D: Complete Business Services Execution on Turso (libSQL)', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    await closeTursoClient();
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('Suite A: fails loudly without silent fallback when Turso env is unset, and executes auth, sellers, settings, and monotonic sequences on Turso', async () => {
    const prevUrl = process.env.TURSO_DATABASE_URL;
    const prevToken = process.env.TURSO_AUTH_TOKEN;
    cleanups.push(async () => {
      await closeTursoClient();
      if (prevUrl === undefined) delete process.env.TURSO_DATABASE_URL;
      else process.env.TURSO_DATABASE_URL = prevUrl;
      if (prevToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
      else process.env.TURSO_AUTH_TOKEN = prevToken;
    });

    await closeTursoClient();
    delete process.env.TURSO_DATABASE_URL;
    delete process.env.TURSO_AUTH_TOKEN;

    assert.equal(getTursoConfigStatus().configured, false);
    assert.throws(
      () => getRuntimeDb(),
      (err: unknown) => err instanceof TursoConfigError && err.code === 'TURSO_NOT_CONFIGURED'
    );

    const tmp = createTempFileDb('velacore-pd-a-');
    cleanups.push(tmp.cleanup);

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });
    cleanups.push(async () => {
      client.close();
    });

    await runWithTursoExecution({ client, db: completeDb }, async () => {

      await assert.rejects(
        () => client.execute('SELECT * FROM non_existent_table_phase_d'),
        /no such table/i
      );

      const preBoot = await getBootstrapStatus();
      assert.equal(preBoot.needsOwnerSetup, true);

      const claimed = await bootstrapOwner(
        {
          fullName: 'Amina Owner',
          username: 'amina_owner',
          email: 'amina@velacore.pk',
          password: 'VelaCore#2026Owner!',
          shopName: 'VelaCore Beauty Studio',
          contactNumber: '+92 300 1112233',
          shopAddress: 'Clifton Block 4, Karachi',
        },
        { userAgent: 'PhaseDTest/1.0', ipAddress: '127.0.0.1' }
      );
      assert.equal(claimed.ok, true);
      if (!claimed.ok) return;

      assert.equal(claimed.user.role, 'owner');
      const activeSession = await lookupActiveSessionByToken(claimed.rawToken);
      assert.ok(activeSession);
      assert.equal(activeSession.userId, claimed.user.id);

      const postBoot = await getBootstrapStatus();
      assert.equal(postBoot.needsOwnerSetup, false);
      assert.equal(postBoot.shopName, 'VelaCore Beauty Studio');

      const dupClaim = await bootstrapOwner(
        {
          fullName: 'Second Owner',
          username: 'second_owner',
          email: 'second@velacore.pk',
          password: 'VelaCore#2026Owner2!',
        },
        { ipAddress: '127.0.0.1' }
      );
      assert.equal(dupClaim.ok, false);

      const r1 = await checkPersistentRateLimit('pd:rate:test', 2, 60_000);
      const r2 = await checkPersistentRateLimit('pd:rate:test', 2, 60_000);
      const r3 = await checkPersistentRateLimit('pd:rate:test', 2, 60_000);
      assert.equal(r1.allowed, true);
      assert.equal(r2.allowed, true);
      assert.equal(r3.allowed, false);

      const sellerCreated = await createSellerAccount(
        { id: claimed.user.id, role: 'owner' },
        {
          fullName: 'Sara Seller',
          username: 'sara_seller',
          email: 'sara@velacore.pk',
          phone: '03009998877',
          password: 'TempPass#2026Seller!',
        },
        '127.0.0.1'
      );
      assert.equal(sellerCreated.ok, true);
      if (!sellerCreated.ok) return;

      const sellerLogin = await loginWithPassword('sara_seller', 'TempPass#2026Seller!', {
        userAgent: 'POS/1.0',
        ipAddress: '127.0.0.1',
      });
      assert.equal(sellerLogin.ok, true);
      if (!sellerLogin.ok) return;

      const pwChanged = await changeUserPassword({
        userId: sellerCreated.seller.id,
        userRole: 'seller',
        username: 'sara_seller',
        currentPassword: 'TempPass#2026Seller!',
        newPassword: 'Permanent#2026Seller!',
        ipAddress: '127.0.0.1',
      });
      assert.equal(pwChanged.ok, true);

      const sessionsList = await listActiveSessionsForSecurity();
      assert.ok(sessionsList.length >= 1);

      const sellersList = await listSellersWithStats('sara');
      assert.equal(sellersList.length, 1);
      const sellerDetail = await getSellerDetail(sellerCreated.seller.id);
      assert.ok(sellerDetail);
      assert.equal(sellerDetail.username, 'sara_seller');

      const sellerUpdated = await updateSellerAccount(
        { id: claimed.user.id, role: 'owner' },
        sellerCreated.seller.id,
        { fullName: 'Sara Senior Seller' },
        '127.0.0.1'
      );
      assert.equal(sellerUpdated.ok, true);

      await logoutSingleSession(
        claimed.user.id,
        'owner',
        crypto.createHash('sha256').update(claimed.rawToken).digest('hex'),
        '127.0.0.1'
      );
      const afterLogout = await lookupActiveSessionByToken(claimed.rawToken);
      assert.equal(afterLogout, null);
      await revokeSessionByHash('non-existent-hash');

      const hub = await getOwnerSettingsHub();
      assert.equal(hub.lockedPolicies.currency, 'PKR');
      const settingsUpd = await updateOwnerSettings(
        { id: claimed.user.id, role: 'owner' },
        updateOwnerSettingsSchema.parse({
          shopName: 'VelaCore Beauty Studio Flagship',
          sellerMaxDiscountPercent: 15,
          refundReminderHours: 48,
        }),
        '127.0.0.1',
        1
      );
      assert.equal(settingsUpd.ok, true);

      const seqCodes = await Promise.all(
        Array.from({ length: 10 }, () =>
          runInRuntimeTransaction((tx) => nextSequenceCode(tx, 'INV', 'invoices', 'invoice_number'))
        )
      );
      assert.equal(new Set(seqCodes).size, 10);
      assert.ok(seqCodes.every((c) => c.startsWith(`INV-${getKarachiDateParts().ymdCompact}-`)));

      const custCodes = await Promise.all(
        Array.from({ length: 5 }, () =>
          runInRuntimeTransaction((tx) =>
            nextEntityCode(tx, 'CUS', 'customers', 'customer_code')
          )
        )
      );
      assert.equal(new Set(custCodes).size, 5);
    });
  });

  it('Suite B: executes categories, products, suppliers, R2 uploads & transaction guards, purchases, batches, inventory, stock counts, and enforces stock concurrency', async () => {
    const mockR2 = await startMockR2Server();
    const restoreR2 = mockR2.applyEnv();
    const tmp = createTempFileDb('velacore-pd-b-');
    cleanups.push(
      () => restoreR2(),
      async () => mockR2.close(),
      tmp.cleanup
    );

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });
    cleanups.push(async () => client.close());

    await runWithTursoExecution({ client, db: completeDb }, async () => {
      const claimed = await bootstrapOwner(
        {
          fullName: 'Owner Catalog',
          username: 'owner_cat',
          email: 'owner.cat@velacore.pk',
          password: 'VelaCore#2026Owner!',
        },
        { ipAddress: '127.0.0.1' }
      );
      assert.equal(claimed.ok, true);
      if (!claimed.ok) return;
      const ownerActor = { id: claimed.user.id, role: 'owner' as const, shopId: 1 };
      const sellerRes = await createSellerAccount(ownerActor, {
        fullName: 'Seller Catalog',
        username: 'seller_cat',
        password: 'VelaCore#2026Seller!',
      });
      assert.equal(sellerRes.ok, true);
      if (!sellerRes.ok) return;
      const sellerActor = {
        id: sellerRes.seller.id,
        role: 'seller' as const,
        shopId: sellerRes.seller.assignedShopId ?? 1,
      };

      await assert.rejects(
        () =>
          runInRuntimeTransaction(async () => {
            assertNoActiveRuntimeTransaction('external_r2_upload');
          }),
        /TursoTransactionGuard|open libSQL write transaction/i
      );

      const pngBuf = createValidTestPngBuffer();
      const uploadedImg = await storeValidatedProductImage({
        actorId: ownerActor.id,
        actorRole: 'owner',
        fileName: 'serum.png',
        declaredMimeType: 'image/png',
        dataBase64: pngDataUrl(pngBuf),
        purpose: 'product',
      });
      assert.equal(uploadedImg.ok, true);
      if (!uploadedImg.ok) return;
      assert.equal(uploadedImg.storageBackend, 'r2');

      const docBuf = createValidTestPdfBuffer();
      const uploadedDoc = await storeValidatedDocument({
        actorId: ownerActor.id,
        actorRole: 'owner',
        fileName: 'coa.pdf',
        declaredMimeType: 'application/pdf',
        dataBase64: pdfDataUrl(docBuf),
      });
      assert.equal(uploadedDoc.ok, true);
      if (!uploadedDoc.ok) return;

      const db = getRuntimeDb();
      const { uploadedAssets } = getRuntimeTables();
      const [assetRow] = await db
        .select()
        .from(uploadedAssets)
        .where(eq(uploadedAssets.storageKey, uploadedImg.storageKey));
      assert.equal(assetRow.dataBase64, null);
      assert.ok(assetRow.r2Url?.startsWith('r2://'));

      const cat = await createCategory(ownerActor, { name: 'Serums & Essences', description: 'Face serums' });
      assert.equal(cat.ok, true);
      if (!cat.ok) return;
      const catList = await listCategories({ q: 'serums', status: 'active', role: 'owner' });
      assert.equal(catList.ok, true);
      if (!catList.ok) return;
      assert.equal(catList.categories.length, 1);
      assert.ok(await getCategoryById(cat.category.id, 'seller'));
      await updateCategory(ownerActor, cat.category.id, { description: 'Active facial serums' });
      await setCategoryStatus(ownerActor, cat.category.id, 'archived');
      await setCategoryStatus(ownerActor, cat.category.id, 'active');

      const sup = await createSupplier(ownerActor, {
        name: 'Glow Labs Pakistan',
        contactPerson: 'Bilal',
        phone: '03001234500',
        city: 'Karachi',
      });
      assert.equal(sup.ok, true);
      if (!sup.ok) return;
      assert.equal((await listSuppliers({ q: 'glow', status: 'active' })).suppliers.length, 1);
      const supDetail = await getSupplierById(sup.supplier.id);
      assert.ok(supDetail && supDetail.supplier.id === sup.supplier.id);
      await addSupplierNote(ownerActor, sup.supplier.id, { noteType: 'general', note: 'Fast delivery' });
      await updateSupplier(ownerActor, sup.supplier.id, { city: 'Lahore' });
      await setSupplierStatus(ownerActor, sup.supplier.id, 'inactive');
      await setSupplierStatus(ownerActor, sup.supplier.id, 'active');
      assert.ok(await getSupplierReports({ preset: 'last30days' }));

      const prod = await createProduct(ownerActor, {
        sku: 'SRM-VITC-30',
        barcode: '890123450001',
        name: 'Vitamin C Brightening Serum 30ml',
        categoryId: cat.category.id,
        brand: 'VelaGlow',
        imageUrl: uploadedImg.url,
        imageStorageKey: uploadedImg.storageKey,
        unit: 'bottle',
        purchasePricePkr: pkrToPaisa(1000),
        sellingPricePkr: pkrToPaisa(1800),
        openingQty: 5,
        minStockLevel: 3,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: true,
        preferredSupplierId: sup.supplier.id,
        openingBatchNumber: 'BATCH-OPEN-1',
        openingExpiryDate: '2028-12-31',
      });
      assert.equal(prod.ok, true);
      if (!prod.ok) return;

      const prodAssetAuth = await resolveAndReadAuthorizedAsset({
        storageKey: uploadedImg.storageKey,
        authUser: null,
      });
      assert.equal(prodAssetAuth.allowed, true);
      const privDocNoAuth = await resolveAndReadAuthorizedAsset({
        storageKey: uploadedDoc.storageKey,
        authUser: null,
      });
      assert.equal(privDocNoAuth.allowed, false);
      const privDocOwner = await resolveAndReadAuthorizedAsset({
        storageKey: uploadedDoc.storageKey,
        authUser: { id: ownerActor.id, role: 'owner' },
      });
      assert.equal(privDocOwner.allowed, true);

      const sellerViewProd = await getProductDetail(prod.product.id, 'seller');
      assert.ok(sellerViewProd);
      assert.equal('purchasePricePaisa' in sellerViewProd.product, false);

      await updateProduct(ownerActor, prod.product.id, {
        sellingPricePkr: pkrToPaisa(1900),
        priceChangeReason: 'Seasonal update',
      });
      const hist = await getProductPriceHistory(prod.product.id);
      assert.ok(hist && hist.priceHistory.length >= 1);
      const prodListRes = await listProducts({ q: 'vitamin', stock: 'all', status: 'active', page: 1, pageSize: 20, role: 'owner' });
      assert.equal(prodListRes.ok, true);
      if (prodListRes.ok) {
        assert.equal(prodListRes.products.length, 1);
      }

      const prod2 = await createProduct(ownerActor, {
        sku: 'MSK-HYD-01',
        name: 'Hydrating Sheet Mask',
        categoryId: cat.category.id,
        unit: 'piece',
        purchasePricePkr: pkrToPaisa(200),
        sellingPricePkr: pkrToPaisa(450),
        openingQty: 0,
        minStockLevel: 5,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: true,
      });
      assert.equal(prod2.ok, true);
      if (!prod2.ok) return;

      const openRes = await recordOpeningStock(ownerActor, {
        productId: prod2.product.id,
        quantity: 10,
        unitCostPkr: pkrToPaisa(200),
        batchNumber: 'MSK-OPEN-01',
        expiryDate: '2027-06-30',
        notes: 'Initial shelf count',
      });
      assert.equal(openRes.ok, true);

      const draftPur = await createPurchase(ownerActor, {
        supplierId: sup.supplier.id,
        supplierInvoiceNumber: 'SUP-INV-101',
        discountAmountPkr: 0,
        additionalExpensesPkr: pkrToPaisa(500),
        paymentMethod: 'cash',
        receiveImmediately: false,
        items: [
          {
            productId: prod.product.id,
            quantity: 10,
            purchasePricePkr: pkrToPaisa(1200),
            discountAmountPkr: 0,
            batches: [{ batchNumber: 'BATCH-PUR-2', quantity: 10, expiryDate: '2027-03-15' }],
          },
        ],
      });
      assert.equal(draftPur.ok, true);
      if (!draftPur.ok) return;

      const updDraft = await updateDraftPurchase(ownerActor, draftPur.purchase.id, {
        notes: 'Updated before receiving',
      });
      assert.equal(updDraft.ok, true);

      const recPur = await receivePurchase(ownerActor, draftPur.purchase.id, {
        paidAmountPkr: pkrToPaisa(5000),
        paymentMethod: 'bank_transfer',
      });
      assert.equal(recPur.ok, true);

      const payPur = await recordPurchasePayment(ownerActor, draftPur.purchase.id, {
        amountPkr: pkrToPaisa(2500),
        entryType: 'payment',
        paymentMethod: 'cash',
      });
      assert.equal(payPur.ok, true);
      const purchasePayments = await listPurchasePayments(draftPur.purchase.id);
      assert.ok(purchasePayments && purchasePayments.length === 2);
      assert.equal((await listPurchases({ purchaseStatus: 'received', paymentStatus: 'all', page: 1, pageSize: 20 })).purchases.length, 1);
      const purDetail = await getPurchaseById(draftPur.purchase.id);
      assert.ok(purDetail && purDetail.purchase.id === draftPur.purchase.id);

      const invSummary = await getInventorySummary();
      assert.ok(invSummary.summary.activeProducts >= 2);
      assert.ok((await listInventory({ stock: 'all', openingStatus: 'all', page: 1, pageSize: 20, role: 'owner' })).items.length >= 2);
      assert.ok(await getProductInventoryDetail(prod.product.id, 'owner'));
      assert.ok((await listInventoryMovements({ movementType: 'all', page: 1, pageSize: 20 })).movements.length >= 2);

      const batchList = await listBatches({ productId: prod.product.id, status: 'all', expiryWindow: 'all', page: 1, pageSize: 20, role: 'owner' });
      assert.ok(batchList.batches.length >= 2);
      const batchId = batchList.batches[0].id;
      assert.ok(await getBatchDetail(batchId, 'owner'));

      const qRes = await quarantineBatch(ownerActor, batchId, { quantity: 1, reason: 'Seal inspection' });
      assert.equal(qRes.ok, true);
      if (!qRes.ok || !('batchId' in qRes)) return;
      const relRes = await releaseBatchFromQuarantine(ownerActor, qRes.batchId, { quantity: 1, reason: 'Passed QA' });
      assert.equal(relRes.ok, true);
      const woRes = await writeOffBatch(ownerActor, batchId, {
        writeOffType: 'damaged',
        quantity: 1,
        reason: 'Broken dropper',
      });
      assert.equal(woRes.ok, true);

      const adjRes = await recordInventoryAdjustment(ownerActor, {
        productId: prod.product.id,
        adjustmentType: 'manual_increase',
        quantity: 2,
        unitCostPkr: pkrToPaisa(1100),
        reason: 'Found extra box in stockroom',
      });
      assert.equal(adjRes.ok, true);

      assert.ok(await getExpirySummaryAndList({ window: 'all', status: 'all', page: 1, pageSize: 20 }));
      assert.ok(await getReorderSuggestions({ urgency: 'all' }));
      assert.ok(await getBatchAndInventoryReports());

      const sc1 = await createStockCountSession(ownerActor, {
        scopeType: 'custom',
        productIds: [prod2.product.id],
        notes: 'Cycle count #1',
      });
      assert.equal(sc1.ok, true);
      if (!sc1.ok) return;
      const scDetail = await getStockCountDetail(sc1.stockCount.id);
      assert.ok(scDetail && scDetail.items.length >= 1);
      if (!scDetail) return;

      const updSc = await updateStockCountItems(ownerActor, sc1.stockCount.id, {
        items: [
          {
            itemId: scDetail.items[0].id,
            countedQuantity: 9,
            adjustmentReason: '1 sample opened',
          },
        ],
      });
      assert.equal(updSc.ok, true);
      const compSc = await completeStockCount(ownerActor, sc1.stockCount.id, {
        acknowledgeConcurrentChanges: true,
      });
      assert.equal(compSc.ok, true);

      const sc2 = await createStockCountSession(ownerActor, { scopeType: 'full' });
      assert.equal(sc2.ok, true);
      if (sc2.ok) {
        const cancSc = await cancelStockCount(ownerActor, sc2.stockCount.id, 'Canceled test session');
        assert.equal(cancSc.ok, true);
      }
      assert.ok((await listStockCounts({})).stockCounts.length >= 2);

      const conn2 = await createTursoConnection({ url: tmp.url, initCompleteSchema: false });
      const [c1, c2] = await (async () => {
        try {
          return await Promise.all([
            processCheckout(sellerActor, {
              items: [{ productId: prod2.product.id, quantity: 6, lineDiscountPkr: 0 }],
              discountPkr: 0,
              extraChargesPkr: 0,
              paymentMethod: 'Cash',
              paidAmountPkr: pkrToPaisa(6 * 450),
            }),
            runWithTursoExecution({ client: conn2.client, db: conn2.completeDb }, () =>
              processCheckout(sellerActor, {
                items: [{ productId: prod2.product.id, quantity: 6, lineDiscountPkr: 0 }],
                discountPkr: 0,
                extraChargesPkr: 0,
                paymentMethod: 'Cash',
                paidAmountPkr: pkrToPaisa(6 * 450),
              })
            ),
          ]);
        } finally {
          conn2.client.close();
        }
      })();
      const successes = [c1, c2].filter((r) => r.ok);
      const failures = [c1, c2].filter((r) => !r.ok);
      assert.equal(successes.length, 1);
      assert.equal(failures.length, 1);

      const prod2After = await getProductDetail(prod2.product.id, 'owner');
      assert.equal(prod2After?.product.currentQty, 3);

      await removeProductImage(ownerActor, prod.product.id);
      await setProductStatus(ownerActor, prod.product.id, 'archived');
    });
  });

  it('Suite C: executes customers, duplicate merge, POS checkout, invoices, receipts, PDF generation with R2 logo, returns, refunds, and return concurrency', async () => {
    const mockR2 = await startMockR2Server();
    const restoreR2 = mockR2.applyEnv();
    const tmp = createTempFileDb('velacore-pd-c-');
    cleanups.push(
      () => restoreR2(),
      async () => mockR2.close(),
      tmp.cleanup
    );

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });
    cleanups.push(async () => client.close());

    await runWithTursoExecution({ client, db: completeDb }, async () => {
      const claimed = await bootstrapOwner(
        {
          fullName: 'Owner CRM',
          username: 'owner_crm',
          email: 'owner.crm@velacore.pk',
          password: 'VelaCore#2026Owner!',
          shopName: 'VelaCore Boutique',
        },
        { ipAddress: '127.0.0.1' }
      );
      assert.equal(claimed.ok, true);
      if (!claimed.ok) return;
      const ownerActor = { id: claimed.user.id, role: 'owner' as const, shopId: 1 };

      const logoUpload = await storeValidatedProductImage({
        actorId: ownerActor.id,
        actorRole: 'owner',
        fileName: 'shop-logo.png',
        declaredMimeType: 'image/png',
        dataBase64: pngDataUrl(createValidTestPngBuffer()),
        purpose: 'logo',
      });
      assert.equal(logoUpload.ok, true);
      if (!logoUpload.ok) return;

      const updInvSettings = await updateInvoiceSettings(ownerActor, {
        shopLogoUrl: logoUpload.url,
        defaultInvoiceLayout: 'modern',
      });
      assert.equal(updInvSettings.ok, true);
      assert.equal((await getInvoiceSettings(1))?.shopLogoUrl, logoUpload.url);

      const loadedLogo = await loadAssetBufferForPdf(logoUpload.url);
      assert.ok(loadedLogo && loadedLogo.buffer.length > 0);

      const cust1 = await createCustomerRecord(ownerActor, {
        name: 'Zainab Khan',
        phone: '03011112222',
        cnic: '42101-1112222-1',
        city: 'Karachi',
      });
      const cust2 = await createCustomerRecord(ownerActor, {
        name: 'Zainab Duplicate',
        phone: '03013334444',
        cnic: '42101-3334444-3',
        city: 'Karachi',
      });
      assert.equal(cust1.ok, true);
      assert.equal(cust2.ok, true);
      if (!cust1.ok || !cust2.ok) return;

      await addCustomerNote(ownerActor, cust1.customer.id, {
        noteType: 'preference',
        note: 'Prefers fragrance-free skincare',
        isPrivate: true,
      });
      await updateCustomerRecord(ownerActor, cust1.customer.id, { city: 'Islamabad' });
      const custList = await listCustomersWithStats(ownerActor, { q: 'zainab', status: 'active', page: 1, pageSize: 20 });
      assert.ok(custList.customers.length >= 1);

      const prod = await createProduct(ownerActor, {
        sku: 'CRM-CLN-01',
        name: 'Gentle Cleanser 150ml',
        unit: 'bottle',
        purchasePricePkr: pkrToPaisa(600),
        sellingPricePkr: pkrToPaisa(1200),
        openingQty: 12,
        minStockLevel: 2,
        batchTrackingEnabled: true,
      });
      assert.equal(prod.ok, true);
      if (!prod.ok) return;

      assert.ok((await getPosCategories()).length >= 0);
      assert.equal((await getPosCatalog({ inStockOnly: true })).length, 1);

      const checkout1 = await processCheckout(ownerActor, {
        customerId: cust2.customer.id,
        items: [{ productId: prod.product.id, quantity: 4, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(2000),
      });
      assert.equal(checkout1.ok, true);
      if (!checkout1.ok) return;
      assert.equal(checkout1.order.paymentStatus, 'partial');

      const merged = await mergeCustomers(ownerActor, {
        sourceCustomerId: cust2.customer.id,
        targetCustomerId: cust1.customer.id,
        confirmMerge: true,
        reason: 'Duplicate profile',
      });
      assert.equal(merged.ok, true);

      const profile = await getCustomerProfile(ownerActor, cust1.customer.id);
      assert.ok(profile && profile.customer.id === cust1.customer.id);
      await setCustomerStatus(ownerActor, cust1.customer.id, 'inactive');
      await setCustomerStatus(ownerActor, cust1.customer.id, 'active');
      assert.ok(await getCustomerReportsAndInsights({ preset: 'last30days' }));

      const pay2 = await recordOrderPayment(ownerActor, checkout1.order.id, {
        amountPkr: pkrToPaisa(2800),
        entryType: 'payment',
        paymentMethod: 'Bank Transfer',
        referenceNumber: 'IBFT-9901',
      });
      assert.equal(pay2.ok, true);

      const ordDetail = await getOrderDetail(ownerActor, checkout1.order.id);
      assert.equal(ordDetail.ok, true);
      if (!ordDetail.ok) return;
      assert.equal(ordDetail.order.paymentStatus, 'paid');
      assert.equal((await listOrders(ownerActor, { preset: 'last30days', paymentStatus: 'all', returnStatus: 'all', orderStatus: 'all', page: 1, pageSize: 20 })).orders.length, 1);

      const invList = await listInvoices(ownerActor, { preset: 'last30days', paymentStatus: 'all', invoiceStatus: 'all', page: 1, pageSize: 20 });
      assert.equal(invList.invoices.length, 1);
      const invDetail = await getInvoiceDetail(ownerActor, { orderId: checkout1.order.id });
      assert.equal(invDetail.ok, true);
      if (!invDetail.ok) return;

      await recordInvoiceReprint(ownerActor, invDetail.invoice.id, { paperSize: 'A4', layout: 'modern' });
      const invPdf = await generateInvoicePdfBuffer(invDetail, 'A4');
      assert.ok(invPdf.subarray(0, 5).toString('utf8') === '%PDF-');
      const invThermalPdf = await generateInvoicePdfBuffer(invDetail, '80mm');
      assert.ok(invThermalPdf.subarray(0, 5).toString('utf8') === '%PDF-');

      const receiptsList = await listPaymentReceipts(ownerActor, { orderId: checkout1.order.id, page: 1, pageSize: 20 });
      assert.ok(receiptsList.receipts.length >= 1);
      const rcpDetail = await getPaymentReceiptDetail(ownerActor, receiptsList.receipts[0].id);
      assert.equal(rcpDetail.ok, true);
      if (rcpDetail.ok) {
        const rcpPdf = await generatePaymentReceiptPdfBuffer(rcpDetail.receipt);
        assert.ok(rcpPdf.subarray(0, 5).toString('utf8') === '%PDF-');
      }

      const eligibleLookup = await lookupEligibleOrders(ownerActor, invDetail.invoice.invoiceNumber);
      assert.ok(eligibleLookup.length >= 1);
      const eligDetail = await getOrderReturnEligibility(ownerActor, checkout1.order.id);
      assert.equal(eligDetail.ok, true);
      if (!eligDetail.ok) return;
      const orderItemId = eligDetail.items[0].id;

      const retConn2 = await createTursoConnection({ url: tmp.url, initCompleteSchema: false });
      const [retA, retB] = await (async () => {
        try {
          return await Promise.all([
            createReturn(ownerActor, {
              orderId: checkout1.order.id,
              reason: 'Customer changed mind',
              items: [{ orderItemId, quantity: 3, disposition: 'restock' }],
            }),
            runWithTursoExecution({ client: retConn2.client, db: retConn2.completeDb }, () =>
              createReturn(ownerActor, {
                orderId: checkout1.order.id,
                reason: 'Customer changed mind',
                items: [{ orderItemId, quantity: 3, disposition: 'restock' }],
              })
            ),
          ]);
        } finally {
          retConn2.client.close();
        }
      })();
      const retSuccesses = [retA, retB].filter((r) => r.ok);
      const retRejects = [retA, retB].filter((r) => !r.ok);
      assert.equal(retSuccesses.length, 1);
      assert.equal(retRejects.length, 1);

      const createdReturn = retSuccesses[0];
      assert.equal(createdReturn.ok, true);
      if (!createdReturn.ok) return;

      const refundRes = await recordReturnRefund(ownerActor, createdReturn.returnRecord.id, {
        amountPkr: pkrToPaisa(3600),
        refundMethod: 'cash',
        notes: 'Full cash refund for returned 3 bottles',
      });
      assert.equal(refundRes.ok, true);
      assert.ok((await listReturnRefunds(ownerActor, createdReturn.returnRecord.id)).ok);
      assert.ok((await listOrderReturns(ownerActor, checkout1.order.id)).ok);
      assert.ok((await getReturnDetail(ownerActor, createdReturn.returnRecord.id)).ok);
      assert.equal((await listReturns(ownerActor, { preset: 'last30days', refundStatus: 'all', page: 1, pageSize: 20 })).returns.length, 1);
      assert.ok(await getReturnsDashboardSummary(ownerActor));

      const checkout2 = await processCheckout(ownerActor, {
        items: [{ productId: prod.product.id, quantity: 1, lineDiscountPkr: 0 }],
        discountPkr: 0,
        extraChargesPkr: 0,
        paymentMethod: 'Cash',
        paidAmountPkr: pkrToPaisa(1200),
      });
      assert.equal(checkout2.ok, true);
      if (checkout2.ok) {
        const canc = await cancelOrder(ownerActor, checkout2.order.id, 'Customer aborted at counter');
        assert.equal(canc.ok, true);
      }
    });
  });

  it('Suite D: executes expenses, double-entry accounting (Debits === Credits), backfill + lock guard, analytics, reports, and CSV/Excel/PDF exports', async () => {
    const mockR2 = await startMockR2Server();
    const restoreR2 = mockR2.applyEnv();
    const tmp = createTempFileDb('velacore-pd-d-');
    cleanups.push(
      () => restoreR2(),
      async () => mockR2.close(),
      tmp.cleanup
    );

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });
    cleanups.push(async () => client.close());

    await runWithTursoExecution({ client, db: completeDb }, async () => {
      const claimed = await bootstrapOwner(
        {
          fullName: 'Owner Finance',
          username: 'owner_fin',
          email: 'owner.fin@velacore.pk',
          password: 'VelaCore#2026Owner!',
        },
        { ipAddress: '127.0.0.1' }
      );
      assert.equal(claimed.ok, true);
      if (!claimed.ok) return;
      const ownerActor = {
        id: claimed.user.id,
        role: 'owner' as const,
        fullName: 'Owner Finance',
        shopId: 1,
      };

      const sellerRes = await createSellerAccount(ownerActor, {
        fullName: 'Seller Finance',
        username: 'seller_fin',
        password: 'VelaCore#2026Seller!',
      });
      assert.equal(sellerRes.ok, true);
      if (!sellerRes.ok) return;

      await ensureAccountingDefaults();

      const coa = await listChartOfAccounts();
      assert.ok(coa.length >= 10);
      const customAcct = await createChartAccount(ownerActor, {
        code: '5910',
        name: 'Packaging & Ribbon',
        accountType: 'expense',
        subType: 'operating_expense',
      });
      assert.equal(customAcct.ok, true);
      if (customAcct.ok) {
        await updateChartAccount(ownerActor, customAcct.account.id, { description: 'Gift wrap supplies' });
      }

      const expCat = await createExpenseCategory(ownerActor, {
        name: 'Shop Utilities',
        accountId: customAcct.ok ? customAcct.account.id : coa[0].id,
      });
      assert.equal(expCat.ok, true);
      if (!expCat.ok) return;
      await updateExpenseCategory(ownerActor, expCat.category.id, { description: 'Electricity & gas' });
      assert.ok((await listExpenseCategories()).length >= 1);

      const expReceipt = await storeValidatedExpenseAttachment({
        actorId: ownerActor.id,
        actorRole: 'owner',
        fileName: 'bill.pdf',
        declaredMimeType: 'application/pdf',
        dataBase64: pdfDataUrl(createValidTestPdfBuffer()),
      });
      assert.equal(expReceipt.ok, true);

      const expDraft = await createExpense(ownerActor, {
        categoryId: expCat.category.id,
        description: 'Monthly power bill',
        amountPkr: pkrToPaisa(15_000),
        paymentMethod: 'Cash',
        status: 'draft',
        attachmentUrl: expReceipt.ok ? expReceipt.url : null,
        attachmentStorageKey: expReceipt.ok ? expReceipt.storageKey : null,
        attachmentName: expReceipt.ok ? expReceipt.fileName : null,
      });
      assert.equal(expDraft.ok, true);
      if (!expDraft.ok) return;

      await updateDraftExpense(ownerActor, expDraft.expense.id, { notes: 'Verified meter reading' });
      const posted = await postDraftExpense(ownerActor, expDraft.expense.id, {
        paidAmountPkr: pkrToPaisa(5000),
        paymentMethod: 'Cash',
      });
      assert.equal(posted.ok, true);
      const paidExp = await recordExpensePayment(ownerActor, expDraft.expense.id, {
        amountPkr: pkrToPaisa(10_000),
        paymentMethod: 'Bank Transfer',
      });
      assert.equal(paidExp.ok, true);
      assert.ok(await getExpenseDetail(expDraft.expense.id));
      assert.equal((await listExpenses({ status: 'all', paidStatus: 'all', preset: 'last30days', page: 1, pageSize: 20 })).expenses.length, 1);

      const exp2 = await createExpense(ownerActor, {
        categoryId: expCat.category.id,
        description: 'Erroneous entry',
        amountPkr: pkrToPaisa(1000),
        paymentMethod: 'Cash',
        status: 'posted',
        paidAmountPkr: pkrToPaisa(1000),
      });
      if (exp2.ok) {
        const rev = await reverseExpense(ownerActor, exp2.expense.id, 'Entered twice');
        assert.equal(rev.ok, true);
      }

      const cashMov = await recordCashBankMovement(ownerActor, {
        movementType: 'owner_capital',
        accountCode: '1000',
        direction: 'inflow',
        amountPkr: pkrToPaisa(50_000),
        reason: 'Owner opening cash float',
      });
      assert.equal(cashMov.ok, true);

      const bankMov = await recordCashBankMovement(ownerActor, {
        movementType: 'owner_capital',
        accountCode: '1010',
        direction: 'inflow',
        amountPkr: pkrToPaisa(50_000),
        reason: 'Owner opening bank balance',
      });
      assert.equal(bankMov.ok, true);

      const cat = await createCategory(ownerActor, { name: 'Lipsticks' });
      assert.equal(cat.ok, true);
      const sup = await createSupplier(ownerActor, { name: 'Beauty Wholesale' });
      assert.equal(sup.ok, true);
      if (!cat.ok || !sup.ok) return;

      const prod = await createProduct(ownerActor, {
        sku: 'LIP-MAT-01',
        name: 'Velvet Matte Lipstick',
        categoryId: cat.category.id,
        unit: 'piece',
        purchasePricePkr: pkrToPaisa(500),
        sellingPricePkr: pkrToPaisa(1200),
        openingQty: 20,
        minStockLevel: 5,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: true,
        openingExpiryDate: '2027-08-01',
        preferredSupplierId: sup.supplier.id,
      });
      assert.equal(prod.ok, true);
      if (!prod.ok) return;

      const sale = await processCheckout(
        { id: sellerRes.seller.id, role: 'seller', shopId: sellerRes.seller.assignedShopId ?? 1 },
        {
          items: [{ productId: prod.product.id, quantity: 3, lineDiscountPkr: 0 }],
          discountPkr: 0,
          extraChargesPkr: 0,
          paymentMethod: 'Cash',
          paidAmountPkr: pkrToPaisa(3600),
        }
      );
      assert.equal(sale.ok, true);

      const health = await getAccountingHealthReport();
      assert.equal(health.overallStatus, 'healthy');
      assert.equal(health.missingPostingsCount, 0);
      assert.equal(
        health.checks.find((c) => c.id === 'balanced_entries')?.status,
        'pass'
      );

      assert.ok(await getCashBankOverview());
      assert.ok(await getCustomerReceivablesReport());
      assert.ok(await getSupplierPayablesReport());
      assert.ok(await getFinancialProfitAndLoss({ preset: 'last30days' }));
      assert.ok(await getCashFlowReport({ preset: 'last30days' }));
      assert.ok(await getAccountingOverviewSummary({ preset: 'last30days', granularity: 'daily' }));
      assert.ok((await listJournalEntries({ sourceType: 'all', status: 'all', preset: 'last30days', page: 1, pageSize: 20 })).entries.length >= 1);

      const statementPdf = await generateFinancialStatementPdfBuffer({
        reportType: 'profit_loss',
        shopName: 'VelaCore Finance',
        shopAddress: 'Karachi',
        shopPhone: '03000000000',
        rangeLabel: 'Last 30 Days',
        generatedBy: 'Owner Finance',
        sections: [{ heading: 'Summary', rows: [{ label: 'Gross Sales', value: 'Rs. 3,600.00', bold: true }] }],
        footnotes: ['Turso Integration Test'],
      });
      assert.equal(statementPdf.subarray(0, 5).toString('utf8'), '%PDF-');

      const bfStatus = await getAccountingBackfillMaintenanceStatus();
      assert.ok(bfStatus);
      const bfDry = await executeControlledAccountingBackfill({
        triggeredBy: 'manual',
        actor: ownerActor,
        dryRun: true,
      });
      assert.equal(bfDry.ok, true);
      const bfApply = await executeControlledAccountingBackfill({
        triggeredBy: 'manual',
        actor: ownerActor,
        dryRun: false,
      });
      assert.equal(bfApply.ok, true);

      const ownerFilters = {
        preset: 'last30days',
        viewMode: 'transaction_date' as const,
        granularity: 'daily' as const,
        transactionStatus: 'all' as const,
      };
      const ownerSummary = await getOwnerSummaryAnalytics(ownerFilters);
      assert.ok(ownerSummary.kpis.grossSalesPaisa >= pkrToPaisa(3600));
      assert.ok((await getOwnerSalesTrends(ownerFilters)).series.length >= 1);
      assert.ok(await getOwnerPaymentMethods(ownerFilters));
      assert.ok(
        await getOwnerProductPerformance({
          ...ownerFilters,
          metric: 'revenue',
          productStatus: 'all',
          sortBy: 'best_selling',
          page: 1,
          pageSize: 20,
        })
      );
      assert.ok(await getOwnerCategoryPerformance(ownerFilters));
      assert.ok(await getOwnerSellerPerformance(ownerFilters));
      assert.ok(await getOwnerSellerDetailAnalytics(sellerRes.seller.id, ownerFilters));
      assert.ok(await getOwnerInventorySummary({ preset: 'last30days', movementType: 'all', page: 1, pageSize: 20 }));
      assert.ok(await getOwnerProfitSummary(ownerFilters));
      assert.ok(await getOwnerRecentActivity(10));

      assert.ok(await getSellerSummaryAnalytics(sellerRes.seller.id, { preset: 'last30days' }));
      assert.ok(await getSellerSalesTrends(sellerRes.seller.id, { preset: 'last30days', granularity: 'daily' }));
      assert.ok(await getSellerProductPerformance(sellerRes.seller.id, { preset: 'last30days' }));
      assert.ok(await getSellerRecentActivity(sellerRes.seller.id));

      const rf = reportFilterSchema.parse({ preset: 'last30days' });
      assert.ok(await getReportFilterOptions());
      assert.ok(await getSalesReportData(rf));
      assert.ok(await getReturnsReportData(rf));
      assert.ok(await getRefundsReportData(rf));
      assert.ok(await getProfitLossReportData(rf));
      assert.ok(await getInventoryStockReportData(rf));
      assert.ok(await getInventoryMovementsReportData(rf));
      assert.ok(await getExpiryReportData(rf));
      assert.ok(await getProductPerformanceReportData(rf));
      assert.ok(await getCategoryPerformanceReportData(rf));
      assert.ok(await getSellerPerformanceReportData(rf));
      assert.ok(await getCustomerReportData(rf));
      assert.ok(await getSupplierReportData(rf));
      assert.ok(await getPurchaseReportData(rf));
      assert.ok(await getExpenseReportData(rf));
      assert.ok(await getPaymentCashReportData(rf));
      assert.ok(await getReceivablesAgingReportData(rf));
      assert.ok(await getPayablesAgingReportData(rf));
      assert.ok(getTaxReportStatus());

      const csvExp = await generateReportExport({
        actor: ownerActor,
        reportType: 'sales',
        format: 'csv',
        filters: rf,
      });
      assert.equal(csvExp.ok, true);

      const xlsxExp = await generateReportExport({
        actor: ownerActor,
        reportType: 'accounting_workbook',
        format: 'xlsx',
        filters: rf,
      });
      assert.equal(xlsxExp.ok, true);

      const pdfExp = await generateReportExport({
        actor: ownerActor,
        reportType: 'profit-loss',
        format: 'pdf',
        filters: rf,
      });
      assert.equal(pdfExp.ok, true);
      if (pdfExp.ok) {
        assert.equal(pdfExp.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
      }
    });
  });

  it('Suite E: executes notifications, scheduled automation scans + lease guards, R2 backups + isolated restore verification, storage migration store, and system health', async () => {
    const mockR2 = await startMockR2Server();
    const restoreR2 = mockR2.applyEnv();
    const prevEncKey = process.env.BACKUP_ENCRYPTION_KEY;
    process.env.BACKUP_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    const tmp = createTempFileDb('velacore-pd-e-');
    cleanups.push(
      () => {
        if (prevEncKey === undefined) delete process.env.BACKUP_ENCRYPTION_KEY;
        else process.env.BACKUP_ENCRYPTION_KEY = prevEncKey;
      },
      () => restoreR2(),
      async () => mockR2.close(),
      tmp.cleanup
    );

    const { client, completeDb } = await createTursoConnection({
      url: tmp.url,
      initCompleteSchema: true,
    });
    cleanups.push(async () => client.close());

    await runWithTursoExecution({ client, db: completeDb }, async () => {
      const claimed = await bootstrapOwner(
        {
          fullName: 'Owner Ops',
          username: 'owner_ops',
          email: 'owner.ops@velacore.pk',
          password: 'VelaCore#2026Owner!',
        },
        { ipAddress: '127.0.0.1' }
      );
      assert.equal(claimed.ok, true);
      if (!claimed.ok) return;
      const ownerActor = { id: claimed.user.id, role: 'owner' as const, shopId: 1 };

      await ensureAccountingDefaults();

      const ymd = todayKarachiYmd();
      await createProduct(ownerActor, {
        sku: 'OPS-LOW-01',
        name: 'Low Stock Toner',
        unit: 'bottle',
        purchasePricePkr: pkrToPaisa(300),
        sellingPricePkr: pkrToPaisa(700),
        openingQty: 2,
        minStockLevel: 5,
        batchTrackingEnabled: true,
        expiryTrackingEnabled: true,
        openingExpiryDate: ymd,
      });

      assert.ok(await getShopNotificationSettings(1));
      await updateShopNotificationSettings(
        ownerActor,
        {
          lowStockAlertEnabled: true,
          expiryAlertsEnabled: true,
        },
        '127.0.0.1',
        1
      );
      assert.ok(await getUserNotificationPreferences(ownerActor.id, 'owner'));
      await updateUserNotificationPreferences(ownerActor, { inventoryEnabled: true });

      const notif = await createNotification({
        recipientUserId: ownerActor.id,
        title: 'Phase D Alert',
        message: 'Testing notification delivery on Turso',
        notificationType: 'system',
        severity: 'info',
        deduplicationKey: 'phase-d-alert-1',
      });
      assert.equal(notif.created, true);
      await notifyOwners(() => ({
        title: 'Broadcast Alert',
        message: 'Owner broadcast test',
        notificationType: 'system',
      }));

      assert.ok((await getUnreadNotificationCount(ownerActor)) >= 2);
      const notifList = await listUserNotifications(ownerActor, {
        type: 'all',
        isRead: 'all',
        severity: 'all',
        page: 1,
        pageSize: 20,
      });
      assert.ok(notifList.notifications.length >= 2);
      await markNotificationAsRead(ownerActor, notifList.notifications[0].id, true);
      await markAllNotificationsAsRead(ownerActor);
      assert.equal(await getUnreadNotificationCount(ownerActor), 0);
      await cleanupNotifications({ actor: ownerActor, mode: 'expired', scope: 'global' });

      const dailyRun = await runScheduledJob('daily-scan', {
        triggeredBy: 'manual',
        triggeredByUserId: ownerActor.id,
      });
      assert.equal(dailyRun.ok, true);

      const weeklyRun = await runScheduledJob('weekly-summary', {
        triggeredBy: 'manual',
        triggeredByUserId: ownerActor.id,
      });
      assert.equal(weeklyRun.ok, true);
      assert.ok((await listScheduledJobRuns(10)).runs.length >= 2);

      const leaseCheck = await withLockLease(
        client,
        {
          lockKey: 'velacore_job:daily-scan',
          ttlMs: 10_000,
          holderLabel: 'test-holder',
        },
        async () => {
          const overlapping = await runScheduledJob('daily-scan', {
            triggeredBy: 'cron',
          });
          return overlapping;
        }
      );
      assert.equal(leaseCheck.acquired, true);
      if (leaseCheck.acquired) {
        assert.equal(leaseCheck.result.ok, true);
        assert.equal((leaseCheck.result as { skippedLocked?: boolean }).skippedLocked, true);
      }

      const backupRes = await createPersistentBackup({
        actorId: ownerActor.id,
        actorRole: 'owner',
        actorUsername: 'owner_ops',
        backupType: 'manual',
        ipAddress: '127.0.0.1',
      });
      assert.equal(backupRes.ok, true);
      if (!backupRes.ok) return;
      assert.equal(backupRes.backup.storageLocation, 'r2');

      const db = getRuntimeDb();
      const { databaseBackupBlobs } = getRuntimeTables();
      const blobs = await db.select().from(databaseBackupBlobs);
      assert.equal(blobs.length, 0);

      const verified = await verifyBackupById({
        backupId: backupRes.backup.id,
        actor: ownerActor,
      });
      assert.equal(verified.ok, true);
      if (verified.ok) {
        assert.equal(verified.backup.verificationStatus, 'verified');
        assert.ok(verified.verificationDetails.liveDbSizeBytes > 0);
      }

      const dryRestore = await executeBackupRestoreWorkflow({
        backupId: backupRes.backup.id,
        mode: 'dry_run',
        actor: ownerActor,
      });
      assert.equal(dryRestore.ok, true);

      const isolatedRestore = await executeBackupRestoreWorkflow({
        backupId: backupRes.backup.id,
        mode: 'isolated_schema_verify',
        confirmationPhrase: `VERIFY RESTORE ${backupRes.backup.backupNumber}`,
        actor: ownerActor,
      });
      assert.equal(isolatedRestore.ok, true);
      if (isolatedRestore.ok) {
        assert.equal(isolatedRestore.restoreLog.restoreMode, 'isolated_schema_verify');
      }

      const dl = await getBackupDownloadArtifact({
        backupId: backupRes.backup.id,
        actor: ownerActor,
      });
      assert.equal(dl.ok, true);
      if (dl.ok) {
        assert.ok(dl.jsonStr.length > 0);
      }

      const backupsOverview = await listBackupsAndRestoreLogs();
      assert.equal(backupsOverview.backups.length, 1);
      assert.ok(backupsOverview.restoreLogs.length >= 2);

      const sysHealth = await getSystemHealthOverview();
      assert.equal(sysHealth.database.role, 'active_turso');
      assert.equal(sysHealth.database.connected, true);
      assert.ok(sysHealth.database.databaseSizeBytes > 0);
      assert.equal(sysHealth.storage.healthy, true);
      assert.equal(sysHealth.configurationReadiness.r2Configured, true);
      assert.ok(sysHealth.backups.lastVerifiedBackup);

      const delRes = await deleteBackupById({
        backupId: backupRes.backup.id,
        actor: ownerActor,
      });
      assert.equal(delRes.ok, true);
    });

    const mem = await createTursoConnection({ url: ':memory:', initCompleteSchema: false });
    const insp = await initializeTursoCompleteSchema(mem.client);
    assert.equal(insp.allReady, true);
    mem.client.close();
  });
});
