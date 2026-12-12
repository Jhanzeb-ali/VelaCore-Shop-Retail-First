import type { NextRequest } from 'next/server';
import { getPayablesAgingReportData } from '@velacore/server/services/report.service.ts';
import { handleOwnerReportGet } from '../../../../lib/api/handlers/reports.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  return handleOwnerReportGet(req, getPayablesAgingReportData, {
    label: 'Next.js GET /api/reports/payables error:',
    fallbackMessage: 'Failed to generate payables aging report',
  });
}
