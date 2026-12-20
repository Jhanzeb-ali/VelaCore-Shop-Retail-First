import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { PurchaseFormView } from '../../../../components/pages/OwnerCatalogViews.tsx';
import {
  firstSearchParam,
  parseNumericRouteId,
  type RawSearchParams,
} from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerPurchaseNewRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const initialSupplierId = parseNumericRouteId(firstSearchParam(sp, 'supplierId')) ?? undefined;
  const initialItemsParam = firstSearchParam(sp, 'items');

  return (
    <SellerPageGuard pageTitle="Create Stock Purchase">
      <PurchaseFormView
        initialSupplierId={initialSupplierId}
        initialItemsParam={initialItemsParam}
      />
    </SellerPageGuard>
  );
}
