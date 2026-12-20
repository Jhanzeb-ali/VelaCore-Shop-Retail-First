import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { PurchaseDetailView } from '../../../../components/pages/OwnerCatalogViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerPurchaseDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const purchaseId = parseNumericRouteId(id);
  if (purchaseId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Stock Purchase Details">
      <PurchaseDetailView purchaseId={purchaseId} />
    </SellerPageGuard>
  );
}
