import type { NextRequest } from 'next/server';
import { handleImageUploadPost } from '../../../../lib/api/handlers/uploads.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  return handleImageUploadPost(req, { purpose: 'product', permission: 'products:manage' });
}
