import React from 'react';
import { notFound } from 'next/navigation';
import { SETTINGS_SECTIONS } from '@velacore/components/settings/types.ts';
import { OwnerPageGuard } from '../../../../components/ServerGuards.tsx';
import { SettingsView } from '../../../../components/pages/OwnerFinanceViews.tsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function OwnerSettingsSectionRoute({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const sectionMeta = SETTINGS_SECTIONS.find((s) => s.id === section);
  if (!sectionMeta) {
    notFound();
  }

  return (
    <OwnerPageGuard pageTitle={`Settings — ${sectionMeta.label}`}>
      <SettingsView initialSection={sectionMeta.id} />
    </OwnerPageGuard>
  );
}
