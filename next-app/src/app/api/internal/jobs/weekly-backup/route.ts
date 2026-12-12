import type { NextRequest } from 'next/server';
import { handleCronJobRequest } from '../../../../../lib/api/handlers/cron.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  return handleCronJobRequest(req, 'weekly-backup');
}

export async function POST(req: NextRequest) {
  return handleCronJobRequest(req, 'weekly-backup');
}
