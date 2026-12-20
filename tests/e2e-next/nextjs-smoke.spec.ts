import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const OWNER_BOOTSTRAP_SECRET =
  process.env.PLAYWRIGHT_OWNER_BOOTSTRAP_SECRET || 'playwright-bootstrap-secret-2026';
const OWNER_USERNAME = 'owner_next_e2e';
const OWNER_PASSWORD = 'OwnerNextPass!2026';
const SELLER_USERNAME = 'bilal_next_e2e';
const SELLER_TEMP_PASSWORD = 'TempNextPass!2026';
const SELLER_NEW_PASSWORD = 'SellerNextPass!2026';

async function attachErrorTracking(page: Page): Promise<{
  consoleErrors: string[];
  pageErrors: string[];
  unexpectedServerErrors: string[];
}> {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const unexpectedServerErrors: string[] = [];

  page.on('response', (res) => {
    const status = res.status();
    const url = res.url();
    if (status >= 500) {
      unexpectedServerErrors.push(`${status} ${url}`);
    } else if (status === 401 && !url.endsWith('/api/auth/me')) {
      unexpectedServerErrors.push(`${status} ${url}`);
    } else if (status === 403) {
      unexpectedServerErrors.push(`${status} ${url}`);
    }
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (
        !text.includes('WebSocket') &&
        !text.includes('ws://') &&
        !text.includes('status of 401 (Unauthorized)')
      ) {
        consoleErrors.push(text);
      }
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });

  return { consoleErrors, pageErrors, unexpectedServerErrors };
}

async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const overflow = await page.evaluate(() => {
    return document.documentElement.scrollWidth - window.innerWidth;
  });
  expect(overflow, `Horizontal overflow detected on ${contextLabel}`).toBeLessThanOrEqual(1);
}

test.describe('VelaCore Next.js App Router Production E2E Suite', () => {
  test('Complete Owner & Seller App Router workflows, RBAC, exports, backups, and responsive layout pass cleanly', async ({
    page,
  }) => {
    const tracker = await attachErrorTracking(page);

    // -------------------------------------------------------------------------
    // 1. Unauthenticated Server Redirect + Owner Bootstrap + Sign In + Refresh
    // -------------------------------------------------------------------------
    await page.goto('/owner/dashboard');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('Initialize VelaCore Store')).toBeVisible();

    const secretInput = page.locator('#owner-bootstrap-secret');
    if (await secretInput.isVisible()) {
      await secretInput.fill(OWNER_BOOTSTRAP_SECRET);
    }

    await page.locator('#owner-fullname').fill('Tariq Next');
    await page.locator('#owner-username').fill(OWNER_USERNAME);
    await page.locator('#owner-email').fill('tariq@velacore-next-e2e.pk');
    await page.locator('#owner-password').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Initialize VelaCore Store' }).click();

    await expect(page).toHaveURL(/\/owner\/dashboard/);
    await expect(page.getByRole('heading', { name: 'Overview Dashboard' })).toBeVisible();
    await page.setViewportSize({ width: 1366, height: 768 });
    await assertNoHorizontalOverflow(page, 'owner dashboard desktop 1366x768');

    // Verify tablet layout
    await page.setViewportSize({ width: 768, height: 1024 });
    await assertNoHorizontalOverflow(page, 'owner dashboard tablet 768x1024');

    // Verify mobile layout & drawer interaction
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, 'owner dashboard mobile 390x844');
    await page.getByLabel('Open menu').click();
    await expect(
      page.getByRole('dialog', { name: 'Navigation menu' }).getByRole('button', {
        name: 'Overview',
        exact: true,
      })
    ).toBeVisible();
    await page.getByRole('dialog', { name: 'Navigation menu' }).getByLabel('Close navigation').click();
    await page.setViewportSize({ width: 1366, height: 768 });

    // Verify SSR reload keeps Owner signed in and dashboard data loads cleanly
    await page.reload();
    await expect(page).toHaveURL(/\/owner\/dashboard/);
    await expect(page.getByRole('heading', { name: 'Overview Dashboard' })).toBeVisible();
    await expect(page.locator('body')).toContainText('Rs. 0.00');

    // Sign out & test real password sign-in
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.locator('#login-identifier').fill(OWNER_USERNAME);
    await page.locator('#login-password').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/dashboard/);

    // -------------------------------------------------------------------------
    // 2. Categories, Products, Product Detail & Inventory Views
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Categories', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/categories/);
    await page.getByPlaceholder('e.g. Skincare, Serums, Lip Care').fill('Next Serums');
    await page
      .getByPlaceholder('Short description of products in this category...')
      .fill('App Router verified skincare category');
    await page.getByRole('button', { name: 'Create Category' }).click();
    await expect(page.getByText('Category "Next Serums" created.')).toBeVisible();

    await page.locator('aside').getByRole('button', { name: 'Products', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/products/);
    await page.getByRole('button', { name: 'Add Product', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/products\/new/);

    await page.getByPlaceholder('e.g. Gentle Daily Face Wash 150ml').fill('VelaGlow Peptide Serum 30ml');
    await page.getByPlaceholder('e.g. FW-150-01').fill('VGP-NEXT-30');
    const priceInputs = page.getByPlaceholder('0.00');
    await priceInputs.nth(0).fill('800');
    await priceInputs.nth(1).fill('1450');
    await page.getByRole('button', { name: 'Save Product', exact: true }).click();

    await expect(page).toHaveURL(/\/owner\/products(\/\d+)?$/);
    await page.locator('aside').getByRole('button', { name: 'Products', exact: true }).click();
    await expect(page.getByText('VelaGlow Peptide Serum 30ml').first()).toBeVisible();
    await expect(page.getByText('SOLD OUT').first()).toBeVisible();

    // -------------------------------------------------------------------------
    // 2B. Multi-Shop Branch Creation, View Shop Details Modal & Portfolio Overview
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Shops', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/shops/);
    await page.getByRole('button', { name: 'New Shop Branch', exact: true }).click();
    await page.getByPlaceholder('e.g. Hyderabad Latifabad Branch').fill('Karachi Defence Branch');
    await page.getByPlaceholder('e.g. Hyderabad', { exact: true }).fill('Karachi');
    await page.getByPlaceholder('Shop #12, Auto Bhan Road, Hyderabad').fill('DHA Phase 6, Karachi');
    await page.getByRole('button', { name: 'Create Branch', exact: true }).click();
    await expect(page.locator('table').getByText('Karachi Defence Branch').first()).toBeVisible();

    // Open Shop Details modal & verify settings/counts render
    await page.getByRole('button', { name: 'Details Karachi Defence Branch' }).click();
    await expect(page.getByRole('dialog', { name: /Branch Details — Karachi Defence Branch/ })).toBeVisible();
    await expect(page.getByText('Invoice Prefix & Layout')).toBeVisible();
    await page.getByRole('button', { name: 'Close branch details' }).click();

    // Navigate back to Overview Dashboard and check All-Shops Portfolio Strip
    await page.locator('aside').getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/dashboard/);
    await expect(page.getByText('Total Registered Shops')).toBeVisible();
    await expect(page.getByText('Combined Purchases (Period)')).toBeVisible();
    await expect(page.getByText('Branch Performance Comparison')).toBeVisible();

    // Switch top-bar Shop Switcher to Primary Shop (1) for branch-scoped writes
    await page.locator('#owner-branch-switcher').selectOption('1');
    await expect(page.getByText(/Viewing branch analytics for/)).toBeVisible();

    // -------------------------------------------------------------------------
    // 3. Suppliers, Purchases, Inventory Sub-routes
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Suppliers', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/suppliers/);
    await page.getByRole('button', { name: 'Add Supplier', exact: true }).click();
    await page.getByPlaceholder('e.g. Al-Noor Cosmetics Distributors').fill('Lahore Derma Supply');
    await page.getByPlaceholder('0300-0000000').fill('0300-1112233');
    await page.getByRole('button', { name: 'Create Supplier' }).click();
    await expect(page.getByText('Lahore Derma Supply').first()).toBeVisible();

    await page.goto('/owner/purchases/new');
    await expect(page.getByText('Create Stock Purchase')).toBeVisible();
    await page.getByRole('button', { name: 'Saved Supplier' }).click();
    const supplierSelect = page.locator('select').filter({ hasText: 'Choose active supplier' });
    await supplierSelect.selectOption({ index: 1 });

    await page.getByPlaceholder('Qty').first().fill('10');
    await page.getByPlaceholder('Unit Cost').first().fill('800');
    await page.getByRole('button', { name: 'Add Batch', exact: true }).click();
    await page.getByPlaceholder('Batch #').fill('BATCH-NEXT-01');
    await page.locator('input[title="Expiry Date"]').first().fill('2028-12-31');
    await page.getByPlaceholder('Qty').nth(1).fill('10');

    await page.getByRole('button', { name: 'Receive Stock Now' }).click();
    await expect(page.getByText('Confirm Purchase & Receive Stock?')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm & Receive Stock' }).click();
    await expect(page).toHaveURL(/\/owner\/purchases\/\d+/);
    await expect(page.locator('body')).toContainText('Lahore Derma Supply');

    for (const invPath of [
      '/owner/inventory',
      '/owner/inventory/batches',
      '/owner/inventory/expiry',
      '/owner/inventory/reorder',
      '/owner/inventory/stock-counts',
      '/owner/inventory/movements',
    ]) {
      await page.goto(invPath);
      await expect(page.locator('header h1')).toBeVisible();
    }

    // -------------------------------------------------------------------------
    // 4. POS Checkout, Invoice Preview & Real PDF Download
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Point of Sale', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/pos/);
    await expect(page.getByText('VelaGlow Peptide Serum 30ml').first()).toBeVisible();

    await page.getByRole('button', { name: /VelaGlow Peptide Serum 30ml/ }).first().click();
    await page.getByRole('button', { name: /Review & Confirm Sale/ }).click();
    await expect(page.getByText('Confirm Sale Summary')).toBeVisible();
    await page.getByRole('button', { name: 'Complete Sale', exact: true }).click();

    await expect(page.getByText(/Sale Completed —/)).toBeVisible();
    const saleHeadline = await page.getByText(/Ref: INV-/).textContent();
    const invoiceMatch = saleHeadline?.match(/(INV-[A-Z0-9-]+)/);
    expect(invoiceMatch).not.toBeNull();
    const invoiceNumber = invoiceMatch![1];

    await page.getByRole('button', { name: 'Open Invoice & PDF', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/invoices\/\d+/);
    await expect(page.locator('body')).toContainText(invoiceNumber);

    const [pdfDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Download PDF/ }).click(),
    ]);
    const pdfPath = await pdfDownload.path();
    expect(pdfPath).toBeTruthy();
    const pdfBuffer = fs.readFileSync(pdfPath!);
    expect(pdfBuffer.byteLength).toBeGreaterThan(500);
    expect(pdfBuffer.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    // -------------------------------------------------------------------------
    // 5. Returns & Refunds
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Returns', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/returns/);
    await page
      .getByPlaceholder('Invoice #, Order #, customer name, or phone (e.g. 0300-1234567)...')
      .fill(invoiceNumber);
    await page.getByRole('button', { name: 'Search Original Sale', exact: true }).click();

    await expect(page.getByText('VelaGlow Peptide Serum 30ml').first()).toBeVisible();
    await page.locator('table input[type="number"]').first().fill('1');
    await page.getByRole('button', { name: 'Issue Refund Now', exact: true }).click();
    await page.getByRole('button', { name: /Confirm Return & Refund/ }).click();
    await expect(page.getByText(/RET-(?:[A-Z0-9]+-)?\d{8}-\d+/).first()).toBeVisible();

    // -------------------------------------------------------------------------
    // 6. Expenses, Customers, Accounting & Analytics Routes
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Expenses & Categories', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/expenses/);
    await page.getByPlaceholder('e.g. Monthly shop electricity bill').fill('Next Packaging Tape');
    await page.locator('form input[type="number"]').first().fill('300');
    await page.getByRole('button', { name: 'Post Expense', exact: true }).click();
    await expect(page.getByText('Next Packaging Tape').first()).toBeVisible();

    // Verify persistent shell (no full-page reload/unmount) and preserved sidebar scrollTop
    const preNavScroll = await page.evaluate(() => {
      const nav = document.querySelector('aside nav') as HTMLElement | null;
      if (!nav) return { scrollTop: 0, maxScroll: 0 };
      const target = Math.min(260, Math.max(0, nav.scrollHeight - nav.clientHeight));
      nav.scrollTop = target;
      nav.dispatchEvent(new Event('scroll', { bubbles: false }));
      (window as unknown as { __velacoreSidebarNavRef?: HTMLElement }).__velacoreSidebarNavRef = nav;
      return { scrollTop: nav.scrollTop, maxScroll: nav.scrollHeight - nav.clientHeight };
    });
    expect(preNavScroll.maxScroll).toBeGreaterThan(100);
    await page.locator('aside').getByRole('button', { name: 'Accounting Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/accounting/);
    await expect(page.locator('header h1')).toContainText('Accounting & Financial Overview');
    const postNavState = await page.evaluate(() => {
      const nav = document.querySelector('aside nav') as HTMLElement | null;
      const prevRef = (window as unknown as { __velacoreSidebarNavRef?: HTMLElement })
        .__velacoreSidebarNavRef;
      return {
        sameNavElement: Boolean(nav && prevRef && nav === prevRef),
        scrollTop: nav ? nav.scrollTop : 0,
      };
    });
    expect(postNavState.sameNavElement).toBe(true);
    expect(postNavState.scrollTop).toBeGreaterThanOrEqual(preNavScroll.scrollTop - 10);

    for (const financeRoute of [
      '/owner/customers',
      '/owner/customers/reports',
      '/owner/accounting',
      '/owner/accounting/profit-loss',
      '/owner/accounting/cash-flow',
      '/owner/accounting/cash-bank',
      '/owner/accounting/receivables',
      '/owner/accounting/payables',
      '/owner/accounting/accounts',
      '/owner/accounting/journal-entries',
      '/owner/accounting/health',
      '/owner/analytics/sellers',
      '/owner/analytics/products',
      '/owner/analytics/inventory',
      '/owner/activity-logs',
      '/owner/notifications',
      '/owner/automation',
    ]) {
      await page.goto(financeRoute);
      await expect(page.locator('header h1')).toBeVisible();
    }

    // -------------------------------------------------------------------------
    // 7. Reports Center & CSV Export + Dynamic Category Route
    // -------------------------------------------------------------------------
    await page.goto('/owner/reports');
    await expect(page).toHaveURL(/\/owner\/reports/);
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'CSV', exact: true }).click(),
    ]);
    const csvPath = await csvDownload.path();
    expect(csvPath).toBeTruthy();
    expect(fs.readFileSync(csvPath!, 'utf8').length).toBeGreaterThan(20);

    await page.goto('/owner/reports/profit-loss');
    await expect(page.locator('header h1')).toContainText('Reports');

    // -------------------------------------------------------------------------
    // 8. R2 Backup Interface & Snapshot Verification
    // -------------------------------------------------------------------------
    await page.goto('/owner/settings/backups');
    await expect(page.getByText('Storage: Cloudflare R2 (Exclusive)')).toBeVisible();
    await expect(page.getByText('AES-256-GCM Encryption Active')).toBeVisible();

    await page.getByRole('button', { name: 'Create Verified Backup Now', exact: true }).click();
    await expect(page.getByText(/Backup BKP-.*created/)).toBeVisible();
    await page.getByRole('button', { name: 'Verify', exact: true }).first().click();
    await expect(page.getByText(/passed SHA-256 checksum/)).toBeVisible();

    // -------------------------------------------------------------------------
    // 9. Seller Lifecycle, Forced Password Change, Seller Routes & 403 RBAC
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Shopkeepers', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/sellers/);
    await page.getByPlaceholder('e.g. Bilal Ahmed').fill('Bilal Counter');
    await page.getByPlaceholder('bilal_pos').fill(SELLER_USERNAME);
    await page.getByPlaceholder('Min 8 chars, upper, lower & digit/symbol').fill(SELLER_TEMP_PASSWORD);
    await page.getByRole('button', { name: 'Create Shopkeeper Account' }).click();
    await expect(page.getByText(/Shopkeeper account created\./)).toBeVisible();

    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL(/\/login/);

    await page.locator('#login-identifier').fill(SELLER_USERNAME);
    await page.locator('#login-password').fill(SELLER_TEMP_PASSWORD);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();

    await expect(page).toHaveURL(/\/change-password/);
    await expect(page.getByText('Temporary Password Update Required')).toBeVisible();
    const pwInputs = page.locator('form input[type="password"]');
    await pwInputs.nth(0).fill(SELLER_TEMP_PASSWORD);
    await pwInputs.nth(1).fill(SELLER_NEW_PASSWORD);
    await pwInputs.nth(2).fill(SELLER_NEW_PASSWORD);
    await page.getByRole('button', { name: 'Save New Password' }).click();

    await expect(page).toHaveURL(/\/seller\/dashboard/);
    await expect(page.locator('aside')).toContainText('Branch Dashboard');
    await expect(page.locator('aside')).not.toContainText('System Settings');
    await expect(page.locator('aside')).not.toContainText('Accounting Overview');

    // Reload preserves Seller session on Next.js
    await page.reload();
    await expect(page).toHaveURL(/\/seller\/dashboard/);

    // Visit Seller operational pages + mobile overflow check on POS
    for (const sellerRoute of [
      '/seller/pos',
      '/seller/products',
      '/seller/orders',
      '/seller/invoices',
      '/seller/payment-receipts',
      '/seller/returns',
      '/seller/notifications',
      '/seller/settings/notifications',
      '/seller/account/password',
    ]) {
      await page.goto(sellerRoute);
      await expect(page.locator('header h1')).toBeVisible();
    }

    await page.goto('/seller/pos');
    await page.setViewportSize({ width: 390, height: 844 });
    await assertNoHorizontalOverflow(page, 'seller pos mobile');
    await page.setViewportSize({ width: 1440, height: 900 });

    // Attempt direct navigation to Owner-only route -> must show Access Denied (403)
    await page.goto('/owner/settings');
    await expect(page.getByText('Access Denied (403)')).toBeVisible();

    // Sign out cleanly
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL(/\/login/);

    // Verify unknown numeric ID renders Not Found UI cleanly
    const notFoundRes = await page.goto('/owner/orders/not-a-number');
    expect([200, 404]).toContain(notFoundRes?.status());
    await expect(page.getByRole('heading', { name: 'Route Not Found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Return to Workspace' })).toBeVisible();

    expect(
      tracker.unexpectedServerErrors,
      `Unexpected server errors: ${tracker.unexpectedServerErrors.join(' | ')}`
    ).toEqual([]);
    expect(tracker.pageErrors, `Uncaught page errors: ${tracker.pageErrors.join(' | ')}`).toEqual([]);
    expect(
      tracker.consoleErrors,
      `Browser console errors: ${tracker.consoleErrors.join(' | ')}`
    ).toEqual([]);
  });
});
