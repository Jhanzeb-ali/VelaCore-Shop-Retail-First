import fs from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const OWNER_BOOTSTRAP_SECRET =
  process.env.PLAYWRIGHT_OWNER_BOOTSTRAP_SECRET || 'playwright-bootstrap-secret-2026';
const OWNER_USERNAME = 'owner_e2e';
const OWNER_PASSWORD = 'OwnerPass!2026';
const SELLER_USERNAME = 'bilal_e2e';
const SELLER_TEMP_PASSWORD = 'TempPass!2026';
const SELLER_NEW_PASSWORD = 'SellerPass!2026';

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

test.describe('VelaCore Production-Build End-to-End Smoke Suite', () => {
  test('Full Owner-to-Seller single-shop retail lifecycle runs cleanly with zero browser runtime errors', async ({
    page,
  }) => {
    const tracker = await attachErrorTracking(page);

    // -------------------------------------------------------------------------
    // 1. First-run Owner bootstrap -> Sign Out -> Owner Sign In
    // -------------------------------------------------------------------------
    await page.goto('/');
    await expect(page.getByText('Initialize VelaCore Store')).toBeVisible();

    const secretInput = page.locator('#owner-bootstrap-secret');
    if (await secretInput.isVisible()) {
      await secretInput.fill(OWNER_BOOTSTRAP_SECRET);
    }

    await page.locator('#owner-fullname').fill('Tariq Mahmood');
    await page.locator('#owner-username').fill(OWNER_USERNAME);
    await page.locator('#owner-email').fill('tariq@velacore-e2e.pk');
    await page.locator('#owner-password').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Initialize VelaCore Store' }).click();

    await expect(page).toHaveURL(/\/owner\/dashboard/);
    await expect(page.getByRole('heading', { name: 'Overview Dashboard' })).toBeVisible();
    await expect(page.locator('body')).toContainText('Rs. 0.00');

    // Sign out and verify real password sign-in works
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.locator('#login-identifier').fill(OWNER_USERNAME);
    await page.locator('#login-password').fill(OWNER_PASSWORD);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/dashboard/);

    // -------------------------------------------------------------------------
    // 2. Owner Dashboard verification
    // -------------------------------------------------------------------------
    await expect(page.getByRole('heading', { name: 'Overview Dashboard' })).toBeVisible();
    await expect(page.locator('body')).toContainText('Rs. 0.00');

    // -------------------------------------------------------------------------
    // 3. Categories & Products management
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Categories', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/categories/);
    await page.getByPlaceholder('e.g. Skincare, Serums, Lip Care').fill('E2E Serums');
    await page
      .getByPlaceholder('Short description of products in this category...')
      .fill('Hydrating beauty serums');
    await page.getByRole('button', { name: 'Create Category' }).click();
    await expect(page.getByText('Category "E2E Serums" created.')).toBeVisible();

    await page.locator('aside').getByRole('button', { name: 'Products', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/products/);
    await page.getByRole('button', { name: 'Add Product', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/products\/new/);

    await page.getByPlaceholder('e.g. Gentle Daily Face Wash 150ml').fill('VelaGlow Vitamin C Serum 30ml');
    await page.getByPlaceholder('e.g. FW-150-01').fill('VGC-E2E-30');
    const priceInputs = page.getByPlaceholder('0.00');
    await priceInputs.nth(0).fill('800');
    await priceInputs.nth(1).fill('1450');
    await page.getByRole('button', { name: 'Save Product', exact: true }).click();

    await expect(page).toHaveURL(/\/owner\/products(\/\d+)?$/);
    await page.locator('aside').getByRole('button', { name: 'Products', exact: true }).click();
    await expect(page.getByText('VelaGlow Vitamin C Serum 30ml').first()).toBeVisible();

    // -------------------------------------------------------------------------
    // 4. Suppliers & Stock Purchases (Receive stock for POS)
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Suppliers', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/suppliers/);
    await page.getByRole('button', { name: 'Add Supplier', exact: true }).click();
    await page.getByPlaceholder('e.g. Al-Noor Cosmetics Distributors').fill('Karachi Beauty Supply');
    await page.getByPlaceholder('0300-0000000').fill('0300-7778899');
    await page.getByRole('button', { name: 'Create Supplier' }).click();
    await expect(page.getByText('Karachi Beauty Supply').first()).toBeVisible();

    await page.goto('/owner/purchases/new');
    await expect(page.getByText('Create Stock Purchase')).toBeVisible();
    await page.getByRole('button', { name: 'Saved Supplier' }).click();
    const supplierSelect = page.locator('select').filter({ hasText: 'Choose active supplier' });
    await supplierSelect.selectOption({ index: 1 });

    await page.getByPlaceholder('Qty').first().fill('10');
    await page.getByPlaceholder('Unit Cost').first().fill('800');
    await page.getByRole('button', { name: 'Add Batch', exact: true }).click();
    await page.getByPlaceholder('Batch #').fill('BATCH-E2E-01');
    await page.locator('input[title="Expiry Date"]').first().fill('2028-12-31');
    await page.getByPlaceholder('Qty').nth(1).fill('10');

    await page.getByRole('button', { name: 'Receive Stock Now' }).click();
    await expect(page.getByText('Confirm Purchase & Receive Stock?')).toBeVisible();
    await page.getByRole('button', { name: 'Confirm & Receive Stock' }).click();

    await expect(page).toHaveURL(/\/owner\/purchases\/\d+/);
    await expect(page.locator('body')).toContainText('Karachi Beauty Supply');

    // -------------------------------------------------------------------------
    // 5. POS Checkout
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Point of Sale', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/pos/);
    await expect(page.getByText('VelaGlow Vitamin C Serum 30ml').first()).toBeVisible();

    await page.getByRole('button', { name: /VelaGlow Vitamin C Serum 30ml/ }).first().click();
    await page.getByRole('button', { name: /Review & Confirm Sale/ }).click();
    await expect(page.getByText('Confirm Sale Summary')).toBeVisible();
    await page.getByRole('button', { name: 'Complete Sale', exact: true }).click();

    await expect(page.getByText(/Sale Completed —/)).toBeVisible();
    const saleHeadline = await page.getByText(/Ref: INV-/).textContent();
    const invoiceMatch = saleHeadline?.match(/(INV-[A-Z0-9-]+)/);
    expect(invoiceMatch).not.toBeNull();
    const invoiceNumber = invoiceMatch![1];

    // -------------------------------------------------------------------------
    // 6. Invoice Preview & Real PDF Download
    // -------------------------------------------------------------------------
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
    // 7. Returns & Refunds
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Returns', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/returns/);
    await page
      .getByPlaceholder('Invoice #, Order #, customer name, or phone (e.g. 0300-1234567)...')
      .fill(invoiceNumber);
    await page.getByRole('button', { name: 'Search Original Sale', exact: true }).click();

    await expect(page.getByText('VelaGlow Vitamin C Serum 30ml').first()).toBeVisible();
    await page.locator('table input[type="number"]').first().fill('1');
    await page.getByRole('button', { name: 'Issue Refund Now', exact: true }).click();
    await page.getByRole('button', { name: /Confirm Return & Refund/ }).click();
    await expect(page.getByText(/RET-\d{8}-\d+/).first()).toBeVisible();

    // -------------------------------------------------------------------------
    // 8. Expenses & Accounting Overview
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Expenses & Categories', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/expenses/);
    await page.getByPlaceholder('e.g. Monthly shop electricity bill').fill('E2E Packaging Supplies');
    await page.locator('form input[type="number"]').first().fill('250');
    await page.getByRole('button', { name: 'Post Expense', exact: true }).click();
    await expect(page.getByText('E2E Packaging Supplies').first()).toBeVisible();

    await page.locator('aside').getByRole('button', { name: 'Accounting Overview', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/accounting/);
    await expect(page.locator('body')).toContainText('Rs.');

    await page.goto('/owner/accounting/health');
    await expect(page).toHaveURL(/\/owner\/accounting\/health/);
    await expect(page.getByRole('heading', { name: 'Accounting Health & Reconciliation' })).toBeVisible();

    // -------------------------------------------------------------------------
    // 9. Reports Center & CSV Export
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Reports Center', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/reports/);
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'CSV', exact: true }).click(),
    ]);
    const csvPath = await csvDownload.path();
    expect(csvPath).toBeTruthy();
    const csvText = fs.readFileSync(csvPath!, 'utf8');
    expect(csvText.length).toBeGreaterThan(20);

    // -------------------------------------------------------------------------
    // 10. R2 Backup Interface & Snapshot Verification
    // -------------------------------------------------------------------------
    await page.goto('/owner/settings/backups');
    await expect(page.getByText('Storage: Cloudflare R2 (Exclusive)')).toBeVisible();
    await expect(page.getByText('AES-256-GCM Encryption Active')).toBeVisible();

    await page.getByRole('button', { name: 'Create Verified Backup Now', exact: true }).click();
    await expect(page.getByText(/Backup BKP-.*created/)).toBeVisible();
    await page.getByRole('button', { name: 'Verify', exact: true }).first().click();
    await expect(page.getByText(/passed SHA-256 checksum/)).toBeVisible();

    // -------------------------------------------------------------------------
    // 11. Seller Lifecycle, Forced Password Change & RBAC Restriction Checks
    // -------------------------------------------------------------------------
    await page.locator('aside').getByRole('button', { name: 'Sellers', exact: true }).click();
    await expect(page).toHaveURL(/\/owner\/sellers/);
    await page.getByPlaceholder('e.g. Bilal Ahmed').fill('Bilal Counter');
    await page.getByPlaceholder('bilal_pos').fill(SELLER_USERNAME);
    await page.getByPlaceholder('Min 8 chars, upper, lower & digit/symbol').fill(SELLER_TEMP_PASSWORD);
    await page.getByRole('button', { name: 'Create Seller Account' }).click();
    await expect(page.getByText(/Seller account created\./)).toBeVisible();

    // Sign out Owner
    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL(/\/login/);

    // Sign in as Seller (triggers forced temporary password update screen)
    await page.locator('#login-identifier').fill(SELLER_USERNAME);
    await page.locator('#login-password').fill(SELLER_TEMP_PASSWORD);
    await page.getByRole('button', { name: 'Sign In', exact: true }).click();

    await expect(page.getByText('Temporary Password Update Required')).toBeVisible();
    const pwInputs = page.locator('form input[type="password"]');
    await pwInputs.nth(0).fill(SELLER_TEMP_PASSWORD);
    await pwInputs.nth(1).fill(SELLER_NEW_PASSWORD);
    await pwInputs.nth(2).fill(SELLER_NEW_PASSWORD);
    await page.getByRole('button', { name: 'Save New Password' }).click();

    await expect(page).toHaveURL(/\/seller\/dashboard/);
    await expect(page.locator('aside')).toContainText('My Dashboard');
    await expect(page.locator('aside')).not.toContainText('System Settings');
    await expect(page.locator('aside')).not.toContainText('Accounting Overview');

    // Attempt direct navigation to Owner-only route -> must show Access Denied (403)
    await page.goto('/owner/settings');
    await expect(page.getByText('Access Denied (403)')).toBeVisible();

    await page.getByRole('button', { name: 'Sign Out' }).click();
    await expect(page).toHaveURL(/\/login/);

    // Assert zero uncaught JS/console/server errors across entire session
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
