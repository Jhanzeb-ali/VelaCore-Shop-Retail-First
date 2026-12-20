import type { NextRequest } from 'next/server';
import { toDateValue } from '@velacore/db/dialect.ts';
import { listExpensesQuerySchema } from '@velacore/server/lib/validations/accounting.ts';
import { sanitizeCsvCell } from '@velacore/server/security.ts';
import {
  getCashFlowReport,
  getCustomerReceivablesReport,
  getFinancialProfitAndLoss,
  getSupplierPayablesReport,
  listJournalEntries,
} from '@velacore/server/services/accounting.service.ts';
import { listExpenses } from '@velacore/server/services/expense.service.ts';
import {
  apiError,
  authenticateRequest,
  binaryResponse,
  handleApiError,
  resolveRouteShopScope,
} from '../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

function formatPkrCsv(paisa: number): string {
  return (Number(paisa || 0) / 100).toFixed(2);
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const r of rows) lines.push(r.map(sanitizeCsvCell).join(','));
  return lines.join('\n');
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ type: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'accounting:manage',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const { type } = await params;
    const sp = req.nextUrl.searchParams;
    const preset = String(sp.get('preset') || 'this_month');
    const start = sp.get('start') ?? undefined;
    const end = sp.get('end') ?? undefined;

    let csv = '';
    const filename = `velacore-${type}-${new Date().toISOString().slice(0, 10)}.csv`;

    if (type === 'profit_loss') {
      const pnl = await getFinancialProfitAndLoss({
        preset,
        start,
        end,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      const s = pnl.statement;
      csv = toCsv(
        ['Line Item', 'Amount (PKR)', 'Period'],
        [
          ['Gross List Sales + Extra Charges', formatPkrCsv(s.grossListSalesPaisa), pnl.range.label],
          ['Less: Sales Discounts', formatPkrCsv(-s.salesDiscountsPaisa), pnl.range.label],
          ['Invoiced Gross Sales', formatPkrCsv(s.invoicedGrossSalesPaisa), pnl.range.label],
          ['Less: Customer Sales Returns', formatPkrCsv(-s.salesReturnsPaisa), pnl.range.label],
          ['Net Sales Revenue', formatPkrCsv(s.netSalesRevenuePaisa), pnl.range.label],
          ['Gross COGS (Sale Snapshot WAC)', formatPkrCsv(s.grossCogsPaisa), pnl.range.label],
          ['Less: Restocked Return COGS Reversal', formatPkrCsv(-s.restockedCogsReversalPaisa), pnl.range.label],
          ['Net Cost of Goods Sold', formatPkrCsv(s.netCogsPaisa), pnl.range.label],
          ['Gross Profit', formatPkrCsv(s.grossProfitPaisa), pnl.range.label],
          ...pnl.expenseBreakdown.map((eb) => [
            `Expense: ${eb.categoryName} (${eb.accountCode})`,
            formatPkrCsv(eb.amountPaisa),
            pnl.range.label,
          ]),
          ['Total Operating Expenses (Posted)', formatPkrCsv(s.operatingExpensesPaisa), pnl.range.label],
          ['Operating Profit', formatPkrCsv(s.operatingProfitPaisa), pnl.range.label],
          ['Net Inventory Write-Offs / Adjustments', formatPkrCsv(s.inventoryWriteOffPaisa), pnl.range.label],
          ['Estimated Net Profit', formatPkrCsv(s.netProfitEstimatePaisa), pnl.range.label],
          ['Inventory Purchased (Asset 1200, Not Expense)', formatPkrCsv(s.inventoryPurchasedAssetPaisa), pnl.range.label],
        ]
      );
    } else if (type === 'cash_flow') {
      const cf = await getCashFlowReport({
        preset,
        start,
        end,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      const s = cf.summary;
      csv = toCsv(
        ['Cash Flow Line', 'Amount (PKR)', 'Period'],
        [
          ['Customer Sales & Balance Collections', formatPkrCsv(s.customerSalesCollectionsPaisa), cf.range.label],
          ['Less: Customer Payment Reversals', formatPkrCsv(-s.customerPaymentReversalsPaisa), cf.range.label],
          ['Net Customer Collections', formatPkrCsv(s.netCustomerCollectionsPaisa), cf.range.label],
          ['Cash & Bank Refunds Paid Out', formatPkrCsv(-s.cashRefundsPaidOutPaisa), cf.range.label],
          ['Supplier Payments Paid Out', formatPkrCsv(-s.supplierPaymentsOutPaisa), cf.range.label],
          ['Operating Expenses Paid Out', formatPkrCsv(-s.operatingExpensesPaidOutPaisa), cf.range.label],
          ['Net Operating Cash Flow', formatPkrCsv(s.netOperatingCashFlowPaisa), cf.range.label],
          ['Owner Capital & Opening Cash Inflows', formatPkrCsv(s.capitalOpeningInflowPaisa), cf.range.label],
          ['Owner Drawings Outflows', formatPkrCsv(-s.ownerDrawingsOutflowPaisa), cf.range.label],
          ['Other Cash Adjustments (Net)', formatPkrCsv(s.otherCashAdjustmentsNetPaisa), cf.range.label],
          ['Net Cash Flow for Period', formatPkrCsv(s.netCashFlowPaisa), cf.range.label],
          ['Ending Book Cash & Bank Balance', formatPkrCsv(s.endingCashBalancePaisa), cf.range.label],
        ]
      );
    } else if (type === 'expenses') {
      const parsedExp = listExpensesQuerySchema.safeParse({
        preset,
        start,
        end,
        status: sp.get('status') || 'all',
        paidStatus: sp.get('paidStatus') || 'all',
        categoryId: sp.get('categoryId') ?? undefined,
        q: sp.get('q') ?? undefined,
        page: 1,
        pageSize: 300,
      });
      if (!parsedExp.success) {
        return apiError(
          400,
          'VALIDATION_ERROR',
          parsedExp.error.issues[0]?.message || 'Invalid expense export filters',
          'legacy',
          { omitCodeInLegacy: true }
        );
      }
      const expRes = await listExpenses({
        ...parsedExp.data,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'Expense #',
          'Date',
          'Category',
          'Account',
          'Description',
          'Status',
          'Paid Status',
          'Amount (PKR)',
          'Paid (PKR)',
          'Remaining (PKR)',
          'Method',
          'Reference',
        ],
        expRes.expenses.map((e) => [
          e.expenseNumber,
          toDateValue(e.expenseDate).toISOString(),
          e.categoryName,
          e.accountCode || '5990',
          e.description,
          e.status,
          e.paidStatus,
          formatPkrCsv(e.amountPaisa),
          formatPkrCsv(e.paidAmountPaisa),
          formatPkrCsv(e.remainingPayablePaisa),
          e.paymentMethod,
          e.referenceNumber || '',
        ])
      );
    } else if (type === 'journal_entries') {
      const jeRes = await listJournalEntries({
        preset: preset || 'all',
        start,
        end,
        sourceType: sp.get('sourceType') || 'all',
        status: 'all',
        page: 1,
        pageSize: 200,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      const rows: unknown[][] = [];
      for (const je of jeRes.entries) {
        for (const l of je.lines) {
          rows.push([
            je.entryNumber,
            toDateValue(je.entryDate).toISOString(),
            je.sourceType,
            je.sourceEvent,
            je.referenceNumber || '',
            je.description,
            `${l.accountCodeSnapshot} - ${l.accountNameSnapshot}`,
            formatPkrCsv(l.debitPaisa),
            formatPkrCsv(l.creditPaisa),
            l.memo || '',
          ]);
        }
      }
      csv = toCsv(
        ['Journal #', 'Entry Date', 'Source Type', 'Event', 'Reference', 'Description', 'Account', 'Debit (PKR)', 'Credit (PKR)', 'Line Memo'],
        rows
      );
    } else if (type === 'receivables') {
      const rec = await getCustomerReceivablesReport({
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        ['Invoice #', 'Order #', 'Customer', 'Phone', 'Seller', 'Net Order (PKR)', 'Paid (PKR)', 'Balance Due (PKR)', 'Age Days', 'Bucket'],
        rec.orders.map((o) => [
          o.invoiceNumber,
          o.orderNumber,
          o.customerName,
          o.customerPhone || '',
          o.sellerName,
          formatPkrCsv(o.netOrderTotalPaisa),
          formatPkrCsv(o.effectivePaidPaisa),
          formatPkrCsv(o.balanceDuePaisa),
          o.ageDays,
          o.agingBucket,
        ])
      );
    } else if (type === 'payables') {
      const pay = await getSupplierPayablesReport({
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        ['Purchase #', 'Supplier', 'Supplier Invoice', 'Purchase Date', 'Age Days', 'Total (PKR)', 'Paid (PKR)', 'Payable Due (PKR)', 'Status'],
        pay.unpaidPurchases.map((p) => [
          p.purchaseNumber,
          p.supplierName,
          p.supplierInvoiceNumber || '',
          p.purchaseDate,
          p.ageDays,
          formatPkrCsv(p.totalAmountPaisa),
          formatPkrCsv(p.paidAmountPaisa),
          formatPkrCsv(p.amountDuePaisa),
          p.paymentStatus,
        ])
      );
    } else {
      return apiError(400, 'BAD_REQUEST', 'Unsupported accounting export type', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    return binaryResponse(csv, 'text/csv; charset=utf-8', {
      disposition: 'attachment',
      filename,
      cacheControl: 'no-store',
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/export/[type] error:', error, {
      fallbackMessage: 'Failed to export financial CSV',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
