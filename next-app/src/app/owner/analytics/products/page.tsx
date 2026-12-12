import React from 'react';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { ProductAnalyticsView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerProductAnalyticsRoute() {
  return (
    <OwnerPageGuard pageTitle="Product Performance Analytics">
      <ProductAnalyticsView />
    </OwnerPageGuard>
  );
}
