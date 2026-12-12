import type { NextRequest } from 'next/server';
import { getExpiryReportData } from '@velacore/server/services/report.service.ts';
import { handleOwnerReportGet } from '../../../../lib/api/handlers/reports.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function GET(req: NextRequest) {
  return handleOwnerReportGet(req, getExpiryReportData, {
    label: 'Next.js GET /api/reports/expiry error:',
    fallbackMessage: 'Failed to generate batch & expiry report',
  });
}
