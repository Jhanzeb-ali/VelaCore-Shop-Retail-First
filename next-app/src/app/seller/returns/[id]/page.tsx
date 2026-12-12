import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReturnReceiptView } from '../../../../components/pages/SharedBusinessViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerReturnReceiptRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const returnId = parseNumericRouteId(id);
  if (returnId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Return Receipt">
      <ReturnReceiptView returnId={returnId} />
    </SellerPageGuard>
  );
}
