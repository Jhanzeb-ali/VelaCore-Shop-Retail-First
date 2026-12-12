import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { NotificationSettingsView } from '../../../components/pages/SharedBusinessViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerAutomationRoute() {
  return (
    <OwnerPageGuard pageTitle="Alerts & Business Automation">
      <NotificationSettingsView mode="automation" />
    </OwnerPageGuard>
  );
}
