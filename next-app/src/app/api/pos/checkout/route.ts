import type { NextRequest } from 'next/server';
import { handleCheckoutPost } from '../../../../lib/api/handlers/checkout.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return handleCheckoutPost(req);
}
