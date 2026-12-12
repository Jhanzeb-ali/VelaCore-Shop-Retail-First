import { Router, type Response } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import {
  reportExportSchema,
  reportFilterSchema,
  type ReportFilterInput,
} from '../lib/validations/reports.ts';
import { generateReportExport } from '../services/export.service.ts';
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
  getReportFilterOptions,
  getReturnsReportData,
  getSalesReportData,
  getSellerPerformanceReportData,
  getSupplierReportData,
  getTaxReportStatus,
} from '../services/report.service.ts';

const router = Router();

function parseFilters(req: AuthRequest, res: Response): ReportFilterInput | null {
  const parsed = reportFilterSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_REPORT_FILTERS',
        message: parsed.error.issues[0]?.message || 'Invalid report query parameters',
      },
    });
    return null;
  }
  return parsed.data;
}

// Filter metadata options (Owner only)
router.get('/reports/options', requireAuth, requireOwner, async (_req, res) => {
  try {
    const options = await getReportFilterOptions();
    res.json({ success: true, ...options });
  } catch (error) {
    console.error('Report options error:', error);
    res.status(500).json({ error: 'Failed to load report filter options' });
  }
});

// 1. Sales Report (Owner only — preserves legacy /api/reports/sales shape)
router.get('/reports/sales', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getSalesReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Sales report error:', error);
    res.status(500).json({ error: 'Failed to generate sales report' });
  }
});

// 2. Returns Report (Owner only)
router.get('/reports/returns', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getReturnsReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Returns report error:', error);
    res.status(500).json({ error: 'Failed to generate returns report' });
  }
});

// 3. Refunds Disbursement Report (Owner only)
router.get('/reports/refunds', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getRefundsReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Refunds report error:', error);
    res.status(500).json({ error: 'Failed to generate refunds report' });
  }
});

// 4. Profit & Loss Report (Owner only — preserves legacy /api/reports/profit-loss shape)
router.get('/reports/profit-loss', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getProfitLossReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Profit & loss report error:', error);
    res.status(500).json({ error: 'Failed to generate Profit & Loss report' });
  }
});

// 5. Inventory Stock & WAC Valuation Report (Owner only — preserves legacy /api/reports/inventory shape)
router.get('/reports/inventory', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getInventoryStockReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Inventory report error:', error);
    res.status(500).json({ error: 'Failed to generate inventory valuation report' });
  }
});

// 6. Inventory Movements Report (Owner only)
router.get('/reports/inventory-movements', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getInventoryMovementsReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Inventory movements report error:', error);
    res.status(500).json({ error: 'Failed to generate inventory movements report' });
  }
});

// 7. Batch & Expiry Report (Owner only)
router.get('/reports/expiry', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getExpiryReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Expiry report error:', error);
    res.status(500).json({ error: 'Failed to generate batch & expiry report' });
  }
});

// 8. Product Performance Report (Owner only)
router.get('/reports/products', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getProductPerformanceReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Product performance report error:', error);
    res.status(500).json({ error: 'Failed to generate product performance report' });
  }
});

// 9. Category Performance Report (Owner only)
router.get('/reports/categories', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getCategoryPerformanceReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Category performance report error:', error);
    res.status(500).json({ error: 'Failed to generate category performance report' });
  }
});

// 10. Seller Performance Report (Owner only)
router.get('/reports/sellers', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getSellerPerformanceReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Seller performance report error:', error);
    res.status(500).json({ error: 'Failed to generate seller performance report' });
  }
});

// 11. Customer Report (Owner only)
router.get('/reports/customers', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getCustomerReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Customer report error:', error);
    res.status(500).json({ error: 'Failed to generate customer report' });
  }
});

// 12. Supplier Report (Owner only)
router.get('/reports/suppliers', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getSupplierReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Supplier report error:', error);
    res.status(500).json({ error: 'Failed to generate supplier report' });
  }
});

// 13. Purchase Report (Owner only)
router.get('/reports/purchases', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getPurchaseReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Purchase report error:', error);
    res.status(500).json({ error: 'Failed to generate purchases report' });
  }
});

// 14. Expense Report (Owner only)
router.get('/reports/expenses', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getExpenseReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Expense report error:', error);
    res.status(500).json({ error: 'Failed to generate expense report' });
  }
});

// 15. Payments & Cash Movement Report (Owner only)
router.get('/reports/payments', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getPaymentCashReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Payment & cash report error:', error);
    res.status(500).json({ error: 'Failed to generate payments & cash report' });
  }
});

// 16. Receivables Aging Report (Owner only)
router.get('/reports/receivables', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getReceivablesAgingReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Receivables report error:', error);
    res.status(500).json({ error: 'Failed to generate receivables aging report' });
  }
});

// 17. Payables Aging Report (Owner only)
router.get('/reports/payables', requireAuth, requireOwner, async (req: AuthRequest, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  try {
    const data = await getPayablesAgingReportData(filters);
    res.json(data);
  } catch (error) {
    console.error('Payables report error:', error);
    res.status(500).json({ error: 'Failed to generate payables aging report' });
  }
});

// 18. Tax Availability Status (Never fabricates tax metrics)
router.get('/reports/tax-status', requireAuth, requireOwner, async (_req, res) => {
  res.json(getTaxReportStatus());
});

// 19. Unified Authenticated Report Export Endpoint (CSV, XLSX, PDF)
// Owners can export all reports + workbooks; Sellers are strictly limited to own counter exports (403 on owner-only)
router.post('/reports/export', requireAuth, async (req: AuthRequest, res) => {
  const parsed = reportExportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      error: {
        code: 'INVALID_EXPORT_REQUEST',
        message: parsed.error.issues[0]?.message || 'Invalid export parameters',
      },
    });
    return;
  }

  try {
    const result = await generateReportExport({
      actor: {
        id: req.authUser!.id,
        role: req.authUser!.role,
        fullName: req.authUser!.fullName,
      },
      reportType: parsed.data.reportType,
      format: parsed.data.format,
      filters: parsed.data.filters,
      paperOrientation: parsed.data.paperOrientation,
      ipAddress: req.ip || null,
    });

    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    res.setHeader('X-Export-Row-Count', String(result.rowCount));
    res.setHeader('X-Export-Truncated', result.truncated ? 'true' : 'false');
    res.setHeader('Cache-Control', 'no-store');
    res.send(result.buffer);
  } catch (error) {
    console.error('Report export error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'EXPORT_FAILED', message: 'Failed to generate report export' },
    });
  }
});

export default router;
