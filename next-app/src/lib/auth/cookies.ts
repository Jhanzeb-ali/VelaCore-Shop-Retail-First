import type { NextRequest, NextResponse } from 'next/server';

export const SESSION_COOKIE_NAME = 'velacore_session';

function isLocalPlainHost(host: string): boolean {
  const hostname = host.split(':')[0]?.toLowerCase() ?? '';
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

export function getSessionCookieToken(req: NextRequest): string | null {
  const val = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  return val && val.length > 0 ? val : null;
}

export function getBearerToken(req: NextRequest): string | null {
  const authHeader = req.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function isSecureRequestContext(req: NextRequest): boolean {
  if (req.nextUrl.protocol === 'https:' || process.env.NODE_ENV === 'production') {
    return true;
  }

  const forwardedProto = (req.headers.get('x-forwarded-proto') || '').toLowerCase();
  if (forwardedProto.split(',').some((p) => p.trim() === 'https')) {
    return true;
  }

  if ((req.headers.get('x-forwarded-ssl') || '').toLowerCase() === 'on') {
    return true;
  }

  const origin = (req.headers.get('origin') || '').toLowerCase();
  if (origin.startsWith('https://')) {
    return true;
  }

  const referer = (req.headers.get('referer') || '').toLowerCase();
  if (referer.startsWith('https://')) {
    return true;
  }

  const forwardedHost = (req.headers.get('x-forwarded-host') || '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  const appUrl = (process.env.APP_URL || '').toLowerCase();
  if (appUrl.startsWith('https://') && forwardedHost && !isLocalPlainHost(forwardedHost)) {
    return true;
  }

  return false;
}

export function setSessionCookie(
  req: NextRequest,
  res: NextResponse,
  rawToken: string,
  expiresAt: Date
): void {
  const maxAgeSec = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const secure = isSecureRequestContext(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'Path=/',
    `Max-Age=${maxAgeSec}`,
    `Expires=${expiresAt.toUTCString()}`,
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.headers.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: NextRequest, res: NextResponse): void {
  const secure = isSecureRequestContext(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'HttpOnly',
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.headers.append('Set-Cookie', parts.join('; '));
}

export function verifyCsrfAndOrigin(req: NextRequest): boolean {
  const rawForwardedHost = (req.headers.get('x-forwarded-host') || '')
    .split(',')[0]
    ?.trim();
  const expectedHost = (
    rawForwardedHost ||
    req.headers.get('host') ||
    req.nextUrl.host ||
    ''
  ).toLowerCase();
  const originHeader = req.headers.get('origin') || '';
  const refererHeader = req.headers.get('referer') || '';
  const hasCustomHeader = Boolean(req.headers.get('x-requested-with'));

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      return Boolean(expectedHost && originHost === expectedHost);
    } catch {
      return false;
    }
  }

  if (refererHeader) {
    try {
      const refererHost = new URL(refererHeader).host.toLowerCase();
      return Boolean(expectedHost && refererHost === expectedHost);
    } catch {
      return false;
    }
  }

  // Non-browser API callers using cookies must explicitly send X-Requested-With
  return hasCustomHeader;
}
