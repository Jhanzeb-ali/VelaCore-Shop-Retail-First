import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { InventoryView } from '../../../components/pages/OwnerCatalogViews.tsx';
import { firstSearchParam, type RawSearchParams } from '../../../lib/route-params.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_STOCK_FILTERS = new Set(['all', 'in', 'low', 'out']);

export default async function SellerInventoryRoute({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const sp = await searchParams;
  const raw = firstSearchParam(sp, 'stock') || 'all';
  const initialStockFilter = (VALID_STOCK_FILTERS.has(raw) ? raw : 'all') as
    | 'all'
    | 'in'
    | 'low'
    | 'out';

  return (
    <SellerPageGuard pageTitle="Branch Inventory Stock">
      <InventoryView initialStockFilter={initialStockFilter} />
    </SellerPageGuard>
  );
}
