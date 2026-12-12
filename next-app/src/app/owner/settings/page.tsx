import React from 'react';
import { OwnerPageGuard } from '../../../components/ServerGuards.tsx';
import { SettingsView } from '../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSettingsRoute() {
  return (
    <OwnerPageGuard pageTitle="System Settings & Backups">
      <SettingsView initialSection="general" />
    </OwnerPageGuard>
  );
}
