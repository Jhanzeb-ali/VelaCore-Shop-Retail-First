import type { NextRequest } from 'next/server';
import {
  handleCreateSellerPost,
  handleListSellersGet,
} from '../../../../lib/api/handlers/sellers.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return handleListSellersGet(req);
}

export async function POST(req: NextRequest) {
  return handleCreateSellerPost(req);
}
