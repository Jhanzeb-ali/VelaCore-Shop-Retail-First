import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { ReportsHubView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerReportsRoute() {
  return (
    <OwnerPageGuard pageTitle="Reports & Data Export Center">
      <ReportsHubView initialCategory="sales" />
    </OwnerPageGuard>
  );
}
