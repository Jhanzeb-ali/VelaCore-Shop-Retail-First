import React from 'react';
import { Download, FileSpreadsheet, FileText, RotateCcw, Search } from 'lucide-react';
import { DATE_PRESET_OPTIONS, type AnalyticsPreset } from './AnalyticsControls.tsx';

export interface ReportFilterOptionsPayload {
  sellers: Array<{ id: number; fullName: string; username: string; role: string; isActive: boolean }>;
  categories: Array<{ id: number; name: string }>;
  customers: Array<{ id: number; customerCode: string | null; name: string; isWalkIn: boolean }>;
  suppliers: Array<{ id: number; supplierCode: string | null; name: string }>;
  expenseCategories: Array<{ id: number; name: string }>;
  products: Array<{ id: number; sku: string; name: string }>;
  paymentMethods: string[];
}

export interface ReportFiltersState {
  preset: AnalyticsPreset;
  start: string;
  end: string;
  viewMode: 'transaction_date' | 'original_order';
  granularity: 'daily' | 'weekly' | 'monthly';
  sellerId: string;
  categoryId: string;
  productId: string;
  customerId: string;
  supplierId: string;
  paymentMethod: string;
  orderStatus: string;
  paymentStatus: string;
  returnStatus: string;
  refundStatus: string;
  purchaseStatus: string;
  expiryWindow: string;
  movementType: string;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  q: string;
}

export type ReportCategoryId =
  | 'sales'
  | 'returns'
  | 'refunds'
  | 'profit-loss'
  | 'inventory'
  | 'inventory-movements'
  | 'expiry'
  | 'products'
  | 'categories'
  | 'sellers'
  | 'customers'
  | 'suppliers'
  | 'purchases'
  | 'expenses'
  | 'payments'
  | 'receivables'
  | 'payables'
  | 'tax';

interface ReportFilterBarProps {
  category: ReportCategoryId;
  filters: ReportFiltersState;
  options: ReportFilterOptionsPayload | null;
  appliedRangeText: string;
  exportingFormat: 'csv' | 'xlsx' | 'pdf' | 'workbook' | null;
  onChange: (patch: Partial<ReportFiltersState>) => void;
  onReset: () => void;
  onExport: (format: 'csv' | 'xlsx' | 'pdf') => void;
  onExportWorkbook?: (workbookType: 'sales_workbook' | 'inventory_workbook' | 'accounting_workbook') => void;
  isOwner?: boolean;
}

const DATE_FILTER_CATEGORIES = new Set<ReportCategoryId>([
  'sales',
  'returns',
  'refunds',
  'profit-loss',
  'inventory-movements',
  'products',
  'categories',
  'sellers',
  'customers',
  'suppliers',
  'purchases',
  'expenses',
  'payments',
]);

export const ReportFilterBar: React.FC<ReportFilterBarProps> = ({
  category,
  filters,
  options,
  appliedRangeText,
  exportingFormat,
  onChange,
  onReset,
  onExport,
  onExportWorkbook,
  isOwner = true,
}) => {
  const showDates = DATE_FILTER_CATEGORIES.has(category);
  const isTax = category === 'tax';

  const workbookForCategory = (): {
    type: 'sales_workbook' | 'inventory_workbook' | 'accounting_workbook';
    label: string;
  } | null => {
    if (['sales', 'returns', 'refunds', 'products', 'categories', 'sellers'].includes(category)) {
      return { type: 'sales_workbook', label: 'Sales Workbook (.xlsx)' };
    }
    if (['inventory', 'inventory-movements', 'expiry'].includes(category)) {
      return { type: 'inventory_workbook', label: 'Inventory Workbook (.xlsx)' };
    }
    if (['profit-loss', 'expenses', 'payments', 'receivables', 'payables'].includes(category)) {
      return { type: 'accounting_workbook', label: 'Accounting Workbook (.xlsx)' };
    }
    return null;
  };

  const workbookMeta = workbookForCategory();

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {showDates && (
            <>
              <select
                aria-label="Date preset"
                value={filters.preset}
                onChange={(e) => onChange({ preset: e.target.value as AnalyticsPreset })}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none"
              >
                {DATE_PRESET_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              {filters.preset === 'custom' && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    aria-label="Custom start date"
                    value={filters.start}
                    onChange={(e) => onChange({ start: e.target.value })}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-blue-600 focus:outline-none"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="date"
                    aria-label="Custom end date"
                    value={filters.end}
                    onChange={(e) => onChange({ end: e.target.value })}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}
            </>
          )}

          {category !== 'profit-loss' && category !== 'categories' && category !== 'tax' && (
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                aria-label="Search report records"
                value={filters.q}
                onChange={(e) => onChange({ q: e.target.value })}
                placeholder="Search keyword, invoice, SKU..."
                className="w-52 rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
          )}

          <button
            type="button"
            onClick={onReset}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Filters
          </button>
        </div>

        {!isTax && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => onExport('csv')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              {exportingFormat === 'csv' ? 'Exporting CSV...' : 'CSV'}
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => onExport('xlsx')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-700" />
              {exportingFormat === 'xlsx' ? 'Exporting Excel...' : 'Excel (.xlsx)'}
            </button>
            <button
              type="button"
              disabled={exportingFormat !== null}
              onClick={() => onExport('pdf')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <FileText className="h-3.5 w-3.5" />
              {exportingFormat === 'pdf' ? 'Building PDF...' : 'PDF'}
            </button>
            {isOwner && workbookMeta && onExportWorkbook && (
              <button
                type="button"
                disabled={exportingFormat !== null}
                onClick={() => onExportWorkbook(workbookMeta.type)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                {exportingFormat === 'workbook' ? 'Exporting Suite...' : workbookMeta.label}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Category-specific secondary filters */}
      {!isTax && (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
          {category === 'sales' && (
            <>
              <select
                aria-label="Returns attribution mode"
                value={filters.viewMode}
                onChange={(e) => onChange({ viewMode: e.target.value as 'transaction_date' | 'original_order' })}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="transaction_date">Returns by Transaction Date</option>
                <option value="original_order">Returns by Original Order</option>
              </select>
              <select
                aria-label="Order status filter"
                value={filters.orderStatus}
                onChange={(e) => onChange({ orderStatus: e.target.value })}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="all">Active Sales (Excl. Cancelled)</option>
                <option value="partially_returned">Partially Returned</option>
                <option value="returned">Fully Returned</option>
                <option value="cancelled">Cancelled Orders Only</option>
              </select>
            </>
          )}

          {isOwner && ['sales', 'returns', 'refunds', 'products', 'sellers'].includes(category) && options && (
            <select
              aria-label="Filter by staff member"
              value={filters.sellerId}
              onChange={(e) => onChange({ sellerId: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="">All Staff / Shopkeepers</option>
              {options.sellers.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.fullName} ({s.role === 'owner' ? 'Owner' : 'Shopkeeper'})
                </option>
              ))}
            </select>
          )}

          {['sales', 'inventory', 'inventory-movements', 'expiry', 'products', 'categories'].includes(category) && options && (
            <select
              aria-label="Filter by category"
              value={filters.categoryId}
              onChange={(e) => onChange({ categoryId: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="">All Categories</option>
              {options.categories.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          {['sales', 'returns', 'customers', 'receivables'].includes(category) && options && (
            <select
              aria-label="Filter by customer"
              value={filters.customerId}
              onChange={(e) => onChange({ customerId: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 max-w-[200px]"
            >
              <option value="">All Customers</option>
              {options.customers.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          {['expiry', 'suppliers', 'purchases', 'payables'].includes(category) && options && (
            <select
              aria-label="Filter by supplier"
              value={filters.supplierId}
              onChange={(e) => onChange({ supplierId: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 max-w-[200px]"
            >
              <option value="">All Suppliers</option>
              {options.suppliers.map((s) => (
                <option key={s.id} value={String(s.id)}>
                  {s.name}
                </option>
              ))}
            </select>
          )}

          {['sales', 'refunds', 'expenses', 'payments'].includes(category) && (
            <select
              aria-label="Filter by payment method"
              value={filters.paymentMethod}
              onChange={(e) => onChange({ paymentMethod: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="">All Payment Methods</option>
              <option value="cash">Cash</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="digital_payment">Digital Payment</option>
              <option value="card">Card</option>
              <option value="store_credit">Store Credit</option>
            </select>
          )}

          {['sales', 'purchases', 'expenses', 'customers', 'suppliers'].includes(category) && (
            <select
              aria-label="Filter by payment status"
              value={filters.paymentStatus}
              onChange={(e) => onChange({ paymentStatus: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Payment Statuses</option>
              <option value="paid">Paid</option>
              <option value="partial">Partial</option>
              <option value="unpaid">Unpaid / Open Balance</option>
            </select>
          )}

          {category === 'returns' && (
            <select
              aria-label="Filter by return status"
              value={filters.returnStatus}
              onChange={(e) => onChange({ returnStatus: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Returns</option>
              <option value="pending">Pending Refund</option>
              <option value="completed">Refunded</option>
              <option value="store_credit">Store Credit</option>
              <option value="unrefunded">Unrefunded Balance</option>
            </select>
          )}

          {category === 'purchases' && (
            <select
              aria-label="Filter by purchase status"
              value={filters.purchaseStatus}
              onChange={(e) => onChange({ purchaseStatus: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Active (Draft + Received)</option>
              <option value="received">Received Only</option>
              <option value="draft">Draft Only</option>
              <option value="cancelled">Cancelled Only</option>
            </select>
          )}

          {category === 'expiry' && (
            <select
              aria-label="Filter by expiry window"
              value={filters.expiryWindow}
              onChange={(e) => onChange({ expiryWindow: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Batches</option>
              <option value="expired">Expired Stock</option>
              <option value="7d">Expiring within 7 Days</option>
              <option value="30d">Expiring within 30 Days</option>
              <option value="60d">Expiring within 60 Days</option>
              <option value="90d">Expiring within 90 Days</option>
              <option value="missing">Missing Expiry Date</option>
            </select>
          )}

          {category === 'inventory-movements' && (
            <select
              aria-label="Filter by movement type"
              value={filters.movementType}
              onChange={(e) => onChange({ movementType: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Movement Types</option>
              <option value="purchase">Purchase</option>
              <option value="sale">Sale</option>
              <option value="sale_cancellation">Sale Cancellation</option>
              <option value="return_restock">Return Restock</option>
              <option value="return_damaged">Return Damaged</option>
              <option value="return_expired">Return Expired</option>
              <option value="damaged">Damaged Write-Off</option>
              <option value="expired">Expired Write-Off</option>
              <option value="stock_correction">Stock Count Correction</option>
              <option value="manual_adjustment">Manual Adjustment</option>
              <option value="opening_stock">Opening Stock</option>
            </select>
          )}

          {category === 'products' && (
            <select
              aria-label="Sort product performance"
              value={filters.sortBy}
              onChange={(e) => onChange({ sortBy: e.target.value })}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="netRevenuePaisa">Highest Net Revenue</option>
              <option value="lowest_sales">Slow-Moving / Zero Sales First</option>
              <option value="unitsSold">Most Units Sold</option>
              <option value="grossProfitPaisa">Highest Gross Profit</option>
              <option value="unitsReturned">Most Returned</option>
            </select>
          )}

          <span className="ml-auto text-xs text-slate-500 font-mono tabular-nums">
            {appliedRangeText} · PKR · Asia/Karachi
          </span>
        </div>
      )}
    </div>
  );
};
