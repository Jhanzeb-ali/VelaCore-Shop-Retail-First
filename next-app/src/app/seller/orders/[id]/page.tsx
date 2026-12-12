import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { OrderDetailView } from '../../../../components/pages/SharedBusinessViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerOrderDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const orderId = parseNumericRouteId(id);
  if (orderId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Order & Invoice">
      <OrderDetailView orderId={orderId} />
    </SellerPageGuard>
  );
}
