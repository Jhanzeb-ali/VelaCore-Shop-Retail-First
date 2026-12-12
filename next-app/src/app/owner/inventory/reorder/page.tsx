import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ReorderSuggestionsView } from '../../../../components/pages/OwnerCatalogViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerInventoryReorderRoute() {
  return (
    <OwnerPageGuard pageTitle="Reorder Suggestions">
      <ReorderSuggestionsView />
    </OwnerPageGuard>
  );
}
