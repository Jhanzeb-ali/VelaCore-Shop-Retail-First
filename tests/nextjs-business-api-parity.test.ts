import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import { NextRequest } from 'next/server';
import { runWithTursoExecution } from '../src/db/runtime.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import {
  createValidTestPdfBuffer,
  createValidTestPngBuffer,
  startMockR2Server,
  type MockR2ServerController,
} from './helpers/r2-mock-server.ts';

// Next.js Auth + Health
import { GET as nextHealthGet } from '../next-app/src/app/api/health/route.ts';
import { POST as nextBootstrapOwnerPost } from '../next-app/src/app/api/auth/bootstrap-owner/route.ts';
import { POST as nextLoginPost } from '../next-app/src/app/api/auth/login/route.ts';
import { POST as nextChangePasswordPost } from '../next-app/src/app/api/auth/change-password/route.ts';

// Categories, Products & Images/Uploads
import {
  GET as nextCategoriesGet,
  POST as nextCategoriesPost,
} from '../next-app/src/app/api/categories/route.ts';
import {
  PATCH as nextCategoryPatch,
  DELETE as nextCategoryDelete,
} from '../next-app/src/app/api/categories/[id]/route.ts';
import { POST as nextCategoryArchivePost } from '../next-app/src/app/api/categories/[id]/archive/route.ts';
import { POST as nextCategoryRestorePost } from '../next-app/src/app/api/categories/[id]/restore/route.ts';
import {
  GET as nextProductsGet,
  POST as nextProductsPost,
} from '../next-app/src/app/api/products/route.ts';
import {
  GET as nextProductGet,
  PATCH as nextProductPatch,
} from '../next-app/src/app/api/products/[id]/route.ts';
import { GET as nextProductPriceHistoryGet } from '../next-app/src/app/api/products/[id]/price-history/route.ts';
import { DELETE as nextProductImageDelete } from '../next-app/src/app/api/products/[id]/image/route.ts';
import { POST as nextProductUploadImagePost } from '../next-app/src/app/api/products/upload-image/route.ts';
import { POST as nextUploadLogoPost } from '../next-app/src/app/api/uploads/logo/route.ts';
import { POST as nextUploadDocPost } from '../next-app/src/app/api/uploads/document/route.ts';
import { POST as nextUploadPresignPost } from '../next-app/src/app/api/uploads/presign/route.ts';
import { POST as nextUploadCompletePost } from '../next-app/src/app/api/uploads/complete/route.ts';
import { GET as nextImageGet } from '../next-app/src/app/api/images/[storageKey]/route.ts';
import { normalizeFirebasePrivateKey } from '../src/server/firebase-admin.ts';

// Inventory, Batches, Stock Counts, Suppliers & Purchases
import { GET as nextInventoryGet } from '../next-app/src/app/api/inventory/route.ts';
import { GET as nextInventorySummaryGet } from '../next-app/src/app/api/inventory/summary/route.ts';
import { POST as nextOpeningStockPost } from '../next-app/src/app/api/inventory/opening-stock/route.ts';
import { POST as nextInventoryAdjustmentsPost } from '../next-app/src/app/api/inventory/adjustments/route.ts';
import { POST as nextInventoryAdjustLegacyPost } from '../next-app/src/app/api/inventory/adjust/route.ts';
import { POST as nextInventoryDamagedPost } from '../next-app/src/app/api/inventory/damaged/route.ts';
import { GET as nextBatchesGet } from '../next-app/src/app/api/inventory/batches/route.ts';
import { POST as nextBatchQuarantinePost } from '../next-app/src/app/api/inventory/batches/[id]/quarantine/route.ts';
import { POST as nextBatchReleasePost } from '../next-app/src/app/api/inventory/batches/[id]/release/route.ts';
import { GET as nextInventoryExpiryGet } from '../next-app/src/app/api/inventory/expiry/route.ts';
import { GET as nextReorderSuggestionsGet } from '../next-app/src/app/api/inventory/reorder-suggestions/route.ts';
import {
  GET as nextStockCountsGet,
  POST as nextStockCountsPost,
} from '../next-app/src/app/api/inventory/stock-counts/route.ts';
import {
  GET as nextStockCountDetailGet,
  PATCH as nextStockCountPatch,
} from '../next-app/src/app/api/inventory/stock-counts/[id]/route.ts';
import { POST as nextStockCountCompletePost } from '../next-app/src/app/api/inventory/stock-counts/[id]/complete/route.ts';
import {
  GET as nextSuppliersGet,
  POST as nextSuppliersPost,
} from '../next-app/src/app/api/suppliers/route.ts';
import { POST as nextSupplierNotePost } from '../next-app/src/app/api/suppliers/[id]/notes/route.ts';
import {
  GET as nextPurchasesGet,
  POST as nextPurchasesPost,
} from '../next-app/src/app/api/purchases/route.ts';
import { GET as nextPurchaseDetailGet } from '../next-app/src/app/api/purchases/[id]/route.ts';
import { POST as nextPurchaseReceivePost } from '../next-app/src/app/api/purchases/[id]/receive/route.ts';
import { POST as nextPurchasePaymentPost } from '../next-app/src/app/api/purchases/[id]/payments/route.ts';

// Customers, POS, Orders, Returns & Invoices
import {
  GET as nextCustomersGet,
  POST as nextCustomersPost,
} from '../next-app/src/app/api/customers/route.ts';
import { GET as nextPosProductsGet } from '../next-app/src/app/api/pos/products/route.ts';
import { GET as nextPosProductBatchesGet } from '../next-app/src/app/api/pos/products/[id]/batches/route.ts';
import { POST as nextPosCheckoutPost } from '../next-app/src/app/api/pos/checkout/route.ts';
import {
  GET as nextOrdersGet,
  POST as nextOrdersPost,
} from '../next-app/src/app/api/orders/route.ts';
import { GET as nextOrderDetailGet } from '../next-app/src/app/api/orders/[id]/route.ts';
import { POST as nextOrderPaymentPost } from '../next-app/src/app/api/orders/[id]/payments/route.ts';
import { POST as nextOrderCancelPost } from '../next-app/src/app/api/orders/[id]/cancel/route.ts';
import { GET as nextOrderReturnEligibilityGet } from '../next-app/src/app/api/orders/[id]/return-eligibility/route.ts';
import { POST as nextReturnsPost } from '../next-app/src/app/api/returns/route.ts';
import { GET as nextReturnsLookupGet } from '../next-app/src/app/api/returns/lookup/route.ts';
import { POST as nextReturnRefundPost } from '../next-app/src/app/api/returns/[id]/refunds/route.ts';
import { GET as nextInvoiceByOrderGet } from '../next-app/src/app/api/invoices/by-order/[orderId]/route.ts';
import { DELETE as nextInvoiceDelete } from '../next-app/src/app/api/invoices/[id]/route.ts';
import { GET as nextInvoicePrintDataGet } from '../next-app/src/app/api/invoices/[id]/print-data/route.ts';
import { POST as nextInvoiceReprintPost } from '../next-app/src/app/api/invoices/[id]/reprint/route.ts';
import { GET as nextInvoicePdfGet } from '../next-app/src/app/api/invoices/[id]/pdf/route.ts';
import { POST as nextReceiptIssuePost } from '../next-app/src/app/api/payment-receipts/issue/route.ts';
import { GET as nextReceiptPdfGet } from '../next-app/src/app/api/payment-receipts/[id]/pdf/route.ts';

// Expenses, Accounting, Dashboards & Reports
import {
  GET as nextExpenseCategoriesGet,
  POST as nextExpenseCategoriesPost,
} from '../next-app/src/app/api/expense-categories/route.ts';
import { POST as nextExpenseAttachmentPost } from '../next-app/src/app/api/expenses/attachments/route.ts';
import {
  GET as nextExpensesGet,
  POST as nextExpensesPost,
} from '../next-app/src/app/api/expenses/route.ts';
import {
  PATCH as nextExpensePatch,
  DELETE as nextExpenseDelete,
} from '../next-app/src/app/api/expenses/[id]/route.ts';
import { POST as nextExpensePostPost } from '../next-app/src/app/api/expenses/[id]/post/route.ts';
import { POST as nextExpensePaymentPost } from '../next-app/src/app/api/expenses/[id]/payments/route.ts';
import { POST as nextExpenseReversePost } from '../next-app/src/app/api/expenses/[id]/reverse/route.ts';
import { GET as nextAccountingSummaryGet } from '../next-app/src/app/api/accounting/summary/route.ts';
import {
  GET as nextAccountingAccountsGet,
  POST as nextAccountingAccountsPost,
} from '../next-app/src/app/api/accounting/accounts/route.ts';
import { DELETE as nextAccountingAccountDelete } from '../next-app/src/app/api/accounting/accounts/[id]/route.ts';
import { POST as nextCashMovementPost } from '../next-app/src/app/api/accounting/cash-bank/movements/route.ts';
import { GET as nextAccountingPnlGet } from '../next-app/src/app/api/accounting/profit-loss/route.ts';
import { GET as nextAccountingHealthGet } from '../next-app/src/app/api/accounting/health/route.ts';
import { GET as nextAccountingExportCsvGet } from '../next-app/src/app/api/accounting/export/[type]/route.ts';
import { GET as nextAccountingReportPdfGet } from '../next-app/src/app/api/accounting/reports/[type]/pdf/route.ts';
import { GET as nextDashboardOwnerGet } from '../next-app/src/app/api/dashboard/owner/route.ts';
import { GET as nextDashboardOwnerSummaryGet } from '../next-app/src/app/api/dashboard/owner/summary/route.ts';
import { GET as nextDashboardSellerGet } from '../next-app/src/app/api/dashboard/seller/route.ts';
import { GET as nextDashboardSellerSummaryGet } from '../next-app/src/app/api/dashboard/seller/summary/route.ts';
import { GET as nextReportsSalesGet } from '../next-app/src/app/api/reports/sales/route.ts';
import { GET as nextReportsPnlGet } from '../next-app/src/app/api/reports/profit-loss/route.ts';
import { GET as nextReportsTaxStatusGet } from '../next-app/src/app/api/reports/tax-status/route.ts';
import { POST as nextReportsExportPost } from '../next-app/src/app/api/reports/export/route.ts';
import { GET as nextAdminExportCsvGet } from '../next-app/src/app/api/exports/[type]/route.ts';

// Admin, System, Backups, Notifications & Cron
import {
  GET as nextSellersGet,
  POST as nextSellersPost,
} from '../next-app/src/app/api/sellers/route.ts';
import { GET as nextPaymentsGet } from '../next-app/src/app/api/payments/route.ts';
import { GET as nextAuditLogsGet } from '../next-app/src/app/api/audit-logs/route.ts';
import { GET as nextSettingsGet } from '../next-app/src/app/api/settings/route.ts';
import { GET as nextBackupExportGet } from '../next-app/src/app/api/backup/export/route.ts';
import {
  GET as nextOwnerSettingsGet,
  PATCH as nextOwnerSettingsPatch,
} from '../next-app/src/app/api/owner/settings/route.ts';
import { GET as nextOwnerSecurityGet } from '../next-app/src/app/api/owner/security/route.ts';
import {
  GET as nextOwnerBackupsGet,
  POST as nextOwnerBackupsPost,
} from '../next-app/src/app/api/owner/backups/route.ts';
import { POST as nextOwnerBackupVerifyPost } from '../next-app/src/app/api/owner/backups/[id]/verify/route.ts';
import { GET as nextOwnerBackupDownloadGet } from '../next-app/src/app/api/owner/backups/[id]/download/route.ts';
import { POST as nextOwnerBackupRestorePost } from '../next-app/src/app/api/owner/backups/[id]/restore/route.ts';
import { GET as nextOwnerStorageStatusGet } from '../next-app/src/app/api/owner/storage-status/route.ts';
import { GET as nextOwnerSystemHealthGet } from '../next-app/src/app/api/owner/system-health/route.ts';
import { GET as nextNotificationsGet } from '../next-app/src/app/api/notifications/route.ts';
import { GET as nextUnreadCountGet } from '../next-app/src/app/api/notifications/unread-count/route.ts';
import { PATCH as nextNotificationReadPatch } from '../next-app/src/app/api/notifications/[id]/read/route.ts';
import { POST as nextNotificationsCleanupPost } from '../next-app/src/app/api/notifications/cleanup/route.ts';
import { POST as nextAutomationRunPost } from '../next-app/src/app/api/owner/automation/jobs/[jobName]/run/route.ts';
import {
  GET as nextCronDailyScanGet,
  POST as nextCronDailyScanPost,
} from '../next-app/src/app/api/internal/jobs/daily-scan/route.ts';
import { POST as nextOwnerConfirmActionPost } from '../next-app/src/app/api/owner/security/confirm-action/route.ts';

function extractCookieToken(headers: Headers): string | null {
  const anyHeaders = headers as unknown as { getSetCookie?: () => string[] };
  const setCookies =
    typeof anyHeaders.getSetCookie === 'function'
      ? anyHeaders.getSetCookie()
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : [];
  for (const raw of setCookies) {
    const firstPart = raw.split(';')[0]?.trim() || '';
    if (firstPart.startsWith('velacore_session=')) {
      return decodeURIComponent(firstPart.slice('velacore_session='.length));
    }
  }
  return null;
}

function makeNextRequest(
  urlPath: string,
  options?: {
    method?: string;
    host?: string;
    body?: unknown;
    cookieToken?: string | null;
    headers?: Record<string, string>;
    omitCsrfHeader?: boolean;
  }
): NextRequest {
  const method = options?.method || 'GET';
  const host = options?.host || '127.0.0.1:3001';
  const headers: Record<string, string> = {
    host,
    ...(options?.omitCsrfHeader ? {} : { 'x-requested-with': 'VelaCorePhase4Test' }),
    ...(options?.cookieToken
      ? { cookie: `velacore_session=${encodeURIComponent(options.cookieToken)}` }
      : {}),
    ...(options?.headers || {}),
  };

  let bodyStr: string | undefined;
  if (options?.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    if (!headers['content-type']) {
      headers['content-type'] = 'application/json';
    }
  }

  return new NextRequest(`http://${host}${urlPath}`, {
    method,
    headers,
    body: bodyStr,
  });
}

async function readNextResponse(res: Response) {
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return {
    status: res.status,
    headers: res.headers,
    buf,
    text,
    json,
    cookieToken: extractCookieToken(res.headers),
  };
}

async function issueOwnerActionToken(
  withDb: <T>(fn: () => Promise<T>) => Promise<T>,
  cookieToken: string,
  payload: {
    password: string;
    actionType: 'delete' | 'void' | 'edit' | 'archive' | 'shop_manage' | 'user_manage' | 'security_action';
    entityType: string;
    entityId?: number | string | null;
    shopId?: number | null;
  }
): Promise<string> {
  const res = await withDb(async () =>
    readNextResponse(
      await nextOwnerConfirmActionPost(
        makeNextRequest('/api/owner/security/confirm-action', {
          method: 'POST',
          cookieToken,
          body: payload,
        })
      )
    )
  );
  assert.equal(res.status, 200);
  assert.ok(res.json.confirmationToken);
  return String(res.json.confirmationToken);
}

describe('Phase 4: Next.js Business API Verification Suite', () => {
  let tmpDir = '';
  let dbPath = '';
  let dbUrl = '';
  let client: Client;
  let db: TursoCompleteDatabase;
  let mockR2: MockR2ServerController;
  let restoreR2Env: () => void = () => {};

  const savedEnv = {
    OWNER_BOOTSTRAP_SECRET: process.env.OWNER_BOOTSTRAP_SECRET,
    CRON_SECRET: process.env.CRON_SECRET,
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
  };

  let ownerCookie = '';
  let sellerACookie = '';
  let sellerBCookie = '';
  let sellerBId = 0;

  // Shared entity IDs across sequential workflow tests
  let categoryId = 0;
  let productId = 0;
  let product2Id = 0;
  let publicImageKey = '';
  let privateDocKey = '';
  let supplierId = 0;
  let purchaseId = 0;
  let batchId = 0;
  let customerId = 0;
  let orderId = 0;
  let order2Id = 0;
  let invoiceId = 0;
  let returnId = 0;
  let expenseCategoryId = 0;
  let expenseId = 0;
  let backupId = 0;

  async function withDb<T>(fn: () => Promise<T>): Promise<T> {
    return runWithTursoExecution({ client, db }, fn);
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-phase4-api-parity-'));
    dbPath = path.join(tmpDir, 'phase4-parity.db');
    dbUrl = `file:${dbPath}`;
    process.env.TURSO_DATABASE_URL = dbUrl;

    const conn = await createTursoConnection({
      url: dbUrl,
      initCompleteSchema: true,
      busyTimeoutMs: 5000,
    });
    client = conn.client;
    db = conn.completeDb;

    mockR2 = await startMockR2Server();
    restoreR2Env = mockR2.applyEnv();

    process.env.OWNER_BOOTSTRAP_SECRET = 'phase4-bootstrap-secret-2026';

    // Bootstrap owner via Next.js route
    const bootRes = await withDb(async () =>
      readNextResponse(
        await nextBootstrapOwnerPost(
          makeNextRequest('/api/auth/bootstrap-owner', {
            method: 'POST',
            body: {
              bootstrapSecret: process.env.OWNER_BOOTSTRAP_SECRET!,
              fullName: 'Phase4 Shop Owner',
              username: 'owner.p4',
              email: 'owner.p4@velacore.pk',
              password: 'OwnerP4@Password!',
            },
          })
        )
      )
    );
    assert.equal(bootRes.status, 201);
    assert.ok(bootRes.cookieToken);
    ownerCookie = bootRes.cookieToken;

    // Create Seller A and Seller B via Next.js /api/sellers route
    const sARes = await withDb(async () =>
      readNextResponse(
        await nextSellersPost(
          makeNextRequest('/api/sellers', {
            method: 'POST',
            cookieToken: ownerCookie,
            body: {
              fullName: 'Seller Counter A',
              username: 'seller.a',
              email: 'seller.a@velacore.pk',
              password: 'SellerA@Password!',
            },
          })
        )
      )
    );
    assert.equal(sARes.status, 201);

    const sBRes = await withDb(async () =>
      readNextResponse(
        await nextSellersPost(
          makeNextRequest('/api/sellers', {
            method: 'POST',
            cookieToken: ownerCookie,
            body: {
              fullName: 'Seller Counter B',
              username: 'seller.b',
              email: 'seller.b@velacore.pk',
              password: 'SellerB@Password!',
            },
          })
        )
      )
    );
    assert.equal(sBRes.status, 201);
    sellerBId = sBRes.json.seller.id;

    const loginA = await withDb(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: 'seller.a', password: 'SellerA@Password!' },
          })
        )
      )
    );
    assert.equal(loginA.status, 200);
    sellerACookie = loginA.cookieToken!;

    // Satisfy initial mustChangePassword requirement for Seller A & Seller B
    const chgA = await withDb(async () =>
      readNextResponse(
        await nextChangePasswordPost(
          makeNextRequest('/api/auth/change-password', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              currentPassword: 'SellerA@Password!',
              newPassword: 'SellerA@NewPassword2!',
            },
          })
        )
      )
    );
    assert.equal(chgA.status, 200);

    const loginB = await withDb(async () =>
      readNextResponse(
        await nextLoginPost(
          makeNextRequest('/api/auth/login', {
            method: 'POST',
            body: { identifier: 'seller.b', password: 'SellerB@Password!' },
          })
        )
      )
    );
    assert.equal(loginB.status, 200);
    sellerBCookie = loginB.cookieToken!;

    const chgB = await withDb(async () =>
      readNextResponse(
        await nextChangePasswordPost(
          makeNextRequest('/api/auth/change-password', {
            method: 'POST',
            cookieToken: sellerBCookie,
            body: {
              currentPassword: 'SellerB@Password!',
              newPassword: 'SellerB@NewPassword2!',
            },
          })
        )
      )
    );
    assert.equal(chgB.status, 200);
  });

  after(async () => {
    restoreR2Env();
    if (mockR2) await mockR2.close();
    try {
      client?.close();
    } catch {
      // ignore
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('1. handles missing Turso configuration cleanly with 503 on protected routes and passes /api/health', async () => {
    try {
      delete process.env.TURSO_DATABASE_URL;
      const unconfiguredHealth = await readNextResponse(await nextHealthGet());
      assert.equal(unconfiguredHealth.status, 200);
      assert.equal(unconfiguredHealth.json.status, 'unconfigured');
      assert.equal(unconfiguredHealth.json.database.configured, false);

      // Protected route called outside Turso context returns 503 cleanly without unhandled throw
      const unconfiguredOwnerHealth = await readNextResponse(
        await nextOwnerSystemHealthGet(
          makeNextRequest('/api/owner/system-health', { cookieToken: ownerCookie })
        )
      );
      assert.equal(unconfiguredOwnerHealth.status, 503);
      assert.equal(unconfiguredOwnerHealth.json.error.code, 'TURSO_NOT_CONFIGURED');
    } finally {
      process.env.TURSO_DATABASE_URL = dbUrl;
    }

    const healthyRes = await withDb(async () => readNextResponse(await nextHealthGet()));
    assert.equal(healthyRes.status, 200);
    assert.equal(healthyRes.json.status, 'ok');
  });

  it('2. enforces Auth, CSRF, Owner vs Seller RBAC, and cross-seller IDOR checks', async () => {
    // Unauthenticated
    const unauthProd = await withDb(async () =>
      readNextResponse(await nextProductsGet(makeNextRequest('/api/products')))
    );
    assert.equal(unauthProd.status, 401);

    // Missing CSRF header + bad origin on Next.js state-changing request
    const noCsrf = await withDb(async () =>
      readNextResponse(
        await nextCategoriesPost(
          makeNextRequest('/api/categories', {
            method: 'POST',
            cookieToken: ownerCookie,
            omitCsrfHeader: true,
            headers: { origin: 'https://evil.example' },
            body: { name: 'Blocked Category' },
          })
        )
      )
    );
    assert.equal(noCsrf.status, 403);

    // Seller blocked from Owner-only endpoints
    const sellerOwnerSettings = await withDb(async () =>
      readNextResponse(
        await nextOwnerSettingsGet(
          makeNextRequest('/api/owner/settings', { cookieToken: sellerACookie })
        )
      )
    );
    assert.equal(sellerOwnerSettings.status, 403);

    const sellerCreateSeller = await withDb(async () =>
      readNextResponse(
        await nextSellersPost(
          makeNextRequest('/api/sellers', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              fullName: 'Unauthorized Seller',
              username: 'unauth.seller',
              password: 'Password@123',
            },
          })
        )
      )
    );
    assert.equal(sellerCreateSeller.status, 403);

    const sellerAccounting = await withDb(async () =>
      readNextResponse(
        await nextAccountingSummaryGet(
          makeNextRequest('/api/accounting/summary', { cookieToken: sellerACookie })
        )
      )
    );
    assert.equal(sellerAccounting.status, 403);

    const sellerOwnerDashboard = await withDb(async () =>
      readNextResponse(
        await nextDashboardOwnerSummaryGet(
          makeNextRequest('/api/dashboard/owner/summary', { cookieToken: sellerACookie })
        )
      )
    );
    assert.equal(sellerOwnerDashboard.status, 403);

    const sellerBackups = await withDb(async () =>
      readNextResponse(
        await nextOwnerBackupsGet(
          makeNextRequest('/api/owner/backups', { cookieToken: sellerACookie })
        )
      )
    );
    assert.equal(sellerBackups.status, 403);

    // Seller IDOR check on /api/dashboard/seller/summary
    const sellerCrossDash = await withDb(async () =>
      readNextResponse(
        await nextDashboardSellerSummaryGet(
          makeNextRequest(`/api/dashboard/seller/summary?sellerId=${sellerBId}`, {
            cookieToken: sellerACookie,
          })
        )
      )
    );
    assert.equal(sellerCrossDash.status, 403);
  });

  it('3. migrates Categories, Products, R2 Uploads/Images, and Seller Cost Redaction Parity', async () => {
    const catRes = await withDb(async () =>
      readNextResponse(
        await nextCategoriesPost(
          makeNextRequest('/api/categories', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { name: 'Serums & Actives', description: 'Facial skincare' },
          })
        )
      )
    );
    assert.equal(catRes.status, 201);
    categoryId = catRes.json.category.id;

    // Category PATCH -> archive -> restore -> delete guard
    const patchCat = await withDb(async () =>
      readNextResponse(
        await nextCategoryPatch(
          makeNextRequest(`/api/categories/${categoryId}`, {
            method: 'PATCH',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { description: 'Active facial serums' },
          }),
          { params: Promise.resolve({ id: String(categoryId) }) }
        )
      )
    );
    assert.equal(patchCat.status, 200);

    const archCat = await withDb(async () =>
      readNextResponse(
        await nextCategoryArchivePost(
          makeNextRequest(`/api/categories/${categoryId}/archive`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
          }),
          { params: Promise.resolve({ id: String(categoryId) }) }
        )
      )
    );
    assert.equal(archCat.status, 200);

    const restCat = await withDb(async () =>
      readNextResponse(
        await nextCategoryRestorePost(
          makeNextRequest(`/api/categories/${categoryId}/restore`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
          }),
          { params: Promise.resolve({ id: String(categoryId) }) }
        )
      )
    );
    assert.equal(restCat.status, 200);

    // Upload valid PNG product image to R2
    const pngBase64 = createValidTestPngBuffer().toString('base64');
    const imgUp = await withDb(async () =>
      readNextResponse(
        await nextProductUploadImagePost(
          makeNextRequest('/api/products/upload-image', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              fileName: 'serum-bottle.png',
              mimeType: 'image/png',
              dataBase64: pngBase64,
            },
          })
        )
      )
    );
    assert.equal(imgUp.status, 201);
    publicImageKey = imgUp.json.storageKey;

    // Upload shop logo & private PDF document
    const logoUp = await withDb(async () =>
      readNextResponse(
        await nextUploadLogoPost(
          makeNextRequest('/api/uploads/logo', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              fileName: 'shop-logo.png',
              mimeType: 'image/png',
              dataBase64: pngBase64,
            },
          })
        )
      )
    );
    assert.equal(logoUp.status, 201);

    const pdfBase64 = createValidTestPdfBuffer().toString('base64');
    const docUp = await withDb(async () =>
      readNextResponse(
        await nextUploadDocPost(
          makeNextRequest('/api/uploads/document', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              fileName: 'supplier-contract.pdf',
              mimeType: 'application/pdf',
              dataBase64: pdfBase64,
            },
          })
        )
      )
    );
    assert.equal(docUp.status, 201);
    privateDocKey = docUp.json.storageKey;

    // Unlinked image key blocks unauth with 401; Private document GET blocks seller with 403 and allows Owner
    const unlinkedImgRes = await withDb(async () =>
      readNextResponse(
        await nextImageGet(makeNextRequest(`/api/images/${encodeURIComponent(publicImageKey)}`), {
          params: Promise.resolve({ storageKey: publicImageKey }),
        })
      )
    );
    assert.equal(unlinkedImgRes.status, 401);

    const privDocSeller = await withDb(async () =>
      readNextResponse(
        await nextImageGet(
          makeNextRequest(`/api/images/${encodeURIComponent(privateDocKey)}`, {
            cookieToken: sellerACookie,
          }),
          { params: Promise.resolve({ storageKey: privateDocKey }) }
        )
      )
    );
    assert.equal(privDocSeller.status, 403);

    const privDocOwner = await withDb(async () =>
      readNextResponse(
        await nextImageGet(
          makeNextRequest(`/api/images/${encodeURIComponent(privateDocKey)}`, {
            cookieToken: ownerCookie,
          }),
          { params: Promise.resolve({ storageKey: privateDocKey }) }
        )
      )
    );
    assert.equal(privDocOwner.status, 200);
    assert.match(privDocOwner.headers.get('cache-control') || '', /no-store/);

    // Create 2 Products (linking product 1 makes publicImageKey publicly readable & cached)
    const prod1Res = await withDb(async () =>
      readNextResponse(
        await nextProductsPost(
          makeNextRequest('/api/products', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              sku: 'VC-SRM-001',
              barcode: '896110011001',
              name: 'Vitamin C Brightening Serum 30ml',
              brand: 'VelaGlow',
              categoryId,
              unit: 'Bottle',
              purchasePricePkr: 1200,
              sellingPricePkr: 2500,
              openingQty: 0,
              minStockLevel: 5,
              imageUrl: imgUp.json.url,
              imageStorageKey: publicImageKey,
            },
          })
        )
      )
    );
    assert.equal(prod1Res.status, 201);
    productId = prod1Res.json.product.id;

    // Now linked to Product 1, public image GET succeeds without auth & returns public Cache-Control
    const pubImgRes = await withDb(async () =>
      readNextResponse(
        await nextImageGet(makeNextRequest(`/api/images/${encodeURIComponent(publicImageKey)}`), {
          params: Promise.resolve({ storageKey: publicImageKey }),
        })
      )
    );
    assert.equal(pubImgRes.status, 200);
    assert.equal(pubImgRes.headers.get('x-content-type-options'), 'nosniff');
    assert.match(pubImgRes.headers.get('cache-control') || '', /public/);

    const prod2Res = await withDb(async () =>
      readNextResponse(
        await nextProductsPost(
          makeNextRequest('/api/products', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              sku: 'VC-CLN-002',
              name: 'Gentle Hydrating Cleanser',
              brand: 'VelaGlow',
              categoryId,
              unit: 'Tube',
              purchasePricePkr: 500,
              sellingPricePkr: 1100,
              openingQty: 1, // Single unit for concurrency test
              minStockLevel: 2,
            },
          })
        )
      )
    );
    assert.equal(prod2Res.status, 201);
    product2Id = prod2Res.json.product.id;

    // PATCH product price & inspect price-history
    const patchProd = await withDb(async () =>
      readNextResponse(
        await nextProductPatch(
          makeNextRequest(`/api/products/${productId}`, {
            method: 'PATCH',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { sellingPricePkr: 2600, priceChangeReason: 'Launch markup' },
          }),
          { params: Promise.resolve({ id: String(productId) }) }
        )
      )
    );
    assert.equal(patchProd.status, 200);

    const histOwner = await withDb(async () =>
      readNextResponse(
        await nextProductPriceHistoryGet(
          makeNextRequest(`/api/products/${productId}/price-history`, { cookieToken: ownerCookie }),
          { params: Promise.resolve({ id: String(productId) }) }
        )
      )
    );
    assert.equal(histOwner.status, 200);
    assert.ok(histOwner.json.priceHistory.length >= 1);

    // Seller Cost Redaction Check in Next.js
    const nextSellerProd = await withDb(async () =>
      readNextResponse(
        await nextProductGet(
          makeNextRequest(`/api/products/${productId}`, { cookieToken: sellerACookie }),
          { params: Promise.resolve({ id: String(productId) }) }
        )
      )
    );
    assert.equal(nextSellerProd.status, 200);
    assert.equal(nextSellerProd.json.product.purchasePricePaisa, undefined);
    assert.equal(nextSellerProd.json.product.sellingPricePaisa, 260000);

    // Delete in-use category requires Owner reauth & rejects cleanly when products are assigned
    const delCatToken = await issueOwnerActionToken(withDb, ownerCookie, {
      password: 'OwnerP4@Password!',
      actionType: 'delete',
      entityType: 'category',
      entityId: categoryId,
    });
    const delCat = await withDb(async () =>
      readNextResponse(
        await nextCategoryDelete(
          makeNextRequest(`/api/categories/${categoryId}`, {
            method: 'DELETE',
            cookieToken: ownerCookie,
            headers: { 'x-owner-action-token': delCatToken },
          }),
          { params: Promise.resolve({ id: String(categoryId) }) }
        )
      )
    );
    assert.equal(delCat.status, 409); // Active products assigned
  });

  it('4. executes Suppliers, Purchases, Opening Stock, Batches, Adjustments & Stock Counts with Parity', async () => {
    const supRes = await withDb(async () =>
      readNextResponse(
        await nextSuppliersPost(
          makeNextRequest('/api/suppliers', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              name: 'Karachi Derma Distributors',
              contactPerson: 'Bilal Tariq',
              phone: '03001234567',
              city: 'Karachi',
            },
          })
        )
      )
    );
    assert.equal(supRes.status, 201);
    supplierId = supRes.json.supplier.id;

    const noteRes = await withDb(async () =>
      readNextResponse(
        await nextSupplierNotePost(
          makeNextRequest(`/api/suppliers/${supplierId}/notes`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { note: 'Net-15 trade terms approved' },
          }),
          { params: Promise.resolve({ id: String(supplierId) }) }
        )
      )
    );
    assert.equal(noteRes.status, 201);

    // Opening stock for product 1 (2 units @ 1200 PKR)
    const openRes = await withDb(async () =>
      readNextResponse(
        await nextOpeningStockPost(
          makeNextRequest('/api/inventory/opening-stock', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              productId,
              quantity: 2,
              unitCostPkr: 1200,
              batchNumber: 'OPEN-SRM-01',
              notes: 'Initial shelf count',
            },
          })
        )
      )
    );
    assert.equal(openRes.status, 201);

    // Create draft purchase & receive into FEFO batch (8 units @ 1300 PKR -> total 10400 PKR)
    const purRes = await withDb(async () =>
      readNextResponse(
        await nextPurchasesPost(
          makeNextRequest('/api/purchases', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              supplierId,
              supplierInvoiceNumber: 'KDD-2026-01',
              items: [
                {
                  productId,
                  quantity: 8,
                  purchasePricePkr: 1300,
                  batches: [
                    {
                      batchNumber: 'BATCH-SRM-B1',
                      expiryDate: '2027-12-31',
                      quantity: 8,
                    },
                  ],
                },
              ],
            },
          })
        )
      )
    );
    assert.equal(purRes.status, 201);
    purchaseId = purRes.json.purchase.id;

    const recvRes = await withDb(async () =>
      readNextResponse(
        await nextPurchaseReceivePost(
          makeNextRequest(`/api/purchases/${purchaseId}/receive`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { paymentMethod: 'cash', paidAmountPkr: 5000 },
          }),
          { params: Promise.resolve({ id: String(purchaseId) }) }
        )
      )
    );
    assert.equal(recvRes.status, 200);

    // Pay remaining supplier balance (5400 PKR)
    const payPurRes = await withDb(async () =>
      readNextResponse(
        await nextPurchasePaymentPost(
          makeNextRequest(`/api/purchases/${purchaseId}/payments`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { amountPkr: 5400, paymentMethod: 'bank_transfer', referenceNumber: 'IBFT-99' },
          }),
          { params: Promise.resolve({ id: String(purchaseId) }) }
        )
      )
    );
    assert.equal(payPurRes.status, 201);

    // Batches list + Quarantine + Release
    const batchList = await withDb(async () =>
      readNextResponse(
        await nextBatchesGet(
          makeNextRequest(`/api/inventory/batches?productId=${productId}`, {
            cookieToken: ownerCookie,
          })
        )
      )
    );
    assert.equal(batchList.status, 200);
    assert.ok(batchList.json.batches.length >= 2);
    batchId = batchList.json.batches.find((b: any) => b.batchNumber === 'BATCH-SRM-B1').id;

    const qRes = await withDb(async () =>
      readNextResponse(
        await nextBatchQuarantinePost(
          makeNextRequest(`/api/inventory/batches/${batchId}/quarantine`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { reason: 'Label inspection' },
          }),
          { params: Promise.resolve({ id: String(batchId) }) }
        )
      )
    );
    assert.equal(qRes.status, 200);

    const relRes = await withDb(async () =>
      readNextResponse(
        await nextBatchReleasePost(
          makeNextRequest(`/api/inventory/batches/${batchId}/release`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { reason: 'Labels verified OK' },
          }),
          { params: Promise.resolve({ id: String(batchId) }) }
        )
      )
    );
    assert.equal(relRes.status, 200);

    // Adjustment + Legacy /adjust + Damaged
    const adj1 = await withDb(async () =>
      readNextResponse(
        await nextInventoryAdjustmentsPost(
          makeNextRequest('/api/inventory/adjustments', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              productId,
              adjustmentType: 'manual_increase',
              quantity: 1,
              reason: 'Found extra bottle',
            },
          })
        )
      )
    );
    assert.equal(adj1.status, 201);

    const adjLegacy = await withDb(async () =>
      readNextResponse(
        await nextInventoryAdjustLegacyPost(
          makeNextRequest('/api/inventory/adjust', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              productId,
              adjustmentType: 'manual_decrease',
              quantity: 1,
              reason: 'Correcting count',
            },
          })
        )
      )
    );
    assert.equal(adjLegacy.status, 201);

    const dmgRes = await withDb(async () =>
      readNextResponse(
        await nextInventoryDamagedPost(
          makeNextRequest('/api/inventory/damaged', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { productId, quantity: 1, reason: 'Broken dropper' },
          })
        )
      )
    );
    assert.equal(dmgRes.status, 201);

    // Stock Count create -> fetch detail -> patch -> complete
    const scCreate = await withDb(async () =>
      readNextResponse(
        await nextStockCountsPost(
          makeNextRequest('/api/inventory/stock-counts', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { scopeType: 'category', categoryId, notes: 'Cycle count' },
          })
        )
      )
    );
    assert.equal(scCreate.status, 201);
    const scId = scCreate.json.stockCount.id;

    const scDetail = await withDb(async () =>
      readNextResponse(
        await nextStockCountDetailGet(
          makeNextRequest(`/api/inventory/stock-counts/${scId}`, { cookieToken: ownerCookie }),
          { params: Promise.resolve({ id: String(scId) }) }
        )
      )
    );
    assert.equal(scDetail.status, 200);
    const scItems = scDetail.json.items.map((it: any) => ({
      itemId: it.id,
      countedQuantity: it.expectedQuantity,
    }));
    const scPatch = await withDb(async () =>
      readNextResponse(
        await nextStockCountPatch(
          makeNextRequest(`/api/inventory/stock-counts/${scId}`, {
            method: 'PATCH',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { items: scItems },
          }),
          { params: Promise.resolve({ id: String(scId) }) }
        )
      )
    );
    assert.equal(scPatch.status, 200);

    const scComplete = await withDb(async () =>
      readNextResponse(
        await nextStockCountCompletePost(
          makeNextRequest(`/api/inventory/stock-counts/${scId}/complete`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {},
          }),
          { params: Promise.resolve({ id: String(scId) }) }
        )
      )
    );
    assert.equal(scComplete.status, 200);

    // Next.js Check: /api/inventory/summary + /api/inventory (Seller cost redacted) + /api/purchases/[id]
    const [nextInvSum, nextSellerInv, nextPur] = await Promise.all([
      withDb(async () =>
        readNextResponse(
          await nextInventorySummaryGet(
            makeNextRequest('/api/inventory/summary', { cookieToken: ownerCookie })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextInventoryGet(makeNextRequest('/api/inventory', { cookieToken: sellerACookie }))
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextPurchaseDetailGet(
            makeNextRequest(`/api/purchases/${purchaseId}`, { cookieToken: ownerCookie }),
            { params: Promise.resolve({ id: String(purchaseId) }) }
          )
        )
      ),
    ]);

    assert.equal(nextInvSum.status, 200);
    assert.ok(typeof nextInvSum.json.summary?.activeProducts === 'number');
    assert.equal(nextSellerInv.status, 200);
    assert.equal(nextSellerInv.json.items[0].weightedAverageCostPaisa, undefined);
    assert.equal(nextPur.status, 200);
    assert.ok(nextPur.json.purchase.purchaseNumber);

    // Expiry & reorder suggestions
    const expy = await withDb(async () =>
      readNextResponse(
        await nextInventoryExpiryGet(
          makeNextRequest('/api/inventory/expiry', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(expy.status, 200);
    const reo = await withDb(async () =>
      readNextResponse(
        await nextReorderSuggestionsGet(
          makeNextRequest('/api/inventory/reorder-suggestions', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(reo.status, 200);
  });

  it('5. executes Customers, POS Checkout, Concurrency, Payments, Returns, Refunds, Cancellation & PDFs', async () => {
    const custRes = await withDb(async () =>
      readNextResponse(
        await nextCustomersPost(
          makeNextRequest('/api/customers', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: { name: 'Ayesha Khan', phone: '03219876543', cnic: '42101-9876543-1', city: 'Karachi' },
          })
        )
      )
    );
    assert.equal(custRes.status, 201);
    customerId = custRes.json.customer.id;

    // POS Products & Batches redact cost for Seller
    const [posProds, posBatches] = await Promise.all([
      withDb(async () =>
        readNextResponse(
          await nextPosProductsGet(makeNextRequest('/api/pos/products', { cookieToken: sellerACookie }))
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextPosProductBatchesGet(
            makeNextRequest(`/api/pos/products/${productId}/batches`, {
              cookieToken: sellerACookie,
            }),
            { params: Promise.resolve({ id: String(productId) }) }
          )
        )
      ),
    ]);
    assert.equal(posProds.status, 200);
    assert.equal(posProds.json.products[0].purchasePricePaisa, undefined);
    assert.equal(posBatches.status, 200);
    assert.equal(posBatches.json.batches[0].unitCostSnapshotPaisa, undefined);

    // Concurrent checkout test on product2 (only 1 unit in stock): 1 succeeds, 1 fails!
    const concurrentCheckouts = await Promise.all([
      withDb(async () =>
        readNextResponse(
          await nextPosCheckoutPost(
            makeNextRequest('/api/pos/checkout', {
              method: 'POST',
              cookieToken: sellerACookie,
              body: {
                customerId,
                items: [{ productId: product2Id, quantity: 1 }],
                paymentMethod: 'cash',
                paidAmountPkr: 1100,
                idempotencyKey: 'conc-p4-0001',
              },
            })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextPosCheckoutPost(
            makeNextRequest('/api/pos/checkout', {
              method: 'POST',
              cookieToken: sellerBCookie,
              body: {
                customerId,
                items: [{ productId: product2Id, quantity: 1 }],
                paymentMethod: 'cash',
                paidAmountPkr: 1100,
                idempotencyKey: 'conc-p4-0002',
              },
            })
          )
        )
      ),
    ]);
    const succeeded = concurrentCheckouts.filter((r) => r.status === 201);
    const failed = concurrentCheckouts.filter((r) => r.status >= 400);
    assert.equal(succeeded.length, 1);
    assert.equal(failed.length, 1);
    order2Id = succeeded[0].json.order.id;

    // Main POS checkout on product 1 (3 units @ 2600 PKR = 7800 PKR, partial payment 4000 PKR)
    const coRes = await withDb(async () =>
      readNextResponse(
        await nextPosCheckoutPost(
          makeNextRequest('/api/pos/checkout', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              customerId,
              items: [{ productId, quantity: 3 }],
              paymentMethod: 'cash',
              paidAmountPkr: 4000,
              idempotencyKey: 'main-p4-order-1',
            },
          })
        )
      )
    );
    assert.equal(coRes.status, 201);
    orderId = coRes.json.order.id;
    invoiceId = coRes.json.invoice.id;

    // Same-branch Shopkeeper B can view Shop 1 order detail (cross-shop isolation is enforced across shops)
    const sameShopGet = await withDb(async () =>
      readNextResponse(
        await nextOrderDetailGet(
          makeNextRequest(`/api/orders/${orderId}`, { cookieToken: sellerBCookie }),
          { params: Promise.resolve({ id: String(orderId) }) }
        )
      )
    );
    assert.equal(sameShopGet.status, 200);

    // Record partial payment on order 1 (remaining 3800 PKR)
    const payOrder = await withDb(async () =>
      readNextResponse(
        await nextOrderPaymentPost(
          makeNextRequest(`/api/orders/${orderId}/payments`, {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              amountPkr: 3800,
              paymentMethod: 'card',
              idempotencyKey: 'order1-balance-pay',
            },
          }),
          { params: Promise.resolve({ id: String(orderId) }) }
        )
      )
    );
    assert.equal(payOrder.status, 201);
    const paymentId = payOrder.json.payment.id;

    // Issue Payment Receipt + download PDF (returns 200 if already auto-issued, or 201 if newly issued)
    const rcpIssue = await withDb(async () =>
      readNextResponse(
        await nextReceiptIssuePost(
          makeNextRequest('/api/payment-receipts/issue', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: { paymentId },
          })
        )
      )
    );
    assert.ok(rcpIssue.status === 200 || rcpIssue.status === 201);
    const receiptId = rcpIssue.json.receipt.id;

    const rcpPdf = await withDb(async () =>
      readNextResponse(
        await nextReceiptPdfGet(
          makeNextRequest(`/api/payment-receipts/${receiptId}/pdf`, { cookieToken: sellerACookie }),
          { params: Promise.resolve({ id: String(receiptId) }) }
        )
      )
    );
    assert.equal(rcpPdf.status, 200);
    assert.equal(rcpPdf.headers.get('content-type'), 'application/pdf');
    assert.ok(rcpPdf.buf.subarray(0, 4).toString('utf8') === '%PDF');

    // Invoice print-data, reprint, PDF, and 405 DELETE guard
    const invByOrd = await withDb(async () =>
      readNextResponse(
        await nextInvoiceByOrderGet(
          makeNextRequest(`/api/invoices/by-order/${orderId}`, { cookieToken: sellerACookie }),
          { params: Promise.resolve({ orderId: String(orderId) }) }
        )
      )
    );
    assert.equal(invByOrd.status, 200);

    const invReprint = await withDb(async () =>
      readNextResponse(
        await nextInvoiceReprintPost(
          makeNextRequest(`/api/invoices/${invoiceId}/reprint`, {
            method: 'POST',
            cookieToken: sellerACookie,
          }),
          { params: Promise.resolve({ id: String(invoiceId) }) }
        )
      )
    );
    assert.equal(invReprint.status, 200);

    const invPdf = await withDb(async () =>
      readNextResponse(
        await nextInvoicePdfGet(
          makeNextRequest(`/api/invoices/${invoiceId}/pdf?paperSize=A4`, {
            cookieToken: sellerACookie,
          }),
          { params: Promise.resolve({ id: String(invoiceId) }) }
        )
      )
    );
    assert.equal(invPdf.status, 200);
    assert.ok(invPdf.buf.subarray(0, 4).toString('utf8') === '%PDF');

    const invDel = await withDb(async () =>
      readNextResponse(
        await nextInvoiceDelete(
          makeNextRequest(`/api/invoices/${invoiceId}`, {
            method: 'DELETE',
            cookieToken: ownerCookie,
          })
        )
      )
    );
    assert.equal(invDel.status, 405);
    assert.equal(invDel.json.error.code, 'IMMUTABLE_INVOICE');

    // Return eligibility + partial return + refund + over-return block
    const elig = await withDb(async () =>
      readNextResponse(
        await nextOrderReturnEligibilityGet(
          makeNextRequest(`/api/orders/${orderId}/return-eligibility`, {
            cookieToken: sellerACookie,
          }),
          { params: Promise.resolve({ id: String(orderId) }) }
        )
      )
    );
    assert.equal(elig.status, 200);
    const firstOrderItemId = elig.json.items[0].id;

    const retRes = await withDb(async () =>
      readNextResponse(
        await nextReturnsPost(
          makeNextRequest('/api/returns', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              orderId,
              reason: 'Customer changed mind',
              items: [{ orderItemId: firstOrderItemId, quantity: 1, disposition: 'restock' }],
              initialRefund: {
                amountPkr: 2600,
                refundMethod: 'cash',
              },
            },
          })
        )
      )
    );
    assert.equal(retRes.status, 201);
    returnId = retRes.json.returnRecord.id;

    // Over-return attempt (trying to return 3 more when only 2 remain) must reject!
    const overRet = await withDb(async () =>
      readNextResponse(
        await nextReturnsPost(
          makeNextRequest('/api/returns', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              orderId,
              reason: 'Damaged product',
              items: [{ orderItemId: firstOrderItemId, quantity: 3, disposition: 'damaged' }],
            },
          })
        )
      )
    );
    assert.equal(overRet.status, 400);

    // Returns lookup parity
    const lookupRes = await withDb(async () =>
      readNextResponse(
        await nextReturnsLookupGet(
          makeNextRequest(`/api/returns/lookup?q=${encodeURIComponent(coRes.json.order.invoiceNumber)}`, {
            cookieToken: sellerACookie,
          })
        )
      )
    );
    assert.equal(lookupRes.status, 200);

    // Order cancellation on a fresh unpaid order restores stock atomically
    const ord3 = await withDb(async () =>
      readNextResponse(
        await nextOrdersPost(
          makeNextRequest('/api/orders', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              customerId,
              items: [{ productId, quantity: 1 }],
              paymentMethod: 'Cash',
              paidAmountPkr: 0,
              idempotencyKey: 'order3-cancel-test',
            },
          })
        )
      )
    );
    assert.equal(ord3.status, 201);

    const cancelToken = await issueOwnerActionToken(withDb, ownerCookie, {
      password: 'OwnerP4@Password!',
      actionType: 'void',
      entityType: 'order',
      entityId: ord3.json.order.id,
    });

    const cancelRes = await withDb(async () =>
      readNextResponse(
        await nextOrderCancelPost(
          makeNextRequest(`/api/orders/${ord3.json.order.id}/cancel`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: {
              'x-shop-id': '1',
              'x-owner-action-token': cancelToken,
            },
            body: { reason: 'Customer cancelled before pickup' },
          }),
          { params: Promise.resolve({ id: String(ord3.json.order.id) }) }
        )
      )
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.order.orderStatus, 'cancelled');
  });

  it('6. executes Expenses, Accounting Ledger, P&L, Health, Dashboards & Reports/Exports Parity', async () => {
    // Load chart accounts to bind a real expense account ID
    const accRes = await withDb(async () =>
      readNextResponse(
        await nextAccountingAccountsGet(
          makeNextRequest('/api/accounting/accounts', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(accRes.status, 200);
    const expenseAcc = accRes.json.accounts.find((a: any) => a.accountType === 'expense');
    assert.ok(expenseAcc);

    // Expense category + attachment + draft expense -> post -> payment -> delete 405
    const expCat = await withDb(async () =>
      readNextResponse(
        await nextExpenseCategoriesPost(
          makeNextRequest('/api/expense-categories', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { name: 'Utilities & Internet', accountId: expenseAcc.id },
          })
        )
      )
    );
    assert.equal(expCat.status, 201);
    expenseCategoryId = expCat.json.category.id;

    const expAtt = await withDb(async () =>
      readNextResponse(
        await nextExpenseAttachmentPost(
          makeNextRequest('/api/expenses/attachments', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              fileName: 'electric-bill.pdf',
              mimeType: 'application/pdf',
              dataBase64: createValidTestPdfBuffer().toString('base64'),
            },
          })
        )
      )
    );
    assert.equal(expAtt.status, 201);

    const expCreate = await withDb(async () =>
      readNextResponse(
        await nextExpensesPost(
          makeNextRequest('/api/expenses', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              categoryId: expenseCategoryId,
              description: 'Shop Electricity Bill',
              amountPkr: 800,
              paymentMethod: 'cash',
              status: 'draft',
              attachmentStorageKey: expAtt.json.attachment.storageKey,
              attachmentUrl: expAtt.json.attachment.url,
              attachmentName: expAtt.json.attachment.fileName,
            },
          })
        )
      )
    );
    assert.equal(expCreate.status, 201);
    expenseId = expCreate.json.expense.id;

    const expPost = await withDb(async () =>
      readNextResponse(
        await nextExpensePostPost(
          makeNextRequest(`/api/expenses/${expenseId}/post`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { paidAmountPkr: 400, paymentMethod: 'cash' },
          }),
          { params: Promise.resolve({ id: String(expenseId) }) }
        )
      )
    );
    assert.equal(expPost.status, 200);

    const expPay = await withDb(async () =>
      readNextResponse(
        await nextExpensePaymentPost(
          makeNextRequest(`/api/expenses/${expenseId}/payments`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: { amountPkr: 400, paymentMethod: 'cash' },
          }),
          { params: Promise.resolve({ id: String(expenseId) }) }
        )
      )
    );
    assert.equal(expPay.status, 201);

    const delExpToken = await issueOwnerActionToken(withDb, ownerCookie, {
      password: 'OwnerP4@Password!',
      actionType: 'delete',
      entityType: 'expense',
      entityId: expenseId,
    });
    const expDel = await withDb(async () =>
      readNextResponse(
        await nextExpenseDelete(
          makeNextRequest(`/api/expenses/${expenseId}`, {
            method: 'DELETE',
            cookieToken: ownerCookie,
            headers: { 'x-owner-action-token': delExpToken },
          }),
          { params: Promise.resolve({ id: String(expenseId) }) }
        )
      )
    );
    assert.equal(expDel.status, 409);
    assert.equal(expDel.json.code, 'ONLY_DRAFT_DELETABLE');

    // Accounting health + P&L + PDF + CSV + Cash movement + Maintenance backfill
    const cashMov = await withDb(async () =>
      readNextResponse(
        await nextCashMovementPost(
          makeNextRequest('/api/accounting/cash-bank/movements', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              movementType: 'owner_capital',
              accountCode: '1000',
              direction: 'inflow',
              amountPkr: 10000,
              reason: 'Owner opening float',
            },
          })
        )
      )
    );
    assert.equal(cashMov.status, 201);

    const [nextHealth, nextPnl, nextOwnerSum, nextRepSales] = await Promise.all([
      withDb(async () =>
        readNextResponse(
          await nextAccountingHealthGet(
            makeNextRequest('/api/accounting/health', { cookieToken: ownerCookie })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextAccountingPnlGet(
            makeNextRequest('/api/accounting/profit-loss?preset=this_month', {
              cookieToken: ownerCookie,
            })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextDashboardOwnerSummaryGet(
            makeNextRequest('/api/dashboard/owner/summary?preset=this_month', {
              cookieToken: ownerCookie,
            })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextReportsSalesGet(
            makeNextRequest('/api/reports/sales?preset=this_month', { cookieToken: ownerCookie })
          )
        )
      ),
    ]);

    assert.equal(nextHealth.status, 200);
    assert.ok(['healthy', 'attention'].includes(nextHealth.json.overallStatus));
    assert.equal(nextHealth.json.missingPostingsCount, 0);
    assert.equal(
      nextHealth.json.checks.find((c: any) => c.id === 'balanced_entries')?.status,
      'pass'
    );
    assert.equal(
      nextHealth.json.checks.find((c: any) => c.id === 'duplicate_postings')?.status,
      'pass'
    );
    assert.equal(nextPnl.status, 200);
    assert.ok(nextPnl.json.statement);
    assert.equal(nextOwnerSum.status, 200);
    assert.ok(nextOwnerSum.json.kpis);
    assert.equal(nextRepSales.status, 200);
    assert.ok(nextRepSales.json.summary);

    // Accounting PDF & CSV
    const accPdf = await withDb(async () =>
      readNextResponse(
        await nextAccountingReportPdfGet(
          makeNextRequest('/api/accounting/reports/profit_loss/pdf?preset=this_month', {
            cookieToken: ownerCookie,
          }),
          { params: Promise.resolve({ type: 'profit_loss' }) }
        )
      )
    );
    assert.equal(accPdf.status, 200);
    assert.ok(accPdf.buf.subarray(0, 4).toString('utf8') === '%PDF');

    const accCsv = await withDb(async () =>
      readNextResponse(
        await nextAccountingExportCsvGet(
          makeNextRequest('/api/accounting/export/profit_loss?preset=this_month', {
            cookieToken: ownerCookie,
          }),
          { params: Promise.resolve({ type: 'profit_loss' }) }
        )
      )
    );
    assert.equal(accCsv.status, 200);
    assert.match(accCsv.text, /Net Sales Revenue/);

    // Unified Report Export (Owner XLSX & Seller RBAC)
    const ownerXlsx = await withDb(async () =>
      readNextResponse(
        await nextReportsExportPost(
          makeNextRequest('/api/reports/export', {
            method: 'POST',
            cookieToken: ownerCookie,
            body: {
              reportType: 'sales',
              format: 'xlsx',
              filters: { preset: 'this_month' },
            },
          })
        )
      )
    );
    assert.equal(ownerXlsx.status, 200);
    assert.ok(ownerXlsx.headers.get('x-export-row-count'));

    const sellerOwnerExport = await withDb(async () =>
      readNextResponse(
        await nextReportsExportPost(
          makeNextRequest('/api/reports/export', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: { reportType: 'profit-loss', format: 'csv', filters: { preset: 'this_month' } },
          })
        )
      )
    );
    assert.equal(sellerOwnerExport.status, 403);

    const sellerCounterExport = await withDb(async () =>
      readNextResponse(
        await nextReportsExportPost(
          makeNextRequest('/api/reports/export', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              reportType: 'sales',
              format: 'csv',
              filters: { preset: 'this_month' },
            },
          })
        )
      )
    );
    assert.equal(sellerCounterExport.status, 200);

    // Admin CSV export
    const ordersCsv = await withDb(async () =>
      readNextResponse(
        await nextAdminExportCsvGet(
          makeNextRequest('/api/exports/orders', { cookieToken: ownerCookie }),
          { params: Promise.resolve({ type: 'orders' }) }
        )
      )
    );
    assert.equal(ordersCsv.status, 200);
    assert.match(ordersCsv.text, /Order ID/);

    const taxStatus = await withDb(async () =>
      readNextResponse(
        await nextReportsTaxStatusGet(
          makeNextRequest('/api/reports/tax-status', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(taxStatus.status, 200);
    assert.equal(taxStatus.json.available, false);
  });

  it('7. verifies System Settings, Backups, Security, Notifications & Cron Secret Parity', async () => {
    // Role-scoped settings & payments parity
    const [sellerSet, ownerSet, sellerPays] = await Promise.all([
      withDb(async () =>
        readNextResponse(
          await nextSettingsGet(makeNextRequest('/api/settings', { cookieToken: sellerACookie }))
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextOwnerSettingsGet(
            makeNextRequest('/api/owner/settings', { cookieToken: ownerCookie })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextPaymentsGet(makeNextRequest('/api/payments', { cookieToken: sellerACookie }))
        )
      ),
    ]);
    assert.equal(sellerSet.status, 200);
    assert.equal(sellerSet.json.settings.maxLoginAttempts, undefined);
    assert.equal(ownerSet.status, 200);
    assert.equal(sellerPays.status, 200);

    // Persistent Backup: Create -> Verify -> Download -> Restore Safeguard -> Direct JSON Export
    const createBak = await withDb(async () =>
      readNextResponse(
        await nextOwnerBackupsPost(
          makeNextRequest('/api/owner/backups', {
            method: 'POST',
            cookieToken: ownerCookie,
            body: { backupType: 'manual' },
          })
        )
      )
    );
    assert.equal(createBak.status, 201);
    backupId = createBak.json.backup.id;
    const backupNumber = createBak.json.backup.backupNumber;

    const verifyBak = await withDb(async () =>
      readNextResponse(
        await nextOwnerBackupVerifyPost(
          makeNextRequest(`/api/owner/backups/${backupId}/verify`, {
            method: 'POST',
            cookieToken: ownerCookie,
          }),
          { params: Promise.resolve({ id: String(backupId) }) }
        )
      )
    );
    assert.equal(verifyBak.status, 200);
    assert.equal(verifyBak.json.backup.verificationStatus, 'verified');

    const dlBak = await withDb(async () =>
      readNextResponse(
        await nextOwnerBackupDownloadGet(
          makeNextRequest(`/api/owner/backups/${backupId}/download`, { cookieToken: ownerCookie }),
          { params: Promise.resolve({ id: String(backupId) }) }
        )
      )
    );
    assert.equal(dlBak.status, 200);
    assert.ok(dlBak.headers.get('x-backup-sha256'));

    const isoRestoreToken = await issueOwnerActionToken(withDb, ownerCookie, {
      password: 'OwnerP4@Password!',
      actionType: 'security_action',
      entityType: 'database_backup',
      entityId: backupId,
    });

    const isoRestore = await withDb(async () =>
      readNextResponse(
        await nextOwnerBackupRestorePost(
          makeNextRequest(`/api/owner/backups/${backupId}/restore`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-owner-action-token': isoRestoreToken },
            body: {
              mode: 'isolated_schema_verify',
              confirmationPhrase: `VERIFY RESTORE ${backupNumber}`,
            },
          }),
          { params: Promise.resolve({ id: String(backupId) }) }
        )
      )
    );
    assert.equal(isoRestore.status, 200);

    const liveRestoreToken = await issueOwnerActionToken(withDb, ownerCookie, {
      password: 'OwnerP4@Password!',
      actionType: 'security_action',
      entityType: 'database_backup',
      entityId: backupId,
    });

    const liveRestore = await withDb(async () =>
      readNextResponse(
        await nextOwnerBackupRestorePost(
          makeNextRequest(`/api/owner/backups/${backupId}/restore`, {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-owner-action-token': liveRestoreToken },
            body: {
              mode: 'controlled_apply',
              confirmationPhrase: `RESTORE LIVE ${backupNumber}`,
            },
          }),
          { params: Promise.resolve({ id: String(backupId) }) }
        )
      )
    );
    assert.equal(liveRestore.status, 409);
    assert.ok(liveRestore.json.restoreLog);

    const directBackup = await withDb(async () =>
      readNextResponse(
        await nextBackupExportGet(
          makeNextRequest('/api/backup/export', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(directBackup.status, 200);
    assert.ok(directBackup.headers.get('x-backup-sha256'));

    // Storage status, security overview, audit logs & system health
    const [secRes, storRes, sysHealthRes, auditRes] = await Promise.all([
      withDb(async () =>
        readNextResponse(
          await nextOwnerSecurityGet(
            makeNextRequest('/api/owner/security', { cookieToken: ownerCookie })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextOwnerStorageStatusGet(
            makeNextRequest('/api/owner/storage-status', { cookieToken: ownerCookie })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextOwnerSystemHealthGet(
            makeNextRequest('/api/owner/system-health', { cookieToken: ownerCookie })
          )
        )
      ),
      withDb(async () =>
        readNextResponse(
          await nextAuditLogsGet(makeNextRequest('/api/audit-logs', { cookieToken: ownerCookie }))
        )
      ),
    ]);
    assert.equal(secRes.status, 200);
    assert.equal(storRes.status, 200);
    assert.equal(sysHealthRes.status, 200);
    assert.equal(sysHealthRes.json.database.connected, true);
    assert.equal(sysHealthRes.json.targetDatabase.healthy, true);
    assert.equal(auditRes.status, 200);

    // Cron secret enforcement (503 when unset -> 401 on wrong secret -> 200 with valid Bearer secret)
    delete process.env.CRON_SECRET;
    const cronUnset = await withDb(async () =>
      readNextResponse(
        await nextCronDailyScanPost(
          makeNextRequest('/api/internal/jobs/daily-scan', { method: 'POST' })
        )
      )
    );
    assert.equal(cronUnset.status, 503);

    process.env.CRON_SECRET = 'phase4-cron-secret-value';
    const cronBad = await withDb(async () =>
      readNextResponse(
        await nextCronDailyScanPost(
          makeNextRequest('/api/internal/jobs/daily-scan', {
            method: 'POST',
            headers: { authorization: 'Bearer wrong-secret' },
          })
        )
      )
    );
    assert.equal(cronBad.status, 401);

    const cronOk = await withDb(async () =>
      readNextResponse(
        await nextCronDailyScanPost(
          makeNextRequest('/api/internal/jobs/daily-scan', {
            method: 'POST',
            headers: { authorization: 'Bearer phase4-cron-secret-value' },
          })
        )
      )
    );
    assert.equal(cronOk.status, 200);

    // Vercel Cron invokes endpoints via GET with Authorization: Bearer <CRON_SECRET>
    const cronGetBad = await withDb(async () =>
      readNextResponse(
        await nextCronDailyScanGet(
          makeNextRequest('/api/internal/jobs/daily-scan', {
            method: 'GET',
            headers: { authorization: 'Bearer wrong-secret' },
          })
        )
      )
    );
    assert.equal(cronGetBad.status, 401);

    const cronGetOk = await withDb(async () =>
      readNextResponse(
        await nextCronDailyScanGet(
          makeNextRequest('/api/internal/jobs/daily-scan', {
            method: 'GET',
            headers: { authorization: 'Bearer phase4-cron-secret-value' },
          })
        )
      )
    );
    assert.equal(cronGetOk.status, 200);
    assert.equal(cronGetOk.json.success, true);

    // Owner manual automation job + notifications listing & RBAC
    const manJob = await withDb(async () =>
      readNextResponse(
        await nextAutomationRunPost(
          makeNextRequest('/api/owner/automation/jobs/expiry-scan/run', {
            method: 'POST',
            cookieToken: ownerCookie,
            body: { force: true },
          }),
          { params: Promise.resolve({ jobName: 'expiry-scan' }) }
        )
      )
    );
    assert.equal(manJob.status, 200);

    const notifs = await withDb(async () =>
      readNextResponse(
        await nextNotificationsGet(
          makeNextRequest('/api/notifications', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(notifs.status, 200);

    const unread = await withDb(async () =>
      readNextResponse(
        await nextUnreadCountGet(
          makeNextRequest('/api/notifications/unread-count', { cookieToken: ownerCookie })
        )
      )
    );
    assert.equal(unread.status, 200);

    const sellerGlobalCleanup = await withDb(async () =>
      readNextResponse(
        await nextNotificationsCleanupPost(
          makeNextRequest('/api/notifications/cleanup', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: { mode: 'expired', scope: 'global' },
          })
        )
      )
    );
    assert.equal(sellerGlobalCleanup.status, 403);
  });

  it('8. enforces direct-to-R2 presigned uploads, Range magic-byte verification, signed >3.5 MB downloads & Firebase key normalization', async () => {
    // Firebase private key normalization (escaped \n, CRLF, outer quotes)
    const rawKey = '"-----BEGIN PRIVATE KEY-----\\nABC\\r\\nDEF\\n-----END PRIVATE KEY-----\\n"';
    const normKey = normalizeFirebasePrivateKey(rawKey);
    assert.equal(
      normKey,
      '-----BEGIN PRIVATE KEY-----\nABC\nDEF\n-----END PRIVATE KEY-----'
    );

    // Seller cannot presign owner-only document uploads
    const sellerPresign = await withDb(async () =>
      readNextResponse(
        await nextUploadPresignPost(
          makeNextRequest('/api/uploads/presign', {
            method: 'POST',
            cookieToken: sellerACookie,
            body: {
              purpose: 'document',
              fileName: 'blocked.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 1024,
            },
          })
        )
      )
    );
    assert.equal(sellerPresign.status, 403);

    // Owner requests presigned PUT grant for a 4.1 MB PDF (above 3.5 MB threshold)
    const headerBuf = createValidTestPdfBuffer();
    const padSize = 4_100_000 - headerBuf.length;
    const largePdfBuf = Buffer.concat([headerBuf, Buffer.alloc(padSize, 0x20)]);

    const presignRes = await withDb(async () =>
      readNextResponse(
        await nextUploadPresignPost(
          makeNextRequest('/api/uploads/presign', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              purpose: 'document',
              fileName: 'large-supplier-dossier.pdf',
              mimeType: 'application/pdf',
              sizeBytes: largePdfBuf.length,
            },
          })
        )
      )
    );
    assert.equal(presignRes.status, 200);
    assert.ok(presignRes.json.uploadUrl.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.ok(presignRes.json.storageKey.startsWith('vc_doc_'));

    // Upload directly to Mock R2 (bypasses Vercel function body)
    const directPut = await fetch(presignRes.json.uploadUrl, {
      method: 'PUT',
      headers: presignRes.json.requiredHeaders,
      body: new Uint8Array(largePdfBuf),
    });
    assert.equal(directPut.status, 200);
    assert.ok(mockR2.objects.has(presignRes.json.storageKey));

    // Complete upload -> server runs HEAD + 64-byte Range magic-byte verification
    const completeRes = await withDb(async () =>
      readNextResponse(
        await nextUploadCompletePost(
          makeNextRequest('/api/uploads/complete', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              purpose: 'document',
              storageKey: presignRes.json.storageKey,
              fileName: 'large-supplier-dossier.pdf',
              mimeType: 'application/pdf',
              sizeBytes: largePdfBuf.length,
            },
          })
        )
      )
    );
    assert.equal(completeRes.status, 201);
    assert.equal(completeRes.json.sizeBytes, largePdfBuf.length);
    assert.equal(completeRes.json.storageBackend, 'r2');

    // Spoofed upload (SVG script disguised as PDF) must fail completion & purge R2 object
    const spoofedBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
    const spoofPresign = await withDb(async () =>
      readNextResponse(
        await nextUploadPresignPost(
          makeNextRequest('/api/uploads/presign', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              purpose: 'document',
              fileName: 'evil.pdf',
              mimeType: 'application/pdf',
              sizeBytes: spoofedBuf.length,
            },
          })
        )
      )
    );
    assert.equal(spoofPresign.status, 200);
    await fetch(spoofPresign.json.uploadUrl, {
      method: 'PUT',
      headers: spoofPresign.json.requiredHeaders,
      body: new Uint8Array(spoofedBuf),
    });
    assert.ok(mockR2.objects.has(spoofPresign.json.storageKey));

    const spoofComplete = await withDb(async () =>
      readNextResponse(
        await nextUploadCompletePost(
          makeNextRequest('/api/uploads/complete', {
            method: 'POST',
            cookieToken: ownerCookie,
            headers: { 'x-shop-id': '1' },
            body: {
              purpose: 'document',
              storageKey: spoofPresign.json.storageKey,
              fileName: 'evil.pdf',
              mimeType: 'application/pdf',
              sizeBytes: spoofedBuf.length,
            },
          })
        )
      )
    );
    assert.equal(spoofComplete.status, 400);
    assert.equal(spoofComplete.json.error.code, 'UNSUPPORTED_ATTACHMENT_CONTENT');
    assert.equal(mockR2.objects.has(spoofPresign.json.storageKey), false);

    // Download authorization: Seller blocked (403); Owner >3.5 MB gets 302 signed R2 redirect & JSON grant
    const largeDocKey = presignRes.json.storageKey;
    const sellerLargeDoc = await withDb(async () =>
      readNextResponse(
        await nextImageGet(
          makeNextRequest(`/api/images/${encodeURIComponent(largeDocKey)}`, {
            cookieToken: sellerACookie,
          }),
          { params: Promise.resolve({ storageKey: largeDocKey }) }
        )
      )
    );
    assert.equal(sellerLargeDoc.status, 403);

    const ownerLargeRedirect = await withDb(async () =>
      nextImageGet(
        makeNextRequest(`/api/images/${encodeURIComponent(largeDocKey)}`, {
          cookieToken: ownerCookie,
        }),
        { params: Promise.resolve({ storageKey: largeDocKey }) }
      )
    );
    assert.equal(ownerLargeRedirect.status, 302);
    const signedLocation = ownerLargeRedirect.headers.get('location') || '';
    assert.ok(signedLocation.includes('X-Amz-Algorithm=AWS4-HMAC-SHA256'));
    assert.equal(ownerLargeRedirect.headers.get('referrer-policy'), 'no-referrer');
    assert.match(ownerLargeRedirect.headers.get('cache-control') || '', /no-store/);

    // Direct signed R2 GET fetches exact 4.1 MB PDF without touching Next.js function payload
    const directSignedGet = await fetch(signedLocation);
    assert.equal(directSignedGet.status, 200);
    const downloadedBuf = Buffer.from(await directSignedGet.arrayBuffer());
    assert.equal(downloadedBuf.length, largePdfBuf.length);
    assert.equal(downloadedBuf.subarray(0, 5).toString('utf8'), '%PDF-');

    const ownerLargeJson = await withDb(async () =>
      readNextResponse(
        await nextImageGet(
          makeNextRequest(`/api/images/${encodeURIComponent(largeDocKey)}?format=json`, {
            cookieToken: ownerCookie,
          }),
          { params: Promise.resolve({ storageKey: largeDocKey }) }
        )
      )
    );
    assert.equal(ownerLargeJson.status, 200);
    assert.equal(ownerLargeJson.json.directTransfer, true);
    assert.equal(ownerLargeJson.json.sizeBytes, largePdfBuf.length);
  });
});
