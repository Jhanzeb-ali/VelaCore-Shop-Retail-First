import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../../components/ServerGuards.tsx';
import { StockCountDetailView } from '../../../../../components/pages/OwnerCatalogViews.tsx';
import { parseNumericRouteId } from '../../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerStockCountDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const countId = parseNumericRouteId(id);
  if (countId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Stock Count Worksheet">
      <StockCountDetailView countId={countId} />
    </SellerPageGuard>
  );
}
