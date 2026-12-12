import React from 'react';
import { redirect } from 'next/navigation';
import { ChangePasswordView } from '../../components/AuthViews.tsx';
import { getServerAuthState } from '../../lib/auth/server-session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function ChangePasswordRoutePage() {
  const { user } = await getServerAuthState();

  if (!user) {
    redirect('/login');
  }

  return <ChangePasswordView serverUser={user} forced={user.mustChangePassword} />;
}
