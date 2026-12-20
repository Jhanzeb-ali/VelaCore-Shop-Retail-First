import type { NextRequest } from 'next/server';
import {
  reportFilterSchema,
  type ReportFilterInput,
} from '@velacore/server/lib/validations/reports.ts';
import type { ReportScopeOptions } from '@velacore/server/services/report.service.ts';
import {
  authenticateRequest,
  handleApiError,
  jsonOk,
  parseQueryWithSchema,
  resolveRouteShopScope,
} from '../index.ts';

export type ScopedReportLoader = (
  filters: ReportFilterInput,
  options?: ReportScopeOptions
) => Promise<unknown>;

export async function handleOwnerReportGet(
  req: NextRequest,
  loader: ScopedReportLoader,
  options: { label: string; fallbackMessage: string }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, reportFilterSchema, {
      code: 'INVALID_REPORT_FILTERS',
      fallbackMessage: 'Invalid report query parameters',
    });
    if (!parsed.ok) return parsed.response;

    const data = await loader(parsed.data, {
      shopId: scope.shopId,
      shopIds: scope.shopIds,
    });
    return jsonOk(data as Record<string, unknown>);
  } catch (error) {
    return handleApiError(options.label, error, {
      fallbackMessage: options.fallbackMessage,
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

export async function handleScopedReportGet(
  req: NextRequest,
  loader: ScopedReportLoader,
  options: { label: string; fallbackMessage: string }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      permission: 'reports:sales',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);

    const parsed = parseQueryWithSchema(req, reportFilterSchema, {
      code: 'INVALID_REPORT_FILTERS',
      fallbackMessage: 'Invalid report query parameters',
    });
    if (!parsed.ok) return parsed.response;

    const isOwner = auth.auth.user.role === 'owner';
    const data = await loader(parsed.data, {
      shopId: scope.shopId,
      shopIds: scope.shopIds,
      sellerScopeId: isOwner ? null : auth.auth.user.id,
    });
    return jsonOk(data as Record<string, unknown>);
  } catch (error) {
    return handleApiError(options.label, error, {
      fallbackMessage: options.fallbackMessage,
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}

