import React, { createContext, useContext } from 'react';

export interface NavigationStatusValue {
  isNavigating: boolean;
  pendingPath: string | null;
  navigate: ((nextPath: string) => void) | null;
}

const NavigationStatusContext = createContext<NavigationStatusValue>({
  isNavigating: false,
  pendingPath: null,
  navigate: null,
});

export const NavigationStatusProvider: React.FC<{
  value: NavigationStatusValue;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <NavigationStatusContext.Provider value={value}>{children}</NavigationStatusContext.Provider>
);

export function useNavigationStatus(): NavigationStatusValue {
  return useContext(NavigationStatusContext);
}

export function isPathPending(
  targetPath: string,
  pendingPath: string | null,
  isNavigating: boolean
): boolean {
  if (!isNavigating || !pendingPath) return false;
  const cleanTarget = targetPath.split('?')[0];
  return pendingPath === cleanTarget;
}
