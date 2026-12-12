import type { NextRequest } from 'next/server';
import { handleImmutableMovementMutation } from '../../../../../lib/api/handlers/inventory.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(req: NextRequest) {
  return handleImmutableMovementMutation(req);
}

export async function PUT(req: NextRequest) {
  return handleImmutableMovementMutation(req);
}

export async function DELETE(req: NextRequest) {
  return handleImmutableMovementMutation(req);
}
