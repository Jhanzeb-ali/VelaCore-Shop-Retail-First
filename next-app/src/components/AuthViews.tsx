'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, type AuthUser } from '@velacore/context/AuthContext.tsx';
import { LoginPage } from '@velacore/pages/LoginPage.tsx';
import { ChangePasswordPage } from '@velacore/pages/ChangePasswordPage.tsx';
import { AppShell } from './AppShell.tsx';

export function LoginView() {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading || !user) return;
    if (user.mustChangePassword) {
      router.replace('/change-password');
      return;
    }
    router.replace(user.role === 'owner' ? '/owner/dashboard' : '/seller/dashboard');
  }, [loading, user, router]);

  return (
    <LoginPage
      onSuccess={() => {
        // Navigation handled reactively once AuthContext commits authenticated user state
      }}
    />
  );
}

export function ChangePasswordView({
  serverUser,
  forced = false,
}: {
  serverUser: AuthUser;
  forced?: boolean;
}) {
  const { user, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/login');
    }
  }, [loading, user, router]);

  const homePath =
    (user?.role ?? serverUser.role) === 'owner' ? '/owner/dashboard' : '/seller/dashboard';

  if (forced) {
    return (
      <ChangePasswordPage
        forced
        onComplete={() => {
          router.replace(homePath);
        }}
      />
    );
  }

  return (
    <AppShell serverUser={serverUser} pageTitle="Change Password">
      <ChangePasswordPage />
    </AppShell>
  );
}
