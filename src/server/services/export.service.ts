import { asc, desc, eq, ne } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { ensureShopDefaults, formatDateTimeKarachiAscii, getKarachiDateParts } from '../format.ts';
import { loadAssetBufferForPdf } from './image.service.ts';
import {
  MAX_EXPORT_ROWS,
  SELLER_ALLOWED_REPORT_TYPES,
  type ExportType,
  type ReportFilterInput,
} from '../lib/validations/reports.ts';
import { sanitizeCsvCell, sanitizeExcelCellValue, writeAuditLog } from '../security.ts';
import {
  getCategoryPerformanceReportData,
  getCustomerReportData,
  getExpenseReportData,
  getExpiryReportData,
  getInventoryMovementsReportData,
  getInventoryStockReportData,
  getPayablesAgingReportData,
  getPaymentCashReportData,
  getProductPerformanceReportData,
  getProfitLossReportData,
  getPurchaseReportData,
  getReceivablesAgingReportData,
  getRefundsReportData,
  getReturnsReportData,
  getSalesReportData,
  getSellerPerformanceReportData,
  getSupplierReportData,
} from './report.service.ts';

import { formatQty, normalizeQty } from '../../shared/catalog.ts';

export interface ExportColumn<T = Record<string, unknown>> {
  header: string;
  key: keyof T | string;
  align?: 'left' | 'right';
  width?: number;
  type?: 'text' | 'currency_paisa' | 'integer' | 'quantity' | 'percent' | 'datetime' | 'date';
}

export interface ExportSheetSpec {
  name: string;
  title: string;
  columns: ExportColumn[];
  rows: Record<string, unknown>[];
  summaryPairs?: Array<{ label: string; value: string }>;
  notes?: string[];
}

export interface ExportScopeOptions {
  shopId?: number | null;
  shopIds?: number[] | null;
}

export interface PreparedExportDataset {
  title: string;
  filenameBase: string;
  rangeLabel: string;
  appliedFiltersSummary: string;
  scopeLabel: string;
  notes: string[];
  summaryCards: Array<{ label: string; value: string }>;
  sheets: ExportSheetSpec[];
  totalRows: number;
  truncated: boolean;
}

function formatPkrAscii(paisa: number | null | undefined): string {
  const val = Number(paisa || 0) / 100;
  const formatted = new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(val));
  return val < 0 ? `-Rs. ${formatted}` : `Rs. ${formatted}`;
}

function sanitizeWinAnsi(text: string): string {
  return String(text || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
}

function clipTextToWidth(text: string, font: PDFFont, size: number, maxWidth: number): string {
  const clean = sanitizeWinAnsi(text);
  if (!clean) return '';
  if (font.widthOfTextAtSize(clean, size) <= maxWidth) return clean;
  const ellipsis = '...';
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = clean.slice(0, mid) + ellipsis;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? clean.slice(0, lo) + ellipsis : clean.slice(0, 1);
}

async function tryEmbedShopLogo(
  pdfDoc: PDFDocument,
  logoUrl: string | null | undefined
): Promise<PDFImage | null> {
  if (!logoUrl) return null;
  try {
    const asset = await loadAssetBufferForPdf(logoUrl);
    if (!asset) return null;
    if (asset.mimeType === 'image/png') return await pdfDoc.embedPng(asset.buffer);
    if (asset.mimeType === 'image/jpeg' || asset.mimeType === 'image/jpg') {
      return await pdfDoc.embedJpg(asset.buffer);
    }
    console.warn(`[Export PDF Logo] Unsupported logo format "${asset.mimeType}" for PDF embedding; skipping logo.`);
  } catch (err) {
    console.warn('[Export PDF Logo] Failed embedding logo into PDF:', err instanceof Error ? err.message : err);
    return null;
  }
  return null;
}

function summarizeFilters(filters: ReportFilterInput, scopeOptions?: ExportScopeOptions): string {
  const parts: string[] = [`Preset: ${filters.preset}`];
  const effShopId = scopeOptions?.shopId ?? filters.shopId ?? null;
  if (effShopId) parts.push(`ShopID: ${effShopId}`);
  else if (scopeOptions?.shopIds && scopeOptions.shopIds.length > 0) parts.push(`Shops: ${scopeOptions.shopIds.length} active`);
  if (filters.viewMode && filters.viewMode !== 'transaction_date') parts.push(`View: ${filters.viewMode}`);
  if (filters.sellerId) parts.push(`SellerID: ${filters.sellerId}`);
  if (filters.categoryId) parts.push(`CategoryID: ${filters.categoryId}`);
  if (filters.productId) parts.push(`ProductID: ${filters.productId}`);
  if (filters.customerId) parts.push(`CustomerID: ${filters.customerId}`);
  if (filters.supplierId) parts.push(`SupplierID: ${filters.supplierId}`);
  if (filters.paymentMethod && filters.paymentMethod !== 'all') parts.push(`Method: ${filters.paymentMethod}`);
  if (filters.paymentStatus !== 'all') parts.push(`PayStatus: ${filters.paymentStatus}`);
  if (filters.orderStatus !== 'all') parts.push(`OrderStatus: ${filters.orderStatus}`);
  if (filters.purchaseStatus !== 'all') parts.push(`PurchaseStatus: ${filters.purchaseStatus}`);
  if (filters.expiryWindow !== 'all') parts.push(`ExpiryWindow: ${filters.expiryWindow}`);
  if (filters.movementType !== 'all') parts.push(`MovementType: ${filters.movementType}`);
  if (filters.q) parts.push(`Search: "${filters.q}"`);
  return parts.join(' | ');
}

function capRows<T>(rows: T[]): { rows: T[]; truncated: boolean } {
  if (rows.length <= MAX_EXPORT_ROWS) {
    return { rows, truncated: false };
  }
  return { rows: rows.slice(0, MAX_EXPORT_ROWS), truncated: true };
}

function formatCellForCsvOrPdf(val: unknown, col: ExportColumn): string {
  if (val === null || val === undefined || val === '') return '';
  if (col.type === 'currency_paisa') {
    return formatPkrAscii(Number(val));
  }
  if (col.type === 'integer') {
    return String(Math.round(Number(val)));
  }
  if (col.type === 'quantity') {
    return formatQty(Number(val));
  }
  if (col.type === 'percent') {
    return `${Number(val).toFixed(1)}%`;
  }
  if (col.type === 'datetime') {
    return formatDateTimeKarachiAscii(val as Date | string);
  }
  return String(val);
}

function formatCellForExcel(val: unknown, col: ExportColumn): { value: string | number | boolean | null; numFmt?: string } {
  if (val === null || val === undefined || val === '') return { value: null };
  if (col.type === 'currency_paisa') {
    const num = Number(val) / 100;
    return { value: Number.isFinite(num) ? num : 0, numFmt: '#,##0.00' };
  }
  if (col.type === 'integer') {
    const num = Math.round(Number(val));
    return { value: Number.isFinite(num) ? num : 0, numFmt: '#,##0' };
  }
  if (col.type === 'quantity') {
    const num = normalizeQty(Number(val));
    return { value: Number.isFinite(num) ? num : 0, numFmt: '#,##0.###' };
  }
  if (col.type === 'percent') {
    const num = Number(val);
    return { value: Number.isFinite(num) ? num / 100 : 0, numFmt: '0.0%' };
  }
  if (col.type === 'datetime') {
    return { value: formatDateTimeKarachiAscii(val as Date | string) };
  }
  return { value: sanitizeExcelCellValue(val) };
}

async function buildSingleSheetSpec(
  reportType: Exclude<ExportType, 'sales_workbook' | 'inventory_workbook' | 'accounting_workbook' | 'tax'>,
  filters: ReportFilterInput,
  sellerScopeId: number | null,
  scopeOptions?: ExportScopeOptions
): Promise<{
  title: string;
  rangeLabel: string;
  notes: string[];
  summaryCards: Array<{ label: string; value: string }>;
  sheets: ExportSheetSpec[];
}> {
  const effectiveShopId = scopeOptions?.shopId ?? filters.shopId ?? null;
  const effectiveShopIds = effectiveShopId ? null : (scopeOptions?.shopIds ?? null);
  const reportScope = {
    shopId: effectiveShopId,
    shopIds: effectiveShopIds,
    sellerScopeId,
    paginationDisabled: true,
  };
  const ownerReportScope = {
    shopId: effectiveShopId,
    shopIds: effectiveShopIds,
    paginationDisabled: true,
  };

  if (reportType === 'sales') {
    const data = await getSalesReportData(filters, reportScope);
    const summaryCards = [
      { label: 'Gross Sales', value: formatPkrAscii(data.summary.grossSalesPaisa) },
      { label: 'Returns', value: formatPkrAscii(data.summary.returnsPaisa) },
      { label: 'Net Sales', value: formatPkrAscii(data.summary.netSalesPaisa) },
      { label: 'Orders / Units', value: `${data.summary.orderCount} / ${formatQty(data.summary.unitsSold)}` },
    ];
    return {
      title: sellerScopeId ? 'My Counter Sales Report' : 'Sales Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Sales Orders',
          title: 'Sales Orders',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Order #', key: 'orderNumber', width: 20 },
            { header: 'Invoice #', key: 'invoiceNumber', width: 20 },
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Date (PKT)', key: 'soldAt', width: 22, type: 'datetime' },
            { header: 'Customer', key: 'customerName', width: 24 },
            { header: 'Shopkeeper', key: 'sellerName', width: 20 },
            { header: 'Payment Method', key: 'paymentMethodSummary', width: 16 },
            { header: 'Pay Status', key: 'paymentStatus', width: 12 },
            { header: 'Return Status', key: 'returnStatus', width: 13 },
            { header: 'Subtotal (PKR)', key: 'subtotalPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Discount (PKR)', key: 'discountPaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Grand Total (PKR)', key: 'grandTotalPaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Returned (PKR)', key: 'returnedAmountPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Net Order (PKR)', key: 'netOrderPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Paid (PKR)', key: 'paidAmountPaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Due (PKR)', key: 'balanceDuePaisa', width: 15, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.orders as Record<string, unknown>[],
        },
        {
          name: 'Payment Breakdown',
          title: 'Payment Method Breakdown',
          columns: [
            { header: 'Method', key: 'method', width: 22 },
            { header: 'Transactions', key: 'txCount', width: 14, align: 'right', type: 'integer' },
            { header: 'Collected (PKR)', key: 'collectedPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Refunded (PKR)', key: 'refundedPaisa', width: 18, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.paymentBreakdown as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'returns') {
    const data = await getReturnsReportData(filters, reportScope);
    const summaryCards = [
      { label: 'Returns Count', value: String(data.summary.returnCount) },
      { label: 'Units Returned', value: formatQty(data.summary.totalUnitsReturned) },
      { label: 'Return Value', value: formatPkrAscii(data.summary.totalReturnValuePaisa) },
      { label: 'Pending Liability', value: formatPkrAscii(data.summary.pendingLiabilityPaisa) },
    ];
    const cols: ExportColumn[] = [
      { header: 'Return #', key: 'returnNumber', width: 20 },
      { header: 'Invoice #', key: 'invoiceNumber', width: 20 },
      { header: 'Branch', key: 'shopName', width: 20 },
      { header: 'Date (PKT)', key: 'createdAt', width: 22, type: 'datetime' },
      { header: 'Customer', key: 'customerName', width: 22 },
      { header: 'Orig Shopkeeper', key: 'originalSellerName', width: 18 },
      { header: 'Processed By', key: 'processedByName', width: 18 },
      { header: 'Reason', key: 'reason', width: 18 },
      { header: 'Refund Status', key: 'refundStatus', width: 14 },
      { header: 'Units', key: 'totalUnitsReturned', width: 10, align: 'right', type: 'quantity' },
      { header: 'Restock', key: 'restockQty', width: 10, align: 'right', type: 'quantity' },
      { header: 'Damaged', key: 'damagedQty', width: 10, align: 'right', type: 'quantity' },
      { header: 'Expired', key: 'expiredQty', width: 10, align: 'right', type: 'quantity' },
      { header: 'Return Total (PKR)', key: 'totalRefundPaisa', width: 18, align: 'right', type: 'currency_paisa' },
      { header: 'Refunded (PKR)', key: 'refundedAmountPaisa', width: 16, align: 'right', type: 'currency_paisa' },
      { header: 'Pending (PKR)', key: 'remainingLiabilityPaisa', width: 16, align: 'right', type: 'currency_paisa' },
    ];
    if (!sellerScopeId) {
      cols.push({ header: 'Cost Impact (PKR)', key: 'costImpactPaisa', width: 17, align: 'right', type: 'currency_paisa' });
    }
    return {
      title: sellerScopeId ? 'My Processed Returns Report' : 'Customer Returns Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Returns',
          title: 'Customer Returns',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: cols,
          rows: data.returns as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'refunds') {
    const data = await getRefundsReportData(filters, reportScope);
    const summaryCards = [
      { label: 'Refund Payouts', value: String(data.summary.refundCount) },
      { label: 'Total Disbursed', value: formatPkrAscii(data.summary.totalRefundsPaidPaisa) },
      { label: 'Cash/Bank Outflow', value: formatPkrAscii(data.summary.cashBankOutflowPaisa) },
      { label: 'Store Credit Issued', value: formatPkrAscii(data.summary.storeCreditIssuedPaisa) },
    ];
    return {
      title: sellerScopeId ? 'My Refund Disbursements Report' : 'Refund Disbursements Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Refunds Ledger',
          title: 'Refund Disbursements Ledger',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Refund #', key: 'refundNumber', width: 20 },
            { header: 'Return #', key: 'returnNumber', width: 20 },
            { header: 'Invoice #', key: 'invoiceNumber', width: 20 },
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Refund Date (PKT)', key: 'refundedAt', width: 22, type: 'datetime' },
            { header: 'Customer', key: 'customerName', width: 22 },
            { header: 'Method', key: 'refundMethod', width: 16 },
            { header: 'Status', key: 'status', width: 12 },
            { header: 'Reference #', key: 'referenceNumber', width: 16 },
            { header: 'Processed By', key: 'processedByName', width: 18 },
            { header: 'Amount (PKR)', key: 'amountPaisa', width: 17, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.refunds as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'profit-loss') {
    const data = await getProfitLossReportData(filters, {
      shopId: effectiveShopId,
      shopIds: effectiveShopIds,
    });
    const s = data.statement;
    const summaryCards = [
      { label: 'Net Revenue', value: formatPkrAscii(s.netSalesRevenuePaisa) },
      { label: 'Gross Profit', value: formatPkrAscii(s.grossProfitPaisa) },
      { label: 'Operating Expenses', value: formatPkrAscii(s.operatingExpensesPaisa) },
      { label: 'Net Profit Est.', value: formatPkrAscii(s.netProfitEstimatePaisa) },
    ];
    const lineItems = [
      { lineItem: 'Gross List Sales + Extra Charges', amountPaisa: s.grossListSalesPaisa, category: 'Revenue' },
      { lineItem: 'Less: Sales Discounts', amountPaisa: -s.salesDiscountsPaisa, category: 'Revenue Deduction' },
      { lineItem: 'Invoiced Gross Sales', amountPaisa: s.invoicedGrossSalesPaisa, category: 'Revenue' },
      { lineItem: 'Less: Customer Returns', amountPaisa: -s.salesReturnsPaisa, category: 'Contra Revenue' },
      { lineItem: 'Net Sales Revenue', amountPaisa: s.netSalesRevenuePaisa, category: 'Revenue Total' },
      { lineItem: 'Gross COGS (Original Sales)', amountPaisa: s.grossCogsPaisa, category: 'COGS' },
      { lineItem: 'Less: Restocked Return COGS Reversal', amountPaisa: -s.restockedCogsReversalPaisa, category: 'COGS' },
      { lineItem: 'Net Retained COGS', amountPaisa: s.netCogsPaisa, category: 'COGS Total' },
      { lineItem: 'Gross Profit', amountPaisa: s.grossProfitPaisa, category: 'Profit' },
      { lineItem: 'Less: Posted Operating Expenses', amountPaisa: -s.operatingExpensesPaisa, category: 'Operating Expense' },
      { lineItem: 'Operating Profit', amountPaisa: s.operatingProfitPaisa, category: 'Profit' },
      { lineItem: 'Less: Net Inventory Write-Offs', amountPaisa: -s.inventoryWriteOffPaisa, category: 'Inventory Loss' },
      { lineItem: 'Estimated Net Profit', amountPaisa: s.netProfitEstimatePaisa, category: 'Net Profit' },
      { lineItem: 'Memo: Received Inventory Purchases (Asset)', amountPaisa: s.inventoryPurchasedAssetPaisa, category: 'Balance Sheet Memo' },
    ];
    return {
      title: 'Profit & Loss Statement',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Profit & Loss',
          title: 'Owner Profit & Loss Statement',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Section', key: 'category', width: 22 },
            { header: 'Line Item', key: 'lineItem', width: 42 },
            { header: 'Amount (PKR)', key: 'amountPaisa', width: 20, align: 'right', type: 'currency_paisa' },
          ],
          rows: lineItems,
        },
        {
          name: 'Expense Breakdown',
          title: 'Posted Expense Breakdown',
          columns: [
            { header: 'Account Code', key: 'accountCode', width: 14 },
            { header: 'Category', key: 'categoryName', width: 28 },
            { header: 'Count', key: 'expenseCount', width: 10, align: 'right', type: 'integer' },
            { header: 'Expense Total (PKR)', key: 'amountPaisa', width: 20, align: 'right', type: 'currency_paisa' },
            { header: 'Paid (PKR)', key: 'paidAmountPaisa', width: 18, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.expenseBreakdown as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'inventory') {
    const data = await getInventoryStockReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Active Products', value: String(data.summary.activeProducts) },
      { label: 'Total / Saleable Units', value: `${formatQty(data.summary.totalUnits)} / ${formatQty(data.summary.saleableUnits)}` },
      { label: 'WAC Cost Valuation', value: formatPkrAscii(data.summary.totalCostValuePaisa) },
      { label: 'Retail Valuation', value: formatPkrAscii(data.summary.totalRetailValuePaisa) },
    ];
    return {
      title: 'Inventory Stock & WAC Valuation Report',
      rangeLabel: `As of ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Stock Valuation',
          title: 'Inventory Stock & WAC Valuation',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'SKU', key: 'sku', width: 16 },
            { header: 'Product Name', key: 'name', width: 28 },
            { header: 'Category', key: 'categoryName', width: 18 },
            { header: 'Unit', key: 'unit', width: 10 },
            { header: 'Total Qty', key: 'currentQty', width: 11, align: 'right', type: 'quantity' },
            { header: 'Saleable', key: 'saleableQty', width: 11, align: 'right', type: 'quantity' },
            { header: 'Expired', key: 'expiredQty', width: 10, align: 'right', type: 'quantity' },
            { header: 'Quarantined', key: 'quarantinedQty', width: 12, align: 'right', type: 'quantity' },
            { header: 'Nearest Expiry', key: 'nearestExpiryDate', width: 14 },
            { header: 'WAC Cost (PKR)', key: 'purchasePricePaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Selling Price (PKR)', key: 'sellingPricePaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Cost Value (PKR)', key: 'costValuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Retail Value (PKR)', key: 'retailValuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Est. Margin (PKR)', key: 'potentialMarginPaisa', width: 17, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.items as Record<string, unknown>[],
        },
        {
          name: 'Category Valuation',
          title: 'Category Stock Valuation',
          columns: [
            { header: 'Category', key: 'categoryName', width: 24 },
            { header: 'Products', key: 'productCount', width: 12, align: 'right', type: 'integer' },
            { header: 'Total Units', key: 'totalUnits', width: 14, align: 'right', type: 'quantity' },
            { header: 'WAC Cost Value (PKR)', key: 'costValuePaisa', width: 20, align: 'right', type: 'currency_paisa' },
            { header: 'Retail Value (PKR)', key: 'retailValuePaisa', width: 20, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.categoryValuation as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'inventory-movements') {
    const data = await getInventoryMovementsReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Movements', value: String(data.summary.movementCount) },
      { label: 'Units In', value: `+${formatQty(data.summary.unitsIn)}` },
      { label: 'Units Out', value: `-${formatQty(data.summary.unitsOut)}` },
      { label: 'Net Units', value: formatQty(data.summary.netUnits) },
    ];
    return {
      title: 'Inventory Stock Movements Ledger',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Stock Movements',
          title: 'Stock Movement Ledger',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Date (PKT)', key: 'createdAt', width: 22, type: 'datetime' },
            { header: 'SKU', key: 'sku', width: 16 },
            { header: 'Product', key: 'productName', width: 26 },
            { header: 'Batch #', key: 'batchNumber', width: 18 },
            { header: 'Movement Type', key: 'movementType', width: 18 },
            { header: 'Qty Change', key: 'quantityChange', width: 12, align: 'right', type: 'quantity' },
            { header: 'Prev Qty', key: 'previousQty', width: 10, align: 'right', type: 'quantity' },
            { header: 'New Qty', key: 'newQty', width: 10, align: 'right', type: 'quantity' },
            { header: 'Unit Cost (PKR)', key: 'unitCostSnapshotPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Total Cost (PKR)', key: 'totalCostPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Staff', key: 'userName', width: 18 },
            { header: 'Reason', key: 'reason', width: 24 },
          ],
          rows: data.movements as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'expiry') {
    const data = await getExpiryReportData(filters, ownerReportScope);
    const expiredCostPaisa =
      'expiredCostPaisa' in data.summary ? data.summary.expiredCostPaisa : 0;
    const within30DaysCostPaisa =
      'within30DaysCostPaisa' in data.summary ? data.summary.within30DaysCostPaisa : 0;
    const summaryCards = [
      { label: 'Expired Batches / Units', value: `${data.summary.expiredBatches} / ${formatQty(data.summary.expiredUnits)}` },
      { label: 'Expired Cost', value: formatPkrAscii(expiredCostPaisa) },
      { label: 'Expiring <= 30d Units', value: formatQty(data.summary.within30DaysUnits) },
      { label: 'Expiring <= 30d Cost', value: formatPkrAscii(within30DaysCostPaisa) },
    ];
    return {
      title: 'Batch & Expiry Monitoring Report',
      rangeLabel: `Evaluated ${data.todayYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Batch Expiry',
          title: 'Batch & Expiry Monitoring',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Batch #', key: 'batchNumber', width: 18 },
            { header: 'SKU', key: 'productSku', width: 15 },
            { header: 'Product', key: 'productName', width: 26 },
            { header: 'Category', key: 'categoryName', width: 16 },
            { header: 'Supplier', key: 'supplierName', width: 20 },
            { header: 'Expiry Date', key: 'expiryDate', width: 14 },
            { header: 'Days Left', key: 'daysUntilExpiry', width: 11, align: 'right', type: 'integer' },
            { header: 'Status', key: 'effectiveStatus', width: 13 },
            { header: 'Remaining Qty', key: 'remainingQuantity', width: 13, align: 'right', type: 'quantity' },
            { header: 'Unit Cost (PKR)', key: 'unitCostSnapshotPaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Cost at Risk (PKR)', key: 'remainingCostValuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.items as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'products') {
    const data = await getProductPerformanceReportData(filters, reportScope);
    const summaryCards = [
      { label: 'Products Evaluated', value: String(data.summary.totalProducts) },
      { label: 'Zero-Sale Products', value: String(data.summary.zeroSaleProducts) },
      { label: 'Net Revenue', value: formatPkrAscii(data.summary.totalNetRevenuePaisa) },
      {
        label: sellerScopeId ? 'Total Units Sold' : 'Total Gross Profit',
        value: sellerScopeId
          ? formatQty(data.summary.totalUnitsSold)
          : formatPkrAscii(data.summary.totalGrossProfitPaisa || 0),
      },
    ];
    const cols: ExportColumn[] = [
      { header: 'Branch', key: 'shopName', width: 20 },
      { header: 'SKU', key: 'sku', width: 16 },
      { header: 'Product Name', key: 'name', width: 28 },
      { header: 'Category', key: 'categoryName', width: 18 },
      { header: 'Brand', key: 'brand', width: 16 },
      { header: 'Stock Qty', key: 'currentQty', width: 11, align: 'right', type: 'quantity' },
      { header: 'Units Sold', key: 'unitsSold', width: 11, align: 'right', type: 'quantity' },
      { header: 'Returned', key: 'unitsReturned', width: 10, align: 'right', type: 'quantity' },
      { header: 'Net Units', key: 'netUnitsSold', width: 11, align: 'right', type: 'quantity' },
      { header: 'Gross Sales (PKR)', key: 'grossRevenuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
      { header: 'Returns (PKR)', key: 'returnsPaisa', width: 15, align: 'right', type: 'currency_paisa' },
      { header: 'Net Sales (PKR)', key: 'netRevenuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
      { header: 'Return Rate %', key: 'returnRatePercent', width: 13, align: 'right', type: 'percent' },
    ];
    if (!sellerScopeId) {
      cols.push(
        { header: 'COGS (PKR)', key: 'retainedCogsPaisa', width: 16, align: 'right', type: 'currency_paisa' },
        { header: 'Gross Profit (PKR)', key: 'grossProfitPaisa', width: 17, align: 'right', type: 'currency_paisa' },
        { header: 'Margin %', key: 'marginPercent', width: 12, align: 'right', type: 'percent' }
      );
    }
    return {
      title: sellerScopeId ? 'Product Sales Summary (Counter Scope)' : 'Product Performance Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Product Performance',
          title: 'Product Performance',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: cols,
          rows: data.products as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'categories') {
    const data = await getCategoryPerformanceReportData(filters, {
      shopId: effectiveShopId,
      shopIds: effectiveShopIds,
    });
    const summaryCards = [
      { label: 'Categories', value: String(data.summary.categoryCount) },
      { label: 'Gross Revenue', value: formatPkrAscii(data.summary.totalGrossRevenuePaisa) },
      { label: 'Net Revenue', value: formatPkrAscii(data.summary.totalNetRevenuePaisa) },
      { label: 'Gross Profit', value: formatPkrAscii(data.summary.totalGrossProfitPaisa) },
    ];
    return {
      title: 'Category Performance Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Category Performance',
          title: 'Category Performance',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Category', key: 'categoryName', width: 24 },
            { header: 'Products', key: 'productCount', width: 10, align: 'right', type: 'integer' },
            { header: 'Stock Units', key: 'currentStockUnits', width: 12, align: 'right', type: 'quantity' },
            { header: 'Units Sold', key: 'unitsSold', width: 11, align: 'right', type: 'quantity' },
            { header: 'Returned', key: 'unitsReturned', width: 10, align: 'right', type: 'quantity' },
            { header: 'Gross Sales (PKR)', key: 'grossRevenuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Returns (PKR)', key: 'returnsPaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Net Sales (PKR)', key: 'netRevenuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'COGS (PKR)', key: 'retainedCogsPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Gross Profit (PKR)', key: 'grossProfitPaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Margin %', key: 'marginPercent', width: 11, align: 'right', type: 'percent' },
            { header: 'Share %', key: 'revenueSharePercent', width: 11, align: 'right', type: 'percent' },
          ],
          rows: data.categories as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'sellers') {
    const data = await getSellerPerformanceReportData(filters, {
      shopId: effectiveShopId,
      shopIds: effectiveShopIds,
    });
    const summaryCards = [
      { label: 'Staff Evaluated', value: String(data.summary.staffCount) },
      { label: 'Total Orders', value: String(data.summary.totalOrders) },
      { label: 'Gross Sales', value: formatPkrAscii(data.summary.totalGrossSalesPaisa) },
      { label: 'Net Sales (Orig)', value: formatPkrAscii(data.summary.totalNetSalesPaisa) },
    ];
    return {
      title: 'Shopkeeper Performance Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Shopkeeper Performance',
          title: 'Shopkeeper Performance',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Staff Name', key: 'fullName', width: 22 },
            { header: 'Username', key: 'username', width: 16 },
            { header: 'Role', key: 'role', width: 10 },
            { header: 'Orders Sold', key: 'ordersCount', width: 12, align: 'right', type: 'integer' },
            { header: 'Gross Sales (PKR)', key: 'grossSalesPaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Discounts (PKR)', key: 'discountsGivenPaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Orig Order Returns (PKR)', key: 'originalOrderReturnsPaisa', width: 20, align: 'right', type: 'currency_paisa' },
            { header: 'Net Sales (PKR)', key: 'netSalesAfterOrigReturnsPaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Avg Order (PKR)', key: 'averageOrderValuePaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Collected (PKR)', key: 'paymentReceiptsCollectedPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Returns Proc. #', key: 'returnsProcessedCount', width: 14, align: 'right', type: 'integer' },
            { header: 'Returns Proc. (PKR)', key: 'returnsProcessedPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Refunds Paid (PKR)', key: 'refundsDisbursedPaisa', width: 17, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.sellers as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'customers') {
    const data = await getCustomerReportData(filters, reportScope);
    const summaryCards = [
      { label: 'Total Customers', value: String(data.summary.totalCustomers) },
      { label: 'Buying in Period', value: String(data.summary.periodBuyingCustomers) },
      { label: 'Period Net Sales', value: formatPkrAscii(data.summary.periodNetSalesPaisa) },
      { label: 'Open Receivables', value: formatPkrAscii(data.summary.totalReceivablesPaisa) },
    ];
    return {
      title: 'Customer Performance & Balances Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Customers',
          title: 'Customer Directory & Spend',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Code', key: 'customerCode', width: 15 },
            { header: 'Customer Name', key: 'name', width: 24 },
            { header: 'Phone', key: 'phone', width: 16 },
            { header: 'City', key: 'city', width: 14 },
            { header: 'Status', key: 'status', width: 10 },
            { header: 'Period Orders', key: 'periodOrderCount', width: 13, align: 'right', type: 'integer' },
            { header: 'Period Net (PKR)', key: 'periodNetPurchasesPaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Period Returns (PKR)', key: 'periodReturnsPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Lifetime Orders', key: 'lifetimeOrderCount', width: 14, align: 'right', type: 'integer' },
            { header: 'Lifetime Net (PKR)', key: 'lifetimeNetPurchasesPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Receivable Due (PKR)', key: 'outstandingBalancePaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Store Credit (PKR)', key: 'storeCreditPaisa', width: 17, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.customers as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'suppliers') {
    const data = await getSupplierReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Suppliers', value: String(data.summary.totalSuppliers) },
      { label: 'Received Bills', value: String(data.summary.periodReceivedCount) },
      { label: 'Period Purchased', value: formatPkrAscii(data.summary.periodTotalPurchasedPaisa) },
      { label: 'Open Payables', value: formatPkrAscii(data.summary.totalOutstandingPayablesPaisa) },
    ];
    return {
      title: 'Supplier Performance & Payables Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Suppliers',
          title: 'Suppliers Summary',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Code', key: 'supplierCode', width: 15 },
            { header: 'Supplier Name', key: 'name', width: 24 },
            { header: 'Contact Person', key: 'contactPerson', width: 18 },
            { header: 'Phone', key: 'phone', width: 16 },
            { header: 'City', key: 'city', width: 14 },
            { header: 'Status', key: 'status', width: 10 },
            { header: 'Period Bills', key: 'periodReceivedCount', width: 12, align: 'right', type: 'integer' },
            { header: 'Units Bought', key: 'periodUnitsPurchased', width: 13, align: 'right', type: 'quantity' },
            { header: 'Period Purchased (PKR)', key: 'periodPurchasedPaisa', width: 20, align: 'right', type: 'currency_paisa' },
            { header: 'Period Paid (PKR)', key: 'periodCashPaidPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Outstanding Payable (PKR)', key: 'outstandingPayablePaisa', width: 21, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.suppliers as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'purchases') {
    const data = await getPurchaseReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Purchase Orders', value: String(data.summary.purchaseCount) },
      { label: 'Units Received', value: formatQty(data.summary.totalUnitsReceived) },
      { label: 'Received Total', value: formatPkrAscii(data.summary.receivedTotalPaisa) },
      { label: 'Payable Balance', value: formatPkrAscii(data.summary.totalPayablePaisa) },
    ];
    return {
      title: 'Stock Purchases Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Stock Purchases',
          title: 'Stock Purchases Ledger',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Purchase #', key: 'purchaseNumber', width: 20 },
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Supplier', key: 'supplierName', width: 24 },
            { header: 'Supplier Inv #', key: 'supplierInvoiceNumber', width: 16 },
            { header: 'Date (PKT)', key: 'purchaseDate', width: 22, type: 'datetime' },
            { header: 'Status', key: 'purchaseStatus', width: 12 },
            { header: 'Pay Status', key: 'paymentStatus', width: 12 },
            { header: 'Units', key: 'totalUnits', width: 10, align: 'right', type: 'quantity' },
            { header: 'Total (PKR)', key: 'totalAmountPaisa', width: 17, align: 'right', type: 'currency_paisa' },
            { header: 'Paid (PKR)', key: 'paidAmountPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Due (PKR)', key: 'balanceDuePaisa', width: 16, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.purchases as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'expenses') {
    const data = await getExpenseReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Posted Expenses', value: String(data.summary.postedCount) },
      { label: 'Posted Total', value: formatPkrAscii(data.summary.postedTotalPaisa) },
      { label: 'Paid', value: formatPkrAscii(data.summary.postedPaidPaisa) },
      { label: 'Unpaid Payable', value: formatPkrAscii(data.summary.postedUnpaidPaisa) },
    ];
    return {
      title: 'Operating Expenses Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Expenses',
          title: 'Posted Operating Expenses',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Expense #', key: 'expenseNumber', width: 20 },
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Date (PKT)', key: 'expenseDate', width: 22, type: 'datetime' },
            { header: 'Category', key: 'categoryName', width: 20 },
            { header: 'Account', key: 'accountCode', width: 10 },
            { header: 'Description', key: 'description', width: 28 },
            { header: 'Method', key: 'paymentMethod', width: 15 },
            { header: 'Pay Status', key: 'paidStatus', width: 12 },
            { header: 'Amount (PKR)', key: 'amountPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Paid (PKR)', key: 'paidAmountPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Remaining (PKR)', key: 'remainingPayablePaisa', width: 16, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.expenses as Record<string, unknown>[],
        },
        {
          name: 'Expense Categories',
          title: 'Posted Expenses by Category',
          columns: [
            { header: 'Account Code', key: 'accountCode', width: 14 },
            { header: 'Category', key: 'categoryName', width: 26 },
            { header: 'Count', key: 'count', width: 10, align: 'right', type: 'integer' },
            { header: 'Total (PKR)', key: 'totalPaisa', width: 18, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.categoryBreakdown as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'payments') {
    const data = await getPaymentCashReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Total Book Cash/Bank', value: formatPkrAscii(data.totalCashPositionPaisa) },
      { label: 'Period Cash Inflows', value: formatPkrAscii(data.cashFlowSummary.totalCashInflowsPaisa) },
      { label: 'Period Cash Outflows', value: formatPkrAscii(data.cashFlowSummary.totalCashOutflowsPaisa) },
      { label: 'Net Cash Change', value: formatPkrAscii(data.cashFlowSummary.netCashFlowPaisa) },
    ];
    return {
      title: 'Payments & Cash Movement Report',
      rangeLabel: `${data.meta.range.startYmd} to ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Cash Movements',
          title: 'Cash & Payment Movements',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Reference #', key: 'refNumber', width: 20 },
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Date (PKT)', key: 'occurredAt', width: 22, type: 'datetime' },
            { header: 'Stream', key: 'stream', width: 26 },
            { header: 'Direction', key: 'direction', width: 12 },
            { header: 'Method / Account', key: 'paymentMethod', width: 18 },
            { header: 'Counterparty / Reason', key: 'counterparty', width: 26 },
            { header: 'Staff', key: 'recordedByName', width: 18 },
            { header: 'Signed Cash (PKR)', key: 'signedAmountPaisa', width: 18, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.transactions as Record<string, unknown>[],
        },
        {
          name: 'Book Balances',
          title: 'Book Cash & Bank Balances',
          columns: [
            { header: 'Code', key: 'code', width: 12 },
            { header: 'Account Name', key: 'name', width: 26 },
            { header: 'Inflows (PKR)', key: 'inflowPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Outflows (PKR)', key: 'outflowPaisa', width: 18, align: 'right', type: 'currency_paisa' },
            { header: 'Book Balance (PKR)', key: 'balancePaisa', width: 18, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.accounts as Record<string, unknown>[],
        },
      ],
    };
  }

  if (reportType === 'receivables') {
    const data = await getReceivablesAgingReportData(filters, ownerReportScope);
    const summaryCards = [
      { label: 'Total Receivables', value: formatPkrAscii(data.summary.totalReceivablesPaisa) },
      { label: 'Unpaid Orders', value: String(data.summary.unpaidOrdersCount) },
      { label: '0-30 Days', value: formatPkrAscii(data.summary.agingTotals['0-7d'] + data.summary.agingTotals['8-30d']) },
      { label: '31+ Days', value: formatPkrAscii(data.summary.agingTotals['31-60d'] + data.summary.agingTotals['61-90d'] + data.summary.agingTotals['90+d']) },
    ];
    return {
      title: 'Customer Receivables Aging Report',
      rangeLabel: `As of ${data.meta.range.endYmd} (PKT)`,
      notes: data.meta.notes,
      summaryCards,
      sheets: [
        {
          name: 'Receivables Aging',
          title: 'Open Customer Invoices',
          summaryPairs: summaryCards,
          notes: data.meta.notes,
          columns: [
            { header: 'Invoice #', key: 'invoiceNumber', width: 20 },
            { header: 'Order #', key: 'orderNumber', width: 20 },
            { header: 'Branch', key: 'shopName', width: 20 },
            { header: 'Sale Date (PKT)', key: 'soldAt', width: 22, type: 'datetime' },
            { header: 'Customer', key: 'customerName', width: 22 },
            { header: 'Phone', key: 'customerPhone', width: 16 },
            { header: 'Shopkeeper', key: 'sellerName', width: 18 },
            { header: 'Age (Days)', key: 'ageDays', width: 11, align: 'right', type: 'integer' },
            { header: 'Bucket', key: 'agingBucket', width: 11 },
            { header: 'Net Order (PKR)', key: 'netOrderTotalPaisa', width: 16, align: 'right', type: 'currency_paisa' },
            { header: 'Paid (PKR)', key: 'effectivePaidPaisa', width: 15, align: 'right', type: 'currency_paisa' },
            { header: 'Balance Due (PKR)', key: 'balanceDuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
          ],
          rows: data.orders as Record<string, unknown>[],
        },
      ],
    };
  }

  // payables
  const data = await getPayablesAgingReportData(filters, ownerReportScope);
  const summaryCards = [
    { label: 'Total Payables', value: formatPkrAscii(data.summary.totalPayablesPaisa) },
    { label: 'Unpaid Bills', value: String(data.summary.unpaidPurchasesCount) },
    { label: '0-30 Days', value: formatPkrAscii(data.summary.agingTotals['0-7d'] + data.summary.agingTotals['8-30d']) },
    { label: '31+ Days', value: formatPkrAscii(data.summary.agingTotals['31-60d'] + data.summary.agingTotals['61-90d'] + data.summary.agingTotals['90+d']) },
  ];
  return {
    title: 'Supplier Payables Aging Report',
    rangeLabel: `As of ${data.meta.range.endYmd} (PKT)`,
    notes: data.meta.notes,
    summaryCards,
    sheets: [
      {
        name: 'Payables Aging',
        title: 'Open Supplier Bills',
        summaryPairs: summaryCards,
        notes: data.meta.notes,
        columns: [
          { header: 'Purchase #', key: 'purchaseNumber', width: 20 },
          { header: 'Branch', key: 'shopName', width: 20 },
          { header: 'Supplier', key: 'supplierName', width: 24 },
          { header: 'Supplier Inv #', key: 'supplierInvoiceNumber', width: 16 },
          { header: 'Purchase Date (PKT)', key: 'purchaseDate', width: 22, type: 'datetime' },
          { header: 'Age (Days)', key: 'ageDays', width: 11, align: 'right', type: 'integer' },
          { header: 'Bucket', key: 'agingBucket', width: 11 },
          { header: 'Pay Status', key: 'paymentStatus', width: 12 },
          { header: 'Total Bill (PKR)', key: 'totalAmountPaisa', width: 16, align: 'right', type: 'currency_paisa' },
          { header: 'Paid (PKR)', key: 'paidAmountPaisa', width: 15, align: 'right', type: 'currency_paisa' },
          { header: 'Balance Due (PKR)', key: 'amountDuePaisa', width: 17, align: 'right', type: 'currency_paisa' },
        ],
        rows: data.unpaidPurchases as Record<string, unknown>[],
      },
    ],
  };
}

export async function prepareExportDataset(
  reportType: Exclude<ExportType, 'tax'>,
  filters: ReportFilterInput,
  sellerScopeId: number | null,
  scopeOptions?: ExportScopeOptions
): Promise<PreparedExportDataset> {
  const effectiveShopId = scopeOptions?.shopId ?? filters.shopId ?? null;
  const effectiveShopIds = effectiveShopId ? null : (scopeOptions?.shopIds ?? null);
  const scopeLabel = sellerScopeId
    ? `Shopkeeper Counter Scoped (Branch #${effectiveShopId ?? 'Assigned'}, No Cost/Margin)`
    : effectiveShopId
      ? `Owner Scope (Branch #${effectiveShopId})`
      : 'Owner Full Scope (All Shops Combined)';
  const appliedFiltersSummary = summarizeFilters(filters, {
    shopId: effectiveShopId,
    shopIds: effectiveShopIds,
  });

  if (reportType === 'sales_workbook') {
    const [salesSpec, returnsSpec, refundsSpec, productsSpec, categoriesSpec, sellersSpec] = await Promise.all([
      buildSingleSheetSpec('sales', filters, null, scopeOptions),
      buildSingleSheetSpec('returns', filters, null, scopeOptions),
      buildSingleSheetSpec('refunds', filters, null, scopeOptions),
      buildSingleSheetSpec('products', filters, null, scopeOptions),
      buildSingleSheetSpec('categories', filters, null, scopeOptions),
      buildSingleSheetSpec('sellers', filters, null, scopeOptions),
    ]);
    const sheets = [
      salesSpec.sheets[0],
      salesSpec.sheets[1],
      returnsSpec.sheets[0],
      refundsSpec.sheets[0],
      productsSpec.sheets[0],
      categoriesSpec.sheets[0],
      sellersSpec.sheets[0],
    ];
    let totalRows = 0;
    let truncated = false;
    for (const sh of sheets) {
      const capped = capRows(sh.rows);
      sh.rows = capped.rows;
      totalRows += capped.rows.length;
      if (capped.truncated) truncated = true;
    }
    return {
      title: 'Sales Operations Multi-Sheet Workbook',
      filenameBase: `velacore-sales-workbook-${getKarachiDateParts().ymdCompact}`,
      rangeLabel: salesSpec.rangeLabel,
      appliedFiltersSummary,
      scopeLabel,
      notes: salesSpec.notes,
      summaryCards: salesSpec.summaryCards,
      sheets,
      totalRows,
      truncated,
    };
  }

  if (reportType === 'inventory_workbook') {
    const [invSpec, movSpec, expSpec] = await Promise.all([
      buildSingleSheetSpec('inventory', filters, null, scopeOptions),
      buildSingleSheetSpec('inventory-movements', filters, null, scopeOptions),
      buildSingleSheetSpec('expiry', filters, null, scopeOptions),
    ]);
    const sheets = [invSpec.sheets[0], invSpec.sheets[1], movSpec.sheets[0], expSpec.sheets[0]];
    let totalRows = 0;
    let truncated = false;
    for (const sh of sheets) {
      const capped = capRows(sh.rows);
      sh.rows = capped.rows;
      totalRows += capped.rows.length;
      if (capped.truncated) truncated = true;
    }
    return {
      title: 'Inventory Valuation & Batch Workbook',
      filenameBase: `velacore-inventory-workbook-${getKarachiDateParts().ymdCompact}`,
      rangeLabel: invSpec.rangeLabel,
      appliedFiltersSummary,
      scopeLabel,
      notes: invSpec.notes,
      summaryCards: invSpec.summaryCards,
      sheets,
      totalRows,
      truncated,
    };
  }

  if (reportType === 'accounting_workbook') {
    const [plSpec, expSpec, paySpec, recSpec, apSpec] = await Promise.all([
      buildSingleSheetSpec('profit-loss', filters, null, scopeOptions),
      buildSingleSheetSpec('expenses', filters, null, scopeOptions),
      buildSingleSheetSpec('payments', filters, null, scopeOptions),
      buildSingleSheetSpec('receivables', filters, null, scopeOptions),
      buildSingleSheetSpec('payables', filters, null, scopeOptions),
    ]);
    const sheets = [
      plSpec.sheets[0],
      plSpec.sheets[1],
      expSpec.sheets[0],
      paySpec.sheets[0],
      paySpec.sheets[1],
      recSpec.sheets[0],
      apSpec.sheets[0],
    ];
    let totalRows = 0;
    let truncated = false;
    for (const sh of sheets) {
      const capped = capRows(sh.rows);
      sh.rows = capped.rows;
      totalRows += capped.rows.length;
      if (capped.truncated) truncated = true;
    }
    return {
      title: 'Accounting & Financial Statements Workbook',
      filenameBase: `velacore-accounting-workbook-${getKarachiDateParts().ymdCompact}`,
      rangeLabel: plSpec.rangeLabel,
      appliedFiltersSummary,
      scopeLabel,
      notes: plSpec.notes,
      summaryCards: plSpec.summaryCards,
      sheets,
      totalRows,
      truncated,
    };
  }

  const single = await buildSingleSheetSpec(reportType, filters, sellerScopeId, scopeOptions);
  let totalRows = 0;
  let truncated = false;
  for (const sh of single.sheets) {
    const capped = capRows(sh.rows);
    sh.rows = capped.rows;
    totalRows += capped.rows.length;
    if (capped.truncated) truncated = true;
  }

  return {
    title: single.title,
    filenameBase: `velacore-${reportType}-report-${getKarachiDateParts().ymdCompact}`,
    rangeLabel: single.rangeLabel,
    appliedFiltersSummary,
    scopeLabel,
    notes: single.notes,
    summaryCards: single.summaryCards,
    sheets: single.sheets,
    totalRows,
    truncated,
  };
}

export function renderCsvBuffer(dataset: PreparedExportDataset): Buffer {
  const sheet = dataset.sheets[0];
  const lines: string[] = [];
  lines.push(sheet.columns.map((c) => sanitizeCsvCell(c.header)).join(','));
  for (const row of sheet.rows) {
    lines.push(
      sheet.columns
        .map((col) => sanitizeCsvCell(formatCellForCsvOrPdf(row[col.key as string], col)))
        .join(',')
    );
  }
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

export async function renderExcelBuffer(
  dataset: PreparedExportDataset,
  shopName: string,
  generatedBy: string
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = shopName;
  workbook.created = new Date();

  const generatedAtPkt = formatDateTimeKarachiAscii(new Date());

  for (const spec of dataset.sheets) {
    const safeName = spec.name.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Report';
    const ws = workbook.addWorksheet(safeName, {
      views: [{ state: 'frozen', ySplit: 6 }],
    });

    const colCount = Math.max(2, spec.columns.length);
    ws.getCell(1, 1).value = sanitizeExcelCellValue(`${shopName} - ${spec.title}`);
    ws.getCell(1, 1).font = { bold: true, size: 13, color: { argb: 'FF0F172A' } };

    ws.getCell(2, 1).value = sanitizeExcelCellValue(`Period: ${dataset.rangeLabel}`);
    ws.getCell(2, 1).font = { size: 10, color: { argb: 'FF334155' } };

    ws.getCell(3, 1).value = sanitizeExcelCellValue(
      `Generated (PKT): ${generatedAtPkt} | Generated By: ${generatedBy} | Scope: ${dataset.scopeLabel}`
    );
    ws.getCell(3, 1).font = { size: 9, color: { argb: 'FF64748B' } };

    ws.getCell(4, 1).value = sanitizeExcelCellValue(
      `Filters: ${dataset.appliedFiltersSummary}${dataset.truncated ? ` | TRUNCATED AT ${MAX_EXPORT_ROWS} ROWS` : ''}`
    );
    ws.getCell(4, 1).font = { size: 9, color: { argb: 'FF64748B' } };

    const headerRow = ws.getRow(6);
    spec.columns.forEach((col, idx) => {
      const cell = headerRow.getCell(idx + 1);
      cell.value = sanitizeExcelCellValue(col.header);
      cell.font = { bold: true, size: 10, color: { argb: 'FF0F172A' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      cell.alignment = { horizontal: col.align || 'left', vertical: 'middle' };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      };
      ws.getColumn(idx + 1).width = col.width || Math.max(12, Math.min(34, col.header.length + 4));
    });
    headerRow.height = 22;

    if (spec.rows.length === 0) {
      ws.getCell(7, 1).value = 'No records matched the selected filters.';
      ws.getCell(7, 1).font = { italic: true, color: { argb: 'FF64748B' } };
    } else {
      spec.rows.forEach((row, rIdx) => {
        const excelRow = ws.getRow(7 + rIdx);
        spec.columns.forEach((col, cIdx) => {
          const cell = excelRow.getCell(cIdx + 1);
          const formatted = formatCellForExcel(row[col.key as string], col);
          cell.value = formatted.value;
          if (formatted.numFmt) cell.numFmt = formatted.numFmt;
          cell.alignment = { horizontal: col.align || 'left', vertical: 'middle' };
          cell.font = { size: 10, color: { argb: 'FF1E293B' } };
        });
      });
    }

    if (spec.notes && spec.notes.length > 0) {
      const noteStart = Math.max(8, 7 + spec.rows.length + 1);
      spec.notes.forEach((note, idx) => {
        ws.getCell(noteStart + idx, 1).value = sanitizeExcelCellValue(`Note: ${note}`);
        ws.getCell(noteStart + idx, 1).font = { italic: true, size: 9, color: { argb: 'FF64748B' } };
      });
    }

    // Touch colCount to avoid unused lint issues
    void colCount;
  }

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

export async function renderPdfBuffer(
  dataset: PreparedExportDataset,
  shop: { shopName: string; shopAddress?: string | null; contactNumber?: string | null; shopLogoUrl?: string | null },
  generatedBy: string,
  preferredOrientation?: 'landscape' | 'portrait'
): Promise<Buffer> {
  const sheet = dataset.sheets[0];
  const isWide = preferredOrientation ? preferredOrientation === 'landscape' : sheet.columns.length > 6;
  const pageWidth = isWide ? 841.89 : 595.28;
  const pageHeight = isWide ? 595.28 : 841.89;
  const margin = 30;
  const contentWidth = pageWidth - margin * 2;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`${shop.shopName} - ${dataset.title}`);
  pdfDoc.setSubject(dataset.rangeLabel);

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const logoImage = await tryEmbedShopLogo(pdfDoc, shop.shopLogoUrl);

  const dark = rgb(0.06, 0.09, 0.16);
  const muted = rgb(0.39, 0.45, 0.55);
  const accent = rgb(0.11, 0.25, 0.69);
  const headerBg = rgb(0.95, 0.96, 0.98);
  const zebraBg = rgb(0.985, 0.99, 0.995);
  const lineCol = rgb(0.84, 0.87, 0.91);

  const cols = sheet.columns;
  const totalDefinedWidth = cols.reduce((s, c) => s + (c.width || 16), 0);
  const colWidths = cols.map((c) => ((c.width || 16) / totalDefinedWidth) * contentWidth);

  const MAX_PDF_ROWS = 1500;
  const pdfRows = sheet.rows.slice(0, MAX_PDF_ROWS);
  const pdfRowTruncated = sheet.rows.length > MAX_PDF_ROWS || dataset.truncated;

  let page: PDFPage = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  // Header Banner
  if (logoImage) {
    const dims = logoImage.scale(1);
    const ratio = Math.min(36 / dims.width, 36 / dims.height);
    const drawW = dims.width * ratio;
    const drawH = dims.height * ratio;
    page.drawImage(logoImage, { x: margin, y: y - drawH, width: drawW, height: drawH });
  }
  const titleX = logoImage ? margin + 44 : margin;
  page.drawText(sanitizeWinAnsi(shop.shopName), { x: titleX, y: y - 11, size: 12, font: fontBold, color: dark });
  page.drawText(sanitizeWinAnsi(dataset.title), { x: titleX, y: y - 25, size: 10.5, font: fontBold, color: accent });

  const rightMeta = sanitizeWinAnsi(`Period: ${dataset.rangeLabel}`);
  const rightMetaW = fontRegular.widthOfTextAtSize(rightMeta, 8.5);
  page.drawText(rightMeta, { x: pageWidth - margin - rightMetaW, y: y - 11, size: 8.5, font: fontRegular, color: dark });

  const genMeta = sanitizeWinAnsi(`Generated (PKT): ${formatDateTimeKarachiAscii(new Date())} | By: ${generatedBy}`);
  const genMetaW = fontRegular.widthOfTextAtSize(genMeta, 7.5);
  page.drawText(genMeta, { x: pageWidth - margin - genMetaW, y: y - 24, size: 7.5, font: fontRegular, color: muted });

  y -= 36;
  page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.75, color: lineCol });
  y -= 13;

  // Filters line
  const filterLine = clipTextToWidth(
    `Scope: ${dataset.scopeLabel} | ${dataset.appliedFiltersSummary}`,
    fontRegular,
    7.5,
    contentWidth
  );
  page.drawText(filterLine, { x: margin, y, size: 7.5, font: fontRegular, color: muted });
  y -= 14;

  // Summary KPI Strip
  if (dataset.summaryCards.length > 0) {
    const boxGap = 8;
    const count = Math.min(4, dataset.summaryCards.length);
    const boxW = (contentWidth - boxGap * (count - 1)) / count;
    const boxH = 30;
    for (let i = 0; i < count; i++) {
      const card = dataset.summaryCards[i];
      const bx = margin + i * (boxW + boxGap);
      page.drawRectangle({
        x: bx,
        y: y - boxH,
        width: boxW,
        height: boxH,
        color: headerBg,
        borderColor: lineCol,
        borderWidth: 0.6,
      });
      page.drawText(clipTextToWidth(card.label, fontRegular, 7, boxW - 10), {
        x: bx + 6,
        y: y - 10,
        size: 7,
        font: fontRegular,
        color: muted,
      });
      page.drawText(clipTextToWidth(card.value, fontBold, 9, boxW - 10), {
        x: bx + 6,
        y: y - 23,
        size: 9,
        font: fontBold,
        color: dark,
      });
    }
    y -= boxH + 12;
  }

  const drawTableHeader = () => {
    const rowH = 18;
    page.drawRectangle({ x: margin, y: y - rowH, width: contentWidth, height: rowH, color: headerBg });
    let x = margin;
    cols.forEach((col, idx) => {
      const w = colWidths[idx];
      const label = clipTextToWidth(col.header, fontBold, 7.2, w - 6);
      const tx =
        col.align === 'right'
          ? x + w - 3 - fontBold.widthOfTextAtSize(label, 7.2)
          : x + 3;
      page.drawText(label, { x: tx, y: y - 12, size: 7.2, font: fontBold, color: dark });
      x += w;
    });
    page.drawLine({ start: { x: margin, y: y - rowH }, end: { x: pageWidth - margin, y: y - rowH }, thickness: 0.75, color: lineCol });
    y -= rowH;
  };

  drawTableHeader();

  if (pdfRows.length === 0) {
    y -= 20;
    page.drawText('No records found for the selected filter criteria.', {
      x: margin + 4,
      y,
      size: 8.5,
      font: fontRegular,
      color: muted,
    });
    y -= 16;
  } else {
    const rowH = 15;
    pdfRows.forEach((row, idx) => {
      if (y - rowH < margin + 28) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin;
        page.drawText(
          sanitizeWinAnsi(`${shop.shopName} - ${dataset.title} (${dataset.rangeLabel})`),
          { x: margin, y: y - 10, size: 8, font: fontBold, color: muted }
        );
        y -= 18;
        drawTableHeader();
      }
      if (idx % 2 === 1) {
        page.drawRectangle({ x: margin, y: y - rowH, width: contentWidth, height: rowH, color: zebraBg });
      }
      let x = margin;
      cols.forEach((col, cIdx) => {
        const w = colWidths[cIdx];
        const rawText = formatCellForCsvOrPdf(row[col.key as string], col);
        const clipped = clipTextToWidth(rawText, fontRegular, 7, w - 6);
        const tx =
          col.align === 'right'
            ? x + w - 3 - fontRegular.widthOfTextAtSize(clipped, 7)
            : x + 3;
        page.drawText(clipped, { x: tx, y: y - 10.5, size: 7, font: fontRegular, color: dark });
        x += w;
      });
      y -= rowH;
    });
  }

  // Caveats / truncation footer note
  const notesToPrint = [...dataset.notes];
  if (pdfRowTruncated) {
    notesToPrint.unshift(
      `PDF table displays the first ${Math.min(pdfRows.length, MAX_PDF_ROWS)} rows; use CSV or Excel (.xlsx) for full exports (up to ${MAX_EXPORT_ROWS} rows).`
    );
  }
  if (notesToPrint.length > 0) {
    y -= 10;
    for (const note of notesToPrint.slice(0, 3)) {
      if (y < margin + 22) {
        page = pdfDoc.addPage([pageWidth, pageHeight]);
        y = pageHeight - margin - 10;
      }
      page.drawText(clipTextToWidth(`Note: ${note}`, fontRegular, 7.2, contentWidth), {
        x: margin,
        y,
        size: 7.2,
        font: fontRegular,
        color: muted,
      });
      y -= 10;
    }
  }

  // Stamp Page X of Y on all pages
  const pages = pdfDoc.getPages();
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    const footerLeft = sanitizeWinAnsi(`${shop.shopName} | Currency: PKR | Timezone: Asia/Karachi`);
    const footerRight = `Page ${idx + 1} of ${totalPages}`;
    p.drawLine({
      start: { x: margin, y: margin - 2 },
      end: { x: pageWidth - margin, y: margin - 2 },
      thickness: 0.4,
      color: lineCol,
    });
    p.drawText(footerLeft, { x: margin, y: margin - 12, size: 7, font: fontRegular, color: muted });
    p.drawText(footerRight, {
      x: pageWidth - margin - fontRegular.widthOfTextAtSize(footerRight, 7),
      y: margin - 12,
      size: 7,
      font: fontRegular,
      color: muted,
    });
  });

  const saved = await pdfDoc.save();
  return Buffer.from(saved);
}

export async function generateReportExport(params: {
  actor: { id: number; role: string; fullName: string; assignedShopId?: number | null };
  reportType: ExportType;
  format: 'csv' | 'xlsx' | 'pdf';
  filters: ReportFilterInput;
  shopId?: number | null;
  shopIds?: number[] | null;
  paperOrientation?: 'landscape' | 'portrait';
  ipAddress?: string | null;
}): Promise<
  | {
      ok: true;
      buffer: Buffer;
      contentType: string;
      filename: string;
      rowCount: number;
      truncated: boolean;
    }
  | { ok: false; status: number; code: string; error: string }
> {
  if (params.reportType === 'tax') {
    return {
      ok: false,
      status: 400,
      code: 'TAX_NOT_APPLICABLE',
      error: 'Tax / GST collection is not tracked in VelaCore and cannot be exported.',
    };
  }

  const isOwner = params.actor.role === 'owner';
  if (!isOwner && !SELLER_ALLOWED_REPORT_TYPES.has(params.reportType)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Shopkeepers are not permitted to export owner-only financial, supplier, or store-wide reports.',
    };
  }

  const sellerScopeId = isOwner ? null : params.actor.id;
  const effectiveShopId = isOwner
    ? (params.shopId ?? params.filters.shopId ?? null)
    : (params.actor.assignedShopId ?? params.shopId ?? params.filters.shopId ?? null);
  const effectiveShopIds = isOwner && !effectiveShopId ? (params.shopIds ?? null) : null;

  const dataset = await prepareExportDataset(params.reportType, params.filters, sellerScopeId, {
    shopId: effectiveShopId,
    shopIds: effectiveShopIds,
  });

  const db = getRuntimeDb();
  const { platformSettings, shopSettings, shops } = getRuntimeTables();

  let shopInfo: {
    shopName: string;
    shopAddress: string | null;
    contactNumber: string | null;
    shopLogoUrl: string | null;
  };

  if (effectiveShopId && effectiveShopId > 0) {
    await ensureShopDefaults(effectiveShopId);
    const [[shopSettingsRow], [shopRow]] = await Promise.all([
      db.select().from(shopSettings).where(eq(shopSettings.shopId, effectiveShopId)).limit(1),
      db.select().from(shops).where(eq(shops.id, effectiveShopId)).limit(1),
    ]);
    const branchSuffix = shopRow?.code ? ` (${shopRow.code})` : '';
    shopInfo = {
      shopName: `${shopSettingsRow?.shopName || shopRow?.name || 'VelaCore Retail Store'}${branchSuffix}`,
      shopAddress: shopSettingsRow?.shopAddress || shopRow?.address || null,
      contactNumber: shopSettingsRow?.contactNumber || shopRow?.phone || null,
      shopLogoUrl: shopSettingsRow?.shopLogoUrl || null,
    };
  } else {
    const [[platformRow], [primaryShop]] = await Promise.all([
      db.select().from(platformSettings).limit(1),
      db
        .select()
        .from(shops)
        .where(ne(shops.status, 'archived'))
        .orderBy(desc(shops.isPrimary), asc(shops.id))
        .limit(1),
    ]);
    const [primarySettings] = primaryShop
      ? await db.select().from(shopSettings).where(eq(shopSettings.shopId, primaryShop.id)).limit(1)
      : [];
    shopInfo = {
      shopName: `${platformRow?.appName || 'VelaCore'} (All Shops Combined)`,
      shopAddress: primarySettings?.shopAddress || primaryShop?.address || null,
      contactNumber: primarySettings?.contactNumber || primaryShop?.phone || null,
      shopLogoUrl: primarySettings?.shopLogoUrl || null,
    };
  }

  let buffer: Buffer;
  let contentType: string;
  let ext: string;

  if (params.format === 'csv') {
    buffer = renderCsvBuffer(dataset);
    contentType = 'text/csv; charset=utf-8';
    ext = 'csv';
  } else if (params.format === 'xlsx') {
    buffer = await renderExcelBuffer(dataset, shopInfo.shopName, params.actor.fullName);
    contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    ext = 'xlsx';
  } else {
    buffer = await renderPdfBuffer(dataset, shopInfo, params.actor.fullName, params.paperOrientation);
    contentType = 'application/pdf';
    ext = 'pdf';
  }

  await writeAuditLog({
    shopId: effectiveShopId ?? null,
    userId: params.actor.id,
    userRole: params.actor.role,
    action: 'REPORT_EXPORTED',
    entityType: 'report_export',
    entityId: params.reportType,
    newValues: {
      shopId: effectiveShopId ?? null,
      reportType: params.reportType,
      format: params.format,
      rowCount: dataset.totalRows,
      truncated: dataset.truncated,
      scope: sellerScopeId ? 'seller_scoped' : effectiveShopId ? 'owner_shop_scoped' : 'owner_all_shops',
      rangeLabel: dataset.rangeLabel,
      filters: params.filters,
    },
    ipAddress: params.ipAddress || null,
  });

  return {
    ok: true,
    buffer,
    contentType,
    filename: `${dataset.filenameBase}.${ext}`,
    rowCount: dataset.totalRows,
    truncated: dataset.truncated,
  };
}
