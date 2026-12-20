import { NextResponse } from 'next/server';
import { TursoConfigError, TursoSchemaNotReadyError } from '@velacore/db/turso.ts';
import { isShopAccessError } from '@velacore/server/services/shop-scope.service.ts';

export type ErrorStyle = 'structured' | 'legacy' | 'orders';

export const NO_STORE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
};

export interface ErrorFormatOptions {
  style?: ErrorStyle;
  omitCodeInLegacy?: boolean;
  extra?: Record<string, unknown>;
  extraHeaders?: Record<string, string>;
}

export function apiError(
  status: number,
  code: string,
  message: string,
  style: ErrorStyle = 'structured',
  options?: Omit<ErrorFormatOptions, 'style'>
): NextResponse {
  const headers: Record<string, string> = {
    ...NO_STORE_HEADERS,
    ...(options?.extraHeaders || {}),
  };

  if (style === 'orders') {
    return NextResponse.json(
      {
        success: false,
        error: message,
        errorDetail: { code, message },
        message,
        ...(options?.extra || {}),
      },
      { status, headers }
    );
  }

  if (style === 'legacy') {
    const body: Record<string, unknown> = {
      error: message,
      ...(options?.extra || {}),
    };
    if (!options?.omitCodeInLegacy && code) {
      body.code = code;
    }
    return NextResponse.json(body, { status, headers });
  }

  return NextResponse.json(
    {
      success: false,
      error: { code, message },
      message,
      ...(options?.extra || {}),
    },
    { status, headers }
  );
}

export function jsonOk(
  body: Record<string, unknown>,
  status = 200,
  extraHeaders?: Record<string, string>
): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: {
      ...NO_STORE_HEADERS,
      ...(extraHeaders || {}),
    },
  });
}

export function binaryResponse(
  body: Buffer | Uint8Array | string,
  contentType: string,
  options?: {
    status?: number;
    disposition?: 'inline' | 'attachment';
    filename?: string;
    cacheControl?: string;
    pragma?: string | null;
    extraHeaders?: Record<string, string>;
  }
): NextResponse {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': options?.cacheControl ?? 'no-store',
  };

  if (options?.pragma !== undefined) {
    if (options.pragma !== null) {
      headers['Pragma'] = options.pragma;
    }
  } else if ((options?.cacheControl ?? 'no-store').includes('no-store')) {
    headers['Pragma'] = 'no-cache';
  }

  if (options?.filename) {
    const safeFilename = options.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const disp = options.disposition ?? 'attachment';
    headers['Content-Disposition'] = `${disp}; filename="${safeFilename}"`;
  }

  if (options?.extraHeaders) {
    Object.assign(headers, options.extraHeaders);
  }

  const payload: BodyInit =
    typeof body === 'string'
      ? body
      : body instanceof Uint8Array
        ? new Uint8Array(body)
        : body;

  return new NextResponse(payload, {
    status: options?.status ?? 200,
    headers,
  });
}

export function streamTextResponse(
  text: string,
  contentType: string,
  options?: {
    status?: number;
    disposition?: 'inline' | 'attachment';
    filename?: string;
    cacheControl?: string;
    pragma?: string | null;
    extraHeaders?: Record<string, string>;
    chunkChars?: number;
  }
): NextResponse {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': options?.cacheControl ?? 'no-store',
  };

  if (options?.pragma !== undefined) {
    if (options.pragma !== null) {
      headers['Pragma'] = options.pragma;
    }
  } else if ((options?.cacheControl ?? 'no-store').includes('no-store')) {
    headers['Pragma'] = 'no-cache';
  }

  if (options?.filename) {
    const safeFilename = options.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    const disp = options.disposition ?? 'attachment';
    headers['Content-Disposition'] = `${disp}; filename="${safeFilename}"`;
  }

  if (options?.extraHeaders) {
    Object.assign(headers, options.extraHeaders);
  }

  const chunkChars = Math.max(8_192, Math.min(262_144, options?.chunkChars ?? 65_536));
  const encoder = new TextEncoder();
  let offset = 0;

  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= text.length) {
        controller.close();
        return;
      }
      const nextSlice = text.slice(offset, offset + chunkChars);
      offset += nextSlice.length;
      controller.enqueue(encoder.encode(nextSlice));
      if (offset >= text.length) {
        controller.close();
      }
    },
  });

  return new NextResponse(stream, {
    status: options?.status ?? 200,
    headers,
  });
}

export function handleApiError(
  logLabel: string,
  error: unknown,
  options?: {
    fallbackMessage?: string;
    code?: string;
    style?: ErrorStyle;
    omitCodeInLegacy?: boolean;
  }
): NextResponse {
  const style = options?.style ?? 'structured';
  if (error instanceof TursoConfigError || error instanceof TursoSchemaNotReadyError) {
    return apiError(error.statusCode, error.code, error.message, style, {
      omitCodeInLegacy: options?.omitCodeInLegacy,
    });
  }
  if (isShopAccessError(error)) {
    return apiError(error.status, error.code, error.message, style);
  }

  console.error(logLabel, error);
  return apiError(
    500,
    options?.code ?? 'INTERNAL_ERROR',
    options?.fallbackMessage ?? 'An unexpected server error occurred',
    style,
    { omitCodeInLegacy: options?.omitCodeInLegacy }
  );
}
