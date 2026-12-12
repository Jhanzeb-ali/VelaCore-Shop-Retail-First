import React from 'react';
import { notFound } from 'next/navigation';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ProductDetailView } from '../../../../components/pages/SharedBusinessViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerProductDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const productId = parseNumericRouteId(id);
  if (productId === null) notFound();

  return (
    <OwnerPageGuard pageTitle="Product Details">
      <ProductDetailView productId={productId} />
    </OwnerPageGuard>
  );
}
