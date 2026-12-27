import * as zxingLib from '@zxing/library';

export interface QrMatrix {
  size: number;
  modules: boolean[];
}

interface ZxingModuleLike {
  QRCodeWriter: typeof zxingLib.QRCodeWriter;
  BarcodeFormat: typeof zxingLib.BarcodeFormat;
  EncodeHintType: typeof zxingLib.EncodeHintType;
  QRCodeDecoderErrorCorrectionLevel: typeof zxingLib.QRCodeDecoderErrorCorrectionLevel;
}

function getZxing(): ZxingModuleLike {
  const anyLib = zxingLib as unknown as { default?: ZxingModuleLike } & ZxingModuleLike;
  if (anyLib.QRCodeWriter && anyLib.EncodeHintType && anyLib.BarcodeFormat) {
    return anyLib;
  }
  if (anyLib.default?.QRCodeWriter) {
    return anyLib.default;
  }
  throw new Error('ZXing QRCodeWriter is unavailable in this runtime.');
}

/**
 * Encodes text into a square boolean QR module matrix using ZXing (works identically
 * in Node.js for PDF rendering and in the browser for inline SVG rendering).
 */
export function generateQrMatrix(value: string, margin = 1): QrMatrix | null {
  const clean = String(value || '').trim();
  if (!clean || clean === '—') return null;

  const { QRCodeWriter, BarcodeFormat, EncodeHintType, QRCodeDecoderErrorCorrectionLevel } =
    getZxing();
  const hints = new Map<zxingLib.EncodeHintType, unknown>();
  hints.set(EncodeHintType.MARGIN, Math.max(0, Math.min(4, Math.floor(margin))));
  hints.set(EncodeHintType.ERROR_CORRECTION, QRCodeDecoderErrorCorrectionLevel.M);
  hints.set(EncodeHintType.CHARACTER_SET, 'UTF-8');

  const bitMatrix = new QRCodeWriter().encode(clean, BarcodeFormat.QR_CODE, 0, 0, hints);
  const width = bitMatrix.getWidth();
  const height = bitMatrix.getHeight();
  const size = Math.max(width, height);
  const modules = new Array<boolean>(size * size).fill(false);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      modules[y * size + x] = Boolean(bitMatrix.get(x, y));
    }
  }

  return { size, modules };
}

/**
 * Converts a QR matrix into a single compact SVG path string with horizontal run merging
 * so thermal & A4 printouts stay sharp with minimal DOM nodes.
 */
export function qrMatrixToSvgPath(matrix: QrMatrix): string {
  const { size, modules } = matrix;
  const parts: string[] = [];

  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules[y * size + x]) {
        x++;
        continue;
      }
      const startX = x;
      while (x < size && modules[y * size + x]) {
        x++;
      }
      const runLen = x - startX;
      parts.push(`M${startX},${y}h${runLen}v1h-${runLen}z`);
    }
  }

  return parts.join('');
}

/**
 * Normalizes a QR code payload read from a receipt/invoice into a clean lookup code.
 * Supports plain codes (e.g. INV-2026-000123), prefixed codes (e.g. VELACORE:INV:...),
 * and full URLs containing ?q=..., ?invoice=..., or ?order=... parameters.
 */
export function extractLookupCodeFromQr(raw: string): {
  code: string;
  kind: 'invoice' | 'order' | 'return' | 'receipt' | 'generic';
} {
  const cleaned = String(raw || '')
    .replace(/[\x00-\x1F\x7F]/g, '')
    .trim();
  if (!cleaned) return { code: '', kind: 'generic' };

  let candidate = cleaned;

  // Handle prefixed format like VELACORE:INV:INV-2026-000123
  const prefixed = /^VELACORE:(INV|ORD|RET|RCP):(.+)$/i.exec(candidate);
  if (prefixed) {
    candidate = prefixed[2].trim();
  } else if (/^https?:\/\//i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      const paramCode =
        parsed.searchParams.get('q') ||
        parsed.searchParams.get('invoice') ||
        parsed.searchParams.get('order') ||
        parsed.searchParams.get('code');
      if (paramCode?.trim()) {
        candidate = paramCode.trim();
      } else {
        const lastSeg = parsed.pathname.split('/').filter(Boolean).pop();
        if (lastSeg) candidate = decodeURIComponent(lastSeg).trim();
      }
    } catch {
      // Keep original cleaned string if URL parsing fails
    }
  }

  const upper = candidate.toUpperCase();
  if (upper.startsWith('INV')) return { code: candidate, kind: 'invoice' };
  if (upper.startsWith('RET')) return { code: candidate, kind: 'return' };
  if (upper.startsWith('RCP') || upper.startsWith('PAY')) return { code: candidate, kind: 'receipt' };
  if (upper.startsWith('VEL') || upper.startsWith('ORD')) return { code: candidate, kind: 'order' };
  return { code: candidate, kind: 'generic' };
}
