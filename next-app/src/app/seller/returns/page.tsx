import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { ReturnsView } from '../../../components/pages/SharedBusinessViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerReturnsRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const q = firstSearchParam(sp, 'q');

  return (
    <SellerPageGuard pageTitle="Customer Returns">
      <ReturnsView initialQuery={q} />
    </SellerPageGuard>
  );
}
