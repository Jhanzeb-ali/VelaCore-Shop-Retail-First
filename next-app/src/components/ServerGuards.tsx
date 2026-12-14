import React from 'react';
import { PageTitleSync } from './AppShell.tsx';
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
      <>
        <PageTitleSync title="Access Restricted" />
        <UnauthorizedView homePath={getHomePathForRole(auth.user.role)} />
      </>
    );
  }

  return (
    <>
      <PageTitleSync title={pageTitle} />
      {children}
    </>
  );
}

export async function SellerPageGuard({
  pageTitle,
  children,
}: {
  pageTitle: string;
  children: React.ReactNode;
}) {
  await requireServerPageAuth('seller');

  return (
    <>
      <PageTitleSync title={pageTitle} />
      {children}
    </>
  );
}
