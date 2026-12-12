import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { ActivityLogsView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerActivityLogsRoute() {
  return (
    <OwnerPageGuard pageTitle="Activity & Audit Logs">
      <ActivityLogsView />
    </OwnerPageGuard>
  );
}
