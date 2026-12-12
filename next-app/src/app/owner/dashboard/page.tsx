import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { OwnerDashboardView } from '../../../components/pages/DashboardViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerDashboardRoute() {
  return (
    <OwnerPageGuard pageTitle="Overview Dashboard">
      <OwnerDashboardView />
    </OwnerPageGuard>
  );
}
