import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { StockAdjustmentView } from '../../../../components/pages/OwnerCatalogViews.tsx';
import {
  firstSearchParam,
  parseNumericRouteId,
  type RawSearchParams,
} from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerStockAdjustRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const initialProductId = parseNumericRouteId(firstSearchParam(sp, 'productId')) ?? undefined;

  return (
    <OwnerPageGuard pageTitle="Stock Adjustment">
      <StockAdjustmentView initialProductId={initialProductId} />
    </OwnerPageGuard>
  );
}
