import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';

export interface StoredMockObject {
  key: string;
  body: Buffer;
  contentType: string;
  etag: string;
}

export interface MockR2ServerController {
  endpoint: string;
  bucket: string;
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  objects: Map<string, StoredMockObject>;
  stats: {
    puts: number;
    gets: number;
    heads: number;
    deletes: number;
  };
  injectTransientFailures: (count: number, method?: string, statusCode?: number) => void;
  injectPermanentFailure: (method: string | null, statusCode?: number) => void;
  corruptNextGetBody: () => void;
  applyEnv: (overrides?: Partial<Record<'R2_ACCESS_KEY_ID' | 'R2_SECRET_ACCESS_KEY' | 'R2_BUCKET_NAME', string>>) => () => void;
  close: () => Promise<void>;
}

/**
 * Builds a valid minimal 2x2 RGBA PNG binary using zlib + CRC32 so pdf-lib's
 * strict PNG parser embeds it as a real PDF image XObject.
 */
export function createValidTestPngBuffer(): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }

  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function pngChunk(type: string, data: Buffer): Buffer {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, crcInput, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0); // width = 2
  ihdr.writeUInt32BE(2, 4); // height = 2
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  // 2 rows, each starting with filter byte 0 followed by 2 RGBA pixels (8 bytes)
  const rawScanlines = Buffer.from([
    0, 30, 64, 175, 255, 30, 64, 175, 255,
    0, 200, 120, 40, 255, 200, 120, 40, 255,
  ]);
  const idat = zlib.deflateSync(rawScanlines);

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function createValidTestPdfBuffer(): Buffer {
  return Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
}

export async function startMockR2Server(options?: {
  bucket?: string;
  accountId?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}): Promise<MockR2ServerController> {
  const bucket = options?.bucket ?? 'velacore-test-bucket';
  const accountId = options?.accountId ?? 'test-account-id';
  const accessKeyId = options?.accessKeyId ?? 'test-r2-access-key';
  const secretAccessKey = options?.secretAccessKey ?? 'test-r2-secret-key';

  const objects = new Map<string, StoredMockObject>();
  const stats = { puts: 0, gets: 0, heads: 0, deletes: 0 };

  let transientFailuresRemaining = 0;
  let transientFailureMethod: string | null = null;
  let transientStatus = 503;
  let permanentFailureMethod: string | null = null;
  let permanentStatus = 500;
  let corruptNextGet = false;

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const authHeader = String(req.headers.authorization || '');
      const queryAlgo = url.searchParams.get('X-Amz-Algorithm') || '';
      const queryCred = url.searchParams.get('X-Amz-Credential') || '';
      const querySig = url.searchParams.get('X-Amz-Signature') || '';

      // Check SigV4 credential format (either header-signed or presigned query string)
      const headerCredMatch = authHeader.match(/Credential=([^/]+)\//);
      const validHeaderAuth =
        authHeader.startsWith('AWS4-HMAC-SHA256 ') &&
        Boolean(headerCredMatch) &&
        headerCredMatch![1] === accessKeyId;
      const validQueryAuth =
        queryAlgo === 'AWS4-HMAC-SHA256' &&
        queryCred.startsWith(`${accessKeyId}/`) &&
        /^[a-f0-9]{64}$/i.test(querySig);

      if (!validHeaderAuth && !validQueryAuth) {
        res.statusCode = 403;
        res.end('AccessDenied');
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      if (permanentFailureMethod === method || permanentFailureMethod === '*') {
        res.statusCode = permanentStatus;
        res.end('Injected permanent R2 failure');
        return;
      }

      if (
        transientFailuresRemaining > 0 &&
        (!transientFailureMethod || transientFailureMethod === method)
      ) {
        transientFailuresRemaining -= 1;
        res.statusCode = transientStatus;
        res.end('Transient R2 error');
        return;
      }

      const parts = url.pathname.replace(/^\/+/, '').split('/');
      const reqBucket = parts[0];
      const objectKey = decodeURIComponent(parts.slice(1).join('/'));

      if (reqBucket !== bucket) {
        res.statusCode = 404;
        res.end('NoSuchBucket');
        return;
      }

      if (method === 'PUT') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        const body = Buffer.concat(chunks);
        const contentType = String(req.headers['content-type'] || 'application/octet-stream');
        const etag = crypto.createHash('md5').update(body).digest('hex');
        objects.set(objectKey, { key: objectKey, body, contentType, etag });
        stats.puts += 1;
        res.statusCode = 200;
        res.setHeader('ETag', `"${etag}"`);
        res.end();
        return;
      }

      if (method === 'HEAD') {
        stats.heads += 1;
        const found = objects.get(objectKey);
        if (!found) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Length', String(found.body.length));
        res.setHeader('Content-Type', found.contentType);
        res.setHeader('ETag', `"${found.etag}"`);
        res.end();
        return;
      }

      if (method === 'GET') {
        stats.gets += 1;
        const found = objects.get(objectKey);
        if (!found) {
          res.statusCode = 404;
          res.end('NoSuchKey');
          return;
        }
        let payload = Buffer.from(found.body);
        if (corruptNextGet && payload.length > 0) {
          corruptNextGet = false;
          payload[0] = payload[0] ^ 0xff;
        }
        const rangeHeader = String(req.headers.range || '');
        const rangeMatch = rangeHeader.match(/^bytes=(\d+)-(\d*)$/i);
        const respType = url.searchParams.get('response-content-type') || found.contentType;
        const respDisp = url.searchParams.get('response-content-disposition');
        if (rangeMatch && payload.length > 0) {
          const start = Math.min(Number(rangeMatch[1]), payload.length - 1);
          const endRaw = rangeMatch[2] ? Number(rangeMatch[2]) : payload.length - 1;
          const end = Math.min(Math.max(start, endRaw), payload.length - 1);
          const slice = payload.subarray(start, end + 1);
          res.statusCode = 206;
          res.setHeader('Content-Range', `bytes ${start}-${end}/${payload.length}`);
          res.setHeader('Content-Length', String(slice.length));
          res.setHeader('Content-Type', respType);
          if (respDisp) res.setHeader('Content-Disposition', respDisp);
          res.setHeader('ETag', `"${found.etag}"`);
          res.end(slice);
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Length', String(payload.length));
        res.setHeader('Content-Type', respType);
        if (respDisp) res.setHeader('Content-Disposition', respDisp);
        res.setHeader('ETag', `"${found.etag}"`);
        res.end(payload);
        return;
      }

      if (method === 'DELETE') {
        stats.deletes += 1;
        objects.delete(objectKey);
        res.statusCode = 204;
        res.end();
        return;
      }

      res.statusCode = 405;
      res.end('MethodNotAllowed');
    } catch (err) {
      res.statusCode = 500;
      res.end(err instanceof Error ? err.message : 'Mock server error');
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const endpoint = `http://127.0.0.1:${port}`;

  return {
    endpoint,
    bucket,
    accountId,
    accessKeyId,
    secretAccessKey,
    objects,
    stats,
    injectTransientFailures(count: number, method?: string, statusCode = 503) {
      transientFailuresRemaining = count;
      transientFailureMethod = method ? method.toUpperCase() : null;
      transientStatus = statusCode;
    },
    injectPermanentFailure(method: string | null, statusCode = 500) {
      permanentFailureMethod = method ? method.toUpperCase() : null;
      permanentStatus = statusCode;
    },
    corruptNextGetBody() {
      corruptNextGet = true;
    },
    applyEnv(overrides) {
      const keys = [
        'R2_ACCOUNT_ID',
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'R2_BUCKET_NAME',
        'R2_ENDPOINT',
        'R2_PUBLIC_URL',
      ] as const;
      const prev: Record<string, string | undefined> = {};
      for (const k of keys) prev[k] = process.env[k];

      process.env.R2_ACCOUNT_ID = accountId;
      process.env.R2_ACCESS_KEY_ID = overrides?.R2_ACCESS_KEY_ID ?? accessKeyId;
      process.env.R2_SECRET_ACCESS_KEY = overrides?.R2_SECRET_ACCESS_KEY ?? secretAccessKey;
      process.env.R2_BUCKET_NAME = overrides?.R2_BUCKET_NAME ?? bucket;
      process.env.R2_ENDPOINT = endpoint;
      delete process.env.R2_PUBLIC_URL;

      return () => {
        for (const k of keys) {
          if (prev[k] === undefined) delete process.env[k];
          else process.env[k] = prev[k];
        }
      };
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

export function clearR2Env(): () => void {
  const keys = [
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET_NAME',
    'R2_ENDPOINT',
    'R2_PUBLIC_URL',
  ] as const;
  const prev: Record<string, string | undefined> = {};
  for (const k of keys) {
    prev[k] = process.env[k];
    delete process.env[k];
  }
  return () => {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  };
}
