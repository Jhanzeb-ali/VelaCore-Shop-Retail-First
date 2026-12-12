import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { OrdersView } from '../../../components/pages/SharedBusinessViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerOrdersRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const q = firstSearchParam(sp, 'q');
  return (
    <OwnerPageGuard pageTitle="Sales & Orders">
      <OrdersView initialQuery={q} />
    </OwnerPageGuard>
  );
}
