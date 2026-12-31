import React, { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Bell,
  BellRing,
  BookOpen,
  Boxes,
  Building2,
  CalendarClock,
  ClipboardCheck,
  ClipboardList,
  CreditCard,
  Download,
  FileSpreadsheet,
  FileText,
  FolderTree,
  KeyRound,
  Landmark,
  Layers,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Package,
  PlusSquare,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Store,
  TrendingUp,
  UserCheck,
  Users,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { useAuth, type AuthUser, type ShopSettings } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { useOnlineStatus, usePWAInstall } from '../lib/usePWAInstall.ts';
import { InlineLoader, RouteProgressBar } from './Loaders.tsx';
import { NotificationBell } from './NotificationBell.tsx';

interface NavItem {
  label: string;
  path: string;
  icon: React.ComponentType<{ className?: string }>;
  matchPrefix?: string[];
  excludePaths?: string[];
}

const OWNER_NAV: Array<{ section: string; items: NavItem[] }> = [
  {
    section: 'Operations',
    items: [
      { label: 'Overview', path: '/owner/dashboard', icon: LayoutDashboard },
      { label: 'Shops', path: '/owner/shops', icon: Store },
      { label: 'Point of Sale', path: '/owner/pos', icon: ShoppingCart },
      { label: 'Orders', path: '/owner/orders', icon: Receipt, matchPrefix: ['/owner/orders/'] },
      { label: 'Invoices', path: '/owner/invoices', icon: FileText, matchPrefix: ['/owner/invoices/', '/owner/payment-receipts'] },
      { label: 'Returns', path: '/owner/returns', icon: RotateCcw },
    ],
  },
  {
    section: 'Catalog & Stock',
    items: [
      {
        label: 'Products',
        path: '/owner/products',
        icon: Package,
        matchPrefix: ['/owner/products/'],
      },
      { label: 'Categories', path: '/owner/categories', icon: FolderTree },
      { label: 'Inventory', path: '/owner/inventory', icon: Boxes },
      { label: 'Stock Batches', path: '/owner/inventory/batches', icon: Layers },
      { label: 'Expiry Monitor', path: '/owner/inventory/expiry', icon: CalendarClock },
      { label: 'Reorder Suggestions', path: '/owner/inventory/reorder', icon: RefreshCw },
      {
        label: 'Stock Counts',
        path: '/owner/inventory/stock-counts',
        icon: ClipboardCheck,
        matchPrefix: ['/owner/inventory/stock-counts/'],
      },
      { label: 'Stock Adjustment', path: '/owner/inventory/adjust', icon: SlidersHorizontal },
      { label: 'Stock Movements', path: '/owner/inventory/movements', icon: ClipboardList },
      {
        label: 'Stock Purchases',
        path: '/owner/purchases',
        icon: ShoppingBag,
        matchPrefix: ['/owner/purchases/'],
      },
      {
        label: 'Suppliers',
        path: '/owner/suppliers',
        icon: Building2,
        matchPrefix: ['/owner/suppliers/'],
        excludePaths: ['/owner/suppliers/reports'],
      },
      { label: 'Supplier Reports', path: '/owner/suppliers/reports', icon: FileSpreadsheet },
    ],
  },
  {
    section: 'Customers & Team',
    items: [
      {
        label: 'Customers',
        path: '/owner/customers',
        icon: Users,
        matchPrefix: ['/owner/customers/'],
        excludePaths: ['/owner/customers/reports'],
      },
      { label: 'Customer Reports', path: '/owner/customers/reports', icon: BarChart3 },
      { label: 'Shopkeepers', path: '/owner/sellers', icon: UserCheck },
    ],
  },
  {
    section: 'Accounting & Finance',
    items: [
      { label: 'Accounting Overview', path: '/owner/accounting', icon: Scale },
      { label: 'Expenses & Categories', path: '/owner/expenses', icon: CreditCard },
      {
        label: 'Profit & Loss',
        path: '/owner/accounting/profit-loss',
        icon: TrendingUp,
        matchPrefix: ['/owner/reports/profit-loss'],
      },
      { label: 'Cash Flow', path: '/owner/accounting/cash-flow', icon: ArrowLeftRight },
      { label: 'Cash & Bank', path: '/owner/accounting/cash-bank', icon: Landmark },
      { label: 'Receivables', path: '/owner/accounting/receivables', icon: Wallet },
      { label: 'Supplier Payables', path: '/owner/accounting/payables', icon: Building2 },
      { label: 'Chart of Accounts', path: '/owner/accounting/accounts', icon: BookOpen },
      { label: 'Journal Entries', path: '/owner/accounting/journal-entries', icon: FileSpreadsheet },
      { label: 'Ledger Health', path: '/owner/accounting/health', icon: ShieldCheck },
    ],
  },
  {
    section: 'Analytics & Control',
    items: [
      {
        label: 'Shopkeeper Analytics',
        path: '/owner/analytics/sellers',
        icon: UserCheck,
        matchPrefix: ['/owner/analytics/sellers/'],
      },
      { label: 'Product Analytics', path: '/owner/analytics/products', icon: Package },
      { label: 'Inventory Analytics', path: '/owner/analytics/inventory', icon: Boxes },
      {
        label: 'Reports Center',
        path: '/owner/reports',
        icon: BarChart3,
        matchPrefix: ['/owner/reports/'],
      },
      { label: 'Activity Logs', path: '/owner/activity-logs', icon: Activity },
      { label: 'Notifications', path: '/owner/notifications', icon: Bell },
      {
        label: 'Alerts & Automation',
        path: '/owner/automation',
        icon: Zap,
      },
      {
        label: 'System Settings',
        path: '/owner/settings',
        icon: Settings,
        matchPrefix: ['/owner/settings/'],
      },
    ],
  },
];

const SELLER_NAV: Array<{ section: string; items: NavItem[] }> = [
  {
    section: 'Counter Workspace',
    items: [
      { label: 'Branch Dashboard', path: '/seller/dashboard', icon: LayoutDashboard },
      { label: 'New Sale (POS)', path: '/seller/pos', icon: PlusSquare },
      {
        label: 'Orders',
        path: '/seller/orders',
        icon: Receipt,
        matchPrefix: ['/seller/orders/'],
      },
      {
        label: 'Invoices & Receipts',
        path: '/seller/invoices',
        icon: FileText,
        matchPrefix: ['/seller/invoices/', '/seller/payment-receipts'],
      },
      {
        label: 'Customer Returns',
        path: '/seller/returns',
        icon: RotateCcw,
        matchPrefix: ['/seller/returns/'],
      },
    ],
  },
  {
    section: 'Branch Catalog & Stock',
    items: [
      {
        label: 'Products',
        path: '/seller/products',
        icon: Package,
        matchPrefix: ['/seller/products/'],
      },
      { label: 'Categories', path: '/seller/categories', icon: FolderTree },
      { label: 'Inventory', path: '/seller/inventory', icon: Boxes },
      { label: 'Stock Batches', path: '/seller/inventory/batches', icon: Layers },
      { label: 'Expiry Monitor', path: '/seller/inventory/expiry', icon: CalendarClock },
      { label: 'Reorder Suggestions', path: '/seller/inventory/reorder', icon: RefreshCw },
      {
        label: 'Stock Counts',
        path: '/seller/inventory/stock-counts',
        icon: ClipboardCheck,
        matchPrefix: ['/seller/inventory/stock-counts/'],
      },
      { label: 'Stock Adjustment', path: '/seller/inventory/adjust', icon: SlidersHorizontal },
      { label: 'Stock Movements', path: '/seller/inventory/movements', icon: ClipboardList },
      {
        label: 'Stock Purchases',
        path: '/seller/purchases',
        icon: ShoppingBag,
        matchPrefix: ['/seller/purchases/'],
      },
      {
        label: 'Suppliers',
        path: '/seller/suppliers',
        icon: Building2,
        matchPrefix: ['/seller/suppliers/'],
      },
    ],
  },
  {
    section: 'Customers & Expenses',
    items: [
      {
        label: 'Customers',
        path: '/seller/customers',
        icon: Users,
        matchPrefix: ['/seller/customers/'],
      },
      { label: 'Branch Expenses', path: '/seller/expenses', icon: CreditCard },
    ],
  },
  {
    section: 'Branch Reports & Alerts',
    items: [
      {
        label: 'Branch Reports',
        path: '/seller/reports',
        icon: BarChart3,
        matchPrefix: ['/seller/reports/'],
      },
      { label: 'Activity Logs', path: '/seller/activity-logs', icon: Activity },
      { label: 'Notifications', path: '/seller/notifications', icon: Bell },
      { label: 'Invoice Settings', path: '/seller/settings/invoice', icon: FileText },
      { label: 'Alert Preferences', path: '/seller/settings/notifications', icon: BellRing },
    ],
  },
];

// Persist sidebar scroll position across mounts, mobile drawer toggles, or full reloads
const sidebarScrollMemory = new Map<string, number>();

function readSavedSidebarScroll(storageKey: string): number {
  const inMemory = sidebarScrollMemory.get(storageKey);
  if (typeof inMemory === 'number' && Number.isFinite(inMemory)) {
    return inMemory;
  }
  if (typeof window !== 'undefined') {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 0) {
          sidebarScrollMemory.set(storageKey, parsed);
          return parsed;
        }
      }
    } catch {
      // ignore storage access issues
    }
  }
  return 0;
}

function saveSidebarScroll(storageKey: string, top: number) {
  sidebarScrollMemory.set(storageKey, top);
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(storageKey, String(Math.round(top)));
    } catch {
      // ignore storage quota errors
    }
  }
}

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="h-3.5 w-3.5" />
        <span className="sm:hidden">Install</span>
        <span className="hidden sm:inline">Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 sm:px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          <span className="sm:hidden">Install</span>
          <span className="hidden sm:inline">Install App</span>
        </button>
        {showIOSGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Install VelaCore on iOS"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setShowIOSGuide(false);
            }}
          >
            <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 sm:p-6 shadow-lg">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Install VelaCore on iOS
              </h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                1. Tap the <strong>Share</strong> button in Safari.<br />
                2. Scroll down and select <strong>Add to Home Screen</strong>.
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-lg bg-slate-900 py-2 text-sm font-medium text-white hover:bg-slate-800"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;
  return (
    <div className="no-print fixed bottom-16 lg:bottom-4 left-3 right-3 sm:right-auto sm:left-4 sm:max-w-md z-50 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 shadow-sm">
      <span>Network disconnected — live database operations require connectivity.</span>
    </div>
  );
};

interface SidebarPanelProps {
  activeUser: AuthUser;
  settings: ShopSettings | null;
  activeBranchLabel: string;
  currentPath: string;
  pendingPath?: string | null;
  isNavigating?: boolean;
  navGroups: Array<{ section: string; items: NavItem[] }>;
  onNavigate: (path: string) => void;
  onPrefetch?: (path: string) => void;
  onCloseMobile?: () => void;
  onLogout: () => void;
  variant: 'desktop' | 'mobile';
}

const SidebarPanel: React.FC<SidebarPanelProps> = memo(
  ({
    activeUser,
    settings,
    activeBranchLabel,
    currentPath,
    pendingPath = null,
    isNavigating = false,
    navGroups,
    onNavigate,
    onPrefetch,
    onCloseMobile,
    onLogout,
    variant,
  }) => {
    const isOwner = activeUser.role === 'owner';
    const navRef = useRef<HTMLElement | null>(null);
    const scrollStorageKey = `velacore_sidebar_scroll_${activeUser.role}_${variant}`;

    useLayoutEffect(() => {
      const navEl = navRef.current;
      if (!navEl) return;
      const savedTop = readSavedSidebarScroll(scrollStorageKey);
      if (savedTop > 0 && Math.abs(navEl.scrollTop - savedTop) > 1) {
        navEl.scrollTop = savedTop;
      }
    }, [scrollStorageKey]);

    const handleNavScroll = (e: React.UIEvent<HTMLElement>) => {
      saveSidebarScroll(scrollStorageKey, e.currentTarget.scrollTop);
    };

    const isItemActive = (item: NavItem) => {
      if (currentPath === item.path) return true;
      if (item.excludePaths?.includes(currentPath)) return false;
      if (item.matchPrefix) {
        return item.matchPrefix.some((p) => currentPath.startsWith(p));
      }
      return false;
    };

    return (
      <div className="flex h-full flex-col bg-white border-r border-slate-200">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate(isOwner ? '/owner/dashboard' : '/seller/dashboard')}
            onMouseEnter={() => onPrefetch?.(isOwner ? '/owner/dashboard' : '/seller/dashboard')}
            className="flex items-center gap-2.5 text-left"
          >
            {settings?.shopLogoUrl ? (
              <img
                src={settings.shopLogoUrl}
                alt={settings.shopName}
                referrerPolicy="no-referrer"
                className="h-8 w-8 rounded-lg object-cover border border-slate-200"
              />
            ) : (
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-700 text-white font-display font-bold text-sm">
                V
              </div>
            )}
            <div className="min-w-0">
              <div className="font-display text-sm font-bold tracking-tight text-slate-900 truncate">
                {settings?.appName || 'VelaCore'}
              </div>
              <div className="text-xs text-slate-500 truncate max-w-[155px]">
                {activeBranchLabel}
              </div>
            </div>
          </button>
          {onCloseMobile ? (
            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              aria-label="Close navigation"
            >
              <X className="h-5 w-5" />
            </button>
          ) : null}
        </div>

        <nav
          ref={navRef}
          onScroll={handleNavScroll}
          aria-label="Primary navigation"
          className="flex-1 overflow-y-auto overscroll-contain px-3 py-4 space-y-5"
        >
          {navGroups.map((group) => (
            <div key={group.section}>
              <div className="px-3 mb-1.5 text-xs font-medium text-slate-500">
                {group.section}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const active = isItemActive(item);
                  const isPendingItem = Boolean(isNavigating && pendingPath === item.path);
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.path}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onMouseEnter={() => onPrefetch?.(item.path)}
                      onFocus={() => onPrefetch?.(item.path)}
                      onClick={() => onNavigate(item.path)}
                      className={`w-full flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                        active
                          ? 'bg-blue-50 text-blue-700'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`h-4 w-4 shrink-0 ${
                            active ? 'text-blue-700' : 'text-slate-400'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {isPendingItem && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-slate-200 p-3 shrink-0">
          <div className="px-2 py-1.5 mb-2">
            <div className="text-sm font-medium text-slate-900 truncate">{activeUser.fullName}</div>
            <div className="text-xs text-slate-500 truncate">
              {activeUser.role === 'owner' ? 'Shop Owner' : 'Shopkeeper'} · @{activeUser.username}
            </div>
          </div>
          <button
            type="button"
            onMouseEnter={() =>
              onPrefetch?.(isOwner ? '/owner/account/password' : '/seller/account/password')
            }
            onClick={() =>
              onNavigate(isOwner ? '/owner/account/password' : '/seller/account/password')
            }
            className={`w-full flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors mb-1 ${
              currentPath.endsWith('/account/password')
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <KeyRound
              className={`h-4 w-4 ${
                currentPath.endsWith('/account/password') ? 'text-blue-700' : 'text-slate-400'
              }`}
            />
            <span>Change Password</span>
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition-colors"
          >
            <LogOut className="h-4 w-4 text-slate-400" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    );
  }
);
SidebarPanel.displayName = 'SidebarPanel';

interface LayoutProps {
  currentPath: string;
  onNavigate: (path: string) => void;
  onPrefetch?: (path: string) => void;
  isNavigating?: boolean;
  pendingPath?: string | null;
  pageTitle: string;
  fallbackUser?: AuthUser | null;
  children: React.ReactNode;
}

export const AppLayout: React.FC<LayoutProps> = ({
  currentPath,
  onNavigate,
  onPrefetch,
  isNavigating = false,
  pendingPath = null,
  pageTitle,
  fallbackUser = null,
  children,
}) => {
  const { user, settings, logout } = useAuth();
  const { shops, selectedShopId, selectedShop, scopeVersion, setSelectedShopId, loadingShops } =
    useShopScope();
  const activeUser = user ?? fallbackUser;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [quickSearch, setQuickSearch] = useState('');

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  if (!activeUser) return null;

  const isOwner = activeUser.role === 'owner';
  const navGroups = isOwner ? OWNER_NAV : SELLER_NAV;
  const activeBranchLabel = isOwner
    ? selectedShop
      ? `${selectedShop.code} · ${selectedShop.name}`
      : 'All Shops Combined'
    : activeUser.assignedShopName
      ? `${activeUser.assignedShopCode || 'BRANCH'} · ${activeUser.assignedShopName}`
      : settings?.shopName || 'Assigned Branch';

  const handleQuickSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickSearch.trim();
    if (!q) return;
    const upper = q.toUpperCase();
    if (upper.startsWith('INV-')) {
      onNavigate(`${isOwner ? '/owner/invoices' : '/seller/invoices'}?q=${encodeURIComponent(q)}`);
    } else if (upper.startsWith('RCP-')) {
      onNavigate(isOwner ? '/owner/payment-receipts' : '/seller/payment-receipts');
    } else if (upper.startsWith('VEL-')) {
      if (isOwner) {
        onNavigate(`/owner/orders?q=${encodeURIComponent(q)}`);
      } else {
        onNavigate(`/seller/returns?q=${encodeURIComponent(q)}`);
      }
    } else if (isOwner) {
      onNavigate(`/owner/products?q=${encodeURIComponent(q)}`);
    } else {
      onNavigate(`/seller/pos?q=${encodeURIComponent(q)}`);
    }
    setQuickSearch('');
  };

  const handleNavClick = (path: string) => {
    setMobileMenuOpen(false);
    onNavigate(path);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-blue-700 focus:px-3 focus:py-2 focus:text-xs focus:font-semibold focus:text-white"
      >
        Skip to main content
      </a>

      {/* Desktop Sidebar — stays mounted and preserves scroll position across section changes */}
      <aside className="no-print hidden lg:block w-64 shrink-0 sticky top-0 h-screen">
        <SidebarPanel
          activeUser={activeUser}
          settings={settings}
          activeBranchLabel={activeBranchLabel}
          currentPath={currentPath}
          pendingPath={pendingPath}
          isNavigating={isNavigating}
          navGroups={navGroups}
          onNavigate={handleNavClick}
          onPrefetch={onPrefetch}
          onLogout={logout}
          variant="desktop"
        />
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
          className="no-print fixed inset-0 z-50 lg:hidden flex"
        >
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] h-full">
            <SidebarPanel
              activeUser={activeUser}
              settings={settings}
              activeBranchLabel={activeBranchLabel}
              currentPath={currentPath}
              pendingPath={pendingPath}
              isNavigating={isNavigating}
              navGroups={navGroups}
              onNavigate={handleNavClick}
              onPrefetch={onPrefetch}
              onCloseMobile={() => setMobileMenuOpen(false)}
              onLogout={logout}
              variant="mobile"
            />
          </div>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="no-print sticky top-0 z-40 flex items-center justify-between gap-2 sm:gap-4 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 py-3">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden shrink-0 rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="font-display text-base sm:text-lg font-semibold text-slate-900 truncate">
              {pageTitle}
            </h1>
            {isNavigating && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 shrink-0">
                <InlineLoader label="Loading..." size="sm" className="text-blue-700" />
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            {isOwner ? (
              <div className="flex items-center gap-1 sm:gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2 sm:px-2.5 py-1.5 max-w-[115px] sm:max-w-[230px] min-w-0">
                <Store className="h-3.5 w-3.5 text-blue-700 shrink-0" />
                <label htmlFor="owner-branch-switcher" className="sr-only">
                  Active branch scope
                </label>
                <select
                  id="owner-branch-switcher"
                  value={selectedShopId === 'all' ? 'all' : String(selectedShopId)}
                  disabled={loadingShops && shops.length === 0}
                  onChange={(e) => {
                    const v = e.target.value;
                    setSelectedShopId(v === 'all' ? 'all' : Number(v));
                  }}
                  className="bg-transparent text-xs font-medium text-slate-800 focus:outline-none w-full min-w-0 truncate cursor-pointer"
                >
                  <option value="all">All Shops Combined</option>
                  {shops.map((shop) => (
                    <option key={shop.id} value={String(shop.id)}>
                      {shop.code} · {shop.name}
                      {shop.city ? ` (${shop.city})` : ''}
                      {shop.status !== 'active' ? ` [${shop.status}]` : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div
                className="hidden sm:flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 max-w-[210px]"
                title={activeBranchLabel}
              >
                <Store className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                <span className="truncate">{activeBranchLabel}</span>
              </div>
            )}
            <form onSubmit={handleQuickSearch} className="hidden xl:flex items-center relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                aria-label="Quick search invoice, SKU, or product"
                placeholder="Search invoice, SKU, product..."
                className="w-52 rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none"
              />
            </form>
            <NotificationBell
              isOwner={isOwner}
              currentPath={currentPath}
              onNavigate={handleNavClick}
            />
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => handleNavClick(isOwner ? '/owner/pos' : '/seller/pos')}
              onMouseEnter={() => onPrefetch?.(isOwner ? '/owner/pos' : '/seller/pos')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              {isNavigating && pendingPath?.endsWith('/pos') ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShoppingCart className="h-3.5 w-3.5" />
              )}
              <span>
                {isNavigating && pendingPath?.endsWith('/pos') ? (
                  'Opening...'
                ) : (
                  <>
                    <span className="max-[400px]:hidden">New&nbsp;</span>
                    <span>Sale</span>
                  </>
                )}
              </span>
            </button>
          </div>
        </header>

        <RouteProgressBar active={isNavigating} />

        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto pb-20 lg:pb-8 focus:outline-none"
        >
          <div key={`scope-${scopeVersion}`}>{children}</div>
        </main>

        {/* Mobile Bottom Quick Bar */}
        <nav aria-label="Mobile quick actions" className="no-print lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 flex items-center justify-around py-1.5 px-2">
          <button
            type="button"
            onClick={() => handleNavClick(isOwner ? '/owner/dashboard' : '/seller/dashboard')}
            className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-medium ${
              currentPath.endsWith('/dashboard') ? 'text-blue-700' : 'text-slate-500'
            }`}
          >
            <LayoutDashboard className="h-4 w-4" />
            <span>Home</span>
          </button>
          <button
            type="button"
            onClick={() => handleNavClick(isOwner ? '/owner/pos' : '/seller/pos')}
            className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-medium ${
              currentPath.endsWith('/pos') ? 'text-blue-700' : 'text-slate-500'
            }`}
          >
            <ShoppingCart className="h-4 w-4" />
            <span>POS</span>
          </button>
          <button
            type="button"
            onClick={() => handleNavClick(isOwner ? '/owner/orders' : '/seller/orders')}
            className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-medium ${
              currentPath.includes('/orders') ? 'text-blue-700' : 'text-slate-500'
            }`}
          >
            <Receipt className="h-4 w-4" />
            <span>Orders</span>
          </button>
          <button
            type="button"
            onClick={() => handleNavClick(isOwner ? '/owner/returns' : '/seller/returns')}
            className={`flex flex-col items-center gap-0.5 px-3 py-1 text-[11px] font-medium ${
              currentPath.includes('/returns') ? 'text-blue-700' : 'text-slate-500'
            }`}
          >
            <RotateCcw className="h-4 w-4" />
            <span>Returns</span>
          </button>
        </nav>
      </div>

      <OfflineIndicator />
    </div>
  );
};
