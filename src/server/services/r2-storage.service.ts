import crypto from 'node:crypto';

export type R2ErrorCode =
  | 'R2_NOT_CONFIGURED'
  | 'INVALID_STORAGE_KEY'
  | 'VALIDATION_ERROR'
  | 'R2_AUTH_ERROR'
  | 'R2_OBJECT_NOT_FOUND'
  | 'R2_UPLOAD_FAILED'
  | 'R2_DOWNLOAD_FAILED'
  | 'R2_DELETE_FAILED'
  | 'R2_VERIFICATION_FAILED'
  | 'R2_TIMEOUT'
  | 'R2_UNAVAILABLE';

export class R2StorageError extends Error {
  readonly code: R2ErrorCode;
  readonly statusCode: number;
  readonly retryable: boolean;

  constructor(
    code: R2ErrorCode,
    message: string,
    options: { statusCode?: number; retryable?: boolean; cause?: unknown } = {}
  ) {
    super(message);
    this.name = 'R2StorageError';
    this.code = code;
    this.statusCode =
      options.statusCode ??
      (code === 'R2_NOT_CONFIGURED'
        ? 503
        : code === 'INVALID_STORAGE_KEY' || code === 'VALIDATION_ERROR'
          ? 400
          : code === 'R2_OBJECT_NOT_FOUND'
            ? 404
            : code === 'R2_TIMEOUT'
              ? 504
              : 502);
    this.retryable = Boolean(options.retryable);
    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  endpointProtocol: 'https:' | 'http:';
  endpointHost: string;
  endpointOrigin: string;
  publicBaseUrl: string | null;
}

export interface R2UploadParams {
  objectKey: string;
  body: Buffer;
  contentType: string;
  maxBytes?: number;
  allowedMimeTypes?: readonly string[];
  expectedSha256?: string;
  verifyChecksum?: boolean;
  verifyAfterUpload?: boolean;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
}

export interface R2UploadResult {
  objectKey: string;
  r2Reference: string;
  sizeBytes: number;
  checksumSha256: string;
  contentType: string;
  etag: string | null;
  verified: boolean;
}

export interface R2HeadResult {
  exists: boolean;
  contentLength: number | null;
  contentType: string | null;
  etag: string | null;
}

export interface R2DownloadResult {
  found: true;
  buffer: Buffer;
  sizeBytes: number;
  checksumSha256: string;
  contentType: string | null;
  etag: string | null;
}

export type R2DownloadResponse = R2DownloadResult | { found: false };

export interface R2HealthCheckResult {
  configured: boolean;
  mode: 'r2' | 'r2_unconfigured';
  healthy: boolean;
  reachable: boolean;
  authVerified: boolean;
  probeVerified: boolean;
  probeCleanupVerified: boolean;
  probeLatencyMs: number | null;
  bucketName: string | null;
  endpointHost: string | null;
  publicUrlConfigured: boolean;
  missingEnvVars: string[];
  detail: string;
}

const FLAT_STORAGE_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{5,140}$/;
const NESTED_STORAGE_KEY_RE =
  /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,60}(?:\/[a-zA-Z0-9][a-zA-Z0-9_.-]{1,120})+$/;

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_MS = 150;

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]';
}

export function getMissingR2EnvVars(): string[] {
  const missing: string[] = [];
  if (!process.env.R2_ACCOUNT_ID?.trim()) missing.push('R2_ACCOUNT_ID');
  if (!process.env.R2_ACCESS_KEY_ID?.trim()) missing.push('R2_ACCESS_KEY_ID');
  if (!process.env.R2_SECRET_ACCESS_KEY?.trim()) missing.push('R2_SECRET_ACCESS_KEY');
  if (!process.env.R2_BUCKET_NAME?.trim()) missing.push('R2_BUCKET_NAME');
  return missing;
}

export function getR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim() || '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() || '';
  const bucketName = process.env.R2_BUCKET_NAME?.trim() || '';

  if (!accountId || !accessKeyId || !secretAccessKey || !bucketName) {
    return null;
  }

  const endpointRaw =
    process.env.R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`;

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpointRaw);
  } catch {
    throw new R2StorageError(
      'R2_NOT_CONFIGURED',
      'Invalid R2_ENDPOINT URL format in server configuration.'
    );
  }

  if (
    parsedEndpoint.protocol !== 'https:' &&
    !(parsedEndpoint.protocol === 'http:' && isLoopbackHost(parsedEndpoint.hostname))
  ) {
    throw new R2StorageError(
      'R2_NOT_CONFIGURED',
      'R2_ENDPOINT must use HTTPS (HTTP is permitted only for local loopback tests).'
    );
  }

  let publicBaseUrl: string | null = null;
  const rawPublic = process.env.R2_PUBLIC_URL?.trim().replace(/\/+$/, '') || '';
  if (rawPublic) {
    try {
      const parsedPublic = new URL(rawPublic);
      if (
        parsedPublic.protocol === 'https:' ||
        (parsedPublic.protocol === 'http:' && isLoopbackHost(parsedPublic.hostname))
      ) {
        publicBaseUrl = parsedPublic.toString().replace(/\/+$/, '');
      }
    } catch {
      publicBaseUrl = null;
    }
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucketName,
    endpointProtocol: parsedEndpoint.protocol as 'https:' | 'http:',
    endpointHost: parsedEndpoint.host,
    endpointOrigin: `${parsedEndpoint.protocol}//${parsedEndpoint.host}`,
    publicBaseUrl,
  };
}

export function requireR2Config(): R2Config {
  const missing = getMissingR2EnvVars();
  if (missing.length > 0) {
    throw new R2StorageError(
      'R2_NOT_CONFIGURED',
      `Cloudflare R2 storage is not configured on the server (missing: ${missing.join(', ')}).`,
      { statusCode: 503, retryable: false }
    );
  }
  const cfg = getR2Config();
  if (!cfg) {
    throw new R2StorageError(
      'R2_NOT_CONFIGURED',
      'Cloudflare R2 storage is not configured on the server.',
      { statusCode: 503, retryable: false }
    );
  }
  return cfg;
}

export function isR2Configured(): boolean {
  try {
    return getR2Config() !== null;
  } catch {
    return false;
  }
}

export function isValidStorageKey(key: string): boolean {
  if (!key || typeof key !== 'string') return false;
  if (key.length > 180) return false;
  if (
    key.includes('..') ||
    key.includes('\\') ||
    key.includes('%') ||
    key.includes('?') ||
    key.includes('#') ||
    key.startsWith('/') ||
    key.endsWith('/') ||
    /[\s\x00-\x1f\x7f]/.test(key)
  ) {
    return false;
  }
  return FLAT_STORAGE_KEY_RE.test(key) || NESTED_STORAGE_KEY_RE.test(key);
}

export function generateSafeStorageKey(params: {
  prefix: 'prod' | 'logo' | 'exp' | 'doc' | 'bkp' | 'probe';
  extension: string;
  tag?: string;
}): string {
  const cleanExt = params.extension.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
  const cleanTag = params.tag
    ? `_${params.tag
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '')
        .slice(0, 40)}`
    : '';
  const rand = crypto.randomBytes(12).toString('hex');
  const key = `vc_${params.prefix}${cleanTag}_${Date.now()}_${rand}.${cleanExt}`;
  if (!isValidStorageKey(key)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Generated object key failed safety validation');
  }
  return key;
}

export function buildR2Reference(objectKey: string, config?: R2Config | null): string {
  if (!isValidStorageKey(objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 object key');
  }
  // Store internal canonical R2 URI unless a verified server-configured HTTPS public URL exists.
  if (config?.publicBaseUrl) {
    return `${config.publicBaseUrl}/${objectKey}`;
  }
  return `r2://${objectKey}`;
}

export interface R2PresignedUrlResult {
  url: string;
  method: 'GET' | 'PUT';
  objectKey: string;
  expiresInSeconds: number;
  expiresAt: string;
  requiredHeaders: Record<string, string>;
  expectedContentLength?: number;
}

export type R2PrefixReadResponse =
  | {
      found: true;
      buffer: Buffer;
      contentType: string | null;
      totalSizeBytes: number | null;
    }
  | { found: false };

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function createPresignedR2Url(params: {
  method: 'GET' | 'PUT';
  objectKey: string;
  expiresInSeconds?: number;
  contentType?: string;
  contentLength?: number;
  responseContentDisposition?: string;
  responseContentType?: string;
}): R2PresignedUrlResult {
  const { method, objectKey } = params;
  if (!isValidStorageKey(objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 object key');
  }

  const config = requireR2Config();
  const defaultTtl = method === 'PUT' ? 180 : 60;
  const expiresInSeconds = Math.max(
    30,
    Math.min(300, Math.floor(params.expiresInSeconds ?? defaultTtl))
  );

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const encodedSegments = objectKey
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
  const canonicalUri = `/${encodeRfc3986(config.bucketName)}/${encodedSegments}`;

  const signedHeadersMap: Record<string, string> = {
    host: config.endpointHost,
  };
  const requiredHeaders: Record<string, string> = {};
  let expectedContentLength: number | undefined;

  if (method === 'PUT') {
    const normalizedMime = params.contentType?.trim().toLowerCase() || '';
    if (!normalizedMime) {
      throw new R2StorageError(
        'VALIDATION_ERROR',
        'Content-Type is required when creating a presigned PUT URL.'
      );
    }
    const len = params.contentLength;
    if (typeof len !== 'number' || !Number.isInteger(len) || len <= 0) {
      throw new R2StorageError(
        'VALIDATION_ERROR',
        'Positive integer contentLength is required when creating a presigned PUT URL.'
      );
    }
    signedHeadersMap['content-length'] = String(len);
    signedHeadersMap['content-type'] = normalizedMime;
    requiredHeaders['Content-Type'] = normalizedMime;
    expectedContentLength = len;
  }

  const sortedHeaderKeys = Object.keys(signedHeadersMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${signedHeadersMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const queryParams: Array<[string, string]> = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${config.accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresInSeconds)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];

  if (method === 'GET') {
    if (params.responseContentDisposition) {
      queryParams.push(['response-content-disposition', params.responseContentDisposition]);
    }
    if (params.responseContentType) {
      queryParams.push(['response-content-type', params.responseContentType]);
    }
  }

  const canonicalQueryString = queryParams
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const url = `${config.endpointOrigin}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
  const expiresAt = new Date(now.getTime() + expiresInSeconds * 1000).toISOString();

  return {
    url,
    method,
    objectKey,
    expiresInSeconds,
    expiresAt,
    requiredHeaders,
    ...(expectedContentLength !== undefined ? { expectedContentLength } : {}),
  };
}

export function signR2Request(params: {
  config: R2Config;
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  objectKey: string;
  body?: Buffer;
  contentType?: string;
  range?: string;
}): { url: string; headers: Record<string, string> } {
  const { config, method, objectKey, body, contentType, range } = params;
  if (!isValidStorageKey(objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 object key');
  }

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';

  const encodedSegments = objectKey
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  const canonicalUri = `/${encodeURIComponent(config.bucketName)}/${encodedSegments}`;
  const payloadHash = sha256Hex(body ?? '');

  const signedHeadersMap: Record<string, string> = {
    host: config.endpointHost,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) {
    signedHeadersMap['content-type'] = contentType;
  }
  if (range) {
    signedHeadersMap['range'] = range;
  }

  const sortedHeaderKeys = Object.keys(signedHeadersMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${signedHeadersMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${config.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `${config.endpointOrigin}${canonicalUri}`,
    headers: {
      ...signedHeadersMap,
      Authorization: authorization,
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeFetchFailure(err: unknown, operation: string, objectKey: string): R2StorageError {
  if (err instanceof R2StorageError) return err;
  const isAbort =
    err instanceof Error &&
    (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'));
  if (isAbort) {
    return new R2StorageError(
      'R2_TIMEOUT',
      `Cloudflare R2 ${operation} timed out for key "${objectKey}".`,
      { statusCode: 504, retryable: true, cause: err }
    );
  }
  const msg = err instanceof Error ? err.message : 'Unknown network failure';
  return new R2StorageError(
    'R2_UNAVAILABLE',
    `Cloudflare R2 ${operation} failed due to a network/storage error: ${msg}`,
    { statusCode: 502, retryable: true, cause: err }
  );
}

async function fetchR2WithRetry(params: {
  config: R2Config;
  method: 'GET' | 'PUT' | 'DELETE' | 'HEAD';
  objectKey: string;
  body?: Buffer;
  contentType?: string;
  range?: string;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
  allow404?: boolean;
}): Promise<Response> {
  const maxAttempts = Math.max(1, params.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const baseDelayMs = Math.max(10, params.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS);
  const timeoutMs = Math.max(500, params.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  let lastError: R2StorageError | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const signed = signR2Request({
      config: params.config,
      method: params.method,
      objectKey: params.objectKey,
      body: params.body,
      contentType: params.contentType,
      range: params.range,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(signed.url, {
        method: params.method,
        headers: signed.headers,
        body: params.body ? new Uint8Array(params.body) : undefined,
        signal: controller.signal,
      });

      if (res.ok || (params.allow404 && res.status === 404)) {
        return res;
      }

      if (res.status === 401 || res.status === 403) {
        throw new R2StorageError(
          'R2_AUTH_ERROR',
          `Cloudflare R2 rejected credentials or permissions (HTTP ${res.status}) during ${params.method}.`,
          { statusCode: 502, retryable: false }
        );
      }

      if (res.status === 400) {
        throw new R2StorageError(
          'VALIDATION_ERROR',
          `Cloudflare R2 rejected request payload (HTTP 400) during ${params.method}.`,
          { statusCode: 400, retryable: false }
        );
      }

      const retryable = TRANSIENT_HTTP_STATUSES.has(res.status);
      const errCode: R2ErrorCode =
        params.method === 'PUT'
          ? 'R2_UPLOAD_FAILED'
          : params.method === 'GET'
            ? 'R2_DOWNLOAD_FAILED'
            : params.method === 'DELETE'
              ? 'R2_DELETE_FAILED'
              : 'R2_UNAVAILABLE';

      lastError = new R2StorageError(
        errCode,
        `Cloudflare R2 ${params.method} returned HTTP ${res.status}.`,
        { statusCode: 502, retryable }
      );

      if (!retryable || attempt >= maxAttempts) {
        throw lastError;
      }
    } catch (err) {
      const normalized = normalizeFetchFailure(err, params.method, params.objectKey);
      lastError = normalized;
      if (!normalized.retryable || attempt >= maxAttempts) {
        throw normalized;
      }
    } finally {
      clearTimeout(timer);
    }

    const jitter = Math.floor(Math.random() * 40);
    const delayMs = baseDelayMs * 2 ** (attempt - 1) + jitter;
    console.warn(
      `[R2Storage] Transient failure on ${params.method} ${params.objectKey} (attempt ${attempt}/${maxAttempts}), retrying in ${delayMs}ms`
    );
    await sleep(delayMs);
  }

  throw (
    lastError ||
    new R2StorageError('R2_UNAVAILABLE', `Cloudflare R2 ${params.method} failed after retries.`)
  );
}

export async function headR2Object(
  objectKey: string,
  options?: { timeoutMs?: number; maxAttempts?: number; retryBaseDelayMs?: number }
): Promise<R2HeadResult> {
  if (!isValidStorageKey(objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 storage key');
  }
  const config = requireR2Config();
  const res = await fetchR2WithRetry({
    config,
    method: 'HEAD',
    objectKey,
    allow404: true,
    timeoutMs: options?.timeoutMs,
    maxAttempts: options?.maxAttempts,
    retryBaseDelayMs: options?.retryBaseDelayMs,
  });

  if (res.status === 404) {
    return { exists: false, contentLength: null, contentType: null, etag: null };
  }

  const lenRaw = res.headers.get('content-length');
  const parsedLen = lenRaw !== null ? Number(lenRaw) : NaN;
  return {
    exists: true,
    contentLength: Number.isFinite(parsedLen) ? parsedLen : null,
    contentType: res.headers.get('content-type'),
    etag: res.headers.get('etag')?.replace(/"/g, '') || null,
  };
}

export async function readR2ObjectPrefixBytes(params: {
  objectKey: string;
  maxBytes?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
}): Promise<R2PrefixReadResponse> {
  if (!isValidStorageKey(params.objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 storage key');
  }
  const limit = Math.max(16, Math.min(512, Math.floor(params.maxBytes ?? 64)));
  const config = requireR2Config();
  const res = await fetchR2WithRetry({
    config,
    method: 'GET',
    objectKey: params.objectKey,
    range: `bytes=0-${limit - 1}`,
    allow404: true,
    timeoutMs: params.timeoutMs,
    maxAttempts: params.maxAttempts,
    retryBaseDelayMs: params.retryBaseDelayMs,
  });

  if (res.status === 404) {
    return { found: false };
  }

  const rawBuf = Buffer.from(await res.arrayBuffer());
  const buffer = rawBuf.length > limit ? rawBuf.subarray(0, limit) : rawBuf;

  let totalSizeBytes: number | null = null;
  const contentRange = res.headers.get('content-range');
  if (contentRange) {
    const m = contentRange.match(/\/(\d+)$/);
    if (m?.[1]) {
      const parsed = Number(m[1]);
      if (Number.isFinite(parsed)) totalSizeBytes = parsed;
    }
  }
  if (totalSizeBytes === null && res.status === 200) {
    const lenRaw = res.headers.get('content-length');
    const parsedLen = lenRaw !== null ? Number(lenRaw) : NaN;
    if (Number.isFinite(parsedLen)) {
      totalSizeBytes = parsedLen;
    } else {
      totalSizeBytes = rawBuf.length;
    }
  }

  return {
    found: true,
    buffer,
    contentType: res.headers.get('content-type'),
    totalSizeBytes,
  };
}

export async function downloadR2Object(params: {
  objectKey: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
  timeoutMs?: number;
  maxAttempts?: number;
  retryBaseDelayMs?: number;
}): Promise<R2DownloadResponse> {
  if (!isValidStorageKey(params.objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 storage key');
  }
  const config = requireR2Config();
  const res = await fetchR2WithRetry({
    config,
    method: 'GET',
    objectKey: params.objectKey,
    allow404: true,
    timeoutMs: params.timeoutMs,
    maxAttempts: params.maxAttempts,
    retryBaseDelayMs: params.retryBaseDelayMs,
  });

  if (res.status === 404) {
    return { found: false };
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  const actualSha = sha256Hex(buffer);

  if (
    params.expectedSizeBytes !== undefined &&
    params.expectedSizeBytes > 0 &&
    buffer.length !== params.expectedSizeBytes
  ) {
    throw new R2StorageError(
      'R2_VERIFICATION_FAILED',
      `Downloaded R2 object size (${buffer.length} bytes) does not match expected size (${params.expectedSizeBytes} bytes).`,
      { statusCode: 502, retryable: false }
    );
  }

  if (params.expectedSha256 && actualSha !== params.expectedSha256) {
    throw new R2StorageError(
      'R2_VERIFICATION_FAILED',
      'Downloaded R2 object SHA-256 checksum does not match expected digest.',
      { statusCode: 502, retryable: false }
    );
  }

  return {
    found: true,
    buffer,
    sizeBytes: buffer.length,
    checksumSha256: actualSha,
    contentType: res.headers.get('content-type'),
    etag: res.headers.get('etag')?.replace(/"/g, '') || null,
  };
}

export async function deleteR2ObjectStrict(
  objectKey: string,
  options?: { timeoutMs?: number; maxAttempts?: number; retryBaseDelayMs?: number }
): Promise<boolean> {
  if (!isValidStorageKey(objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Invalid R2 storage key');
  }
  const config = requireR2Config();
  const res = await fetchR2WithRetry({
    config,
    method: 'DELETE',
    objectKey,
    allow404: true,
    timeoutMs: options?.timeoutMs,
    maxAttempts: options?.maxAttempts,
    retryBaseDelayMs: options?.retryBaseDelayMs,
  });
  return res.ok || res.status === 404;
}

export async function uploadR2Object(params: R2UploadParams): Promise<R2UploadResult> {
  if (!isValidStorageKey(params.objectKey)) {
    throw new R2StorageError('INVALID_STORAGE_KEY', 'Unsafe or invalid R2 object key');
  }

  if (!Buffer.isBuffer(params.body) || params.body.length === 0) {
    throw new R2StorageError('VALIDATION_ERROR', 'Upload payload must not be empty');
  }

  if (params.maxBytes !== undefined && params.body.length > params.maxBytes) {
    throw new R2StorageError(
      'VALIDATION_ERROR',
      `File size (${params.body.length} bytes) exceeds maximum limit (${params.maxBytes} bytes).`
    );
  }

  const normalizedMime = params.contentType.trim().toLowerCase();
  if (!normalizedMime) {
    throw new R2StorageError('VALIDATION_ERROR', 'Content-Type is required for R2 uploads.');
  }

  if (params.allowedMimeTypes && !params.allowedMimeTypes.includes(normalizedMime)) {
    throw new R2StorageError(
      'VALIDATION_ERROR',
      `Unsupported content type "${normalizedMime}" for this upload.`
    );
  }

  const checksumSha256 = sha256Hex(params.body);
  if (params.expectedSha256 && checksumSha256 !== params.expectedSha256) {
    throw new R2StorageError(
      'VALIDATION_ERROR',
      'Upload content SHA-256 does not match expected checksum.'
    );
  }

  const config = requireR2Config();

  const putRes = await fetchR2WithRetry({
    config,
    method: 'PUT',
    objectKey: params.objectKey,
    body: params.body,
    contentType: normalizedMime,
    timeoutMs: params.timeoutMs,
    maxAttempts: params.maxAttempts,
    retryBaseDelayMs: params.retryBaseDelayMs,
  });

  const putEtag = putRes.headers.get('etag')?.replace(/"/g, '') || null;
  let verified = false;

  if (params.verifyChecksum) {
    const dl = await downloadR2Object({
      objectKey: params.objectKey,
      expectedSha256: checksumSha256,
      expectedSizeBytes: params.body.length,
      timeoutMs: params.timeoutMs,
      maxAttempts: params.maxAttempts,
      retryBaseDelayMs: params.retryBaseDelayMs,
    });
    if (!dl.found) {
      throw new R2StorageError(
        'R2_VERIFICATION_FAILED',
        'Uploaded R2 object was not found during post-upload checksum verification.'
      );
    }
    verified = true;
  } else if (params.verifyAfterUpload !== false) {
    const head = await headR2Object(params.objectKey, {
      timeoutMs: params.timeoutMs,
      maxAttempts: params.maxAttempts,
      retryBaseDelayMs: params.retryBaseDelayMs,
    });
    if (!head.exists) {
      throw new R2StorageError(
        'R2_VERIFICATION_FAILED',
        'Uploaded R2 object could not be verified via HEAD check.'
      );
    }
    if (head.contentLength !== null && head.contentLength !== params.body.length) {
      await deleteR2ObjectStrict(params.objectKey).catch(() => {});
      throw new R2StorageError(
        'R2_VERIFICATION_FAILED',
        `R2 stored object length (${head.contentLength}) did not match uploaded size (${params.body.length}).`
      );
    }
    verified = true;
  }

  return {
    objectKey: params.objectKey,
    r2Reference: buildR2Reference(params.objectKey, config),
    sizeBytes: params.body.length,
    checksumSha256,
    contentType: normalizedMime,
    etag: putEtag,
    verified,
  };
}

export async function runR2StorageHealthCheck(options?: {
  timeoutMs?: number;
}): Promise<R2HealthCheckResult> {
  const missingEnvVars = getMissingR2EnvVars();
  let config: R2Config | null = null;
  try {
    config = getR2Config();
  } catch (err) {
    return {
      configured: false,
      mode: 'r2_unconfigured',
      healthy: false,
      reachable: false,
      authVerified: false,
      probeVerified: false,
      probeCleanupVerified: false,
      probeLatencyMs: null,
      bucketName: null,
      endpointHost: null,
      publicUrlConfigured: false,
      missingEnvVars,
      detail: err instanceof Error ? err.message : 'Invalid Cloudflare R2 configuration.',
    };
  }

  if (!config) {
    return {
      configured: false,
      mode: 'r2_unconfigured',
      healthy: false,
      reachable: false,
      authVerified: false,
      probeVerified: false,
      probeCleanupVerified: false,
      probeLatencyMs: null,
      bucketName: null,
      endpointHost: null,
      publicUrlConfigured: false,
      missingEnvVars,
      detail: `Cloudflare R2 is required for new uploads & backups (missing: ${missingEnvVars.join(', ')}).`,
    };
  }

  const startedAt = Date.now();
  const probeKey = generateSafeStorageKey({ prefix: 'probe', extension: 'txt' });
  const probeContent = Buffer.from(
    `velacore-r2-health-probe:${new Date().toISOString()}:${crypto.randomBytes(8).toString('hex')}`,
    'utf8'
  );
  const expectedSha = sha256Hex(probeContent);

  try {
    await uploadR2Object({
      objectKey: probeKey,
      body: probeContent,
      contentType: 'text/plain',
      expectedSha256: expectedSha,
      verifyChecksum: true,
      timeoutMs: options?.timeoutMs ?? 8_000,
      maxAttempts: 2,
      retryBaseDelayMs: 100,
    });

    const deleted = await deleteR2ObjectStrict(probeKey, {
      timeoutMs: options?.timeoutMs ?? 8_000,
      maxAttempts: 2,
      retryBaseDelayMs: 100,
    });

    const headAfterDelete = await headR2Object(probeKey, {
      timeoutMs: options?.timeoutMs ?? 8_000,
      maxAttempts: 1,
    });
    const probeCleanupVerified = deleted && !headAfterDelete.exists;
    const probeLatencyMs = Math.max(1, Date.now() - startedAt);

    return {
      configured: true,
      mode: 'r2',
      healthy: probeCleanupVerified,
      reachable: true,
      authVerified: true,
      probeVerified: true,
      probeCleanupVerified,
      probeLatencyMs,
      bucketName: config.bucketName,
      endpointHost: config.endpointHost,
      publicUrlConfigured: Boolean(config.publicBaseUrl),
      missingEnvVars: [],
      detail: probeCleanupVerified
        ? `Cloudflare R2 bucket "${config.bucketName}" passed PUT/GET/SHA-256/DELETE round-trip probe (${probeLatencyMs} ms).`
        : `Cloudflare R2 probe uploaded and verified, but probe object cleanup did not complete cleanly.`,
    };
  } catch (err) {
    // Best-effort cleanup if probe leaked on partial failure
    await deleteR2ObjectStrict(probeKey, { timeoutMs: 3_000, maxAttempts: 1 }).catch(() => {});
    const probeLatencyMs = Math.max(1, Date.now() - startedAt);

    return {
      configured: true,
      mode: 'r2',
      healthy: false,
      reachable: false,
      authVerified: false,
      probeVerified: false,
      probeCleanupVerified: false,
      probeLatencyMs,
      bucketName: config.bucketName,
      endpointHost: config.endpointHost,
      publicUrlConfigured: Boolean(config.publicBaseUrl),
      missingEnvVars: [],
      detail:
        err instanceof Error
          ? err.message
          : 'Cloudflare R2 storage round-trip probe failed.',
    };
  }
}
