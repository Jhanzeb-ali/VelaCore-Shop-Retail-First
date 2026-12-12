// Temporary bearer token held strictly in memory only during Google Sign-In handoff.
// Credential sessions use server-managed HttpOnly cookies (never stored in localStorage/sessionStorage).
let memoryToken: string | null = null;
let tokenRefresher: (() => Promise<string | null>) | null = null;
let unauthorizedHandler: ((message?: string) => void) | null = null;

export function setApiToken(token: string | null) {
  memoryToken = token;
}

export function getApiToken(): string | null {
  return memoryToken;
}

export function setTokenRefresher(fn: (() => Promise<string | null>) | null) {
  tokenRefresher = fn;
}

export function setUnauthorizedHandler(fn: ((message?: string) => void) | null) {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  data?: Record<string, unknown>;
  constructor(message: string, status: number, code?: string, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

function extractErrorInfo(
  errBody: unknown,
  status: number
): { message: string; code?: string; data?: Record<string, unknown> } {
  if (errBody && typeof errBody === 'object') {
    const obj = errBody as Record<string, unknown> & { error?: unknown; message?: unknown };
    if (typeof obj.error === 'string') {
      return { message: obj.error, data: obj };
    }
    if (obj.error && typeof obj.error === 'object') {
      const nested = obj.error as { message?: unknown; code?: unknown };
      return {
        message: typeof nested.message === 'string' ? nested.message : `Request failed (${status})`,
        code: typeof nested.code === 'string' ? nested.code : undefined,
        data: obj,
      };
    }
    if (typeof obj.message === 'string') {
      return { message: obj.message, data: obj };
    }
    return { message: `Request failed (${status})`, data: obj };
  }
  return { message: `Request failed (${status})` };
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'VelaCore');
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }

  let res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (res.status === 401 && memoryToken && tokenRefresher) {
    const freshToken = await tokenRefresher();
    if (freshToken && freshToken !== memoryToken) {
      memoryToken = freshToken;
      headers.set('Authorization', `Bearer ${freshToken}`);
      res = await fetch(path, {
        ...options,
        headers,
        credentials: 'include',
      });
    }
  }

  if (!res.ok) {
    let errBody: unknown = null;
    try {
      errBody = await res.json();
    } catch {
      // ignore parse failure
    }
    const { message, code, data } = extractErrorInfo(errBody, res.status);

    const isAuthEndpoint =
      path.startsWith('/api/auth/login') ||
      path.startsWith('/api/auth/bootstrap-owner') ||
      path.startsWith('/api/auth/me') ||
      path.startsWith('/api/auth/change-password');

    if (res.status === 401 && !isAuthEndpoint && unauthorizedHandler) {
      unauthorizedHandler('Your session expired or was revoked. Please sign in again.');
    }

    throw new ApiError(message, res.status, code, data);
  }

  return (await res.json()) as T;
}

export async function apiDownload(path: string, fallbackFilename: string): Promise<string | null> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'VelaCore');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await fetch(path, { headers, credentials: 'include' });
  if (!res.ok) {
    let errBody: unknown = null;
    try {
      errBody = await res.json();
    } catch {
      // ignore
    }
    const { message, code, data } = extractErrorInfo(errBody, res.status);
    if (res.status === 401 && unauthorizedHandler) {
      unauthorizedHandler('Your session expired or was revoked. Please sign in again.');
    }
    throw new ApiError(message, res.status, code, data);
  }
  const checksum = res.headers.get('X-Backup-SHA256');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return checksum;
}

export async function apiPostDownload(
  path: string,
  body: unknown,
  fallbackFilename: string
): Promise<{ filename: string; rowCount: number; truncated: boolean }> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'VelaCore');
  headers.set('Content-Type', 'application/json');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await fetch(path, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let errBody: unknown = null;
    try {
      errBody = await res.json();
    } catch {
      // ignore
    }
    const { message, code, data } = extractErrorInfo(errBody, res.status);
    if (res.status === 401 && unauthorizedHandler) {
      unauthorizedHandler('Your session expired or was revoked. Please sign in again.');
    }
    throw new ApiError(message, res.status, code, data);
  }
  const disp = res.headers.get('Content-Disposition') || '';
  const match = disp.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackFilename;
  const rowCount = Number(res.headers.get('X-Export-Row-Count') || '0');
  const truncated = res.headers.get('X-Export-Truncated') === 'true';

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { filename, rowCount, truncated };
}
