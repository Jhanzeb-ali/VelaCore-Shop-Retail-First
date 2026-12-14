import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Client } from '@libsql/client';
import { NextRequest } from 'next/server';
import { runWithTursoExecution } from '../../src/db/runtime.ts';
import type { TursoCompleteDatabase } from '../../src/db/turso.ts';

export interface TursoExecutionTarget {
  client: Client;
  db: TursoCompleteDatabase;
}

type RouteModule = Record<string, unknown>;

interface CompiledRoute {
  segments: string[];
  specificity: number;
  module: RouteModule;
}

function walkRouteFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRouteFiles(full, out);
    } else if (entry.name === 'route.ts') {
      out.push(full);
    }
  }
  return out;
}

function computeSpecificity(segments: string[]): number {
  return segments.reduce((acc, seg, idx) => {
    const weight = Math.pow(10, Math.max(0, 10 - idx));
    if (seg.startsWith('[...') && seg.endsWith(']')) return acc + weight;
    if (seg.startsWith('[') && seg.endsWith(']')) return acc + weight * 2;
    return acc + weight * 5;
  }, 0);
}

function matchSegments(
  pattern: string[],
  actual: string[]
): Record<string, string | string[]> | null {
  const params: Record<string, string | string[]> = {};
  for (let i = 0; i < pattern.length; i++) {
    const pat = pattern[i];
    if (pat.startsWith('[...') && pat.endsWith(']')) {
      const key = pat.slice(4, -1);
      if (actual.length < i + 1) return null;
      params[key] = actual.slice(i).map((s) => decodeURIComponent(s));
      return params;
    }
    if (i >= actual.length) return null;
    if (pat.startsWith('[') && pat.endsWith(']')) {
      const key = pat.slice(1, -1);
      params[key] = decodeURIComponent(actual[i]);
    } else if (pat !== actual[i]) {
      return null;
    }
  }
  if (actual.length !== pattern.length) return null;
  return params;
}

const DEFAULT_SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'x-dns-prefetch-control': 'off',
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' https://*.r2.cloudflarestorage.com https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss:; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com; object-src 'none'; base-uri 'self'",
};

async function readIncomingBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function createNextApiHttpServer(options: {
  resolveTarget: (req: http.IncomingMessage) => TursoExecutionTarget | null;
  apiRootDir?: string;
}): Promise<{
  server: http.Server;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const apiDir =
    options.apiRootDir || path.resolve(process.cwd(), 'next-app', 'src', 'app', 'api');
  const routeFiles = walkRouteFiles(apiDir);
  const compiledRoutes: CompiledRoute[] = [];

  for (const filePath of routeFiles) {
    const relDir = path.relative(apiDir, path.dirname(filePath));
    const segments = relDir ? relDir.split(path.sep).filter(Boolean) : [];
    const mod = (await import(pathToFileURL(filePath).href)) as RouteModule;
    compiledRoutes.push({
      segments,
      specificity: computeSpecificity(segments),
      module: mod,
    });
  }

  compiledRoutes.sort((a, b) => b.specificity - a.specificity);

  const server = http.createServer(async (req, res) => {
    const applyDefaultHeaders = () => {
      for (const [k, v] of Object.entries(DEFAULT_SECURITY_HEADERS)) {
        if (!res.hasHeader(k)) {
          res.setHeader(k, v);
        }
      }
    };

    try {
      const host = req.headers.host || '127.0.0.1';
      const url = new URL(req.url || '/', `http://${host}`);

      if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') {
        applyDefaultHeaders();
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            error: { code: 'NOT_FOUND', message: 'Route not found' },
          })
        );
        return;
      }

      const relPath = url.pathname.slice('/api'.length).replace(/^\/+/, '');
      const actualSegments = relPath ? relPath.split('/').filter(Boolean) : [];

      let matchedRoute: CompiledRoute | null = null;
      let matchedParams: Record<string, string | string[]> = {};
      for (const route of compiledRoutes) {
        const params = matchSegments(route.segments, actualSegments);
        if (params !== null) {
          matchedRoute = route;
          matchedParams = params;
          break;
        }
      }

      if (!matchedRoute) {
        applyDefaultHeaders();
        res.statusCode = 404;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            error: { code: 'NOT_FOUND', message: 'API route not found' },
          })
        );
        return;
      }

      const method = (req.method || 'GET').toUpperCase();
      const handler = matchedRoute.module[method];
      if (typeof handler !== 'function') {
        applyDefaultHeaders();
        res.statusCode = 405;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            success: false,
            error: { code: 'METHOD_NOT_ALLOWED', message: `Method ${method} not allowed` },
          })
        );
        return;
      }

      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) {
          for (const item of v) headers.append(k, item);
        } else if (v !== undefined) {
          headers.set(k, v);
        }
      }

      const bodyBuf =
        method === 'GET' || method === 'HEAD' ? undefined : await readIncomingBody(req);
      const nextReq = new NextRequest(url.toString(), {
        method,
        headers,
        ...(bodyBuf !== undefined ? { body: new Uint8Array(bodyBuf) } : {}),
      });

      const target = options.resolveTarget(req);
      const invoke = () =>
        (handler as (r: NextRequest, ctx: { params: Promise<Record<string, string | string[]>> }) => Promise<Response>)(
          nextReq,
          { params: Promise.resolve(matchedParams) }
        );

      const response = target
        ? await runWithTursoExecution(target, invoke)
        : await invoke();

      const anyHeaders = response.headers as unknown as { getSetCookie?: () => string[] };
      const setCookies =
        typeof anyHeaders.getSetCookie === 'function' ? anyHeaders.getSetCookie() : [];

      response.headers.forEach((value, key) => {
        if (key.toLowerCase() === 'set-cookie') return;
        res.setHeader(key, value);
      });
      if (setCookies.length > 0) {
        res.setHeader('set-cookie', setCookies);
      } else {
        const singleCookie = response.headers.get('set-cookie');
        if (singleCookie) res.setHeader('set-cookie', singleCookie);
      }
      applyDefaultHeaders();

      res.statusCode = response.status;
      const outBuf = Buffer.from(await response.arrayBuffer());
      res.end(outBuf);
    } catch (error) {
      applyDefaultHeaders();
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          error: {
            code: 'INTERNAL_ERROR',
            message: error instanceof Error ? error.message : 'Internal server error',
          },
        })
      );
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr !== 'object') {
    throw new Error('Failed to bind Next.js test API HTTP server');
  }

  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
