'use client';

import React, { useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { UnauthorizedPage } from '@velacore/pages/UnauthorizedPage.tsx';

export function UnauthorizedView({ homePath }: { homePath: string }) {
  const router = useRouter();
  const onNavigate = useCallback(
    (nextPath: string) => {
      router.push(nextPath.startsWith('/') ? nextPath : `/${nextPath}`);
    },
    [router]
  );

  return <UnauthorizedPage homePath={homePath} onNavigate={onNavigate} />;
}
