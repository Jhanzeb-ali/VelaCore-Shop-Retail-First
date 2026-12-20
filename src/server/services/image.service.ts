import { eq, isNotNull } from 'drizzle-orm';
import {
  assertNoActiveRuntimeTransaction,
  getRuntimeDb,
  getRuntimeTables,
} from '../../db/runtime.ts';
import { hasPermission, type UserRole } from '../lib/auth/permissions.ts';
import { checkPersistentRateLimit } from '../lib/auth/rate-limit.ts';
import { writeAuditLog } from '../security.ts';
import {
  R2StorageError,
  buildR2Reference,
  createPresignedR2Url,
  deleteR2ObjectStrict,
  downloadR2Object,
  generateSafeStorageKey,
  getR2Config,
  headR2Object,
  isR2Configured,
  isValidStorageKey,
  readR2ObjectPrefixBytes,
  runR2StorageHealthCheck,
  sha256Hex,
  signR2Request,
  uploadR2Object,
  type R2Config,
  type R2HealthCheckResult,
} from './r2-storage.service.ts';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024; // 5 MB
export const DIRECT_R2_THRESHOLD_BYTES = 3_500_000; // Stay safely under Vercel 4.5 MB payload cap

export {
  R2StorageError,
  getR2Config,
  isR2Configured,
  isValidStorageKey,
  signR2Request,
  sha256Hex,
  type R2Config,
  type R2HealthCheckResult,
};

export type SupportedMime = 'image/jpeg' | 'image/png' | 'image/webp';
export type SupportedAttachmentMime = SupportedMime | 'application/pdf';
export type UploadPurpose = 'product' | 'logo' | 'expense' | 'document';

const LOGO_PATH_PREFIX = '/api/images/';

function extractImageStorageKeyFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/\/api\/images\/([a-zA-Z0-9_.-]+)$/);
  if (!m?.[1] || !isValidStorageKey(m[1])) return null;
  return m[1];
}

export function detectImageMimeByMagicBytes(buffer: Buffer): SupportedMime | null {
  if (buffer.length < 12) return null;

  // Reject HTML / SVG / XML / script / executable headers explicitly
  const headAscii = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (
    headAscii.startsWith('<svg') ||
    headAscii.startsWith('<?xml') ||
    headAscii.startsWith('<!doctype') ||
    headAscii.startsWith('<html') ||
    headAscii.startsWith('<script') ||
    headAscii.startsWith('#!')
  ) {
    return null;
  }
  // Reject PE (MZ), ELF, ZIP/DOCX/JAR (PK\x03\x04), PDF (%PDF)
  if (
    (buffer[0] === 0x4d && buffer[1] === 0x5a) ||
    (buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) ||
    (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) ||
    (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46)
  ) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }

  return null;
}

export function detectAttachmentMimeByMagicBytes(buffer: Buffer): SupportedAttachmentMime | null {
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  return detectImageMimeByMagicBytes(buffer);
}

function extensionForMime(mime: SupportedAttachmentMime): string {
  if (mime === 'application/pdf') return 'pdf';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  return 'jpg';
}

function decodeStrictBase64Payload(
  rawBase64: string,
  allowedPattern: RegExp
): { ok: true; buffer: Buffer } | { ok: false; error: string } {
  const cleanBase64 = rawBase64.replace(allowedPattern, '').replace(/\s+/g, '').trim();
  if (!cleanBase64 || !/^[A-Za-z0-9+/=]+$/.test(cleanBase64)) {
    return { ok: false, error: 'Invalid base64 encoding.' };
  }
  const buffer = Buffer.from(cleanBase64, 'base64');
  if (buffer.length === 0) {
    return { ok: false, error: 'Uploaded file payload is empty.' };
  }
  return { ok: true, buffer };
}

export async function storeValidatedProductImage(params: {
  actorId: number;
  actorRole: string;
  shopId?: number | null;
  fileName: string;
  declaredMimeType: SupportedMime;
  dataBase64: string;
  purpose?: 'product' | 'logo';
  ipAddress?: string | null;
}) {
  const rate = await checkPersistentRateLimit(`upload:user:${params.actorId}`, 30, 60_000);
  if (!rate.allowed) {
    return {
      ok: false as const,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many image uploads. Please retry in ${rate.retryAfterSec}s.`,
    };
  }

  const decoded = decodeStrictBase64Payload(
    params.dataBase64,
    /^data:image\/[a-zA-Z0-9+.-]+;base64,/
  );
  if (!decoded.ok) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_IMAGE',
      error: 'Invalid base64 image encoding.',
    };
  }

  const buffer = decoded.buffer;
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    return {
      ok: false as const,
      status: 400,
      code: 'IMAGE_TOO_LARGE',
      error: 'Image size must be between 1 byte and 2 MB.',
    };
  }

  const detectedMime = detectImageMimeByMagicBytes(buffer);
  if (!detectedMime) {
    return {
      ok: false as const,
      status: 400,
      code: 'UNSUPPORTED_IMAGE_CONTENT',
      error: 'File content is not a valid JPEG, PNG, or WebP image.',
    };
  }

  if (detectedMime !== params.declaredMimeType) {
    return {
      ok: false as const,
      status: 400,
      code: 'MIME_MISMATCH',
      error: `Image content (${detectedMime}) does not match declared file type (${params.declaredMimeType}).`,
    };
  }

  const ext = extensionForMime(detectedMime);
  const prefix = params.purpose === 'logo' ? 'logo' : 'prod';
  const storageKey = generateSafeStorageKey({ prefix, extension: ext });
  const safeDisplayName =
    params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) ||
    `${prefix === 'logo' ? 'logo' : 'image'}.${ext}`;

  // Upload & verify in R2 OUTSIDE any database transaction (no database binary fallback).
  assertNoActiveRuntimeTransaction('storeValidatedProductImage/uploadR2Object');
  let uploadRes;
  try {
    uploadRes = await uploadR2Object({
      objectKey: storageKey,
      body: buffer,
      contentType: detectedMime,
      maxBytes: MAX_IMAGE_BYTES,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      verifyAfterUpload: true,
    });
  } catch (err) {
    if (err instanceof R2StorageError) {
      return {
        ok: false as const,
        status: err.statusCode,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }

  const db = getRuntimeDb();
  const { uploadedAssets } = getRuntimeTables();

  try {
    await db.insert(uploadedAssets).values({
      shopId: params.shopId ?? null,
      storageKey,
      fileName: safeDisplayName,
      mimeType: detectedMime,
      sizeBytes: uploadRes.sizeBytes,
      checksumSha256: uploadRes.checksumSha256,
      dataBase64: null, // R2-exclusive: never store binary payload in DB
      r2Url: uploadRes.r2Reference,
      uploadedBy: params.actorId,
    });
  } catch (dbErr) {
    await deleteR2ObjectStrict(storageKey).catch(() => {});
    throw dbErr;
  }

  await writeAuditLog({
    shopId: params.shopId ?? null,
    userId: params.actorId,
    userRole: params.actorRole,
    action: params.purpose === 'logo' ? 'SHOP_LOGO_UPLOADED' : 'PRODUCT_IMAGE_UPLOADED',
    entityType: 'uploaded_asset',
    entityId: storageKey,
    newValues: {
      shopId: params.shopId ?? null,
      storageKey,
      mimeType: detectedMime,
      sizeBytes: uploadRes.sizeBytes,
      checksumSha256: uploadRes.checksumSha256,
      storageBackend: 'r2',
    },
    ipAddress: params.ipAddress,
  });

  return {
    ok: true as const,
    shopId: params.shopId ?? null,
    storageKey,
    url: `${LOGO_PATH_PREFIX}${storageKey}`,
    mimeType: detectedMime,
    sizeBytes: uploadRes.sizeBytes,
    checksumSha256: uploadRes.checksumSha256,
    storageBackend: 'r2' as const,
  };
}

export async function storeValidatedExpenseAttachment(params: {
  actorId: number;
  actorRole: string;
  shopId?: number | null;
  fileName: string;
  declaredMimeType: SupportedAttachmentMime;
  dataBase64: string;
  ipAddress?: string | null;
}) {
  return storeValidatedPrivateAttachmentOrDocument({
    ...params,
    kind: 'expense',
    maxBytes: MAX_IMAGE_BYTES,
  });
}

export async function storeValidatedDocument(params: {
  actorId: number;
  actorRole: string;
  shopId?: number | null;
  fileName: string;
  declaredMimeType: SupportedAttachmentMime;
  dataBase64: string;
  ipAddress?: string | null;
}) {
  return storeValidatedPrivateAttachmentOrDocument({
    ...params,
    kind: 'document',
    maxBytes: MAX_DOCUMENT_BYTES,
  });
}

async function storeValidatedPrivateAttachmentOrDocument(params: {
  actorId: number;
  actorRole: string;
  shopId?: number | null;
  fileName: string;
  declaredMimeType: SupportedAttachmentMime;
  dataBase64: string;
  kind: 'expense' | 'document';
  maxBytes: number;
  ipAddress?: string | null;
}) {
  const rate = await checkPersistentRateLimit(`upload:user:${params.actorId}`, 30, 60_000);
  if (!rate.allowed) {
    return {
      ok: false as const,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many uploads. Please retry in ${rate.retryAfterSec}s.`,
    };
  }

  const decoded = decodeStrictBase64Payload(
    params.dataBase64,
    /^data:(image\/[a-zA-Z0-9+.-]+|application\/pdf);base64,/
  );
  if (!decoded.ok) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_FILE',
      error: 'Invalid base64 attachment encoding.',
    };
  }

  const buffer = decoded.buffer;
  if (buffer.length === 0 || buffer.length > params.maxBytes) {
    return {
      ok: false as const,
      status: 400,
      code: 'FILE_TOO_LARGE',
      error: `Attachment size must be between 1 byte and ${Math.round(params.maxBytes / (1024 * 1024))} MB.`,
    };
  }

  const detectedMime = detectAttachmentMimeByMagicBytes(buffer);
  if (!detectedMime) {
    return {
      ok: false as const,
      status: 400,
      code: 'UNSUPPORTED_ATTACHMENT_CONTENT',
      error: 'Attachment must be a valid JPEG, PNG, WebP image, or PDF receipt.',
    };
  }

  if (detectedMime !== params.declaredMimeType) {
    return {
      ok: false as const,
      status: 400,
      code: 'MIME_MISMATCH',
      error: `File content (${detectedMime}) does not match declared file type (${params.declaredMimeType}).`,
    };
  }

  const ext = extensionForMime(detectedMime);
  const prefix = params.kind === 'expense' ? 'exp' : 'doc';
  const storageKey = generateSafeStorageKey({ prefix, extension: ext });
  const safeDisplayName =
    params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) ||
    `${params.kind}.${ext}`;

  // Upload & verify in R2 OUTSIDE any database transaction (no database binary fallback).
  assertNoActiveRuntimeTransaction('storeValidatedPrivateAttachmentOrDocument/uploadR2Object');
  let uploadRes;
  try {
    uploadRes = await uploadR2Object({
      objectKey: storageKey,
      body: buffer,
      contentType: detectedMime,
      maxBytes: params.maxBytes,
      allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      verifyAfterUpload: true,
    });
  } catch (err) {
    if (err instanceof R2StorageError) {
      return {
        ok: false as const,
        status: err.statusCode,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }

  const db = getRuntimeDb();
  const { uploadedAssets } = getRuntimeTables();

  try {
    await db.insert(uploadedAssets).values({
      shopId: params.shopId ?? null,
      storageKey,
      fileName: safeDisplayName,
      mimeType: detectedMime,
      sizeBytes: uploadRes.sizeBytes,
      checksumSha256: uploadRes.checksumSha256,
      dataBase64: null, // R2-exclusive: never store binary payload in DB
      r2Url: uploadRes.r2Reference,
      uploadedBy: params.actorId,
    });
  } catch (dbErr) {
    await deleteR2ObjectStrict(storageKey).catch(() => {});
    throw dbErr;
  }

  await writeAuditLog({
    shopId: params.shopId ?? null,
    userId: params.actorId,
    userRole: params.actorRole,
    action:
      params.kind === 'expense' ? 'EXPENSE_ATTACHMENT_UPLOADED' : 'DOCUMENT_ASSET_UPLOADED',
    entityType: 'uploaded_asset',
    entityId: storageKey,
    newValues: {
      shopId: params.shopId ?? null,
      storageKey,
      fileName: safeDisplayName,
      mimeType: detectedMime,
      sizeBytes: uploadRes.sizeBytes,
      checksumSha256: uploadRes.checksumSha256,
      storageBackend: 'r2',
    },
    ipAddress: params.ipAddress,
  });

  return {
    ok: true as const,
    shopId: params.shopId ?? null,
    storageKey,
    fileName: safeDisplayName,
    url: `${LOGO_PATH_PREFIX}${storageKey}`,
    mimeType: detectedMime,
    sizeBytes: uploadRes.sizeBytes,
    checksumSha256: uploadRes.checksumSha256,
    storageBackend: 'r2' as const,
  };
}

export function getUploadPolicyForPurpose(purpose: UploadPurpose) {
  switch (purpose) {
    case 'product':
      return {
        purpose,
        prefix: 'prod' as const,
        keyPrefix: 'vc_prod_',
        maxBytes: MAX_IMAGE_BYTES,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'] as readonly SupportedAttachmentMime[],
        permission: 'products:manage' as const,
        auditAction: 'PRODUCT_IMAGE_UPLOADED',
      };
    case 'logo':
      return {
        purpose,
        prefix: 'logo' as const,
        keyPrefix: 'vc_logo_',
        maxBytes: MAX_IMAGE_BYTES,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'] as readonly SupportedAttachmentMime[],
        permission: 'settings:manage' as const,
        auditAction: 'SHOP_LOGO_UPLOADED',
      };
    case 'expense':
      return {
        purpose,
        prefix: 'exp' as const,
        keyPrefix: 'vc_exp_',
        maxBytes: MAX_IMAGE_BYTES,
        allowedMimeTypes: [
          'image/jpeg',
          'image/png',
          'image/webp',
          'application/pdf',
        ] as readonly SupportedAttachmentMime[],
        permission: 'expenses:manage' as const,
        auditAction: 'EXPENSE_ATTACHMENT_UPLOADED',
      };
    case 'document':
      return {
        purpose,
        prefix: 'doc' as const,
        keyPrefix: 'vc_doc_',
        maxBytes: MAX_DOCUMENT_BYTES,
        allowedMimeTypes: [
          'image/jpeg',
          'image/png',
          'image/webp',
          'application/pdf',
        ] as readonly SupportedAttachmentMime[],
        permission: 'settings:manage' as const,
        auditAction: 'DOCUMENT_ASSET_UPLOADED',
      };
  }
}

export async function createDirectR2UploadGrant(params: {
  actorId: number;
  shopId?: number | null;
  purpose: UploadPurpose;
  fileName: string;
  declaredMimeType: SupportedAttachmentMime;
  sizeBytes: number;
  expiresInSeconds?: number;
}) {
  const rate = await checkPersistentRateLimit(`upload:user:${params.actorId}`, 30, 60_000);
  if (!rate.allowed) {
    return {
      ok: false as const,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many uploads. Please retry in ${rate.retryAfterSec}s.`,
    };
  }

  const policy = getUploadPolicyForPurpose(params.purpose);
  if (!policy.allowedMimeTypes.includes(params.declaredMimeType)) {
    return {
      ok: false as const,
      status: 400,
      code: 'UNSUPPORTED_MIME_TYPE',
      error: `MIME type "${params.declaredMimeType}" is not permitted for ${params.purpose} uploads.`,
    };
  }

  if (
    !Number.isInteger(params.sizeBytes) ||
    params.sizeBytes <= 0 ||
    params.sizeBytes > policy.maxBytes
  ) {
    return {
      ok: false as const,
      status: 400,
      code: 'FILE_TOO_LARGE',
      error: `File size must be between 1 byte and ${Math.round(policy.maxBytes / (1024 * 1024))} MB.`,
    };
  }

  const ext = extensionForMime(params.declaredMimeType);
  const storageKey = generateSafeStorageKey({ prefix: policy.prefix, extension: ext });
  const safeDisplayName =
    params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) ||
    `${params.purpose}.${ext}`;

  assertNoActiveRuntimeTransaction('createDirectR2UploadGrant/createPresignedR2Url');
  try {
    const presigned = createPresignedR2Url({
      method: 'PUT',
      objectKey: storageKey,
      contentType: params.declaredMimeType,
      contentLength: params.sizeBytes,
      expiresInSeconds: params.expiresInSeconds ?? 180,
    });

    return {
      ok: true as const,
      shopId: params.shopId ?? null,
      storageKey,
      fileName: safeDisplayName,
      purpose: params.purpose,
      mimeType: params.declaredMimeType,
      sizeBytes: params.sizeBytes,
      maxBytes: policy.maxBytes,
      uploadUrl: presigned.url,
      method: presigned.method,
      requiredHeaders: presigned.requiredHeaders,
      expectedContentLength: presigned.expectedContentLength,
      expiresInSeconds: presigned.expiresInSeconds,
      expiresAt: presigned.expiresAt,
      completeEndpoint: '/api/uploads/complete',
      storageBackend: 'r2' as const,
    };
  } catch (err) {
    if (err instanceof R2StorageError) {
      return {
        ok: false as const,
        status: err.statusCode,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }
}

export async function completeDirectR2Upload(params: {
  actorId: number;
  actorRole: string;
  shopId?: number | null;
  purpose: UploadPurpose;
  storageKey: string;
  fileName: string;
  declaredMimeType: SupportedAttachmentMime;
  expectedSizeBytes?: number;
  checksumSha256?: string | null;
  ipAddress?: string | null;
}) {
  const rate = await checkPersistentRateLimit(`upload:complete:${params.actorId}`, 60, 60_000);
  if (!rate.allowed) {
    return {
      ok: false as const,
      status: 429,
      code: 'RATE_LIMITED',
      error: `Too many upload completions. Please retry in ${rate.retryAfterSec}s.`,
    };
  }

  const policy = getUploadPolicyForPurpose(params.purpose);
  if (!isValidStorageKey(params.storageKey) || !params.storageKey.startsWith(policy.keyPrefix)) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_STORAGE_KEY',
      error: `Storage key does not match expected ${params.purpose} upload namespace.`,
    };
  }

  if (!policy.allowedMimeTypes.includes(params.declaredMimeType)) {
    return {
      ok: false as const,
      status: 400,
      code: 'UNSUPPORTED_MIME_TYPE',
      error: `MIME type "${params.declaredMimeType}" is not permitted for ${params.purpose} uploads.`,
    };
  }

  const normalizedChecksum =
    params.checksumSha256 && /^[a-f0-9]{64}$/i.test(params.checksumSha256.trim())
      ? params.checksumSha256.trim().toLowerCase()
      : null;

  const db = getRuntimeDb();
  const { uploadedAssets } = getRuntimeTables();

  const existing = await db
    .select({ id: uploadedAssets.id })
    .from(uploadedAssets)
    .where(eq(uploadedAssets.storageKey, params.storageKey))
    .limit(1);
  if (existing.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'ASSET_ALREADY_REGISTERED',
      error: 'This storage key has already been registered.',
    };
  }

  assertNoActiveRuntimeTransaction('completeDirectR2Upload/verifyR2Object');
  let head;
  let prefixRead;
  try {
    head = await headR2Object(params.storageKey);
    if (!head.exists) {
      return {
        ok: false as const,
        status: 404,
        code: 'R2_OBJECT_NOT_FOUND',
        error: 'Uploaded object was not found in Cloudflare R2.',
      };
    }

    if (
      head.contentLength === null ||
      head.contentLength <= 0 ||
      head.contentLength > policy.maxBytes
    ) {
      await deleteR2ObjectStrict(params.storageKey).catch(() => {});
      return {
        ok: false as const,
        status: 400,
        code: 'FILE_TOO_LARGE',
        error: `Uploaded file size must be between 1 byte and ${Math.round(policy.maxBytes / (1024 * 1024))} MB.`,
      };
    }

    if (
      params.expectedSizeBytes !== undefined &&
      head.contentLength !== params.expectedSizeBytes
    ) {
      await deleteR2ObjectStrict(params.storageKey).catch(() => {});
      return {
        ok: false as const,
        status: 400,
        code: 'SIZE_MISMATCH',
        error: `R2 object size (${head.contentLength}) does not match expected size (${params.expectedSizeBytes}).`,
      };
    }

    // Inspect only the leading 64 bytes via Range request so large files never stream through Vercel Function memory
    prefixRead = await readR2ObjectPrefixBytes({
      objectKey: params.storageKey,
      maxBytes: 64,
    });
  } catch (err) {
    if (err instanceof R2StorageError) {
      return {
        ok: false as const,
        status: err.statusCode,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }

  if (!prefixRead.found || prefixRead.buffer.length === 0) {
    await deleteR2ObjectStrict(params.storageKey).catch(() => {});
    return {
      ok: false as const,
      status: 404,
      code: 'R2_OBJECT_NOT_FOUND',
      error: 'Uploaded R2 object could not be read for content verification.',
    };
  }

  const detectedMime =
    params.purpose === 'product' || params.purpose === 'logo'
      ? detectImageMimeByMagicBytes(prefixRead.buffer)
      : detectAttachmentMimeByMagicBytes(prefixRead.buffer);

  if (!detectedMime) {
    await deleteR2ObjectStrict(params.storageKey).catch(() => {});
    return {
      ok: false as const,
      status: 400,
      code:
        params.purpose === 'product' || params.purpose === 'logo'
          ? 'UNSUPPORTED_IMAGE_CONTENT'
          : 'UNSUPPORTED_ATTACHMENT_CONTENT',
      error:
        params.purpose === 'product' || params.purpose === 'logo'
          ? 'Uploaded file content is not a valid JPEG, PNG, or WebP image.'
          : 'Uploaded file content is not a valid JPEG, PNG, WebP image, or PDF document.',
    };
  }

  if (detectedMime !== params.declaredMimeType) {
    await deleteR2ObjectStrict(params.storageKey).catch(() => {});
    return {
      ok: false as const,
      status: 400,
      code: 'MIME_MISMATCH',
      error: `Uploaded file content (${detectedMime}) does not match declared file type (${params.declaredMimeType}).`,
    };
  }

  const ext = extensionForMime(detectedMime);
  const safeDisplayName =
    params.fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) ||
    `${params.purpose}.${ext}`;
  const r2Reference = buildR2Reference(params.storageKey, getR2Config());

  try {
    await db.insert(uploadedAssets).values({
      shopId: params.shopId ?? null,
      storageKey: params.storageKey,
      fileName: safeDisplayName,
      mimeType: detectedMime,
      sizeBytes: head.contentLength,
      checksumSha256: normalizedChecksum,
      dataBase64: null,
      r2Url: r2Reference,
      uploadedBy: params.actorId,
    });
  } catch (dbErr) {
    await deleteR2ObjectStrict(params.storageKey).catch(() => {});
    throw dbErr;
  }

  await writeAuditLog({
    shopId: params.shopId ?? null,
    userId: params.actorId,
    userRole: params.actorRole,
    action: policy.auditAction,
    entityType: 'uploaded_asset',
    entityId: params.storageKey,
    newValues: {
      shopId: params.shopId ?? null,
      storageKey: params.storageKey,
      fileName: safeDisplayName,
      mimeType: detectedMime,
      sizeBytes: head.contentLength,
      checksumSha256: normalizedChecksum,
      storageBackend: 'r2',
      uploadMode: 'direct_presigned_r2',
    },
    ipAddress: params.ipAddress,
  });

  return {
    ok: true as const,
    shopId: params.shopId ?? null,
    storageKey: params.storageKey,
    fileName: safeDisplayName,
    url: `${LOGO_PATH_PREFIX}${params.storageKey}`,
    mimeType: detectedMime,
    sizeBytes: head.contentLength,
    checksumSha256: normalizedChecksum,
    storageBackend: 'r2' as const,
  };
}

export async function readStoredImage(storageKey: string): Promise<{
  found: boolean;
  mimeType?: string;
  fileName?: string;
  buffer?: Buffer;
  source?: 'r2';
  status?: number;
  errorCode?: string;
  error?: string;
}> {
  if (!isValidStorageKey(storageKey)) {
    return { found: false, status: 400, errorCode: 'INVALID_IMAGE_KEY', error: 'Invalid storage key' };
  }

  const db = getRuntimeDb();
  const { uploadedAssets } = getRuntimeTables();

  const rows = await db
    .select({
      storageKey: uploadedAssets.storageKey,
      fileName: uploadedAssets.fileName,
      mimeType: uploadedAssets.mimeType,
      sizeBytes: uploadedAssets.sizeBytes,
      checksumSha256: uploadedAssets.checksumSha256,
      r2Url: uploadedAssets.r2Url,
    })
    .from(uploadedAssets)
    .where(eq(uploadedAssets.storageKey, storageKey))
    .limit(1);

  if (rows.length === 0) {
    return { found: false, status: 404, errorCode: 'NOT_FOUND', error: 'Asset not found' };
  }

  const asset = rows[0];
  if (!asset.r2Url) {
    return {
      found: false,
      status: 404,
      errorCode: 'R2_REFERENCE_MISSING',
      error: 'Asset Cloudflare R2 object reference is unavailable.',
    };
  }

  assertNoActiveRuntimeTransaction('readStoredImage/downloadR2Object');
  try {
    const dl = await downloadR2Object({
      objectKey: storageKey,
      expectedSha256: asset.checksumSha256 || undefined,
      expectedSizeBytes: asset.sizeBytes > 0 ? asset.sizeBytes : undefined,
    });
    if (!dl.found) {
      return {
        found: false,
        status: 404,
        errorCode: 'R2_OBJECT_NOT_FOUND',
        error: 'Stored asset object was not found in Cloudflare R2.',
      };
    }
    return {
      found: true,
      mimeType: asset.mimeType,
      fileName: asset.fileName,
      buffer: dl.buffer,
      source: 'r2',
    };
  } catch (err) {
    if (err instanceof R2StorageError) {
      return {
        found: false,
        status: err.statusCode,
        errorCode: err.code,
        error: err.message,
      };
    }
    throw err;
  }
}

export async function loadAssetBufferForPdf(logoUrl: string | null | undefined): Promise<{
  buffer: Buffer;
  mimeType: string;
} | null> {
  const storageKey = extractImageStorageKeyFromUrl(logoUrl);
  if (!storageKey) return null;

  try {
    const stored = await readStoredImage(storageKey);
    if (!stored.found || !stored.buffer || stored.buffer.length === 0 || !stored.mimeType) {
      console.warn(
        `[PDF Asset Loader] Shop logo "${storageKey}" unavailable (${stored.errorCode || 'NOT_FOUND'}); continuing PDF generation without logo.`
      );
      return null;
    }
    return {
      buffer: stored.buffer,
      mimeType: stored.mimeType,
    };
  } catch (err) {
    console.warn(
      `[PDF Asset Loader] Error loading logo "${storageKey}": ${err instanceof Error ? err.message : 'Unknown error'}`
    );
    return null;
  }
}

export type AssetAccessResolution =
  | {
      allowed: true;
      isPublic: boolean;
      mimeType: string;
      fileName: string;
      buffer: Buffer;
    }
  | {
      allowed: false;
      status: 400 | 401 | 403 | 404 | 502 | 503 | 500;
      code: string;
      message: string;
    };

export type AssetMetadataResolution =
  | {
      allowed: true;
      isPublic: boolean;
      shopId: number | null;
      storageKey: string;
      mimeType: string;
      fileName: string;
      sizeBytes: number;
      checksumSha256: string | null;
      r2Url: string;
    }
  | {
      allowed: false;
      status: 400 | 401 | 403 | 404 | 502 | 503 | 500;
      code: string;
      message: string;
    };

export type AssetSignedUrlResolution =
  | {
      allowed: true;
      isPublic: boolean;
      shopId: number | null;
      storageKey: string;
      signedUrl: string;
      expiresAt: string;
      expiresInSeconds: number;
      mimeType: string;
      fileName: string;
      sizeBytes: number;
    }
  | {
      allowed: false;
      status: 400 | 401 | 403 | 404 | 502 | 503 | 500;
      code: string;
      message: string;
    };

export async function resolveAuthorizedAssetMetadata(params: {
  storageKey: string;
  authUser: { id: number; role: UserRole; assignedShopId?: number | null } | null;
  shopId?: number | null;
  ipAddress?: string | null;
}): Promise<AssetMetadataResolution> {
  const { storageKey, authUser } = params;

  if (!isValidStorageKey(storageKey)) {
    return {
      allowed: false,
      status: 400,
      code: 'INVALID_IMAGE_KEY',
      message: 'Invalid image key',
    };
  }

  // Backup objects are NEVER exposed on /api/images/:storageKey
  if (storageKey.startsWith('vc_bkp_')) {
    return authUser
      ? {
          allowed: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'Backup objects cannot be accessed through asset routes.',
        }
      : {
          allowed: false,
          status: 401,
          code: 'UNAUTHORIZED',
          message: 'Authentication required',
        };
  }

  const db = getRuntimeDb();
  const {
    databaseBackups,
    expenses,
    invoices,
    products,
    shopSettings,
    uploadedAssets,
  } = getRuntimeTables();

  const expectedLogoUrl = `${LOGO_PATH_PREFIX}${storageKey}`;

  const [backupRef, expenseRef, productRef, shopLogoRef, invoiceLogoRef, assetRows] =
    await Promise.all([
      db
        .select({ id: databaseBackups.id })
        .from(databaseBackups)
        .where(eq(databaseBackups.objectKey, storageKey))
        .limit(1),
      db
        .select({ id: expenses.id, shopId: expenses.shopId })
        .from(expenses)
        .where(eq(expenses.attachmentStorageKey, storageKey))
        .limit(1),
      db
        .select({ id: products.id, shopId: products.shopId })
        .from(products)
        .where(eq(products.imageStorageKey, storageKey))
        .limit(1),
      db
        .select({ id: shopSettings.id, shopId: shopSettings.shopId })
        .from(shopSettings)
        .where(eq(shopSettings.shopLogoUrl, expectedLogoUrl))
        .limit(1),
      db
        .select({ id: invoices.id, shopId: invoices.shopId })
        .from(invoices)
        .where(eq(invoices.shopLogoUrlSnapshot, expectedLogoUrl))
        .limit(1),
      db
        .select({
          id: uploadedAssets.id,
          shopId: uploadedAssets.shopId,
          storageKey: uploadedAssets.storageKey,
          fileName: uploadedAssets.fileName,
          mimeType: uploadedAssets.mimeType,
          sizeBytes: uploadedAssets.sizeBytes,
          checksumSha256: uploadedAssets.checksumSha256,
          r2Url: uploadedAssets.r2Url,
          uploadedBy: uploadedAssets.uploadedBy,
        })
        .from(uploadedAssets)
        .where(eq(uploadedAssets.storageKey, storageKey))
        .limit(1),
    ]);

  if (backupRef.length > 0) {
    return authUser
      ? {
          allowed: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'Backup objects cannot be accessed through asset routes.',
        }
      : {
          allowed: false,
          status: 401,
          code: 'UNAUTHORIZED',
          message: 'Authentication required',
        };
  }

  const isExpenseAsset = storageKey.startsWith('vc_exp_') || expenseRef.length > 0;
  const isPrivateDocument = storageKey.startsWith('vc_doc_');
  const isLinkedPublicAsset =
    !isExpenseAsset &&
    !isPrivateDocument &&
    (productRef.length > 0 || shopLogoRef.length > 0 || invoiceLogoRef.length > 0);

  const assetMeta = assetRows[0] || null;
  const resolvedShopId =
    assetMeta?.shopId ??
    expenseRef[0]?.shopId ??
    productRef[0]?.shopId ??
    shopLogoRef[0]?.shopId ??
    invoiceLogoRef[0]?.shopId ??
    null;

  const logCrossShopDeny = async () => {
    if (!authUser) return;
    await writeAuditLog({
      shopId: authUser.assignedShopId ?? null,
      userId: authUser.id,
      userRole: authUser.role,
      action: 'CROSS_SHOP_ACCESS_DENIED',
      actionResult: 'denied',
      entityType: 'uploaded_asset',
      entityId: storageKey,
      newValues: {
        assignedShopId: authUser.assignedShopId ?? null,
        assetShopId: resolvedShopId,
      },
      ipAddress: params.ipAddress ?? null,
    }).catch(() => {});
  };

  if (isExpenseAsset) {
    if (!authUser) {
      return {
        allowed: false,
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Authentication required to access expense receipts.',
      };
    }
    if (!hasPermission(authUser.role, 'expenses:manage')) {
      return {
        allowed: false,
        status: 403,
        code: 'FORBIDDEN',
        message: 'Forbidden: You do not have permission to access expense receipts.',
      };
    }
    if (!assetMeta) {
      return {
        allowed: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Expense receipt not found.',
      };
    }
    if (authUser.role === 'seller') {
      if (!authUser.assignedShopId || !resolvedShopId || resolvedShopId !== authUser.assignedShopId) {
        await logCrossShopDeny();
        return {
          allowed: false,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          message: 'Access denied: Expense receipt belongs to another shop.',
        };
      }
    } else if (params.shopId != null && resolvedShopId != null && resolvedShopId !== params.shopId) {
      return {
        allowed: false,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        message: 'Access denied: Expense receipt belongs to another shop.',
      };
    }
  } else if (isPrivateDocument) {
    if (!authUser) {
      return {
        allowed: false,
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Authentication required to access private documents.',
      };
    }
    if (!assetMeta) {
      if (authUser.role !== 'owner') {
        return {
          allowed: false,
          status: 403,
          code: 'FORBIDDEN',
          message: 'Forbidden: Access denied.',
        };
      }
      return {
        allowed: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Document not found.',
      };
    }
    if (authUser.role !== 'owner') {
      if (
        assetMeta.uploadedBy !== authUser.id ||
        (resolvedShopId != null && resolvedShopId !== authUser.assignedShopId)
      ) {
        if (resolvedShopId != null && resolvedShopId !== authUser.assignedShopId) {
          await logCrossShopDeny();
        }
        return {
          allowed: false,
          status: 403,
          code:
            resolvedShopId != null && resolvedShopId !== authUser.assignedShopId
              ? 'CROSS_SHOP_ACCESS_DENIED'
              : 'FORBIDDEN',
          message: 'Forbidden: You do not have permission to access this document.',
        };
      }
    }
  } else if (isLinkedPublicAsset) {
    if (!assetMeta) {
      return {
        allowed: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Image not found.',
      };
    }
  } else {
    // Unlinked draft or unattached/non-existent key:
    // Require authentication to prevent guessing/enumerating non-public keys.
    if (!authUser) {
      return {
        allowed: false,
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'Authentication required.',
      };
    }
    if (!assetMeta) {
      return {
        allowed: false,
        status: 404,
        code: 'NOT_FOUND',
        message: 'Image not found.',
      };
    }
    if (authUser.role !== 'owner') {
      if (
        assetMeta.uploadedBy !== authUser.id ||
        (resolvedShopId != null && resolvedShopId !== authUser.assignedShopId)
      ) {
        if (resolvedShopId != null && resolvedShopId !== authUser.assignedShopId) {
          await logCrossShopDeny();
        }
        return {
          allowed: false,
          status: 403,
          code:
            resolvedShopId != null && resolvedShopId !== authUser.assignedShopId
              ? 'CROSS_SHOP_ACCESS_DENIED'
              : 'FORBIDDEN',
          message: 'Forbidden: Access to this asset is restricted.',
        };
      }
    }
  }

  if (!assetMeta.r2Url) {
    return {
      allowed: false,
      status: 404,
      code: 'R2_REFERENCE_MISSING',
      message: 'Asset Cloudflare R2 object reference is unavailable.',
    };
  }

  return {
    allowed: true,
    isPublic: isLinkedPublicAsset,
    shopId: resolvedShopId,
    storageKey: assetMeta.storageKey,
    mimeType: assetMeta.mimeType,
    fileName: assetMeta.fileName || storageKey,
    sizeBytes: Number(assetMeta.sizeBytes || 0),
    checksumSha256: assetMeta.checksumSha256 || null,
    r2Url: assetMeta.r2Url,
  };
}

export async function createAuthorizedAssetSignedGetUrl(params: {
  storageKey: string;
  authUser: { id: number; role: UserRole; assignedShopId?: number | null } | null;
  shopId?: number | null;
  ipAddress?: string | null;
  expiresInSeconds?: number;
  disposition?: 'inline' | 'attachment';
}): Promise<AssetSignedUrlResolution> {
  const meta = await resolveAuthorizedAssetMetadata({
    storageKey: params.storageKey,
    authUser: params.authUser,
    shopId: params.shopId,
    ipAddress: params.ipAddress,
  });
  if (!meta.allowed) return meta;

  const safeFilename = meta.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
  const disp = params.disposition === 'attachment' ? 'attachment' : 'inline';

  assertNoActiveRuntimeTransaction('createAuthorizedAssetSignedGetUrl/createPresignedR2Url');
  try {
    const presigned = createPresignedR2Url({
      method: 'GET',
      objectKey: meta.storageKey,
      expiresInSeconds: params.expiresInSeconds ?? 60,
      responseContentDisposition: `${disp}; filename="${safeFilename}"`,
      responseContentType: meta.mimeType,
    });
    return {
      allowed: true,
      isPublic: meta.isPublic,
      shopId: meta.shopId,
      storageKey: meta.storageKey,
      signedUrl: presigned.url,
      expiresAt: presigned.expiresAt,
      expiresInSeconds: presigned.expiresInSeconds,
      mimeType: meta.mimeType,
      fileName: meta.fileName,
      sizeBytes: meta.sizeBytes,
    };
  } catch (err) {
    if (err instanceof R2StorageError) {
      const status =
        err.statusCode === 400 ||
        err.statusCode === 401 ||
        err.statusCode === 403 ||
        err.statusCode === 404 ||
        err.statusCode === 502 ||
        err.statusCode === 503
          ? err.statusCode
          : 500;
      return {
        allowed: false,
        status,
        code: err.code,
        message: err.message,
      };
    }
    throw err;
  }
}

export async function resolveAndReadAuthorizedAsset(params: {
  storageKey: string;
  authUser: { id: number; role: UserRole; assignedShopId?: number | null } | null;
  shopId?: number | null;
  ipAddress?: string | null;
}): Promise<AssetAccessResolution> {
  const meta = await resolveAuthorizedAssetMetadata(params);
  if (!meta.allowed) return meta;

  const stored = await readStoredImage(params.storageKey);
  if (!stored.found || !stored.buffer || !stored.mimeType) {
    const status =
      stored.status === 400 ||
      stored.status === 401 ||
      stored.status === 403 ||
      stored.status === 404 ||
      stored.status === 502 ||
      stored.status === 503 ||
      stored.status === 500
        ? stored.status
        : 404;
    return {
      allowed: false,
      status,
      code: stored.errorCode || 'NOT_FOUND',
      message: stored.error || 'Image content missing',
    };
  }

  return {
    allowed: true,
    isPublic: meta.isPublic,
    mimeType: stored.mimeType,
    fileName: stored.fileName || params.storageKey,
    buffer: stored.buffer,
  };
}

export async function putR2Object(params: {
  objectKey: string;
  body: Buffer;
  contentType: string;
  verifyChecksum?: boolean;
}): Promise<{ ok: true; r2Url: string; checksumSha256: string; sizeBytes: number } | { ok: false; code: string; status: number; error: string }> {
  try {
    const res = await uploadR2Object({
      objectKey: params.objectKey,
      body: params.body,
      contentType: params.contentType,
      verifyChecksum: params.verifyChecksum ?? true,
      verifyAfterUpload: true,
    });
    return {
      ok: true,
      r2Url: res.r2Reference,
      checksumSha256: res.checksumSha256,
      sizeBytes: res.sizeBytes,
    };
  } catch (err) {
    if (err instanceof R2StorageError) {
      return { ok: false, code: err.code, status: err.statusCode, error: err.message };
    }
    return {
      ok: false,
      code: 'R2_UPLOAD_FAILED',
      status: 502,
      error: err instanceof Error ? err.message : 'Cloudflare R2 PUT failed',
    };
  }
}

export async function getR2Object(objectKey: string): Promise<Buffer | null> {
  const dl = await downloadR2Object({ objectKey });
  return dl.found ? dl.buffer : null;
}

export async function headR2ObjectMetadata(objectKey: string) {
  return headR2Object(objectKey);
}

export async function deleteR2Object(objectKey: string): Promise<boolean> {
  return deleteR2ObjectStrict(objectKey);
}

export async function checkR2Connectivity(): Promise<R2HealthCheckResult> {
  return runR2StorageHealthCheck();
}

export async function isStorageKeyReferenced(storageKey: string): Promise<boolean> {
  if (!isValidStorageKey(storageKey)) return false;

  const db = getRuntimeDb();
  const {
    expenses,
    invoices,
    products,
    shopSettings,
  } = getRuntimeTables();

  const expectedLogoUrl = `${LOGO_PATH_PREFIX}${storageKey}`;

  const [productRefs, logoRefs, invoiceLogoRefs, expenseRefs] = await Promise.all([
    db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.imageStorageKey, storageKey))
      .limit(1),
    db
      .select({ id: shopSettings.id })
      .from(shopSettings)
      .where(eq(shopSettings.shopLogoUrl, expectedLogoUrl))
      .limit(1),
    db
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.shopLogoUrlSnapshot, expectedLogoUrl))
      .limit(1),
    db
      .select({ id: expenses.id })
      .from(expenses)
      .where(eq(expenses.attachmentStorageKey, storageKey))
      .limit(1),
  ]);

  return (
    productRefs.length > 0 ||
    logoRefs.length > 0 ||
    invoiceLogoRefs.length > 0 ||
    expenseRefs.length > 0
  );
}

export async function deleteAssetIfUnreferenced(storageKey: string | null | undefined): Promise<boolean> {
  if (!storageKey || !isValidStorageKey(storageKey)) return false;

  const db = getRuntimeDb();
  const { uploadedAssets } = getRuntimeTables();

  const stillUsed = await isStorageKeyReferenced(storageKey);
  if (stillUsed) return false;

  const rows = await db
    .select()
    .from(uploadedAssets)
    .where(eq(uploadedAssets.storageKey, storageKey))
    .limit(1);
  if (rows.length === 0) return false;

  const asset = rows[0];
  if (asset.r2Url && isR2Configured()) {
    assertNoActiveRuntimeTransaction('deleteAssetIfUnreferenced/deleteR2ObjectStrict');
    try {
      await deleteR2ObjectStrict(storageKey);
    } catch (err) {
      console.error('Failed deleting R2 object during cleanup:', err);
    }
  }

  await db.delete(uploadedAssets).where(eq(uploadedAssets.storageKey, storageKey));
  return true;
}

export async function getStorageStatusSummary(options?: {
  r2StatusOverride?: R2HealthCheckResult;
}) {
  const db = getRuntimeDb();
  const {
    databaseBackups,
    expenses,
    invoices,
    products,
    shopSettings,
    uploadedAssets,
  } = getRuntimeTables();

  const [
    r2Status,
    allAssets,
    productKeys,
    shopRows,
    invoiceLogoRows,
    expenseKeys,
    backupRows,
  ] = await Promise.all([
    options?.r2StatusOverride ? Promise.resolve(options.r2StatusOverride) : checkR2Connectivity(),
    db
      .select({
        id: uploadedAssets.id,
        storageKey: uploadedAssets.storageKey,
        fileName: uploadedAssets.fileName,
        mimeType: uploadedAssets.mimeType,
        sizeBytes: uploadedAssets.sizeBytes,
        r2Url: uploadedAssets.r2Url,
        createdAt: uploadedAssets.createdAt,
      })
      .from(uploadedAssets),
    db
      .select({ key: products.imageStorageKey })
      .from(products)
      .where(isNotNull(products.imageStorageKey)),
    db.select({ shopLogoUrl: shopSettings.shopLogoUrl }).from(shopSettings),
    db
      .select({ shopLogoUrlSnapshot: invoices.shopLogoUrlSnapshot })
      .from(invoices)
      .where(isNotNull(invoices.shopLogoUrlSnapshot)),
    db
      .select({ key: expenses.attachmentStorageKey })
      .from(expenses)
      .where(isNotNull(expenses.attachmentStorageKey)),
    db
      .select({
        id: databaseBackups.id,
        backupStatus: databaseBackups.backupStatus,
        storageLocation: databaseBackups.storageLocation,
        fileSizeBytes: databaseBackups.fileSizeBytes,
      })
      .from(databaseBackups),
  ]);

  const productSet = new Set(productKeys.map((p) => p.key).filter((k): k is string => Boolean(k)));
  const expenseSet = new Set(expenseKeys.map((e) => e.key).filter((k): k is string => Boolean(k)));
  const referencedLogos = new Set<string>();

  const collectLogoKey = (url: string | null | undefined) => {
    const k = extractImageStorageKeyFromUrl(url);
    if (k) referencedLogos.add(k);
  };
  for (const sr of shopRows) {
    collectLogoKey(sr.shopLogoUrl);
  }
  for (const inv of invoiceLogoRows) {
    collectLogoKey(inv.shopLogoUrlSnapshot);
  }

  let productImagesCount = 0;
  let productImagesBytes = 0;
  let expenseAttachmentsCount = 0;
  let expenseAttachmentsBytes = 0;
  let logoAssetsCount = 0;
  let logoAssetsBytes = 0;
  let orphanedCount = 0;
  let orphanedBytes = 0;
  let r2AssetsCount = 0;
  const orphanedAssets: Array<{
    storageKey: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    createdAt: Date;
  }> = [];

  for (const asset of allAssets) {
    if (asset.r2Url) r2AssetsCount += 1;

    const isProduct = productSet.has(asset.storageKey);
    const isExpense = expenseSet.has(asset.storageKey);
    const isLogo = referencedLogos.has(asset.storageKey);

    if (isProduct) {
      productImagesCount += 1;
      productImagesBytes += asset.sizeBytes;
    }
    if (isExpense) {
      expenseAttachmentsCount += 1;
      expenseAttachmentsBytes += asset.sizeBytes;
    }
    if (isLogo) {
      logoAssetsCount += 1;
      logoAssetsBytes += asset.sizeBytes;
    }
    if (!isProduct && !isExpense && !isLogo) {
      orphanedCount += 1;
      orphanedBytes += asset.sizeBytes;
      if (orphanedAssets.length < 50) {
        orphanedAssets.push({
          storageKey: asset.storageKey,
          fileName: asset.fileName,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          createdAt: asset.createdAt,
        });
      }
    }
  }

  const activeBackups = backupRows.filter((b) => b.backupStatus === 'completed');
  const backupTotalBytes = activeBackups.reduce((acc, b) => acc + Number(b.fileSizeBytes || 0), 0);

  return {
    r2Status,
    assets: {
      totalAssetsCount: allAssets.length,
      totalAssetsBytes: allAssets.reduce((acc, a) => acc + Number(a.sizeBytes || 0), 0),
      r2AssetsCount,
      productImagesCount,
      productImagesBytes,
      expenseAttachmentsCount,
      expenseAttachmentsBytes,
      logoAssetsCount,
      logoAssetsBytes,
      orphanedCount,
      orphanedBytes,
      orphanedAssets,
    },
    backups: {
      activeBackupsCount: activeBackups.length,
      r2BackupsCount: activeBackups.filter((b) => b.storageLocation === 'r2').length,
      totalBackupBytes: backupTotalBytes,
    },
  };
}

export async function cleanupOrphanedAssets(
  actor: { id: number; role: string },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { uploadedAssets } = getRuntimeTables();

  const statusBefore = await getStorageStatusSummary();
  const candidates = await db
    .select({ storageKey: uploadedAssets.storageKey, sizeBytes: uploadedAssets.sizeBytes })
    .from(uploadedAssets);

  let deletedCount = 0;
  let reclaimedBytes = 0;
  for (const c of candidates) {
    const deleted = await deleteAssetIfUnreferenced(c.storageKey);
    if (deleted) {
      deletedCount += 1;
      reclaimedBytes += Number(c.sizeBytes || 0);
    }
  }

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'STORAGE_ORPHANS_CLEANED',
    entityType: 'storage',
    entityId: 'uploaded_assets',
    newValues: {
      scannedCount: candidates.length,
      orphanedDetected: statusBefore.assets.orphanedCount,
      deletedCount,
      reclaimedBytes,
    },
    ipAddress: ipAddress || null,
  });

  return {
    deletedCount,
    reclaimedBytes,
  };
}
