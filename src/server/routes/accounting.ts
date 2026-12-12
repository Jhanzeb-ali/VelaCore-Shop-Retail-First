import { Router } from 'express';
import { toDateValue } from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  accountingReportQuerySchema,
  cashMovementSchema,
  createAccountSchema,
  listExpensesQuerySchema,
  listJournalEntriesQuerySchema,
  updateAccountSchema,
} from '../lib/validations/accounting.ts';
import {
  createChartAccount,
  executeControlledAccountingBackfill,
  getAccountingBackfillMaintenanceStatus,
  getAccountingHealthReport,
  getAccountingOverviewSummary,
  getCashBankOverview,
  getCashFlowReport,
  getCustomerReceivablesReport,
  getFinancialProfitAndLoss,
  getSupplierPayablesReport,
  listChartOfAccounts,
  listJournalEntries,
  recordCashBankMovement,
  updateChartAccount,
} from '../services/accounting.service.ts';
import { listExpenses } from '../services/expense.service.ts';
import { generateFinancialStatementPdfBuffer } from '../services/pdf.service.ts';
import { sanitizeCsvCell } from '../security.ts';
import { ensureShopDefaults } from '../format.ts';

const router = Router();

function formatPkrCsv(paisa: number): string {
  return (Number(paisa || 0) / 100).toFixed(2);
}

function formatPkrPdf(paisa: number): string {
  const val = Number(paisa || 0) / 100;
  const formatted = new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(val));
  return val < 0 ? `-Rs. ${formatted}` : `Rs. ${formatted}`;
}

// Guard all /accounting/* routes strictly to Shop Owner
router.use('/accounting', requireAuth, requireOwner, requirePermission('accounting:manage'));

router.get('/accounting/summary', async (req, res) => {
  try {
    const parsed = accountingReportQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query parameters' });
      return;
    }
    const data = await getAccountingOverviewSummary(parsed.data);
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('Accounting summary error:', error);
    res.status(500).json({ error: 'Failed to load accounting overview' });
  }
});

// Chart of Accounts
router.get('/accounting/accounts', async (_req, res) => {
  try {
    const accounts = await listChartOfAccounts();
    res.json({ success: true, accounts });
  } catch (error) {
    console.error('List accounts error:', error);
    res.status(500).json({ error: 'Failed to load Chart of Accounts' });
  }
});

router.post('/accounting/accounts', async (req: AuthRequest, res) => {
  try {
    const parsed = createAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid account input' });
      return;
    }
    const result = await createChartAccount(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data,
      req.ip
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.status(201).json({ success: true, account: result.account });
  } catch (error) {
    console.error('Create account error:', error);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

router.patch('/accounting/accounts/:id', async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid account ID' });
      return;
    }
    const parsed = updateAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid account update' });
      return;
    }
    const result = await updateChartAccount(
      { id: req.authUser!.id, role: req.authUser!.role },
      id,
      parsed.data,
      req.ip
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.json({ success: true, account: result.account });
  } catch (error) {
    console.error('Update account error:', error);
    res.status(500).json({ error: 'Failed to update account' });
  }
});

router.delete('/accounting/accounts/:id', (_req, res) => {
  res.status(405).json({
    error: 'Chart of Accounts entries cannot be deleted; archive unused custom accounts instead.',
    code: 'IMMUTABLE_ACCOUNT',
  });
});

// Journal Entries (Read-Only Audit Ledger)
router.get('/accounting/journal-entries', async (req, res) => {
  try {
    const parsed = listJournalEntriesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid journal query' });
      return;
    }
    const data = await listJournalEntries(parsed.data);
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('List journal entries error:', error);
    res.status(500).json({ error: 'Failed to load journal entries' });
  }
});

// Cash & Bank Management
router.get('/accounting/cash-bank', async (_req, res) => {
  try {
    const data = await getCashBankOverview();
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('Cash/bank overview error:', error);
    res.status(500).json({ error: 'Failed to load cash & bank balances' });
  }
});

router.post('/accounting/cash-bank/movements', async (req: AuthRequest, res) => {
  try {
    const parsed = cashMovementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid cash movement' });
      return;
    }
    const result = await recordCashBankMovement(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data,
      req.ip
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.status(result.status).json({
      success: true,
      movement: result.movement,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('Record cash movement error:', error);
    res.status(500).json({ error: 'Failed to record cash/bank movement' });
  }
});

// Receivables & Payables
router.get('/accounting/receivables', async (_req, res) => {
  try {
    const data = await getCustomerReceivablesReport();
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('Customer receivables error:', error);
    res.status(500).json({ error: 'Failed to load customer receivables' });
  }
});

router.get('/accounting/payables', async (_req, res) => {
  try {
    const data = await getSupplierPayablesReport();
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('Supplier payables error:', error);
    res.status(500).json({ error: 'Failed to load supplier payables' });
  }
});

// Financial Reports: P&L and Cash Flow
router.get('/accounting/profit-loss', async (req, res) => {
  try {
    const parsed = accountingReportQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid report query' });
      return;
    }
    const data = await getFinancialProfitAndLoss(parsed.data);
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('Profit & loss error:', error);
    res.status(500).json({ error: 'Failed to generate Profit & Loss statement' });
  }
});

router.get('/accounting/cash-flow', async (req, res) => {
  try {
    const parsed = accountingReportQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid report query' });
      return;
    }
    const data = await getCashFlowReport(parsed.data);
    res.json({ success: true, ...data });
  } catch (error) {
    console.error('Cash flow report error:', error);
    res.status(500).json({ error: 'Failed to generate Cash Flow statement' });
  }
});

// Ledger Health & Historical Backfill
router.get('/accounting/health', async (_req, res) => {
  try {
    const health = await getAccountingHealthReport();
    res.json({ success: true, ...health });
  } catch (error) {
    console.error('Accounting health error:', error);
    res.status(500).json({ error: 'Failed to run accounting health check' });
  }
});

router.post('/accounting/backfill', async (req: AuthRequest, res) => {
  try {
    const result = await executeControlledAccountingBackfill({
      triggeredBy: 'manual',
      actor: { id: req.authUser!.id, role: req.authUser!.role },
      ipAddress: req.ip || null,
      dryRun: false,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.json({
      success: true,
      createdEntries: result.createdEntries,
      runKey: 'runKey' in result ? result.runKey : undefined,
      missingPostingsBefore: result.missingPostingsBefore,
      missingPostingsAfter: result.missingPostingsAfter,
      durationMs: result.durationMs,
      health: result.health,
    });
  } catch (error) {
    console.error('Accounting backfill error:', error);
    res.status(500).json({ error: 'Failed to reconcile accounting ledger' });
  }
});

router.get('/accounting/maintenance/status', async (_req, res) => {
  try {
    const status = await getAccountingBackfillMaintenanceStatus();
    res.json({ success: true, ...status });
  } catch (error) {
    console.error('Accounting maintenance status error:', error);
    res.status(500).json({ error: 'Failed to load accounting maintenance status' });
  }
});

router.post('/accounting/maintenance/backfill', async (req: AuthRequest, res) => {
  try {
    const dryRun = Boolean(req.body?.dryRun);
    const result = await executeControlledAccountingBackfill({
      triggeredBy: 'manual',
      actor: { id: req.authUser!.id, role: req.authUser!.role },
      ipAddress: req.ip || null,
      dryRun,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }
    res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error('Controlled accounting maintenance backfill error:', error);
    res.status(500).json({ error: 'Failed to execute accounting maintenance backfill' });
  }
});

// Financial CSV Exports
router.get('/accounting/export/:type', async (req, res) => {
  try {
    const type = String(req.params.type);
    const toCsv = (headers: string[], rows: unknown[][]) => {
      const lines = [headers.map(sanitizeCsvCell).join(',')];
      for (const r of rows) lines.push(r.map(sanitizeCsvCell).join(','));
      return lines.join('\n');
    };

    const preset = String(req.query.preset || 'this_month');
    const start = req.query.start ? String(req.query.start) : undefined;
    const end = req.query.end ? String(req.query.end) : undefined;

    let csv = '';
    const filename = `velacore-${type}-${new Date().toISOString().slice(0, 10)}.csv`;

    if (type === 'profit_loss') {
      const pnl = await getFinancialProfitAndLoss({ preset, start, end });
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
      const cf = await getCashFlowReport({ preset, start, end });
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
      const parsedExp = listExpensesQuerySchema.parse({
        preset,
        start,
        end,
        status: req.query.status || 'all',
        paidStatus: req.query.paidStatus || 'all',
        categoryId: req.query.categoryId,
        q: req.query.q,
        page: 1,
        pageSize: 300,
      });
      const expRes = await listExpenses(parsedExp);
      csv = toCsv(
        ['Expense #', 'Date', 'Category', 'Account', 'Description', 'Status', 'Paid Status', 'Amount (PKR)', 'Paid (PKR)', 'Remaining (PKR)', 'Method', 'Reference'],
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
        sourceType: String(req.query.sourceType || 'all'),
        status: 'all',
        page: 1,
        pageSize: 200,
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
      const rec = await getCustomerReceivablesReport();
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
      const pay = await getSupplierPayablesReport();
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
      res.status(400).json({ error: 'Unsupported accounting export type' });
      return;
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (error) {
    console.error('Accounting CSV export error:', error);
    res.status(500).json({ error: 'Failed to export financial CSV' });
  }
});

// Financial PDF Statement Downloads (A4)
router.get('/accounting/reports/:type/pdf', async (req: AuthRequest, res) => {
  try {
    const type = String(req.params.type);
    if (!['profit_loss', 'cash_flow', 'expenses'].includes(type)) {
      res.status(400).json({ error: 'Unsupported financial PDF report type' });
      return;
    }
    await ensureShopDefaults();
    const db = getRuntimeDb();
    const { shopSettings } = getRuntimeTables();
    const [settings] = await db.select().from(shopSettings).limit(1);
    const shopName = settings?.shopName || 'VelaCore Retail Store';
    const shopAddress = settings?.shopAddress || 'Karachi, Pakistan';
    const shopPhone = settings?.contactNumber || '+92 300 0000000';

    const preset = String(req.query.preset || 'this_month');
    const start = req.query.start ? String(req.query.start) : undefined;
    const end = req.query.end ? String(req.query.end) : undefined;

    let rangeLabel = preset;
    const sections: Array<{
      heading: string;
      rows: Array<{ label: string; value: string; bold?: boolean; indent?: boolean }>;
    }> = [];
    const footnotes: string[] = [];

    if (type === 'profit_loss') {
      const pnl = await getFinancialProfitAndLoss({ preset, start, end });
      const s = pnl.statement;
      rangeLabel = pnl.range.label;
      sections.push({
        heading: 'Revenue & Sales Returns',
        rows: [
          { label: `Gross List Sales & Extra Charges (${s.orderCount} orders)`, value: formatPkrPdf(s.grossListSalesPaisa) },
          { label: 'Less: Sales Discounts', value: formatPkrPdf(-s.salesDiscountsPaisa), indent: true },
          { label: 'Invoiced Gross Sales', value: formatPkrPdf(s.invoicedGrossSalesPaisa) },
          { label: `Less: Customer Sales Returns (${s.returnCount} returns)`, value: formatPkrPdf(-s.salesReturnsPaisa), indent: true },
          { label: 'Net Sales Revenue', value: formatPkrPdf(s.netSalesRevenuePaisa), bold: true },
        ],
      });
      sections.push({
        heading: 'Cost of Goods Sold (WAC Snapshot)',
        rows: [
          { label: 'Gross COGS at Sale', value: formatPkrPdf(s.grossCogsPaisa) },
          { label: 'Less: Saleable Restocked Returns Reversal', value: formatPkrPdf(-s.restockedCogsReversalPaisa), indent: true },
          { label: 'Damaged / Expired Returns Retained Cost (Memo)', value: formatPkrPdf(s.damagedExpiredReturnCostPaisa), indent: true },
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
      const cf = await getCashFlowReport({ preset, start, end });
      const s = cf.summary;
      rangeLabel = cf.range.label;
      sections.push({
        heading: 'Operating Cash Flows (Payment Dates)',
        rows: [
          { label: 'Customer Sales & Balance Collections', value: formatPkrPdf(s.customerSalesCollectionsPaisa) },
          { label: 'Less: Customer Payment Reversals', value: formatPkrPdf(-s.customerPaymentReversalsPaisa), indent: true },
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
      });
      rangeLabel = preset === 'all' ? 'All Time' : preset.replace(/_/g, ' ');
      sections.push({
        heading: 'Posted Operating Expense Summary',
        rows: [
          { label: `Posted Expense Count`, value: String(expRes.summary.postedCount), bold: true },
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
      rangeLabel,
      generatedBy: req.authUser!.fullName || req.authUser!.username,
      sections,
      footnotes,
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="velacore-${type}-${new Date().toISOString().slice(0, 10)}.pdf"`
    );
    res.send(buffer);
  } catch (error) {
    console.error('Financial PDF export error:', error);
    res.status(500).json({ error: 'Failed to generate financial PDF report' });
  }
});

export default router;
