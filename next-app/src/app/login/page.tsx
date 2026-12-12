import React from 'react';
import { redirect } from 'next/navigation';
import { LoginView } from '../../components/AuthViews.tsx';
import { getHomePathForRole, getServerAuthState } from '../../lib/auth/server-session.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export default async function LoginRoutePage() {
  const { user } = await getServerAuthState();

  if (user) {
    if (user.mustChangePassword) {
      redirect('/change-password');
    }
    redirect(getHomePathForRole(user.role));
  }

  return <LoginView />;
}
