import type { NextRequest } from 'next/server';
import { getPurchaseReportData } from '@velacore/server/services/report.service.ts';
import { handleOwnerReportGet } from '../../../../lib/api/handlers/reports.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  return handleOwnerReportGet(req, getPurchaseReportData, {
    label: 'Next.js GET /api/reports/purchases error:',
    fallbackMessage: 'Failed to generate purchases report',
  });
}
