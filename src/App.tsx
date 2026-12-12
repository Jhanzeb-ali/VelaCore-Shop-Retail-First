import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { AppLayout } from './components/Layout.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { ChangePasswordPage } from './pages/ChangePasswordPage.tsx';
import { UnauthorizedPage } from './pages/UnauthorizedPage.tsx';
import type { ReportCategoryId } from './components/ReportFilterBar.tsx';
import { SETTINGS_SECTIONS, type SettingsSectionId } from './components/settings/types.ts';

const OwnerDashboardPage = lazy(() =>
  import('./pages/OwnerDashboardPage.tsx').then((m) => ({ default: m.OwnerDashboardPage }))
);
const SellerDashboardPage = lazy(() =>
  import('./pages/SellerDashboardPage.tsx').then((m) => ({ default: m.SellerDashboardPage }))
);
const POSPage = lazy(() =>
  import('./pages/POSPage.tsx').then((m) => ({ default: m.POSPage }))
);
const OrdersPage = lazy(() =>
  import('./pages/OrdersPage.tsx').then((m) => ({ default: m.OrdersPage }))
);
const OrderDetailPage = lazy(() =>
  import('./pages/OrderDetailPage.tsx').then((m) => ({ default: m.OrderDetailPage }))
);
const InvoicesPage = lazy(() =>
  import('./pages/InvoicesPage.tsx').then((m) => ({ default: m.InvoicesPage }))
);
const InvoicePreviewPage = lazy(() =>
  import('./pages/InvoicePreviewPage.tsx').then((m) => ({ default: m.InvoicePreviewPage }))
);
const PaymentReceiptsPage = lazy(() =>
  import('./pages/PaymentReceiptsPage.tsx').then((m) => ({ default: m.PaymentReceiptsPage }))
);
const ReturnsPage = lazy(() =>
  import('./pages/ReturnsPage.tsx').then((m) => ({ default: m.ReturnsPage }))
);
const ReturnReceiptPage = lazy(() =>
  import('./pages/ReturnReceiptPage.tsx').then((m) => ({ default: m.ReturnReceiptPage }))
);
const ProductsPage = lazy(() =>
  import('./pages/ProductsPage.tsx').then((m) => ({ default: m.ProductsPage }))
);
const ProductFormPage = lazy(() =>
  import('./pages/ProductFormPage.tsx').then((m) => ({ default: m.ProductFormPage }))
);
const ProductDetailPage = lazy(() =>
  import('./pages/ProductDetailPage.tsx').then((m) => ({ default: m.ProductDetailPage }))
);
const CategoriesPage = lazy(() =>
  import('./pages/CategoriesPage.tsx').then((m) => ({ default: m.CategoriesPage }))
);
const InventoryPage = lazy(() =>
  import('./pages/InventoryPage.tsx').then((m) => ({ default: m.InventoryPage }))
);
const InventoryMovementsPage = lazy(() =>
  import('./pages/InventoryMovementsPage.tsx').then((m) => ({ default: m.InventoryMovementsPage }))
);
const StockAdjustmentPage = lazy(() =>
  import('./pages/StockAdjustmentPage.tsx').then((m) => ({ default: m.StockAdjustmentPage }))
);
const InventoryBatchesPage = lazy(() =>
  import('./pages/InventoryBatchesPage.tsx').then((m) => ({ default: m.InventoryBatchesPage }))
);
const ExpiryManagementPage = lazy(() =>
  import('./pages/ExpiryManagementPage.tsx').then((m) => ({ default: m.ExpiryManagementPage }))
);
const ReorderSuggestionsPage = lazy(() =>
  import('./pages/ReorderSuggestionsPage.tsx').then((m) => ({ default: m.ReorderSuggestionsPage }))
);
const StockCountsPage = lazy(() =>
  import('./pages/StockCountsPage.tsx').then((m) => ({ default: m.StockCountsPage }))
);
const StockCountDetailPage = lazy(() =>
  import('./pages/StockCountDetailPage.tsx').then((m) => ({ default: m.StockCountDetailPage }))
);
const SuppliersPage = lazy(() =>
  import('./pages/SuppliersPage.tsx').then((m) => ({ default: m.SuppliersPage }))
);
const SupplierDetailPage = lazy(() =>
  import('./pages/SupplierDetailPage.tsx').then((m) => ({ default: m.SupplierDetailPage }))
);
const SupplierReportsPage = lazy(() =>
  import('./pages/SupplierReportsPage.tsx').then((m) => ({ default: m.SupplierReportsPage }))
);
const StockPurchasesPage = lazy(() =>
  import('./pages/StockPurchasesPage.tsx').then((m) => ({ default: m.StockPurchasesPage }))
);
const PurchaseFormPage = lazy(() =>
  import('./pages/PurchaseFormPage.tsx').then((m) => ({ default: m.PurchaseFormPage }))
);
const PurchaseDetailPage = lazy(() =>
  import('./pages/PurchaseDetailPage.tsx').then((m) => ({ default: m.PurchaseDetailPage }))
);
const CustomersPage = lazy(() =>
  import('./pages/CustomersPage.tsx').then((m) => ({ default: m.CustomersPage }))
);
const CustomerDetailPage = lazy(() =>
  import('./pages/CustomerDetailPage.tsx').then((m) => ({ default: m.CustomerDetailPage }))
);
const CustomerReportsPage = lazy(() =>
  import('./pages/CustomerReportsPage.tsx').then((m) => ({ default: m.CustomerReportsPage }))
);
const ReportsHubPage = lazy(() =>
  import('./pages/ReportsHubPage.tsx').then((m) => ({ default: m.ReportsHubPage }))
);
const ExpensesPage = lazy(() =>
  import('./pages/ExpensesPage.tsx').then((m) => ({ default: m.ExpensesPage }))
);
const AccountingOverviewPage = lazy(() =>
  import('./pages/AccountingOverviewPage.tsx').then((m) => ({ default: m.AccountingOverviewPage }))
);
const ProfitLossStatementPage = lazy(() =>
  import('./pages/FinancialStatementsPage.tsx').then((m) => ({ default: m.ProfitLossStatementPage }))
);
const CashFlowStatementPage = lazy(() =>
  import('./pages/FinancialStatementsPage.tsx').then((m) => ({ default: m.CashFlowStatementPage }))
);
const CashBankPage = lazy(() =>
  import('./pages/CashBankReceivablesPayablesPage.tsx').then((m) => ({ default: m.CashBankPage }))
);
const ReceivablesPage = lazy(() =>
  import('./pages/CashBankReceivablesPayablesPage.tsx').then((m) => ({ default: m.ReceivablesPage }))
);
const PayablesPage = lazy(() =>
  import('./pages/CashBankReceivablesPayablesPage.tsx').then((m) => ({ default: m.PayablesPage }))
);
const ChartOfAccountsPage = lazy(() =>
  import('./pages/LedgerAndHealthPage.tsx').then((m) => ({ default: m.ChartOfAccountsPage }))
);
const JournalEntriesPage = lazy(() =>
  import('./pages/LedgerAndHealthPage.tsx').then((m) => ({ default: m.JournalEntriesPage }))
);
const AccountingHealthPage = lazy(() =>
  import('./pages/LedgerAndHealthPage.tsx').then((m) => ({ default: m.AccountingHealthPage }))
);
const SellersPage = lazy(() =>
  import('./pages/SellersPage.tsx').then((m) => ({ default: m.SellersPage }))
);
const SellerAnalyticsPage = lazy(() =>
  import('./pages/SellerAnalyticsPage.tsx').then((m) => ({ default: m.SellerAnalyticsPage }))
);
const ProductAnalyticsPage = lazy(() =>
  import('./pages/ProductAnalyticsPage.tsx').then((m) => ({ default: m.ProductAnalyticsPage }))
);
const InventoryAnalyticsPage = lazy(() =>
  import('./pages/InventoryAnalyticsPage.tsx').then((m) => ({ default: m.InventoryAnalyticsPage }))
);
const ActivityLogsPage = lazy(() =>
  import('./pages/ActivityLogsPage.tsx').then((m) => ({ default: m.ActivityLogsPage }))
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage.tsx').then((m) => ({ default: m.SettingsPage }))
);
const NotificationsPage = lazy(() =>
  import('./pages/NotificationsPage.tsx').then((m) => ({ default: m.NotificationsPage }))
);
const NotificationSettingsPage = lazy(() =>
  import('./pages/NotificationSettingsPage.tsx').then((m) => ({
    default: m.NotificationSettingsPage,
  }))
);

const PageSuspenseFallback: React.FC = () => (
  <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
    <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-slate-200 border-t-blue-700" />
    <div className="mt-3 text-xs font-medium text-slate-500">Loading workspace module...</div>
  </div>
);

function getCurrentUrl() {
  return `${window.location.pathname}${window.location.search}`;
}

function parseRoute(fullUrl: string) {
  const [rawPath, rawSearch = ''] = fullUrl.split('?');
  const pathname = rawPath === '/' ? '/' : rawPath.replace(/\/+$/, '');
  const searchParams = new URLSearchParams(rawSearch);
  return { pathname, searchParams };
}

function matchNumericId(pathname: string, prefix: string): number | null {
  if (!pathname.startsWith(prefix)) return null;
  const rest = pathname.slice(prefix.length);
  if (!/^\d+$/.test(rest)) return null;
  return Number(rest);
}

const RouterShell: React.FC = () => {
  const { user, loading } = useAuth();
  const [currentUrl, setCurrentUrl] = useState<string>(() => getCurrentUrl());

  const navigate = useCallback((nextPath: string) => {
    const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
    if (normalized !== getCurrentUrl()) {
      window.history.pushState({}, '', normalized);
    }
    setCurrentUrl(normalized);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setCurrentUrl(getCurrentUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const { pathname, searchParams } = parseRoute(currentUrl);
  const queryText = searchParams.get('q') || '';
  const flaggedOnly = searchParams.get('flaggedOnly') === '1' || searchParams.get('flagged') === 'true';

  useEffect(() => {
    if (loading) return;
    if (!user) {
      if (pathname !== '/login') {
        window.history.replaceState({}, '', '/login');
        setCurrentUrl('/login');
      }
      return;
    }

    const defaultHome = user.role === 'owner' ? '/owner/dashboard' : '/seller/dashboard';
    if (pathname === '/' || pathname === '/login') {
      window.history.replaceState({}, '', defaultHome);
      setCurrentUrl(defaultHome);
      return;
    }

    if (user.role === 'owner' && pathname.startsWith('/seller')) {
      window.history.replaceState({}, '', '/owner/dashboard');
      setCurrentUrl('/owner/dashboard');
    }
  }, [loading, user, pathname]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="rounded-xl border border-slate-200 bg-white px-8 py-6 text-center shadow-xs">
          <div className="mx-auto mb-3 h-9 w-9 rounded-lg bg-blue-700 text-white font-display font-bold flex items-center justify-center">
            V
          </div>
          <div className="font-display text-sm font-semibold text-slate-900">VelaCore POS</div>
          <div className="mt-1 text-xs text-slate-500">Verifying shop session...</div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <LoginPage
        onSuccess={(role) => {
          navigate(role === 'owner' ? '/owner/dashboard' : '/seller/dashboard');
        }}
      />
    );
  }

  const isOwner = user.role === 'owner';
  const homePath = isOwner ? '/owner/dashboard' : '/seller/dashboard';

  // Enforce mandatory password change before accessing shop operations
  if (user.mustChangePassword) {
    return (
      <ChangePasswordPage
        forced
        onComplete={() => {
          navigate(homePath);
        }}
      />
    );
  }

  // Seller visiting owner-only paths gets explicit 403 Unauthorized screen
  if (!isOwner && pathname.startsWith('/owner')) {
    return (
      <AppLayout currentPath={pathname} onNavigate={navigate} pageTitle="Access Restricted">
        <UnauthorizedPage homePath={homePath} onNavigate={navigate} />
      </AppLayout>
    );
  }

  let pageTitle = isOwner ? 'Owner Overview' : 'Seller Counter';
  let content: React.ReactNode = null;

  if (pathname === '/change-password') {
    pageTitle = 'Change Password';
    content = <ChangePasswordPage />;
  } else if (isOwner) {
    const productDetailId = matchNumericId(pathname, '/owner/products/');
    const purchaseDetailId = matchNumericId(pathname, '/owner/purchases/');
    const purchaseEditMatch = pathname.match(/^\/owner\/purchases\/(\d+)\/edit$/);
    const purchaseEditId = purchaseEditMatch ? Number(purchaseEditMatch[1]) : null;
    const orderDetailId = matchNumericId(pathname, '/owner/orders/');
    const invoiceDetailId = matchNumericId(pathname, '/owner/invoices/');
    const receiptDetailId = matchNumericId(pathname, '/owner/payment-receipts/');
    const returnDetailId = matchNumericId(pathname, '/owner/returns/');
    const customerDetailId = matchNumericId(pathname, '/owner/customers/');
    const supplierDetailId = matchNumericId(pathname, '/owner/suppliers/');
    const sellerAnalyticsId = matchNumericId(pathname, '/owner/analytics/sellers/');
    const stockCountDetailId = matchNumericId(pathname, '/owner/inventory/stock-counts/');
    const initialAdjustProductId = Number(searchParams.get('productId') || '') || undefined;
    const rawStockFilter = searchParams.get('stock') || 'all';
    const initialStockFilter = (['all', 'in', 'low', 'out'].includes(rawStockFilter)
      ? rawStockFilter
      : 'all') as 'all' | 'in' | 'low' | 'out';
    const initialPurchaseSupplierId = Number(searchParams.get('supplierId') || '') || undefined;
    const initialPurchaseItemsParam = searchParams.get('items') || '';

    if (pathname === '/owner/dashboard') {
      pageTitle = 'Overview Dashboard';
      content = <OwnerDashboardPage onNavigate={navigate} />;
    } else if (pathname === '/owner/analytics/sellers') {
      pageTitle = 'Seller Performance Analytics';
      content = <SellerAnalyticsPage onNavigate={navigate} />;
    } else if (sellerAnalyticsId !== null) {
      pageTitle = 'Seller Performance Detail';
      content = <SellerAnalyticsPage sellerId={sellerAnalyticsId} onNavigate={navigate} />;
    } else if (pathname === '/owner/analytics/products') {
      pageTitle = 'Product Performance Analytics';
      content = <ProductAnalyticsPage onNavigate={navigate} />;
    } else if (pathname === '/owner/analytics/inventory') {
      pageTitle = 'Inventory Valuation & Movement Analytics';
      content = <InventoryAnalyticsPage onNavigate={navigate} />;
    } else if (pathname === '/owner/products') {
      pageTitle = 'Products Catalog';
      content = <ProductsPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (pathname === '/owner/products/new') {
      pageTitle = 'Add New Product';
      content = <ProductFormPage onNavigate={navigate} />;
    } else if (productDetailId !== null) {
      pageTitle = 'Product Details';
      content = <ProductDetailPage productId={productDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/categories') {
      pageTitle = 'Product Categories';
      content = <CategoriesPage />;
    } else if (pathname === '/owner/inventory') {
      pageTitle = 'Inventory Management';
      content = (
        <InventoryPage
          key={initialStockFilter}
          onNavigate={navigate}
          initialStockFilter={initialStockFilter}
        />
      );
    } else if (pathname === '/owner/inventory/batches') {
      pageTitle = 'Batch & Lot Tracking';
      content = <InventoryBatchesPage onNavigate={navigate} />;
    } else if (pathname === '/owner/inventory/expiry') {
      pageTitle = 'Expiry Monitoring & Alerts';
      content = <ExpiryManagementPage onNavigate={navigate} />;
    } else if (pathname === '/owner/inventory/reorder') {
      pageTitle = 'Reorder Suggestions';
      content = <ReorderSuggestionsPage onNavigate={navigate} />;
    } else if (pathname === '/owner/inventory/stock-counts') {
      pageTitle = 'Physical Stock Counts';
      content = <StockCountsPage onNavigate={navigate} />;
    } else if (stockCountDetailId !== null) {
      pageTitle = 'Stock Count Worksheet';
      content = <StockCountDetailPage countId={stockCountDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/inventory/adjust') {
      pageTitle = 'Stock Adjustment';
      content = (
        <StockAdjustmentPage
          key={String(initialAdjustProductId || 'none')}
          onNavigate={navigate}
          initialProductId={initialAdjustProductId}
        />
      );
    } else if (pathname === '/owner/inventory/movements') {
      pageTitle = 'Stock Movement Ledger';
      content = <InventoryMovementsPage onNavigate={navigate} />;
    } else if (pathname === '/owner/suppliers') {
      pageTitle = 'Suppliers';
      content = <SuppliersPage onNavigate={navigate} />;
    } else if (pathname === '/owner/suppliers/reports') {
      pageTitle = 'Supplier Analytics & Reports';
      content = <SupplierReportsPage onNavigate={navigate} />;
    } else if (supplierDetailId !== null) {
      pageTitle = 'Supplier Profile';
      content = <SupplierDetailPage supplierId={supplierDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/purchases') {
      pageTitle = 'Stock Purchases';
      content = <StockPurchasesPage onNavigate={navigate} />;
    } else if (pathname === '/owner/purchases/new') {
      pageTitle = 'New Stock Purchase';
      content = (
        <PurchaseFormPage
          key={`${initialPurchaseSupplierId || ''}-${initialPurchaseItemsParam}`}
          onNavigate={navigate}
          initialSupplierId={initialPurchaseSupplierId}
          initialItemsParam={initialPurchaseItemsParam}
        />
      );
    } else if (purchaseEditId !== null) {
      pageTitle = 'Edit Draft Purchase';
      content = <PurchaseFormPage onNavigate={navigate} purchaseId={purchaseEditId} />;
    } else if (purchaseDetailId !== null) {
      pageTitle = 'Stock Purchase Details';
      content = <PurchaseDetailPage purchaseId={purchaseDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/pos') {
      pageTitle = 'Point of Sale';
      content = <POSPage key={queryText} initialQuery={queryText} onNavigate={navigate} />;
    } else if (pathname === '/owner/orders') {
      pageTitle = 'Sales & Orders';
      content = <OrdersPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (orderDetailId !== null) {
      pageTitle = 'Order & Invoice';
      content = <OrderDetailPage orderId={orderDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/invoices') {
      pageTitle = 'Invoices & Print Archive';
      content = <InvoicesPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (invoiceDetailId !== null) {
      pageTitle = 'Invoice Preview & PDF';
      content = <InvoicePreviewPage invoiceId={invoiceDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/payment-receipts') {
      pageTitle = 'Payment Receipts';
      content = <PaymentReceiptsPage onNavigate={navigate} />;
    } else if (receiptDetailId !== null) {
      pageTitle = 'Payment Receipt';
      content = <PaymentReceiptsPage receiptId={receiptDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/returns') {
      pageTitle = 'Returns & Refunds';
      content = (
        <ReturnsPage
          key={`${queryText}-${flaggedOnly}`}
          onNavigate={navigate}
          initialQuery={queryText}
          initialFlaggedOnly={flaggedOnly}
        />
      );
    } else if (returnDetailId !== null) {
      pageTitle = 'Return Receipt';
      content = <ReturnReceiptPage returnId={returnDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/customers') {
      pageTitle = 'Customer Directory';
      content = <CustomersPage onNavigate={navigate} />;
    } else if (pathname === '/owner/customers/reports') {
      pageTitle = 'Customer CRM Insights & Reports';
      content = <CustomerReportsPage onNavigate={navigate} />;
    } else if (customerDetailId !== null) {
      pageTitle = 'Customer Profile';
      content = <CustomerDetailPage customerId={customerDetailId} onNavigate={navigate} />;
    } else if (pathname === '/owner/reports') {
      pageTitle = 'Reports & Data Export Center';
      content = <ReportsHubPage initialCategory="sales" onNavigate={navigate} />;
    } else if (pathname.startsWith('/owner/reports/')) {
      const cat = pathname.slice('/owner/reports/'.length) as ReportCategoryId;
      pageTitle = 'Reports & Data Export Center';
      content = <ReportsHubPage initialCategory={cat} onNavigate={navigate} />;
    } else if (pathname === '/owner/accounting/profit-loss') {
      pageTitle = 'Profit & Loss Statement';
      content = <ProfitLossStatementPage />;
    } else if (pathname === '/owner/accounting') {
      pageTitle = 'Accounting & Financial Overview';
      content = <AccountingOverviewPage onNavigate={navigate} />;
    } else if (pathname === '/owner/accounting/cash-flow') {
      pageTitle = 'Cash Flow Statement';
      content = <CashFlowStatementPage />;
    } else if (pathname === '/owner/accounting/cash-bank') {
      pageTitle = 'Cash & Bank Management';
      content = <CashBankPage />;
    } else if (pathname === '/owner/accounting/receivables') {
      pageTitle = 'Customer Receivables & Aging';
      content = <ReceivablesPage onNavigate={navigate} />;
    } else if (pathname === '/owner/accounting/payables') {
      pageTitle = 'Supplier Payables & Bills';
      content = <PayablesPage onNavigate={navigate} />;
    } else if (pathname === '/owner/accounting/accounts') {
      pageTitle = 'Chart of Accounts';
      content = <ChartOfAccountsPage />;
    } else if (pathname === '/owner/accounting/journal-entries') {
      pageTitle = 'Double-Entry Journal Ledger';
      content = <JournalEntriesPage />;
    } else if (pathname === '/owner/accounting/health') {
      pageTitle = 'Accounting Health & Reconciliation';
      content = <AccountingHealthPage />;
    } else if (pathname === '/owner/expenses') {
      pageTitle = 'Operating Expenses & Categories';
      content = <ExpensesPage />;
    } else if (pathname === '/owner/sellers') {
      pageTitle = 'Seller Accounts';
      content = <SellersPage />;
    } else if (pathname === '/owner/activity-logs') {
      pageTitle = 'Activity & Audit Logs';
      content = <ActivityLogsPage />;
    } else if (pathname === '/owner/settings') {
      pageTitle = 'System Settings & Backups';
      content = <SettingsPage initialSection="general" onNavigate={navigate} />;
    } else if (pathname.startsWith('/owner/settings/')) {
      const requestedSection = pathname.slice('/owner/settings/'.length) as SettingsSectionId;
      const sectionMeta = SETTINGS_SECTIONS.find((s) => s.id === requestedSection);
      if (sectionMeta) {
        pageTitle = `Settings — ${sectionMeta.label}`;
        content = <SettingsPage initialSection={sectionMeta.id} onNavigate={navigate} />;
      }
    } else if (pathname === '/owner/notifications') {
      pageTitle = 'Notifications';
      content = <NotificationsPage onNavigate={navigate} />;
    } else if (pathname === '/owner/automation') {
      pageTitle = 'Alerts & Business Automation';
      content = <NotificationSettingsPage mode="automation" onNavigate={navigate} />;
    } else if (pathname === '/owner/account/password') {
      pageTitle = 'Account Security & Password';
      content = <ChangePasswordPage />;
    }
  } else {
    const productDetailId = matchNumericId(pathname, '/seller/products/');
    const orderDetailId = matchNumericId(pathname, '/seller/orders/');
    const invoiceDetailId = matchNumericId(pathname, '/seller/invoices/');
    const receiptDetailId = matchNumericId(pathname, '/seller/payment-receipts/');
    const returnDetailId = matchNumericId(pathname, '/seller/returns/');

    if (pathname === '/seller/dashboard') {
      pageTitle = 'Seller Dashboard';
      content = <SellerDashboardPage onNavigate={navigate} />;
    } else if (pathname === '/seller/products') {
      pageTitle = 'Products';
      content = <ProductsPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (productDetailId !== null) {
      pageTitle = 'Product Details';
      content = <ProductDetailPage productId={productDetailId} onNavigate={navigate} />;
    } else if (pathname === '/seller/pos') {
      pageTitle = 'New Sale (POS)';
      content = <POSPage key={queryText} initialQuery={queryText} onNavigate={navigate} />;
    } else if (pathname === '/seller/orders') {
      pageTitle = 'My Orders';
      content = <OrdersPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (orderDetailId !== null) {
      pageTitle = 'Order & Invoice';
      content = <OrderDetailPage orderId={orderDetailId} onNavigate={navigate} />;
    } else if (pathname === '/seller/invoices') {
      pageTitle = 'My Invoices';
      content = <InvoicesPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (invoiceDetailId !== null) {
      pageTitle = 'Invoice Preview & PDF';
      content = <InvoicePreviewPage invoiceId={invoiceDetailId} onNavigate={navigate} />;
    } else if (pathname === '/seller/payment-receipts') {
      pageTitle = 'Payment Receipts';
      content = <PaymentReceiptsPage onNavigate={navigate} />;
    } else if (receiptDetailId !== null) {
      pageTitle = 'Payment Receipt';
      content = <PaymentReceiptsPage receiptId={receiptDetailId} onNavigate={navigate} />;
    } else if (pathname === '/seller/returns') {
      pageTitle = 'Customer Returns';
      content = <ReturnsPage key={queryText} onNavigate={navigate} initialQuery={queryText} />;
    } else if (returnDetailId !== null) {
      pageTitle = 'Return Receipt';
      content = <ReturnReceiptPage returnId={returnDetailId} onNavigate={navigate} />;
    } else if (pathname === '/seller/notifications') {
      pageTitle = 'My Notifications';
      content = <NotificationsPage onNavigate={navigate} />;
    } else if (pathname === '/seller/settings/notifications') {
      pageTitle = 'Notification Preferences';
      content = <NotificationSettingsPage mode="preferences" onNavigate={navigate} />;
    } else if (pathname === '/seller/account/password') {
      pageTitle = 'Account Security & Password';
      content = <ChangePasswordPage />;
    }
  }

  if (!content) {
    pageTitle = 'Page Not Found';
    content = (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center max-w-md mx-auto mt-10">
        <h2 className="font-display text-base font-semibold text-slate-900">Route Not Found</h2>
        <p className="mt-1 text-sm text-slate-500">
          The requested page ({pathname}) is unavailable for your role.
        </p>
        <button
          type="button"
          onClick={() => navigate(homePath)}
          className="mt-4 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
        >
          Return to Dashboard
        </button>
      </div>
    );
  }

  return (
    <AppLayout currentPath={pathname} onNavigate={navigate} pageTitle={pageTitle}>
      <Suspense fallback={<PageSuspenseFallback />}>{content}</Suspense>
    </AppLayout>
  );
};

export default function App() {
  return (
    <AuthProvider>
      <RouterShell />
    </AuthProvider>
  );
}
