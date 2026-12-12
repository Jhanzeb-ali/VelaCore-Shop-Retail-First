import React from 'react';
import { AppShell } from './AppShell.tsx';
import { UnauthorizedView } from './UnauthorizedView.tsx';
import { getHomePathForRole, requireServerPageAuth } from '../lib/auth/server-session.ts';

export async function OwnerPageGuard({
  pageTitle,
  children,
}: {
  pageTitle: string;
  children: React.ReactNode;
}) {
  const auth = await requireServerPageAuth('owner');

  if (!auth.authorized) {
    return (
      <AppShell serverUser={auth.user} pageTitle="Access Restricted">
        <UnauthorizedView homePath={getHomePathForRole(auth.user.role)} />
      </AppShell>
    );
  }

  return (
    <AppShell serverUser={auth.user} pageTitle={pageTitle}>
      {children}
    </AppShell>
  );
}

export async function SellerPageGuard({
  pageTitle,
  children,
}: {
  pageTitle: string;
  children: React.ReactNode;
}) {
  const auth = await requireServerPageAuth('seller');

  return (
    <AppShell serverUser={auth.user} pageTitle={pageTitle}>
      {children}
    </AppShell>
  );
}
