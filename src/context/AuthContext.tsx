import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import { firebaseAuth, googleAuthProvider } from '../lib/firebase.ts';
import {
  ApiError,
  apiFetch,
  setApiToken,
  setTokenRefresher,
  setUnauthorizedHandler,
} from '../lib/api.ts';

export interface AuthUser {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: 'owner' | 'seller';
  assignedShopId?: number | null;
  assignedShopCode?: string | null;
  assignedShopName?: string | null;
  assignedShopStatus?: 'active' | 'inactive' | 'archived' | null;
  status: 'active' | 'inactive';
  isActive: boolean;
  mustChangePassword: boolean;
}

export interface ShopSettings {
  id: number;
  shopId?: number;
  appName: string;
  shopName: string;
  shopLogoUrl: string | null;
  contactNumber: string;
  shopEmail?: string | null;
  shopAddress: string;
  currency: string;
  timezone: string;
  invoiceFooter: string;
  returnPolicy: string;
  thankYouMessage?: string;
  defaultInvoiceLayout?: 'classic' | 'compact' | 'modern';
  thermalPaperWidth: '58mm' | '80mm' | 'A4';
  showSkuOnInvoice?: boolean;
  showSellerOnInvoice?: boolean;
  showReturnPolicyOnInvoice?: boolean;
  defaultLowStockLevel: number;
  allowNegativeStock?: boolean;
  batchTrackingDefault?: boolean;
  expiryTrackingDefault?: boolean;
  stockCountDiscrepancyNoteRequired?: boolean;
  sellerMaxDiscountPercent?: number;
  allowSellerPriceOverride?: boolean;
  paymentMethods: string[];
  defaultPaymentMethod?: string;
  customerSelectionOptional?: boolean;
  defaultWalkInCustomerEnabled?: boolean;
  autoPrintReceipt?: boolean;
  posSearchMode?: 'instant' | 'barcode_priority';
  supportedRefundMethods?: string[];
  refundReminderHours?: number;
  defaultDashboardPreset?: 'today' | 'last7days' | 'last30days' | 'this_month';
  themePreference?: 'light' | 'dark' | 'system';
  loginWelcomeSubtitle?: string | null;
  currencyDisplayFormat?: 'Rs.' | 'PKR';
  dateFormat?: 'DD MMM YYYY' | 'YYYY-MM-DD' | 'DD/MM/YYYY';
  sessionTimeoutMinutes?: number;
  maxLoginAttempts?: number;
  autoBackupEnabled?: boolean;
  autoBackupFrequency?: 'daily' | 'weekly';
  backupRetentionDays?: number;
  udharLateChargeEnabled?: boolean;
  udharGraceDays?: number;
  udharChargeFrequency?: 'weekly' | 'monthly';
  udharChargeRateBps?: number;
  udharChargePercent?: number;
  updatedAt?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  settings: ShopSettings | null;
  loading: boolean;
  needsOwnerSetup: boolean;
  requiresBootstrapSecret: boolean;
  shopName: string;
  shopLogoUrl: string | null;
  loginWelcomeSubtitle: string | null;
  sessionNotice: string | null;
  databaseConfigError: string | null;
  clearSessionNotice: () => void;
  loginWithCredentials: (identifier: string, password: string) => Promise<AuthUser>;
  loginWithGoogle: () => Promise<AuthUser>;
  claimOwnerAccount: (payload: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    bootstrapSecret?: string;
    shopName?: string;
    contactNumber?: string;
    shopAddress?: string;
  }) => Promise<AuthUser>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [settings, setSettings] = useState<ShopSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [needsOwnerSetup, setNeedsOwnerSetup] = useState(false);
  const [requiresBootstrapSecret, setRequiresBootstrapSecret] = useState(false);
  const [shopName, setShopName] = useState('VelaCore Retail Store');
  const [publicLogoUrl, setPublicLogoUrl] = useState<string | null>(null);
  const [publicSubtitle, setPublicSubtitle] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [databaseConfigError, setDatabaseConfigError] = useState<string | null>(null);

  const clearSessionNotice = useCallback(() => setSessionNotice(null), []);

  const refreshSettings = useCallback(async () => {
    try {
      const res = await apiFetch<{ settings: ShopSettings }>('/api/settings');
      setSettings(res.settings);
      if (res.settings?.shopName) setShopName(res.settings.shopName);
      if (res.settings?.shopLogoUrl !== undefined) setPublicLogoUrl(res.settings.shopLogoUrl || null);
      if (res.settings?.loginWelcomeSubtitle !== undefined) {
        setPublicSubtitle(res.settings.loginWelcomeSubtitle || null);
      }
    } catch {
      // ignore if not authenticated or password change pending
    }
  }, []);

  const refreshUser = useCallback(async () => {
    const me = await apiFetch<{ user: AuthUser }>('/api/auth/me');
    setUser(me.user);
    setNeedsOwnerSetup(false);
  }, []);

  useEffect(() => {
    const pref = user ? settings?.themePreference || 'light' : 'light';
    const root = document.documentElement;
    const applyTheme = (isDark: boolean) => {
      root.classList.toggle('dark', isDark);
    };

    if (pref === 'dark') {
      applyTheme(true);
      return;
    }
    if (pref === 'light') {
      applyTheme(false);
      return;
    }

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    applyTheme(mq.matches);
    const onChange = (e: MediaQueryListEvent) => applyTheme(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [user, settings?.themePreference]);

  useEffect(() => {
    setUnauthorizedHandler((msg) => {
      setApiToken(null);
      setUser(null);
      setSettings(null);
      if (msg) setSessionNotice(msg);
    });

    setTokenRefresher(async () => {
      const current = firebaseAuth.currentUser;
      if (!current) return null;
      const idToken = await current.getIdToken(true);
      setApiToken(idToken);
      return idToken;
    });

    let active = true;
    let cookieSessionRestored = false;

    const bootstrapAndRestore = async () => {
      const bootPromise = apiFetch<{
        needsOwnerSetup: boolean;
        requiresBootstrapSecret?: boolean;
        shopName: string;
        shopLogoUrl?: string | null;
        loginWelcomeSubtitle?: string | null;
      }>('/api/auth/bootstrap-status');

      const mePromise = apiFetch<{ user: AuthUser }>('/api/auth/me');

      const [bootResult, meResult] = await Promise.allSettled([bootPromise, mePromise]);

      if (!active) return;

      if (bootResult.status === 'fulfilled') {
        const boot = bootResult.value;
        setDatabaseConfigError(null);
        setNeedsOwnerSetup(boot.needsOwnerSetup);
        setRequiresBootstrapSecret(Boolean(boot.requiresBootstrapSecret));
        if (boot.shopName) setShopName(boot.shopName);
        setPublicLogoUrl(boot.shopLogoUrl || null);
        setPublicSubtitle(boot.loginWelcomeSubtitle || null);
      } else {
        const err = bootResult.reason;
        if (
          err instanceof ApiError &&
          (err.status === 503 ||
            err.code === 'TURSO_NOT_CONFIGURED' ||
            err.code === 'TURSO_INVALID_CONFIG')
        ) {
          setDatabaseConfigError(err.message);
        }
      }

      // Restore existing HttpOnly DB session cookie if present
      if (meResult.status === 'fulfilled' && meResult.value?.user) {
        cookieSessionRestored = true;
        setUser(meResult.value.user);
        setNeedsOwnerSetup(false);
        await refreshSettings();
        if (active) setLoading(false);
        return;
      }

      if (active) setLoading(false);
    };

    const restorePromise = bootstrapAndRestore();

    const unsub = onAuthStateChanged(firebaseAuth, async (fbUser) => {
      await restorePromise;
      if (!active || !fbUser || cookieSessionRestored) return;
      try {
        const idToken = await fbUser.getIdToken();
        setApiToken(idToken);
        const res = await apiFetch<{ user: AuthUser }>('/api/auth/google-verify', {
          method: 'POST',
        });
        setApiToken(null);
        if (active && res.user) {
          cookieSessionRestored = true;
          setUser(res.user);
          setNeedsOwnerSetup(false);
          await refreshSettings();
        }
      } catch {
        setApiToken(null);
      } finally {
        if (active) setLoading(false);
      }
    });

    return () => {
      active = false;
      unsub();
      setUnauthorizedHandler(null);
    };
  }, [refreshSettings]);

  const loginWithCredentials = async (identifier: string, password: string) => {
    setSessionNotice(null);
    if (firebaseAuth.currentUser) {
      await signOut(firebaseAuth).catch(() => {});
    }
    const res = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password }),
    });
    setUser(res.user);
    setNeedsOwnerSetup(false);
    await refreshSettings();
    return res.user;
  };

  const loginWithGoogle = async () => {
    setSessionNotice(null);
    const cred = await signInWithPopup(firebaseAuth, googleAuthProvider);
    const idToken = await cred.user.getIdToken();
    setApiToken(idToken);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/auth/google-verify', {
        method: 'POST',
      });
      setApiToken(null); // Cookie session is now set on server
      setUser(res.user);
      setNeedsOwnerSetup(false);
      await refreshSettings();
      return res.user;
    } catch (err) {
      setApiToken(null);
      await signOut(firebaseAuth);
      throw err;
    }
  };

  const claimOwnerAccount = async (payload: {
    fullName: string;
    username: string;
    email: string;
    password: string;
    bootstrapSecret?: string;
    shopName?: string;
    contactNumber?: string;
    shopAddress?: string;
  }) => {
    setSessionNotice(null);
    if (firebaseAuth.currentUser) {
      await signOut(firebaseAuth).catch(() => {});
    }
    const res = await apiFetch<{ user: AuthUser }>('/api/auth/bootstrap-owner', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setUser(res.user);
    setNeedsOwnerSetup(false);
    await refreshSettings();
    return res.user;
  };

  const changePassword = async (currentPassword: string, newPassword: string) => {
    await apiFetch('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    await refreshUser();
    await refreshSettings();
  };

  const logout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout network errors
    }
    setApiToken(null);
    setUser(null);
    setSettings(null);
    if (firebaseAuth.currentUser) {
      await signOut(firebaseAuth);
    }
  };

  const logoutAll = async () => {
    try {
      await apiFetch('/api/auth/logout-all', { method: 'POST' });
    } catch {
      // ignore network errors
    }
    setApiToken(null);
    setUser(null);
    setSettings(null);
    setSessionNotice('Signed out from all active sessions.');
    if (firebaseAuth.currentUser) {
      await signOut(firebaseAuth);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        settings,
        loading,
        needsOwnerSetup,
        requiresBootstrapSecret,
        shopName,
        shopLogoUrl: settings?.shopLogoUrl ?? publicLogoUrl,
        loginWelcomeSubtitle: settings?.loginWelcomeSubtitle ?? publicSubtitle,
        sessionNotice,
        databaseConfigError,
        clearSessionNotice,
        loginWithCredentials,
        loginWithGoogle,
        claimOwnerAccount,
        changePassword,
        logout,
        logoutAll,
        refreshSettings,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
