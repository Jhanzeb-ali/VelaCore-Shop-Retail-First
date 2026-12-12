import type { NextRequest } from 'next/server';
import {
  reportFilterSchema,
  type ReportFilterInput,
} from '@velacore/server/lib/validations/reports.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
} from '../index.ts';

export async function handleOwnerReportGet(
  req: NextRequest,
  loader: (filters: ReportFilterInput) => Promise<unknown>,
  options: { label: string; fallbackMessage: string }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
    });
    if (!auth.ok) return auth.response;

    const parsed = parseQueryWithSchema(req, reportFilterSchema, {
      code: 'INVALID_REPORT_FILTERS',
      fallbackMessage: 'Invalid report query parameters',
    });
    if (!parsed.ok) return parsed.response;

    const data = await loader(parsed.data);
    return jsonOk(data as Record<string, unknown>);
  } catch (error) {
    return handleApiError(options.label, error, {
      fallbackMessage: options.fallbackMessage,
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
