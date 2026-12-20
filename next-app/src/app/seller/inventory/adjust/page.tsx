import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { StockAdjustmentView } from '../../../../components/pages/OwnerCatalogViews.tsx';
import {
  firstSearchParam,
  parseNumericRouteId,
  type RawSearchParams,
} from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerStockAdjustRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const initialProductId = parseNumericRouteId(firstSearchParam(sp, 'productId')) ?? undefined;

  return (
    <SellerPageGuard pageTitle="Stock Adjustment">
      <StockAdjustmentView initialProductId={initialProductId} />
    </SellerPageGuard>
  );
}
