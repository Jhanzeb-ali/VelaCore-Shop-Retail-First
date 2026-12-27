'use client';

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth, type AuthUser } from '@velacore/context/AuthContext.tsx';
import { AppLayout } from '@velacore/components/Layout.tsx';
import { NavigationStatusProvider } from '@velacore/context/NavigationContext.tsx';

function resolvePageTitleFromPath(path: string): string {
  const clean = path.split('?')[0];
  const exact: Record<string, string> = {
    '/owner/dashboard': 'Overview Dashboard',
    '/owner/shops': 'Shops & Branches',
    '/owner/pos': 'Point of Sale (POS)',
    '/owner/orders': 'Orders Ledger',
    '/owner/invoices': 'Invoices & Documents',
    '/owner/payment-receipts': 'Payment Receipts',
    '/owner/returns': 'Returns & Refunds',
    '/owner/products': 'Products Catalog',
    '/owner/products/new': 'Add New Product',
    '/owner/categories': 'Product Categories',
    '/owner/inventory': 'Inventory Stock',
    '/owner/inventory/batches': 'Stock Batches',
    '/owner/inventory/expiry': 'Expiry Monitor',
    '/owner/inventory/reorder': 'Reorder Suggestions',
    '/owner/inventory/stock-counts': 'Stock Counts',
    '/owner/inventory/adjust': 'Stock Adjustment',
    '/owner/inventory/movements': 'Stock Movements',
    '/owner/purchases': 'Stock Purchases',
    '/owner/purchases/new': 'Create Stock Purchase',
    '/owner/suppliers': 'Suppliers Directory',
    '/owner/suppliers/reports': 'Supplier Reports',
    '/owner/customers': 'Customer Directory',
    '/owner/customers/reports': 'Customer CRM Insights & Reports',
    '/owner/sellers': 'Shopkeeper Accounts',
    '/owner/accounting': 'Accounting & Financial Overview',
    '/owner/expenses': 'Operating Expenses & Categories',
    '/owner/accounting/profit-loss': 'Profit & Loss Statement',
    '/owner/accounting/cash-flow': 'Cash Flow Statement',
    '/owner/accounting/cash-bank': 'Cash & Bank Book',
    '/owner/accounting/receivables': 'Customer Receivables',
    '/owner/accounting/payables': 'Supplier Payables',
    '/owner/accounting/accounts': 'Chart of Accounts',
    '/owner/accounting/journal-entries': 'Journal Entries',
    '/owner/accounting/health': 'Ledger Integrity & Health',
    '/owner/analytics/sellers': 'Shopkeeper Performance Analytics',
    '/owner/analytics/products': 'Product Performance Analytics',
    '/owner/analytics/inventory': 'Inventory Analytics',
    '/owner/reports': 'Reports & Data Export Center',
    '/owner/activity-logs': 'Activity & Audit Logs',
    '/owner/notifications': 'Notifications & Alerts',
    '/owner/automation': 'Alerts & Automation',
    '/owner/settings': 'System Settings',
    '/owner/account/password': 'Account Security & Password',
    '/seller/dashboard': 'Branch Dashboard',
    '/seller/pos': 'New Sale (POS)',
    '/seller/products': 'Branch Products',
    '/seller/products/new': 'Add Branch Product',
    '/seller/categories': 'Product Categories',
    '/seller/inventory': 'Branch Inventory Stock',
    '/seller/inventory/batches': 'Stock Batches',
    '/seller/inventory/expiry': 'Expiry Monitor',
    '/seller/inventory/reorder': 'Reorder Suggestions',
    '/seller/inventory/stock-counts': 'Stock Counts',
    '/seller/inventory/adjust': 'Stock Adjustment',
    '/seller/inventory/movements': 'Stock Movements',
    '/seller/purchases': 'Branch Stock Purchases',
    '/seller/purchases/new': 'Create Stock Purchase',
    '/seller/suppliers': 'Branch Suppliers',
    '/seller/customers': 'Branch Customers',
    '/seller/expenses': 'Branch Expenses',
    '/seller/orders': 'Branch Orders',
    '/seller/invoices': 'Invoices & Receipts',
    '/seller/payment-receipts': 'Payment Receipts',
    '/seller/returns': 'Customer Returns',
    '/seller/reports': 'Branch Reports Center',
    '/seller/activity-logs': 'Branch Activity Logs',
    '/seller/notifications': 'My Notifications',
    '/seller/settings/invoice': 'Invoice Settings',
    '/seller/settings/notifications': 'Notification Preferences',
    '/seller/account/password': 'Account Security & Password',
    '/change-password': 'Change Password',
  };

  if (exact[clean]) return exact[clean];
  if (clean.startsWith('/owner/orders/')) return 'Order & Invoice';
  if (clean.startsWith('/owner/invoices/')) return 'Invoice Preview & PDF';
  if (clean.startsWith('/owner/payment-receipts/')) return 'Payment Receipt';
  if (clean.startsWith('/owner/products/')) return 'Product Details';
  if (clean.startsWith('/owner/inventory/stock-counts/')) return 'Stock Count Worksheet';
  if (clean.startsWith('/owner/purchases/')) return 'Purchase Details';
  if (clean.startsWith('/owner/suppliers/')) return 'Supplier Profile';
  if (clean.startsWith('/owner/customers/')) return 'Customer Profile';
  if (clean.startsWith('/owner/analytics/sellers/')) return 'Shopkeeper Performance Detail';
  if (clean.startsWith('/owner/reports/')) return 'Reports & Data Export Center';
  if (clean.startsWith('/owner/settings/')) return 'System Settings';
  if (clean.startsWith('/seller/orders/')) return 'Order & Invoice';
  if (clean.startsWith('/seller/invoices/')) return 'Invoice Preview & PDF';
  if (clean.startsWith('/seller/payment-receipts/')) return 'Payment Receipt';
  if (clean.startsWith('/seller/products/')) return 'Product Details';
  if (clean.startsWith('/seller/inventory/stock-counts/')) return 'Stock Count Worksheet';
  if (clean.startsWith('/seller/purchases/')) return 'Purchase Details';
  if (clean.startsWith('/seller/suppliers/')) return 'Supplier Profile';
  if (clean.startsWith('/seller/customers/')) return 'Customer Profile';
  if (clean.startsWith('/seller/returns/')) return 'Return Receipt';
  if (clean.startsWith('/seller/reports/')) return 'Branch Reports Center';
  return 'VelaCore Workspace';
}

interface PageShellContextValue {
  setPageTitle: (path: string, title: string) => void;
  navigate: (nextPath: string) => void;
  isNavigating: boolean;
  pendingPath: string | null;
}

const PageShellContext = createContext<PageShellContextValue | null>(null);

export function useShellNavigate(): (nextPath: string) => void {
  const ctx = useContext(PageShellContext);
  const router = useRouter();
  return useCallback(
    (nextPath: string) => {
      if (ctx) {
        ctx.navigate(nextPath);
      } else {
        router.push(nextPath.startsWith('/') ? nextPath : `/${nextPath}`);
      }
    },
    [ctx, router]
  );
}

export function PageTitleSync({ title }: { title: string }) {
  const ctx = useContext(PageShellContext);
  const pathname = usePathname() || '/';

  useEffect(() => {
    ctx?.setPageTitle(pathname, title);
  }, [ctx, pathname, title]);

  return null;
}

export function AppShell({
  serverUser,
  pageTitle,
  defaultPageTitle,
  children,
}: {
  serverUser: AuthUser;
  pageTitle?: string;
  defaultPageTitle?: string;
  children: React.ReactNode;
}) {
  const { user, loading } = useAuth();
  const pathname = usePathname() || '/';
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const [titleOverride, setTitleOverride] = useState<{ path: string; title: string } | null>(null);
  const prevPathnameRef = useRef(pathname);

  const setPageTitle = useCallback((path: string, title: string) => {
    setTitleOverride({ path, title });
  }, []);

  const handlePrefetch = useCallback(
    (nextPath: string) => {
      const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
      router.prefetch(normalized);
    },
    [router]
  );

  const handleNavigate = useCallback(
    (nextPath: string) => {
      const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
      const normalizedClean = normalized.split('?')[0];
      if (normalizedClean === pathname && !normalized.includes('?')) {
        return;
      }
      setPendingPath(normalizedClean);
      startTransition(() => {
        router.push(normalized);
      });
    },
    [pathname, router]
  );

  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      setPendingPath(null);
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [pathname]);

  useEffect(() => {
    if (!isPending && pendingPath && pendingPath === pathname) {
      setPendingPath(null);
    }
  }, [isPending, pendingPath, pathname]);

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

  const isNavigating = isPending || (pendingPath !== null && pendingPath !== pathname);
  const activePath = pendingPath ?? pathname;
  const resolvedPageTitle =
    pageTitle ??
    (titleOverride && titleOverride.path === activePath
      ? titleOverride.title
      : defaultPageTitle && activePath === pathname && !titleOverride
      ? defaultPageTitle
      : resolvePageTitleFromPath(activePath));

  const contextValue = useMemo(
    () => ({ setPageTitle, navigate: handleNavigate, isNavigating, pendingPath }),
    [setPageTitle, handleNavigate, isNavigating, pendingPath]
  );

  const navStatusValue = useMemo(
    () => ({ isNavigating, pendingPath, navigate: handleNavigate }),
    [isNavigating, pendingPath, handleNavigate]
  );

  return (
    <PageShellContext.Provider value={contextValue}>
      <NavigationStatusProvider value={navStatusValue}>
        <AppLayout
          currentPath={activePath}
          onNavigate={handleNavigate}
          onPrefetch={handlePrefetch}
          isNavigating={isNavigating}
          pendingPath={pendingPath}
          pageTitle={resolvedPageTitle}
          fallbackUser={serverUser}
        >
          {children}
        </AppLayout>
      </NavigationStatusProvider>
    </PageShellContext.Provider>
  );
}
