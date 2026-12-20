import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { Client } from '@libsql/client';
import zlib from 'node:zlib';
import { getRuntimeDb, getRuntimeTables, runWithTursoExecution } from '../src/db/runtime.ts';
import { createTursoConnection, type TursoCompleteDatabase } from '../src/db/turso.ts';
import { createNextApiHttpServer } from './helpers/next-route-dispatcher.ts';
import {
  createPersistentBackup,
  deleteBackupById,
  loadStoredBackupArtifact,
  verifyBackupById,
} from '../src/server/services/backup.service.ts';
import { sha256Hex } from '../src/server/services/r2-storage.service.ts';
import { generateInvoicePdfBuffer } from '../src/server/services/pdf.service.ts';
import {
  clearR2Env,
  createValidTestPdfBuffer,
  createValidTestPngBuffer,
  startMockR2Server,
  type MockR2ServerController,
} from './helpers/r2-mock-server.ts';
import { hashPassword } from '../src/server/lib/auth/password.ts';

let cachedOwnerPasswordHash: string | null = null;
async function getOwnerPasswordHash() {
  if (!cachedOwnerPasswordHash) {
    cachedOwnerPasswordHash = await hashPassword('OwnerPass#2026');
  }
  return cachedOwnerPasswordHash;
}

const OWNER_TOKEN = 'test-owner-session-token';
const SELLER_TOKEN = 'test-seller-session-token';
const OTHER_SELLER_TOKEN = 'test-other-seller-session-token';

async function resetAndSeedBaseTestData() {
  const db = getRuntimeDb();
  const tables = getRuntimeTables();

  // Clear child tables before parent tables (PRAGMA foreign_keys = ON)
  await db.delete(tables.auditLogs);
  await db.delete(tables.ownerActionConfirmations);
  await db.delete(tables.databaseRestoreLogs);
  await db.delete(tables.databaseBackupBlobs);
  await db.delete(tables.databaseBackups);
  await db.delete(tables.expenses);
  await db.delete(tables.products);
  await db.delete(tables.categories);
  await db.delete(tables.uploadedAssets);
  await db.delete(tables.sessions);
  await db.delete(tables.shopSettings);
  await db.delete(tables.users);
  await db.delete(tables.shops);

  await db.insert(tables.shops).values([
    {
      id: 1,
      code: 'SHP001',
      name: 'VelaCore Beauty',
      normalizedName: 'velacore beauty',
      status: 'active',
      isPrimary: true,
    },
    {
      id: 2,
      code: 'SHP002',
      name: 'VelaCore Lahore',
      normalizedName: 'velacore lahore',
      status: 'active',
      isPrimary: false,
    },
  ]);

  const ownerHash = await getOwnerPasswordHash();

  await db.insert(tables.users).values([
    {
      id: 1,
      username: 'owner1',
      fullName: 'Shop Owner',
      role: 'owner',
      passwordHash: ownerHash,
      isActive: true,
      mustChangePassword: false,
    },
    {
      id: 2,
      username: 'seller1',
      fullName: 'Counter Shopkeeper 1',
      role: 'seller',
      assignedShopId: 1,
      isActive: true,
      mustChangePassword: false,
    },
    {
      id: 3,
      username: 'seller2',
      fullName: 'Counter Shopkeeper 2',
      role: 'seller',
      assignedShopId: 2,
      isActive: true,
      mustChangePassword: false,
    },
  ]);

  const future = new Date(Date.now() + 3_600_000);
  await db.insert(tables.sessions).values([
    {
      id: 1,
      tokenHash: sha256Hex(OWNER_TOKEN),
      userId: 1,
      activeShopId: 1,
      expiresAt: future,
      lastActivityAt: new Date(),
    },
    {
      id: 2,
      tokenHash: sha256Hex(SELLER_TOKEN),
      userId: 2,
      activeShopId: 1,
      expiresAt: future,
      lastActivityAt: new Date(),
    },
    {
      id: 3,
      tokenHash: sha256Hex(OTHER_SELLER_TOKEN),
      userId: 3,
      activeShopId: 2,
      expiresAt: future,
      lastActivityAt: new Date(),
    },
  ]);

  await db.insert(tables.shopSettings).values({
    id: 1,
    shopId: 1,
    shopName: 'VelaCore Beauty',
    shopLogoUrl: null,
    backupRetentionDays: 30,
    autoBackupEnabled: false,
    autoBackupFrequency: 'daily',
  });
}

describe('Uploads, PDF Logo Loading, Private Asset Security & R2 Backup Unification (Turso + Next.js)', () => {
  let mockR2: MockR2ServerController;
  let tmpDir = '';
  let client: Client;
  let completeDb: TursoCompleteDatabase;
  let closeAppServer: (() => Promise<void>) | null = null;
  let baseUrl = '';

  before(async () => {
    mockR2 = await startMockR2Server();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'velacore-uploads-backup-'));
    const conn = await createTursoConnection({
      url: `file:${path.join(tmpDir, 'test.db')}`,
      initCompleteSchema: true,
      busyTimeoutMs: 5000,
    });
    client = conn.client;
    completeDb = conn.completeDb;

    const httpApp = await createNextApiHttpServer({
      resolveTarget: () => ({ client, db: completeDb }),
    });
    closeAppServer = httpApp.close;
    baseUrl = httpApp.baseUrl;
  });

  beforeEach(async () => {
    await runWithTursoExecution({ client, db: completeDb }, resetAndSeedBaseTestData);
    mockR2.objects.clear();
    mockR2.stats.puts = 0;
    mockR2.stats.gets = 0;
    mockR2.stats.heads = 0;
    mockR2.stats.deletes = 0;
    mockR2.injectTransientFailures(0);
    mockR2.injectPermanentFailure(null);
  });

  after(async () => {
    if (closeAppServer) {
      await closeAppServer();
    }
    client?.close();
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    await mockR2.close();
  });

  it('routes product images, logos, expense receipts & documents exclusively to R2 with null database binary field', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      const pdf = createValidTestPdfBuffer();
      const ownerCookie = `velacore_session=${OWNER_TOKEN}`;

      // 1. Product Image
      const prodRes = await fetch(`${baseUrl}/api/uploads/image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'lipstick.png',
          mimeType: 'image/png',
          dataBase64: `data:image/png;base64,${png.toString('base64')}`,
        }),
      });
      assert.equal(prodRes.status, 201);
      const prodJson = (await prodRes.json()) as { storageKey: string; storageBackend: string };
      assert.equal(prodJson.storageBackend, 'r2');
      assert.match(prodJson.storageKey, /^vc_prod_/);
      assert.equal(mockR2.objects.has(prodJson.storageKey), true);

      // 2. Shop/PDF Logo
      const logoRes = await fetch(`${baseUrl}/api/uploads/logo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'shop-logo.png',
          mimeType: 'image/png',
          dataBase64: png.toString('base64'),
        }),
      });
      assert.equal(logoRes.status, 201);
      const logoJson = (await logoRes.json()) as { storageKey: string };
      assert.match(logoJson.storageKey, /^vc_logo_/);

      // 3. Expense Receipt (PDF)
      const expRes = await fetch(`${baseUrl}/api/expenses/attachments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'electricity-bill.pdf',
          mimeType: 'application/pdf',
          dataBase64: `data:application/pdf;base64,${pdf.toString('base64')}`,
        }),
      });
      assert.equal(expRes.status, 201);
      const expJson = (await expRes.json()) as { attachment: { storageKey: string; storageBackend: string } };
      assert.equal(expJson.attachment.storageBackend, 'r2');
      assert.match(expJson.attachment.storageKey, /^vc_exp_/);

      // 4. Document upload
      const docRes = await fetch(`${baseUrl}/api/uploads/document`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'license.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdf.toString('base64'),
        }),
      });
      assert.equal(docRes.status, 201);
      const docJson = (await docRes.json()) as { storageKey: string; storageBackend: string };
      assert.equal(docJson.storageBackend, 'r2');
      assert.match(docJson.storageKey, /^vc_doc_/);

      // Verify ZERO binary data stored in uploaded_assets
      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const { uploadedAssets } = getRuntimeTables();
        const rows = await getRuntimeDb().select().from(uploadedAssets);
        assert.equal(rows.length, 4);
        for (const row of rows) {
          assert.equal(row.dataBase64, null);
          assert.ok(row.r2Url?.startsWith('r2://'));
          assert.ok(row.checksumSha256);
        }
      });
    } finally {
      restore();
    }
  });

  it('rejects all uploads with 503 R2_NOT_CONFIGURED when R2 is unconfigured and blocks invalid MIME / oversized files', async () => {
    const ownerCookie = `velacore_session=${OWNER_TOKEN}`;
    const png = createValidTestPngBuffer();

    const clear = clearR2Env();
    try {
      for (const endpoint of ['/api/uploads/image', '/api/uploads/logo', '/api/uploads/document']) {
        const res = await fetch(`${baseUrl}${endpoint}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: ownerCookie,
            Origin: baseUrl,
            'X-Shop-Id': '1',
          },
          body: JSON.stringify({
            fileName: 'test.png',
            mimeType: 'image/png',
            dataBase64: png.toString('base64'),
          }),
        });
        assert.equal(res.status, 503);
        const body = (await res.json()) as { error: { code: string } };
        assert.equal(body.error.code, 'R2_NOT_CONFIGURED');
      }

      const expRes = await fetch(`${baseUrl}/api/expenses/attachments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'bill.png',
          mimeType: 'image/png',
          dataBase64: png.toString('base64'),
        }),
      });
      assert.equal(expRes.status, 503);

      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const { uploadedAssets } = getRuntimeTables();
        const rows = await getRuntimeDb().select().from(uploadedAssets);
        assert.equal(rows.length, 0);
      });
    } finally {
      clear();
    }

    // Invalid MIME & spoofed payload & oversized file checks when R2 IS configured
    const restore = mockR2.applyEnv();
    try {
      const badMime = await fetch(`${baseUrl}/api/uploads/image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'anim.gif',
          mimeType: 'image/gif',
          dataBase64: Buffer.from('GIF89a1234567890123456').toString('base64'),
        }),
      });
      assert.equal(badMime.status, 400);

      const spoofedSvg = await fetch(`${baseUrl}/api/uploads/image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'xss.png',
          mimeType: 'image/png',
          dataBase64: Buffer.from('<svg onload="alert(1)"></svg>').toString('base64'),
        }),
      });
      assert.equal(spoofedSvg.status, 400);

      const oversized = await fetch(`${baseUrl}/api/uploads/image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          Origin: baseUrl,
          'X-Shop-Id': '1',
        },
        body: JSON.stringify({
          fileName: 'huge.png',
          mimeType: 'image/png',
          dataBase64: Buffer.alloc(2.1 * 1024 * 1024, 0xaa).toString('base64'),
        }),
      });
      assert.equal(oversized.status, 400);
      assert.equal(mockR2.objects.size, 0);
    } finally {
      restore();
    }
  });

  it('enforces public vs private RBAC access on GET /api/images/:storageKey', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      const pdf = createValidTestPdfBuffer();
      const pngSha = sha256Hex(png);
      const pdfSha = sha256Hex(pdf);

      const prodKey = 'vc_prod_public_01.png';
      const expKey = 'vc_exp_private_01.pdf';
      const docOwnerKey = 'vc_doc_owner_01.pdf';
      const docSellerKey = 'vc_doc_seller_01.pdf';
      const draftUnlinkedKey = 'vc_prod_unlinked_01.png';
      const bkpKey = 'vc_bkp_secret_01.gz';

      for (const [key, buf, mime] of [
        [prodKey, png, 'image/png'],
        [expKey, pdf, 'application/pdf'],
        [docOwnerKey, pdf, 'application/pdf'],
        [docSellerKey, pdf, 'application/pdf'],
        [draftUnlinkedKey, png, 'image/png'],
        [bkpKey, Buffer.from('backup-bytes'), 'application/octet-stream'],
      ] as const) {
        mockR2.objects.set(key, { key, body: buf, contentType: mime, etag: 'etag' });
      }

      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const db = getRuntimeDb();
        const { uploadedAssets, products, expenses } = getRuntimeTables();

        await db.insert(uploadedAssets).values([
          {
            shopId: 1,
            storageKey: prodKey,
            fileName: 'p.png',
            mimeType: 'image/png',
            sizeBytes: png.length,
            checksumSha256: pngSha,
            dataBase64: null,
            r2Url: `r2://${mockR2.bucket}/${prodKey}`,
            uploadedBy: 1,
          },
          {
            shopId: 1,
            storageKey: expKey,
            fileName: 'receipt.pdf',
            mimeType: 'application/pdf',
            sizeBytes: pdf.length,
            checksumSha256: pdfSha,
            dataBase64: null,
            r2Url: `r2://${mockR2.bucket}/${expKey}`,
            uploadedBy: 1,
          },
          {
            shopId: 1,
            storageKey: docOwnerKey,
            fileName: 'owner-doc.pdf',
            mimeType: 'application/pdf',
            sizeBytes: pdf.length,
            checksumSha256: pdfSha,
            dataBase64: null,
            r2Url: `r2://${mockR2.bucket}/${docOwnerKey}`,
            uploadedBy: 1,
          },
          {
            shopId: 1,
            storageKey: docSellerKey,
            fileName: 'seller-doc.pdf',
            mimeType: 'application/pdf',
            sizeBytes: pdf.length,
            checksumSha256: pdfSha,
            dataBase64: null,
            r2Url: `r2://${mockR2.bucket}/${docSellerKey}`,
            uploadedBy: 2,
          },
          {
            shopId: 1,
            storageKey: draftUnlinkedKey,
            fileName: 'draft.png',
            mimeType: 'image/png',
            sizeBytes: png.length,
            checksumSha256: pngSha,
            dataBase64: null,
            r2Url: `r2://${mockR2.bucket}/${draftUnlinkedKey}`,
            uploadedBy: 1,
          },
        ]);

        await db.insert(products).values({
          id: 10,
          shopId: 1,
          sku: 'SKU-RBAC-10',
          normalizedSku: 'sku-rbac-10',
          name: 'RBAC Lipstick',
          imageStorageKey: prodKey,
          unit: 'Piece',
          purchasePricePaisa: 50000,
          sellingPricePaisa: 90000,
        });

        await db.insert(expenses).values({
          id: 20,
          shopId: 1,
          expenseNumber: 'EXP-20260401-0001',
          category: 'Utilities',
          description: 'Electricity receipt',
          amountPaisa: 120000,
          paymentMethod: 'Cash',
          attachmentStorageKey: expKey,
          createdBy: 1,
        });
      });

      const ownerCookie = `velacore_session=${OWNER_TOKEN}`;
      const sellerCookie = `velacore_session=${SELLER_TOKEN}`;
      const otherSellerCookie = `velacore_session=${OTHER_SELLER_TOKEN}`;

      // Public product image works without auth and gets immutable public cache header
      const pubRes = await fetch(`${baseUrl}/api/images/${prodKey}`);
      assert.equal(pubRes.status, 200);
      assert.match(pubRes.headers.get('cache-control') || '', /public/);

      // Unauthenticated access to expense receipt, doc, backup, and unlinked draft -> 401
      for (const privKey of [expKey, docOwnerKey, bkpKey, draftUnlinkedKey, 'vc_prod_missing_999.png']) {
        const res = await fetch(`${baseUrl}/api/images/${privKey}`);
        assert.equal(res.status, 401, `Expected 401 for unauthenticated access to ${privKey}`);
      }

      // Shopkeeper (Shop 1) blocked (403) from Owner doc, unlinked draft, and backups; allowed on own shop expense receipt
      for (const forbiddenKey of [docOwnerKey, draftUnlinkedKey, bkpKey]) {
        const res = await fetch(`${baseUrl}/api/images/${forbiddenKey}`, {
          headers: { Cookie: sellerCookie },
        });
        assert.equal(res.status, 403, `Expected 403 for shopkeeper access to ${forbiddenKey}`);
      }
      const sameShopExpRes = await fetch(`${baseUrl}/api/images/${expKey}`, {
        headers: { Cookie: sellerCookie },
      });
      assert.equal(sameShopExpRes.status, 200);

      // Shopkeeper 2 (Shop 2) blocked (403 CROSS_SHOP_ACCESS_DENIED) on Shop 1 expense receipt & doc
      for (const crossShopKey of [expKey, docSellerKey]) {
        const crossRes = await fetch(`${baseUrl}/api/images/${crossShopKey}`, {
          headers: { Cookie: otherSellerCookie },
        });
        assert.equal(crossRes.status, 403);
      }

      // Shopkeeper 1 allowed on own uploaded doc
      const ownDocRes = await fetch(`${baseUrl}/api/images/${docSellerKey}`, {
        headers: { Cookie: sellerCookie },
      });
      assert.equal(ownDocRes.status, 200);
      assert.match(ownDocRes.headers.get('cache-control') || '', /no-store/);

      // Owner allowed on expense receipt with private no-store cache headers
      const ownerExpRes = await fetch(`${baseUrl}/api/images/${expKey}`, {
        headers: { Cookie: ownerCookie },
      });
      assert.equal(ownerExpRes.status, 200);
      assert.match(ownerExpRes.headers.get('cache-control') || '', /no-store/);
      const expBuf = Buffer.from(await ownerExpRes.arrayBuffer());
      assert.equal(Buffer.compare(expBuf, pdf), 0);

      // Owner blocked on backup key via /api/images; non-existent key -> 404
      assert.equal(
        (await fetch(`${baseUrl}/api/images/${bkpKey}`, { headers: { Cookie: ownerCookie } })).status,
        403
      );
      assert.equal(
        (await fetch(`${baseUrl}/api/images/vc_prod_missing_999.png`, { headers: { Cookie: ownerCookie } })).status,
        404
      );
      // Traversal attempt -> 400
      assert.equal((await fetch(`${baseUrl}/api/images/..%2Fsecret.png`)).status, 400);
    } finally {
      restore();
    }
  });

  it('loads PDF shop logos strictly from R2 (null dataBase64) and handles missing or unset logos gracefully', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      const logoKey = 'vc_logo_pdf_test.png';

      mockR2.objects.set(logoKey, {
        key: logoKey,
        body: png,
        contentType: 'image/png',
        etag: 'logo-etag',
      });

      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const db = getRuntimeDb();
        const { uploadedAssets } = getRuntimeTables();

        await db.insert(uploadedAssets).values({
          shopId: 1,
          storageKey: logoKey,
          fileName: 'logo.png',
          mimeType: 'image/png',
          sizeBytes: png.length,
          checksumSha256: sha256Hex(png),
          dataBase64: null,
          r2Url: `r2://${mockR2.bucket}/${logoKey}`,
          uploadedBy: 1,
        });

        const makeDetail = (shopLogoUrlSnapshot: string | null) =>
          ({
            invoice: {
              invoiceNumber: 'INV-20260401-0001',
              orderNumberSnapshot: 'ORD-20260401-0001',
              invoiceStatus: 'issued',
              paymentStatusAtIssuance: 'paid',
              issuedAt: new Date('2026-04-01T12:00:00Z'),
              shopNameSnapshot: 'VelaCore Beauty',
              shopPhoneSnapshot: '0300-1234567',
              shopEmailSnapshot: 'shop@velacore.pk',
              shopAddressSnapshot: 'Lahore',
              shopLogoUrlSnapshot,
              customerNameSnapshot: 'Walk-in Customer',
              customerPhoneSnapshot: null,
              sellerNameSnapshot: 'Counter Seller 1',
              showSellerSnapshot: true,
              showSkuSnapshot: true,
              subtotalPaisa: 150000,
              discountPaisa: 0,
              extraChargesPaisa: 0,
              grandTotalPaisa: 150000,
              paidAtIssuancePaisa: 150000,
              balanceAtIssuancePaisa: 0,
              paymentMethodAtIssuance: 'Cash',
              thankYouMessageSnapshot: 'Thank you!',
              returnPolicySnapshot: '7 days exchange with receipt.',
            },
            items: [
              {
                productNameSnapshot: 'Velvet Matte Lipstick',
                skuSnapshot: 'VML-01',
                unitSnapshot: 'piece',
                quantity: 1,
                unitSellingPricePaisa: 150000,
                lineSubtotalPaisa: 150000,
                netLineTotalPaisa: 150000,
              },
            ],
            currentPaymentStatement: {
              paidAmountPaisa: 150000,
              balanceDuePaisa: 0,
              paymentStatus: 'paid',
            },
          }) as never;

        // 1. No logo configured
        const pdfNoLogo = await generateInvoicePdfBuffer(makeDetail(null), 'A4');
        assert.equal(pdfNoLogo.subarray(0, 5).toString('utf8'), '%PDF-');

        // 2. R2-backed logo (with dataBase64 = null) -> larger PDF with embedded XObject image
        const pdfWithLogo = await generateInvoicePdfBuffer(makeDetail(`/api/images/${logoKey}`), 'A4');
        assert.equal(pdfWithLogo.subarray(0, 5).toString('utf8'), '%PDF-');
        assert.ok(pdfWithLogo.length > pdfNoLogo.length);

        // Thermal 80mm layout also embeds R2 logo cleanly
        const pdfThermal = await generateInvoicePdfBuffer(makeDetail(`/api/images/${logoKey}`), '80mm');
        assert.equal(pdfThermal.subarray(0, 5).toString('utf8'), '%PDF-');

        // 3. Missing logo object in R2 degrades gracefully
        const pdfMissingLogo = await generateInvoicePdfBuffer(
          makeDetail('/api/images/vc_logo_nonexistent.png'),
          'A4'
        );
        assert.equal(pdfMissingLogo.subarray(0, 5).toString('utf8'), '%PDF-');
      });
    } finally {
      restore();
    }
  });

  it('unifies backup creation on R2, rejects unconfigured backups, secures downloads & deletions, and rejects non-R2 storage locations', async () => {
    // 1. Rejects when R2 is unconfigured (zero backup/blob writes)
    const clear = clearR2Env();
    try {
      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const noR2Res = await createPersistentBackup({
          actorId: 1,
          actorRole: 'owner',
          actorUsername: 'owner1',
          backupType: 'manual',
        });
        assert.equal(noR2Res.ok, false);
        if (!noR2Res.ok) {
          assert.equal(noR2Res.status, 503);
          assert.equal(noR2Res.code, 'R2_NOT_CONFIGURED');
        }
        const { databaseBackups, databaseBackupBlobs } = getRuntimeTables();
        assert.equal((await getRuntimeDb().select().from(databaseBackups)).length, 0);
        assert.equal((await getRuntimeDb().select().from(databaseBackupBlobs)).length, 0);
      });
    } finally {
      clear();
    }

    // 2. Writes backup exclusively to R2, verifies, downloads as Owner, blocks Seller, deletes cleanly
    const restore = mockR2.applyEnv();
    try {
      const created = await runWithTursoExecution({ client, db: completeDb }, () =>
        createPersistentBackup({
          actorId: 1,
          actorRole: 'owner',
          actorUsername: 'owner1',
          backupType: 'manual',
        })
      );
      assert.equal(created.ok, true);
      if (!created.ok) return;

      assert.equal(created.backup.storageLocation, 'r2');
      assert.match(created.backup.objectKey || '', /^vc_bkp_/);
      assert.equal(mockR2.objects.has(created.backup.objectKey!), true);

      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const { databaseBackupBlobs } = getRuntimeTables();
        assert.equal((await getRuntimeDb().select().from(databaseBackupBlobs)).length, 0);

        const verified = await verifyBackupById({
          backupId: created.backup.id,
          actor: { id: 1, role: 'owner' },
        });
        assert.equal(verified.ok, true);
      });

      // Seller download blocked (403), unauthenticated blocked (401), Owner download allowed (200)
      const unauthDl = await fetch(`${baseUrl}/api/owner/backups/${created.backup.id}/download`);
      assert.equal(unauthDl.status, 401);

      const sellerDl = await fetch(`${baseUrl}/api/owner/backups/${created.backup.id}/download`, {
        headers: { Cookie: `velacore_session=${SELLER_TOKEN}` },
      });
      assert.equal(sellerDl.status, 403);

      const ownerDl = await fetch(`${baseUrl}/api/owner/backups/${created.backup.id}/download`, {
        headers: { Cookie: `velacore_session=${OWNER_TOKEN}` },
      });
      assert.equal(ownerDl.status, 200);
      assert.ok(ownerDl.headers.get('x-backup-sha256'));
      const dlJson = JSON.parse(await ownerDl.text()) as { metadata: { backupNumber: string } };
      assert.equal(dlJson.metadata.backupNumber, created.backup.backupNumber);

      // Delete backup requires Owner password re-authentication
      const delNoReauth = await fetch(`${baseUrl}/api/owner/backups/${created.backup.id}`, {
        method: 'DELETE',
        headers: { Cookie: `velacore_session=${OWNER_TOKEN}`, Origin: baseUrl },
      });
      assert.equal(delNoReauth.status, 403);

      const confirmRes = await fetch(`${baseUrl}/api/owner/security/confirm-action`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `velacore_session=${OWNER_TOKEN}`,
          Origin: baseUrl,
        },
        body: JSON.stringify({
          password: 'OwnerPass#2026',
          actionType: 'delete',
          entityType: 'database_backup',
          entityId: created.backup.id,
        }),
      });
      assert.equal(confirmRes.status, 200);
      const confirmJson = (await confirmRes.json()) as { confirmationToken: string };
      assert.ok(confirmJson.confirmationToken);

      // Delete backup via service / route removes R2 object safely
      const delRes = await fetch(`${baseUrl}/api/owner/backups/${created.backup.id}`, {
        method: 'DELETE',
        headers: {
          Cookie: `velacore_session=${OWNER_TOKEN}`,
          Origin: baseUrl,
          'X-Owner-Action-Token': confirmJson.confirmationToken,
        },
      });
      assert.equal(delRes.status, 200);
      assert.equal(mockR2.objects.has(created.backup.objectKey!), false);

      // 3. Failed R2 upload marks backup failed (never completed, never written to DB blobs)
      mockR2.injectPermanentFailure('PUT', 502);
      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const failRes = await createPersistentBackup({
          actorId: 1,
          actorRole: 'owner',
          actorUsername: 'owner1',
          backupType: 'manual',
        });
        assert.equal(failRes.ok, false);
        const db = getRuntimeDb();
        const { databaseBackups, databaseBackupBlobs } = getRuntimeTables();
        assert.equal((await db.select().from(databaseBackupBlobs)).length, 0);
        const backups = await db.select().from(databaseBackups);
        assert.ok(backups.some((b) => b.backupStatus === 'failed'));
      });
      mockR2.injectPermanentFailure(null);

      // 4. Rejects non-R2 storage locations loudly without database fallback
      const legacyPayload = JSON.stringify({ metadata: { backupNumber: 'BKP-LEGACY-001' }, data: {} });
      const legacyGzBuffer = zlib.gzipSync(Buffer.from(legacyPayload, 'utf8'));
      const legacyStoredSha = sha256Hex(legacyGzBuffer);
      const legacyPayloadSha = sha256Hex(legacyPayload);

      const rejectedArtifact = await loadStoredBackupArtifact({
        id: 999,
        backupNumber: 'BKP-LEGACY-001',
        backupType: 'manual',
        backupStatus: 'completed',
        storageLocation: 'database',
        objectKey: null,
        fileSizeBytes: legacyGzBuffer.length,
        checksumSha256: legacyStoredSha,
        payloadChecksumSha256: legacyPayloadSha,
        isEncrypted: false,
        tableCountsJson: {},
        verificationStatus: 'pending',
        verifiedAt: null,
        verificationDetailsJson: null,
        errorMessage: null,
        expiresAt: null,
        createdBy: 1,
        createdAt: new Date(),
        completedAt: new Date(),
      });
      assert.equal(rejectedArtifact.buffer, null);
      assert.match(rejectedArtifact.sourceError || '', /Unsupported backup storage location/i);

      await runWithTursoExecution({ client, db: completeDb }, async () => {
        const db = getRuntimeDb();
        const { databaseBackups } = getRuntimeTables();
        await db.insert(databaseBackups).values({
          id: 999,
          backupNumber: 'BKP-LEGACY-001',
          backupType: 'manual',
          backupStatus: 'completed',
          storageLocation: 'r2',
          objectKey: null,
          fileSizeBytes: legacyGzBuffer.length,
          checksumSha256: legacyStoredSha,
          payloadChecksumSha256: legacyPayloadSha,
          isEncrypted: false,
          tableCountsJson: {},
          verificationStatus: 'pending',
          createdBy: 1,
        });

        const delRecord = await deleteBackupById({
          backupId: 999,
          actor: { id: 1, role: 'owner' },
        });
        assert.equal(delRecord.ok, true);
      });
    } finally {
      restore();
    }
  });
});
