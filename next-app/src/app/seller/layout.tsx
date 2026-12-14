import React from 'react';
import { AppShell } from '../../components/AppShell.tsx';
import { getServerAuthState } from '../../lib/auth/server-session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function SellerLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { user } = await getServerAuthState();

  if (!user || user.mustChangePassword || user.role === 'owner') {
    return <>{children}</>;
  }

  return <AppShell serverUser={user}>{children}</AppShell>;
}
