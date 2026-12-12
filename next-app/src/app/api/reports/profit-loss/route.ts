import type { NextRequest } from 'next/server';
import { getProfitLossReportData } from '@velacore/server/services/report.service.ts';
import { handleOwnerReportGet } from '../../../../lib/api/handlers/reports.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  return handleOwnerReportGet(req, getProfitLossReportData, {
    label: 'Next.js GET /api/reports/profit-loss error:',
    fallbackMessage: 'Failed to generate Profit & Loss report',
  });
}
