import type { NextRequest } from 'next/server';
import { getInventoryStockReportData } from '@velacore/server/services/report.service.ts';
import { handleOwnerReportGet } from '../../../../lib/api/handlers/reports.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  return handleOwnerReportGet(req, getInventoryStockReportData, {
    label: 'Next.js GET /api/reports/inventory error:',
    fallbackMessage: 'Failed to generate inventory valuation report',
  });
}
