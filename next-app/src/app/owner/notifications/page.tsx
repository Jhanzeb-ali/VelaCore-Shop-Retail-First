import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { NotificationsView } from '../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerNotificationsRoute() {
  return (
    <OwnerPageGuard pageTitle="Notifications">
      <NotificationsView />
    </OwnerPageGuard>
  );
}
