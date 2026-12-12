import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { PurchaseFormView } from '../../../../components/pages/OwnerCatalogViews.tsx';
import {
  firstSearchParam,
  parseNumericRouteId,
  type RawSearchParams,
} from '../../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerPurchaseNewRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const initialSupplierId = parseNumericRouteId(firstSearchParam(sp, 'supplierId')) ?? undefined;
  const initialItemsParam = firstSearchParam(sp, 'items');

  return (
    <OwnerPageGuard pageTitle="New Stock Purchase">
      <PurchaseFormView
        initialSupplierId={initialSupplierId}
        initialItemsParam={initialItemsParam}
      />
    </OwnerPageGuard>
  );
}
