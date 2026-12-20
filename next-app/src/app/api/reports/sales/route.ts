import type { NextRequest } from 'next/server';
import { getSalesReportData } from '@velacore/server/services/report.service.ts';
import { handleScopedReportGet } from '../../../../lib/api/handlers/reports.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  return handleScopedReportGet(req, getSalesReportData, {
    label: 'Next.js GET /api/reports/sales error:',
    fallbackMessage: 'Failed to generate sales report',
  });
}
