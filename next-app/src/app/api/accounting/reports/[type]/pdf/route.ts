import { asc, desc, eq, ne } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import {
  getCashFlowReport,
  getFinancialProfitAndLoss,
} from '@velacore/server/services/accounting.service.ts';
import { listExpenses } from '@velacore/server/services/expense.service.ts';
import { generateFinancialStatementPdfBuffer } from '@velacore/server/services/pdf.service.ts';
import {
  apiError,
  authenticateRequest,
  binaryResponse,
  handleApiError,
  resolveRouteShopScope,
} from '../../../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

function formatPkrPdf(paisa: number): string {
  const val = Number(paisa || 0) / 100;
  const formatted = new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(val));
  return val < 0 ? `-Rs. ${formatted}` : `Rs. ${formatted}`;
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
    if (!['profit_loss', 'cash_flow', 'expenses'].includes(type)) {
      return apiError(400, 'BAD_REQUEST', 'Unsupported financial PDF report type', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    const db = getRuntimeDb();
    const { shopSettings, shops } = getRuntimeTables();
    let targetSettingsShopId: number | null =
      scope.mode === 'single' && scope.shopId ? scope.shopId : null;
    if (!targetSettingsShopId) {
      const [firstShop] = await db
        .select({ id: shops.id })
        .from(shops)
        .where(ne(shops.status, 'archived'))
        .orderBy(desc(shops.isPrimary), asc(shops.id))
        .limit(1);
      targetSettingsShopId = firstShop?.id ?? null;
    }
    const settings = targetSettingsShopId
      ? (
          await db
            .select()
            .from(shopSettings)
            .where(eq(shopSettings.shopId, targetSettingsShopId))
            .limit(1)
        )[0]
      : undefined;
    const shopName = settings?.shopName || scope.shop?.name || 'VelaCore Retail Store';
    const shopAddress = settings?.shopAddress || 'Karachi, Pakistan';
    const shopPhone = settings?.contactNumber || '+92 300 0000000';
    const branchLabel =
      scope.mode === 'single' && scope.shop
        ? `${scope.shop.code} - ${scope.shop.name}`
        : 'All Shops Combined';

    const sp = req.nextUrl.searchParams;
    const preset = String(sp.get('preset') || 'this_month');
    const start = sp.get('start') ?? undefined;
    const end = sp.get('end') ?? undefined;

    let rangeLabel = preset;
    const sections: Array<{
      heading: string;
      rows: Array<{ label: string; value: string; bold?: boolean; indent?: boolean }>;
    }> = [];
    const footnotes: string[] = [];

    if (type === 'profit_loss') {
      const pnl = await getFinancialProfitAndLoss({
        preset,
        start,
        end,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      const s = pnl.statement;
      rangeLabel = pnl.range.label;
      sections.push({
        heading: 'Revenue & Sales Returns',
        rows: [
          {
            label: `Gross List Sales & Extra Charges (${s.orderCount} orders)`,
            value: formatPkrPdf(s.grossListSalesPaisa),
          },
          { label: 'Less: Sales Discounts', value: formatPkrPdf(-s.salesDiscountsPaisa), indent: true },
          { label: 'Invoiced Gross Sales', value: formatPkrPdf(s.invoicedGrossSalesPaisa) },
          {
            label: `Less: Customer Sales Returns (${s.returnCount} returns)`,
            value: formatPkrPdf(-s.salesReturnsPaisa),
            indent: true,
          },
          { label: 'Net Sales Revenue', value: formatPkrPdf(s.netSalesRevenuePaisa), bold: true },
        ],
      });
      sections.push({
        heading: 'Cost of Goods Sold (WAC Snapshot)',
        rows: [
          { label: 'Gross COGS at Sale', value: formatPkrPdf(s.grossCogsPaisa) },
          {
            label: 'Less: Saleable Restocked Returns Reversal',
            value: formatPkrPdf(-s.restockedCogsReversalPaisa),
            indent: true,
          },
          {
            label: 'Damaged / Expired Returns Retained Cost (Memo)',
            value: formatPkrPdf(s.damagedExpiredReturnCostPaisa),
            indent: true,
          },
          { label: 'Net Cost of Goods Sold', value: formatPkrPdf(s.netCogsPaisa), bold: true },
          {
            label: `Gross Profit${s.grossMarginPercent !== null ? ` (${s.grossMarginPercent}%)` : ''}`,
            value: formatPkrPdf(s.grossProfitPaisa),
            bold: true,
          },
        ],
      });
      sections.push({
        heading: 'Operating Expenses & Estimated Net Profit',
        rows: [
          ...pnl.expenseBreakdown.map((eb) => ({
            label: `${eb.categoryName} (${eb.accountCode} - ${eb.expenseCount})`,
            value: formatPkrPdf(eb.amountPaisa),
            indent: true,
          })),
          { label: 'Total Operating Expenses (Posted)', value: formatPkrPdf(s.operatingExpensesPaisa), bold: true },
          { label: 'Operating Profit', value: formatPkrPdf(s.operatingProfitPaisa) },
          { label: 'Net Inventory Write-Offs / Shrinkage', value: formatPkrPdf(s.inventoryWriteOffPaisa) },
          {
            label: `Estimated Net Profit${s.netMarginPercent !== null ? ` (${s.netMarginPercent}%)` : ''}`,
            value: formatPkrPdf(s.netProfitEstimatePaisa),
            bold: true,
          },
          {
            label: `Memo: Inventory Stock Purchased (${s.receivedPurchasesCount} receipts, Inventory Asset 1200)`,
            value: formatPkrPdf(s.inventoryPurchasedAssetPaisa),
          },
        ],
      });
      footnotes.push(pnl.accountingBasis.basis);
      footnotes.push(pnl.accountingBasis.inventoryPurchasesNote);
      footnotes.push(pnl.accountingBasis.netProfitCaveat);
    } else if (type === 'cash_flow') {
      const cf = await getCashFlowReport({
        preset,
        start,
        end,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      const s = cf.summary;
      rangeLabel = cf.range.label;
      sections.push({
        heading: 'Operating Cash Flows (Payment Dates)',
        rows: [
          { label: 'Customer Sales & Balance Collections', value: formatPkrPdf(s.customerSalesCollectionsPaisa) },
          {
            label: 'Less: Customer Payment Reversals',
            value: formatPkrPdf(-s.customerPaymentReversalsPaisa),
            indent: true,
          },
          { label: 'Net Customer Cash Collections', value: formatPkrPdf(s.netCustomerCollectionsPaisa), bold: true },
          { label: 'Cash/Bank Refunds Paid to Customers', value: formatPkrPdf(-s.cashRefundsPaidOutPaisa) },
          { label: 'Supplier Payments Paid Out', value: formatPkrPdf(-s.supplierPaymentsOutPaisa) },
          { label: 'Operating Expenses Paid Out', value: formatPkrPdf(-s.operatingExpensesPaidOutPaisa) },
          { label: 'Net Operating Cash Flow', value: formatPkrPdf(s.netOperatingCashFlowPaisa), bold: true },
        ],
      });
      sections.push({
        heading: 'Capital, Drawings & Channel Movement Summary',
        rows: [
          { label: 'Owner Capital & Opening Cash Inflows', value: formatPkrPdf(s.capitalOpeningInflowPaisa) },
          { label: 'Owner Drawings Outflows', value: formatPkrPdf(-s.ownerDrawingsOutflowPaisa) },
          { label: 'Other Cash Adjustments (Net)', value: formatPkrPdf(s.otherCashAdjustmentsNetPaisa) },
          { label: 'Net Cash Flow for Period', value: formatPkrPdf(s.netCashFlowPaisa), bold: true },
          { label: 'Ending Book Cash & Bank Balance', value: formatPkrPdf(s.endingCashBalancePaisa), bold: true },
          ...cf.channels.map((ch) => ({
            label: `${ch.code} ${ch.name} (In: ${formatPkrPdf(ch.inflowPaisa)} / Out: ${formatPkrPdf(ch.outflowPaisa)})`,
            value: formatPkrPdf(ch.netFlowPaisa),
            indent: true,
          })),
        ],
      });
      footnotes.push(cf.methodology);
    } else {
      const expRes = await listExpenses({
        preset,
        start,
        end,
        status: 'posted',
        paidStatus: 'all',
        page: 1,
        pageSize: 200,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      rangeLabel = preset === 'all' ? 'All Time' : preset.replace(/_/g, ' ');
      sections.push({
        heading: 'Posted Operating Expense Summary',
        rows: [
          { label: 'Posted Expense Count', value: String(expRes.summary.postedCount), bold: true },
          { label: 'Total Posted Expenses', value: formatPkrPdf(expRes.summary.postedTotalPaisa), bold: true },
          { label: 'Total Paid Out', value: formatPkrPdf(expRes.summary.postedPaidPaisa) },
          { label: 'Unpaid Expense Payables', value: formatPkrPdf(expRes.summary.postedUnpaidPaisa) },
        ],
      });
      sections.push({
        heading: 'Posted Expense Entries',
        rows: expRes.expenses.map((e) => ({
          label: `${e.expenseNumber} | ${e.categoryName} | ${e.description.slice(0, 42)} (${e.paidStatus})`,
          value: formatPkrPdf(e.amountPaisa),
        })),
      });
      footnotes.push('Draft and reversed expenses are excluded from posted expense totals and financial profit statements.');
    }

    const buffer = await generateFinancialStatementPdfBuffer({
      reportType: type as 'profit_loss' | 'cash_flow' | 'expenses',
      shopName,
      shopAddress,
      shopPhone,
      branchLabel,
      rangeLabel,
      generatedBy: auth.auth.user.fullName || auth.auth.user.username,
      sections,
      footnotes,
    });

    return binaryResponse(buffer, 'application/pdf', {
      disposition: 'attachment',
      filename: `velacore-${type}-${new Date().toISOString().slice(0, 10)}.pdf`,
      cacheControl: 'no-store',
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/accounting/reports/[type]/pdf error:', error, {
      fallbackMessage: 'Failed to generate financial PDF report',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
