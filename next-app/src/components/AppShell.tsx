'use client';

import React, { useCallback, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth, type AuthUser } from '@velacore/context/AuthContext.tsx';
import { AppLayout } from '@velacore/components/Layout.tsx';

export function AppShell({
  serverUser,
  pageTitle,
  children,
}: {
  serverUser: AuthUser;
  pageTitle: string;
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();
  const pathname = usePathname() || '/';
  const router = useRouter();

  const handleNavigate = useCallback(
    (nextPath: string) => {
      const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
      router.push(normalized);
      window.scrollTo(0, 0);
    },
    [router]
  );

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/login');
      return;
    }
    if (user.mustChangePassword && pathname !== '/change-password') {
      router.replace('/change-password');
    }
  }, [loading, user, pathname, router]);

  return (
    <AppLayout
      currentPath={pathname}
      onNavigate={handleNavigate}
      pageTitle={pageTitle}
      fallbackUser={serverUser}
    >
      {children}
    </AppLayout>
  );
}
