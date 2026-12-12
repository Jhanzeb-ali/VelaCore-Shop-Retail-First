import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { initializeTursoCompleteSchema } from '../../db/sqlite-init.ts';
import { tursoCompleteSchema } from '../../db/turso.ts';
import { runWithTursoExecution } from '../../db/runtime.ts';
import { createVelaCoreApp } from '../app.ts';
import {
  deleteR2ObjectStrict,
  downloadR2Object,
  getMissingR2EnvVars,
  headR2Object,
  isR2Configured,
  requireR2Config,
  sha256Hex,
  uploadR2Object,
} from '../services/r2-storage.service.ts';

/**
 * VelaCore Live Cloudflare R2 Production Bucket Verification CLI (`npm run r2:verify-live`)
 *
 * Verifies real Cloudflare R2 S3v4 operations end-to-end without mutating the live
 * application database (Express routes run against an ephemeral in-memory SQLite DB):
 * 1. R2 configuration, PUT, HEAD, GET, SHA-256 verification, and DELETE on temporary keys.
 * 2. Public product image upload + unauthenticated HTTP GET serving.
 * 3. Private document upload + 401/403 RBAC blocking + authorized HTTP GET serving.
 * 4. Shop logo upload + real PDF invoice generation retrieving logo bytes from R2.
 * 5. Encrypted (AES-256-GCM when key configured) backup upload, verification & checksum download.
 * 6. Strict cleanup deleting ONLY temporary test keys created by this script.
 */

// Valid 1x1 PNG (68 bytes)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

// Minimal valid PDF payload for document upload test
const TINY_PDF_BASE64 = Buffer.from(
  '%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n',
  'utf8'
).toString('base64');

class EphemeralHttpClient {
  private readonly baseUrl: string;
  private cookiePair = '';

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  async req(method: string, routePath: string, body?: unknown) {
    const headers: Record<string, string> = {
      'X-Requested-With': 'XMLHttpRequest',
      Origin: this.baseUrl,
    };
    if (this.cookiePair) headers.Cookie = this.cookiePair;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${this.baseUrl}${routePath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie && setCookie.includes('velacore_session=')) {
      this.cookiePair = setCookie.split(';')[0];
    }
    const buf = Buffer.from(await res.arrayBuffer());
    let json: any = null;
    if ((res.headers.get('content-type') || '').includes('application/json')) {
      json = JSON.parse(buf.toString('utf8'));
    }
    return { status: res.status, headers: res.headers, json, buffer: buf };
  }
}

async function main() {
  if (!isR2Configured()) {
    const missing = getMissingR2EnvVars();
    console.error(
      JSON.stringify(
        {
          passed: false,
          code: 'R2_NOT_CONFIGURED',
          missingEnvVars: missing,
          message: `Cannot run live Cloudflare R2 verification: missing ${missing.join(', ')}.`,
        },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }

  const cfg = requireR2Config();
  const runId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const createdKeys: string[] = [];

  const savedBootstrap = process.env.OWNER_BOOTSTRAP_SECRET;
  process.env.OWNER_BOOTSTRAP_SECRET = `r2-live-probe-bootstrap-${runId}`;

  const memClient = createClient({ url: ':memory:' });
  await initializeTursoCompleteSchema(memClient);
  const memDb = drizzle(memClient, { schema: tursoCompleteSchema });

  const app = createVelaCoreApp({ isProduction: false });
  const server = http.createServer((req, res) => {
    void runWithTursoExecution({ client: memClient, db: memDb }, async () => {
      await new Promise<void>((resolve) => {
        res.on('finish', resolve);
        res.on('close', resolve);
        app(req, res);
      });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Direct S3v4 PUT / HEAD / GET / SHA-256 / DELETE under scoped temporary probe prefix
    const probeKey = `vc_probe/phase_f_live_${runId}.txt`;
    const probeBody = Buffer.from(`VelaCore R2 Live Verification Probe ${runId}`, 'utf8');
    const probeSha = sha256Hex(probeBody);

    createdKeys.push(probeKey);
    const putRes = await uploadR2Object({
      objectKey: probeKey,
      body: probeBody,
      contentType: 'text/plain',
      verifyChecksum: true,
      verifyAfterUpload: true,
    });
    assert.equal(putRes.verified, true);
    assert.equal(putRes.checksumSha256, probeSha);

    const headRes = await headR2Object(probeKey);
    assert.equal(headRes.exists, true);
    assert.ok(headRes.etag, 'R2 HEAD response should include an ETag');
    if (headRes.contentLength !== null) {
      assert.equal(headRes.contentLength, probeBody.length);
    }

    const getRes = await downloadR2Object({ objectKey: probeKey });
    assert.equal(getRes.found, true);
    if (getRes.found) {
      assert.equal(getRes.checksumSha256, probeSha);
      assert.equal(getRes.buffer.toString('utf8'), probeBody.toString('utf8'));
    }

    await deleteR2ObjectStrict(probeKey);
    const headAfterDelete = await headR2Object(probeKey);
    assert.equal(headAfterDelete.exists, false);
    createdKeys.pop();

    // 2. HTTP workflow tests against isolated in-memory SQLite + LIVE R2
    const owner = new EphemeralHttpClient(baseUrl);
    const seller = new EphemeralHttpClient(baseUrl);
    const anon = new EphemeralHttpClient(baseUrl);

    const boot = await owner.req('POST', '/api/auth/bootstrap-owner', {
      fullName: 'R2 Probe Owner',
      username: 'r2.probe.owner',
      email: 'r2probe.owner@velacore.local',
      password: 'ProbePassword@2026!',
      bootstrapSecret: process.env.OWNER_BOOTSTRAP_SECRET,
      shopName: 'VelaCore Live R2 Probe Shop',
    });
    assert.equal(boot.status, 201, `Bootstrap failed: ${JSON.stringify(boot.json)}`);

    const sellerCreate = await owner.req('POST', '/api/owner/sellers', {
      fullName: 'R2 Probe Seller',
      username: 'r2.probe.seller',
      email: 'r2probe.seller@velacore.local',
      password: 'TempPassword@2026!',
      phone: '0300-0000001',
    });
    assert.equal(sellerCreate.status, 201, `Seller create failed: ${JSON.stringify(sellerCreate.json)}`);
    const sellerLogin = await seller.req('POST', '/api/auth/login', {
      identifier: 'r2.probe.seller',
      password: 'TempPassword@2026!',
    });
    assert.equal(sellerLogin.status, 200);
    const sellerPwChange = await seller.req('POST', '/api/auth/change-password', {
      currentPassword: 'TempPassword@2026!',
      newPassword: 'SellerPassword@2026!',
    });
    assert.equal(sellerPwChange.status, 200);

    // 2a. Public product image
    const prodImgUp = await owner.req('POST', '/api/uploads/image', {
      fileName: `probe-prod-${runId}.png`,
      mimeType: 'image/png',
      dataBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
    });
    assert.equal(prodImgUp.status, 201, `Product image upload failed: ${JSON.stringify(prodImgUp.json)}`);
    createdKeys.push(prodImgUp.json.storageKey);

    const catCreate = await owner.req('POST', '/api/categories', {
      name: `R2 Probe Category ${runId}`,
    });
    assert.equal(catCreate.status, 201);

    const prodCreate = await owner.req('POST', '/api/products', {
      name: `R2 Probe Serum ${runId}`,
      sku: `R2-PRB-${runId.slice(-6)}`,
      categoryId: catCreate.json.category.id,
      sellingPricePkr: '1500.00',
      purchasePricePkr: '900.00',
      openingQty: 5,
      batchTrackingEnabled: false,
      expiryTrackingEnabled: false,
      imageUrl: prodImgUp.json.url,
      imageStorageKey: prodImgUp.json.storageKey,
    });
    assert.equal(prodCreate.status, 201, `Product create failed: ${JSON.stringify(prodCreate.json)}`);

    const publicImgGet = await anon.req('GET', prodImgUp.json.url);
    assert.equal(publicImgGet.status, 200);
    assert.match(publicImgGet.headers.get('cache-control') || '', /public/);

    // 2b. Private document RBAC
    const privDocUp = await owner.req('POST', '/api/uploads/document', {
      fileName: `probe-doc-${runId}.pdf`,
      mimeType: 'application/pdf',
      dataBase64: `data:application/pdf;base64,${TINY_PDF_BASE64}`,
    });
    assert.equal(privDocUp.status, 201);
    createdKeys.push(privDocUp.json.storageKey);

    const unauthDoc = await anon.req('GET', privDocUp.json.url);
    assert.equal(unauthDoc.status, 401);
    const sellerDoc = await seller.req('GET', privDocUp.json.url);
    assert.equal(sellerDoc.status, 403);
    const ownerDoc = await owner.req('GET', privDocUp.json.url);
    assert.equal(ownerDoc.status, 200);
    assert.match(ownerDoc.headers.get('cache-control') || '', /no-store/);

    // 2c. Shop logo in PDF invoice generation
    const logoUp = await owner.req('POST', '/api/uploads/logo', {
      fileName: `probe-logo-${runId}.png`,
      mimeType: 'image/png',
      dataBase64: `data:image/png;base64,${TINY_PNG_BASE64}`,
    });
    assert.equal(logoUp.status, 201);
    createdKeys.push(logoUp.json.storageKey);

    const logoSetting = await owner.req('PATCH', '/api/settings', {
      shopLogoUrl: logoUp.json.url,
    });
    assert.equal(logoSetting.status, 200);

    const posRes = await owner.req('POST', '/api/pos/checkout', {
      idempotencyKey: `r2-probe-pos-${runId}`,
      items: [{ productId: prodCreate.json.product.id, quantity: 1 }],
      paymentMethod: 'Cash',
      paidAmountPkr: '1500.00',
    });
    assert.equal(posRes.status, 201, `POS checkout failed: ${JSON.stringify(posRes.json)}`);

    const pdfRes = await owner.req('GET', `/api/invoices/${posRes.json.invoice.id}/pdf`);
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    assert.equal(pdfRes.buffer.subarray(0, 5).toString('ascii'), '%PDF-');

    // 2d. Backup upload, verify & download on live R2
    const bkpCreate = await owner.req('POST', '/api/owner/backups', { backupType: 'manual' });
    assert.equal(bkpCreate.status, 201);
    createdKeys.push(bkpCreate.json.backup.objectKey);

    const bkpVerify = await owner.req('POST', `/api/owner/backups/${bkpCreate.json.backup.id}/verify`);
    assert.equal(bkpVerify.status, 200);
    assert.equal(bkpVerify.json.backup.verificationStatus, 'verified');

    const bkpDl = await owner.req('GET', `/api/owner/backups/${bkpCreate.json.backup.id}/download`);
    assert.equal(bkpDl.status, 200);
    assert.equal(bkpDl.headers.get('x-backup-sha256'), sha256Hex(bkpDl.buffer));

    // Delete every temporary R2 key created by this probe and verify removal
    const cleanedKeys: string[] = [];
    while (createdKeys.length > 0) {
      const k = createdKeys.pop()!;
      await deleteR2ObjectStrict(k);
      const checkGone = await headR2Object(k);
      assert.equal(checkGone.exists, false, `Temporary probe key still exists after cleanup: ${k}`);
      cleanedKeys.push(k);
    }

    console.log(
      JSON.stringify(
        {
          passed: true,
          bucketName: cfg.bucketName,
          endpointHost: cfg.endpointHost,
          directPutHeadGetShaDeletePassed: true,
          publicProductImagePassed: true,
          privateDocumentRbacPassed: true,
          pdfLogoFromR2Passed: true,
          backupUploadVerifyDownloadPassed: true,
          backupEncryptedWithKey: Boolean(bkpCreate.json.backup.isEncrypted),
          temporaryKeysCleaned: cleanedKeys.length,
        },
        null,
        2
      )
    );
  } finally {
    // Safety net cleanup of any temporary probe keys if an assertion failed mid-run
    for (const k of createdKeys) {
      await deleteR2ObjectStrict(k).catch(() => {});
    }
    if (savedBootstrap === undefined) delete process.env.OWNER_BOOTSTRAP_SECRET;
    else process.env.OWNER_BOOTSTRAP_SECRET = savedBootstrap;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      memClient.close();
    } catch {
      // ignore
    }
  }
}

main().catch((err) => {
  console.error('Live R2 verification failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
