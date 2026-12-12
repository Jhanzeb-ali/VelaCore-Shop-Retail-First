import React from 'react';
import { SellerPageGuard } from '../../../components/ServerGuards.tsx';
import { NotificationsView } from '../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerNotificationsRoute() {
  return (
    <SellerPageGuard pageTitle="My Notifications">
      <NotificationsView />
    </SellerPageGuard>
  );
}
