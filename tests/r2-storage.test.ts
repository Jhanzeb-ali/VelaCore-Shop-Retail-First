import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import {
  R2StorageError,
  deleteR2ObjectStrict,
  downloadR2Object,
  generateSafeStorageKey,
  headR2Object,
  isValidStorageKey,
  requireR2Config,
  runR2StorageHealthCheck,
  sha256Hex,
  uploadR2Object,
} from '../src/server/services/r2-storage.service.ts';
import {
  clearR2Env,
  createValidTestPngBuffer,
  startMockR2Server,
  type MockR2ServerController,
} from './helpers/r2-mock-server.ts';

describe('Centralized R2 Storage Service (r2-storage.service.ts)', () => {
  let mockR2: MockR2ServerController;

  beforeEach(async () => {
    if (!mockR2) {
      mockR2 = await startMockR2Server();
    }
    mockR2.objects.clear();
    mockR2.stats.puts = 0;
    mockR2.stats.gets = 0;
    mockR2.stats.heads = 0;
    mockR2.stats.deletes = 0;
    mockR2.injectTransientFailures(0);
    mockR2.injectPermanentFailure(null);
  });

  after(async () => {
    if (mockR2) await mockR2.close();
  });

  it('rejects missing R2 configuration clearly with 503 R2_NOT_CONFIGURED and no fallback', async () => {
    const restore = clearR2Env();
    try {
      assert.throws(
        () => requireR2Config(),
        (err: unknown) => err instanceof R2StorageError && err.code === 'R2_NOT_CONFIGURED' && err.statusCode === 503
      );

      await assert.rejects(
        () =>
          uploadR2Object({
            objectKey: 'vc_prod_test123.png',
            body: createValidTestPngBuffer(),
            contentType: 'image/png',
          }),
        (err: unknown) => err instanceof R2StorageError && err.code === 'R2_NOT_CONFIGURED' && err.statusCode === 503
      );
    } finally {
      restore();
    }
  });

  it('validates safe object keys and rejects path traversal and unsafe key patterns', () => {
    assert.equal(isValidStorageKey('vc_prod_1234abcd.png'), true);
    assert.equal(isValidStorageKey('backups/BKP-20260101-XYZ.vcbackup'), true);
    assert.equal(isValidStorageKey('../etc/passwd'), false);
    assert.equal(isValidStorageKey('/leading/slash.png'), false);
    assert.equal(isValidStorageKey('folder\\backslash.png'), false);
    assert.equal(isValidStorageKey('.hidden.png'), false);
    assert.equal(isValidStorageKey('key with spaces.png'), false);
    assert.equal(isValidStorageKey('a..b.png'), false);
    assert.equal(isValidStorageKey('bad%2fkey.png'), false);

    const k1 = generateSafeStorageKey({ prefix: 'prod', extension: 'png' });
    const k2 = generateSafeStorageKey({ prefix: 'prod', extension: 'png' });
    assert.match(k1, /^vc_prod_[a-z0-9_]+\.png$/);
    assert.notEqual(k1, k2);
  });

  it('enforces MIME allowlist and maximum file size before contacting R2', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      await assert.rejects(
        () =>
          uploadR2Object({
            objectKey: 'vc_prod_badmime.svg',
            body: png,
            contentType: 'image/svg+xml',
            allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
          }),
        (err: unknown) => err instanceof R2StorageError && err.code === 'VALIDATION_ERROR' && err.statusCode === 400
      );

      await assert.rejects(
        () =>
          uploadR2Object({
            objectKey: 'vc_prod_toobig.png',
            body: Buffer.alloc(2048, 1),
            contentType: 'image/png',
            maxBytes: 1024,
          }),
        (err: unknown) => err instanceof R2StorageError && err.code === 'VALIDATION_ERROR' && err.statusCode === 400
      );

      assert.equal(mockR2.stats.puts, 0);
    } finally {
      restore();
    }
  });

  it('uploads, verifies SHA-256, heads, downloads, and deletes objects through centralized service', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      const key = generateSafeStorageKey({ prefix: 'prod', extension: 'png' });

      const uploaded = await uploadR2Object({
        objectKey: key,
        body: png,
        contentType: 'image/png',
        verifyChecksum: true,
        verifyAfterUpload: true,
      });

      assert.equal(uploaded.verified, true);
      assert.equal(uploaded.sizeBytes, png.length);
      assert.equal(uploaded.checksumSha256, sha256Hex(png));
      assert.equal(mockR2.objects.has(key), true);

      const head = await headR2Object(key);
      assert.equal(head.exists, true);
      assert.equal(head.contentLength, png.length);
      assert.equal(head.contentType, 'image/png');

      const downloaded = await downloadR2Object({
        objectKey: key,
        expectedSha256: uploaded.checksumSha256,
        expectedSizeBytes: png.length,
      });
      assert.equal(downloaded.found, true);
      if (downloaded.found) {
        assert.equal(Buffer.compare(downloaded.buffer, png), 0);
      }

      const deleted = await deleteR2ObjectStrict(key);
      assert.equal(deleted, true);
      assert.equal(mockR2.objects.has(key), false);

      const headAfter = await headR2Object(key);
      assert.equal(headAfter.exists, false);
    } finally {
      restore();
    }
  });

  it('detects R2 checksum mismatch on download and rejects corrupted object', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      const key = generateSafeStorageKey({ prefix: 'exp', extension: 'png' });
      const res = await uploadR2Object({
        objectKey: key,
        body: png,
        contentType: 'image/png',
        verifyAfterUpload: false,
      });

      mockR2.corruptNextGetBody();
      await assert.rejects(
        () =>
          downloadR2Object({
            objectKey: key,
            expectedSha256: res.checksumSha256,
          }),
        (err: unknown) => err instanceof R2StorageError && err.code === 'R2_VERIFICATION_FAILED' && err.statusCode === 502
      );
    } finally {
      restore();
    }
  });

  it('retries transient 503 failures cleanly and does not retry permanent 403 credential failures', async () => {
    const restore = mockR2.applyEnv();
    try {
      const png = createValidTestPngBuffer();
      const key = generateSafeStorageKey({ prefix: 'prod', extension: 'png' });

      // Fail first 2 PUT attempts transiently with 503, succeed on attempt 3
      mockR2.injectTransientFailures(2, 'PUT', 503);
      const uploaded = await uploadR2Object({
        objectKey: key,
        body: png,
        contentType: 'image/png',
        maxAttempts: 3,
        retryBaseDelayMs: 5,
      });
      assert.equal(uploaded.verified, true);
      assert.equal(mockR2.stats.puts, 1);

      // Invalid credentials -> immediate 502 R2_AUTH_ERROR with no retry storm
      const restoreBadCreds = mockR2.applyEnv({ R2_ACCESS_KEY_ID: 'wrong-key' });
      try {
        await assert.rejects(
          () =>
            uploadR2Object({
              objectKey: generateSafeStorageKey({ prefix: 'prod', extension: 'png' }),
              body: png,
              contentType: 'image/png',
              maxAttempts: 3,
              retryBaseDelayMs: 5,
            }),
          (err: unknown) => err instanceof R2StorageError && err.code === 'R2_AUTH_ERROR'
        );
      } finally {
        restoreBadCreds();
      }
    } finally {
      restore();
    }
  });

  it('runs controlled R2 health probe (PUT -> GET SHA-256 -> DELETE cleanup) accurately', async () => {
    // 1. Unconfigured
    const clear = clearR2Env();
    try {
      const unconfigured = await runR2StorageHealthCheck();
      assert.equal(unconfigured.configured, false);
      assert.equal(unconfigured.healthy, false);
      assert.equal(unconfigured.mode, 'r2_unconfigured');
    } finally {
      clear();
    }

    // 2. Healthy R2 round-trip probe (and probe object cleaned up afterward)
    const restore = mockR2.applyEnv();
    try {
      const healthy = await runR2StorageHealthCheck();
      assert.equal(healthy.configured, true);
      assert.equal(healthy.healthy, true);
      assert.equal(healthy.authVerified, true);
      assert.equal(healthy.probeVerified, true);
      assert.equal(healthy.probeCleanupVerified, true);
      assert.equal(mockR2.objects.size, 0);
    } finally {
      restore();
    }

    // 3. Invalid auth fails probe cleanly
    const restoreBad = mockR2.applyEnv({ R2_ACCESS_KEY_ID: 'invalid-token' });
    try {
      const failed = await runR2StorageHealthCheck();
      assert.equal(failed.configured, true);
      assert.equal(failed.healthy, false);
      assert.equal(failed.authVerified, false);
      assert.equal(failed.probeVerified, false);
    } finally {
      restoreBad();
    }
  });
});
