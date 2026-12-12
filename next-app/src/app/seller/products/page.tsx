import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { ProductsView } from '../../../components/pages/SharedBusinessViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerProductsRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const q = firstSearchParam(sp, 'q');

  return (
    <SellerPageGuard pageTitle="Products">
      <ProductsView initialQuery={q} />
    </SellerPageGuard>
  );
}
