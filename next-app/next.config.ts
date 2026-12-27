import path from 'node:path';
import dotenv from 'dotenv';
import type { NextConfig } from 'next';

const workspaceRoot = path.resolve(import.meta.dirname, '..');
dotenv.config({ path: path.join(workspaceRoot, '.env'), quiet: true });

function parseR2PublicRemotePattern():
  | { protocol: 'https'; hostname: string; port?: string }
  | null {
  const raw = process.env.R2_PUBLIC_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    return {
      protocol: 'https',
      hostname: parsed.hostname,
      ...(parsed.port ? { port: parsed.port } : {}),
    };
  } catch {
    return null;
  }
}

function getR2ConnectOrigins(): string[] {
  const origins = new Set<string>(['https://*.r2.cloudflarestorage.com']);
  for (const raw of [process.env.R2_ENDPOINT, process.env.R2_PUBLIC_URL]) {
    if (!raw?.trim()) continue;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'https:') {
        origins.add(parsed.origin);
      }
    } catch {
      // ignore invalid URL
    }
  }
  return Array.from(origins);
}

const r2PublicRemotePattern = parseR2PublicRemotePattern();
const isProduction = process.env.NODE_ENV === 'production';
const r2ConnectOrigins = getR2ConnectOrigins().join(' ');

const cspDirectives = [
  "default-src 'self'",
  isProduction
    ? "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com"
    : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://apis.google.com https://www.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  `connect-src 'self' ${r2ConnectOrigins} https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss:`,
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const nextConfig: NextConfig = {
  poweredByHeader: false,
  allowedDevOrigins: ['localhost', '127.0.0.1', '*.run.app'],
  outputFileTracingRoot: workspaceRoot,
  experimental: {
    externalDir: true,
  },
  turbopack: {
    root: workspaceRoot,
  },
  serverExternalPackages: [
    '@libsql/client',
    '@node-rs/argon2',
    'firebase-admin',
    'exceljs',
    'pdf-lib',
  ],
  images: {
    localPatterns: [
      { pathname: '/api/images/**' },
      { pathname: '/**' },
    ],
    remotePatterns: [
      ...(r2PublicRemotePattern ? [r2PublicRemotePattern] : []),
      { protocol: 'https', hostname: '**.r2.dev' },
      { protocol: 'https', hostname: '**.r2.cloudflarestorage.com' },
    ],
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
          { key: 'Content-Security-Policy', value: cspDirectives },
        ],
      },
      {
        source: '/api/:path*',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-store, no-cache, must-revalidate, private',
          },
          { key: 'Pragma', value: 'no-cache' },
        ],
      },
    ];
  },
};

export default nextConfig;
