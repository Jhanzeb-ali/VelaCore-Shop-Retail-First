import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReorderSuggestionsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerInventoryReorderRoute() {
  return (
    <SellerPageGuard pageTitle="Reorder Suggestions">
      <ReorderSuggestionsView />
    </SellerPageGuard>
  );
}
