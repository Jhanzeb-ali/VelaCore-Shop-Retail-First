import type { NextRequest } from 'next/server';
import { reportExportSchema } from '@velacore/server/lib/validations/reports.ts';
import { generateReportExport } from '@velacore/server/services/export.service.ts';
import {
  apiError,
  authenticateRequest,
  binaryResponse,
  getClientIp,
  handleApiError,
  parseJsonWithSchema,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const auth = await authenticateRequest(req);
    if (!auth.ok) return auth.response;

    const parsed = await parseJsonWithSchema(req, reportExportSchema, {
      code: 'INVALID_EXPORT_REQUEST',
      fallbackMessage: 'Invalid export parameters',
    });
    if (!parsed.ok) return parsed.response;

    const result = await generateReportExport({
      actor: {
        id: auth.auth.user.id,
        role: auth.auth.user.role,
        fullName: auth.auth.user.fullName,
      },
      reportType: parsed.data.reportType,
      format: parsed.data.format,
      filters: parsed.data.filters,
      paperOrientation: parsed.data.paperOrientation,
      ipAddress: getClientIp(req),
    });

    if (!result.ok) {
      return apiError(result.status, result.code, result.error);
    }

    return binaryResponse(result.buffer, result.contentType, {
      disposition: 'attachment',
      filename: result.filename,
      cacheControl: 'no-store',
      extraHeaders: {
        'X-Export-Row-Count': String(result.rowCount),
        'X-Export-Truncated': result.truncated ? 'true' : 'false',
      },
    });
  } catch (error) {
    return handleApiError('Next.js POST /api/reports/export error:', error, {
      code: 'EXPORT_FAILED',
      fallbackMessage: 'Failed to generate report export',
    });
  }
}
