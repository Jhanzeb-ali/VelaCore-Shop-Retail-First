import { NextResponse, type NextRequest } from 'next/server';
import { TursoConfigError, TursoSchemaNotReadyError } from '@velacore/db/turso.ts';

const DEFAULT_MAX_JSON_BYTES = 1024 * 1024; // 1 MB for auth JSON payloads

export function getClientIp(req: NextRequest): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return null;
}

export function getUserAgent(req: NextRequest): string | null {
  const ua = req.headers.get('user-agent')?.trim();
  return ua && ua.length > 0 ? ua : null;
}

export function safeJsonError(
  status: number,
  code: string,
  message: string,
  extraHeaders?: Record<string, string>
): NextResponse {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    ...(extraHeaders || {}),
  };
  return NextResponse.json(
    {
      success: false,
      error: { code, message },
    },
    { status, headers }
  );
}

export function safeJsonOk(
  body: Record<string, unknown>,
  status = 200,
  extraHeaders?: Record<string, string>
): NextResponse {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    ...(extraHeaders || {}),
  };
  return NextResponse.json(body, { status, headers });
}

export async function parseJsonBody(
  req: NextRequest,
  options: { allowEmpty?: boolean; maxBytes?: number } = {}
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_JSON_BYTES;
  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return {
        ok: false,
        response: safeJsonError(413, 'PAYLOAD_TOO_LARGE', 'Request payload too large'),
      };
    }
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return {
      ok: false,
      response: safeJsonError(400, 'INVALID_JSON', 'Unable to read request body'),
    };
  }

  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    return {
      ok: false,
      response: safeJsonError(413, 'PAYLOAD_TOO_LARGE', 'Request payload too large'),
    };
  }

  if (!rawText.trim()) {
    if (options.allowEmpty) {
      return { ok: true, data: {} };
    }
    return {
      ok: false,
      response: safeJsonError(400, 'VALIDATION_ERROR', 'Request body is required'),
    };
  }

  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return {
      ok: false,
      response: safeJsonError(400, 'INVALID_JSON', 'Malformed JSON request body'),
    };
  }
}

export function handleNextAuthRouteError(
  logLabel: string,
  error: unknown,
  code = 'INTERNAL_ERROR',
  fallbackMessage = 'Authentication request failed'
): NextResponse {
  if (error instanceof TursoConfigError || error instanceof TursoSchemaNotReadyError) {
    return safeJsonError(error.statusCode, error.code, error.message);
  }
  console.error(logLabel, error);
  return safeJsonError(500, code, fallbackMessage);
}
