import React from 'react';
import { SellerPageGuard } from '../../../../components/ServerGuards.tsx';
import { NotificationSettingsView } from '../../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerNotificationSettingsRoute() {
  return (
    <SellerPageGuard pageTitle="Notification Preferences">
      <NotificationSettingsView mode="preferences" />
    </SellerPageGuard>
  );
}
