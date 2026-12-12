import type { NextRequest, NextResponse } from 'next/server';
import type { z } from 'zod';
import { parseJsonBody } from '../auth/request-meta.ts';
import { apiError, type ErrorStyle } from './responses.ts';

const DEFAULT_API_JSON_MAX_BYTES = 4 * 1024 * 1024; // 4 MB matching Express express.json({ limit: '4mb' })

export function parsePositiveIntId(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function getQueryRecord(req: NextRequest): Record<string, string> {
  const obj: Record<string, string> = {};
  req.nextUrl.searchParams.forEach((value, key) => {
    obj[key] = value;
  });
  return obj;
}

export function parseQueryWithSchema<TSchema extends z.ZodTypeAny>(
  req: NextRequest,
  schema: TSchema,
  options?: {
    extra?: Record<string, unknown>;
    code?: string;
    fallbackMessage?: string;
    style?: ErrorStyle;
    omitCodeInLegacy?: boolean;
  }
): { ok: true; data: z.output<TSchema> } | { ok: false; response: NextResponse } {
  const raw = { ...getQueryRecord(req), ...(options?.extra || {}) };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(
        400,
        options?.code ?? 'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || options?.fallbackMessage || 'Invalid query parameters',
        options?.style ?? 'structured',
        { omitCodeInLegacy: options?.omitCodeInLegacy }
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

export async function parseRawJson(
  req: NextRequest,
  options?: {
    allowEmpty?: boolean;
    maxBytes?: number;
    style?: ErrorStyle;
    omitCodeInLegacy?: boolean;
  }
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  const res = await parseJsonBody(req, {
    allowEmpty: options?.allowEmpty,
    maxBytes: options?.maxBytes ?? DEFAULT_API_JSON_MAX_BYTES,
  });

  if (res.ok) {
    return { ok: true, data: res.data };
  }

  if (options?.style && options.style !== 'structured') {
    const body = (await res.response.json().catch(() => null)) as {
      error?: { code?: string; message?: string };
    } | null;
    return {
      ok: false,
      response: apiError(
        res.response.status,
        body?.error?.code ?? 'INVALID_JSON',
        body?.error?.message ?? 'Invalid request JSON',
        options.style,
        { omitCodeInLegacy: options.omitCodeInLegacy }
      ),
    };
  }

  return res;
}

export async function parseJsonWithSchema<TSchema extends z.ZodTypeAny>(
  req: NextRequest,
  schema: TSchema,
  options?: {
    allowEmpty?: boolean;
    maxBytes?: number;
    code?: string;
    fallbackMessage?: string;
    style?: ErrorStyle;
    omitCodeInLegacy?: boolean;
  }
): Promise<{ ok: true; data: z.output<TSchema> } | { ok: false; response: NextResponse }> {
  const raw = await parseRawJson(req, {
    allowEmpty: options?.allowEmpty,
    maxBytes: options?.maxBytes,
    style: options?.style,
    omitCodeInLegacy: options?.omitCodeInLegacy,
  });
  if (!raw.ok) {
    return raw;
  }

  const parsed = schema.safeParse(raw.data);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError(
        400,
        options?.code ?? 'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || options?.fallbackMessage || 'Invalid request payload',
        options?.style ?? 'structured',
        { omitCodeInLegacy: options?.omitCodeInLegacy }
      ),
    };
  }

  return { ok: true, data: parsed.data };
}
