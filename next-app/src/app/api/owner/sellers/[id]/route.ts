import type { NextRequest } from 'next/server';
import {
  handleGetSellerByIdGet,
  handleUpdateSellerPatch,
} from '../../../../../lib/api/handlers/sellers.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleGetSellerByIdGet(req, id);
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return handleUpdateSellerPatch(req, id);
}
