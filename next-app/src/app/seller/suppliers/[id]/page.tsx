import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { SupplierDetailView } from '../../../../components/pages/OwnerCatalogViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerSupplierDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supplierId = parseNumericRouteId(id);
  if (supplierId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Supplier Profile">
      <SupplierDetailView supplierId={supplierId} />
    </SellerPageGuard>
  );
}
