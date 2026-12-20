import React from 'react';
import { notFound } from 'next/navigation';
import { OwnerPageGuard } from '../../../../../components/ServerGuards.tsx';
import { SellerAnalyticsView } from '../../../../../components/pages/OwnerFinanceViews.tsx';
import { parseNumericRouteId } from '../../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSellerAnalyticsDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const sellerId = parseNumericRouteId(id);
  if (sellerId === null) notFound();

  return (
    <OwnerPageGuard pageTitle="Shopkeeper Performance Detail">
      <SellerAnalyticsView sellerId={sellerId} />
    </OwnerPageGuard>
  );
}
