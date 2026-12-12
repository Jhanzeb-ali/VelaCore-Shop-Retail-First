import type { Request, Response } from 'express';

export const SESSION_COOKIE_NAME = 'velacore_session';

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    const rawVal = part.slice(eqIndex + 1).trim();
    try {
      result[key] = decodeURIComponent(rawVal);
    } catch {
      result[key] = rawVal;
    }
  }
  return result;
}

export function getSessionCookieToken(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const val = cookies[SESSION_COOKIE_NAME];
  return val && val.length > 0 ? val : null;
}

function isLocalPlainHost(host: string): boolean {
  const hostname = host.split(':')[0].toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

function isSecureContext(req: Request): boolean {
  if (req.secure || process.env.NODE_ENV === 'production') {
    return true;
  }

  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (forwardedProto.split(',').some((p) => p.trim() === 'https')) {
    return true;
  }

  if (String(req.headers['x-forwarded-ssl'] || '').toLowerCase() === 'on') {
    return true;
  }

  const origin = String(req.headers.origin || '').toLowerCase();
  if (origin.startsWith('https://')) {
    return true;
  }

  const referer = String(req.headers.referer || '').toLowerCase();
  if (referer.startsWith('https://')) {
    return true;
  }

  const forwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const appUrl = String(process.env.APP_URL || '').toLowerCase();
  if (appUrl.startsWith('https://') && forwardedHost && !isLocalPlainHost(forwardedHost)) {
    return true;
  }

  return false;
}

export function setSessionCookie(
  req: Request,
  res: Response,
  rawToken: string,
  expiresAt: Date
): void {
  const maxAgeSec = Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const secure = isSecureContext(req);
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
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureContext(req);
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
  res.append('Set-Cookie', parts.join('; '));
}

export function verifyCsrfAndOrigin(req: Request): boolean {
  const rawForwardedHost = String(req.headers['x-forwarded-host'] || '')
    .split(',')[0]
    .trim();
  const expectedHost = (rawForwardedHost || String(req.headers.host || '')).toLowerCase();
  const originHeader = req.headers.origin ? String(req.headers.origin) : '';
  const refererHeader = req.headers.referer ? String(req.headers.referer) : '';
  const hasCustomHeader = Boolean(req.headers['x-requested-with']);

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (!expectedHost || originHost !== expectedHost) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  if (refererHeader) {
    try {
      const refererHost = new URL(refererHeader).host.toLowerCase();
      if (!expectedHost || refererHost !== expectedHost) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  // Non-browser API callers using cookies must explicitly send X-Requested-With
  return hasCustomHeader;
}
