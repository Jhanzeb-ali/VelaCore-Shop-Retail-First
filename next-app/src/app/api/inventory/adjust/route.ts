import type { NextRequest } from 'next/server';
import { handleInventoryAdjustmentPost } from '../../../../lib/api/handlers/inventory.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return handleInventoryAdjustmentPost(req);
}
