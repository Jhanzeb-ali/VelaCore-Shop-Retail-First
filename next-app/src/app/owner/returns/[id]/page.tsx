import React from 'react';
import { notFound } from 'next/navigation';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReturnReceiptView } from '../../../../components/pages/SharedBusinessViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerReturnReceiptRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const returnId = parseNumericRouteId(id);
  if (returnId === null) notFound();

  return (
    <OwnerPageGuard pageTitle="Return Receipt">
      <ReturnReceiptView returnId={returnId} />
    </OwnerPageGuard>
  );
}
