import React from 'react';
import { notFound } from 'next/navigation';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { CustomerDetailView } from '../../../../components/pages/OwnerFinanceViews.tsx';
import { parseNumericRouteId } from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerCustomerDetailRoute({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const customerId = parseNumericRouteId(id);
  if (customerId === null) notFound();

  return (
    <SellerPageGuard pageTitle="Customer Profile">
      <CustomerDetailView customerId={customerId} />
    </SellerPageGuard>
  );
}
