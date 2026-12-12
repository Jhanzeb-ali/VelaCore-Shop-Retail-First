import { Router } from 'express';
import crypto from 'node:crypto';
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { toDateValue } from '../../db/dialect.ts';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  createSellerSchema,
  resetSellerPasswordSchema,
  updateSellerSchema,
} from '../lib/validations/auth.ts';
import {
  createSellerAccount,
  getSellerDetail,
  listSellersWithStats,
  updateSellerAccount,
} from '../services/seller.service.ts';
import { listCustomersWithStats } from '../services/customer.service.ts';
import { getSupplierReports, listSuppliers } from '../services/supplier.service.ts';
import {
  getExpirySummaryAndList,
  getReorderSuggestions,
  listBatches,
} from '../services/batch.service.ts';
import { listStockCounts } from '../services/stock-count.service.ts';
import { ensureShopDefaults, getDateRangeBounds } from '../format.ts';
import { sanitizeCsvCell, writeAuditLog } from '../security.ts';
import { createSystemFailureNotification } from '../services/automation.service.ts';
import { sanitizeAuditPayload } from '../services/settings.service.ts';

const router = Router();

// Seller Accounts Management (Owner only — supports both /api/owner/sellers and /api/sellers)
const handleListSellers = async (req: AuthRequest, res: import('express').Response) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const sellers = await listSellersWithStats(q);
    res.json({ success: true, data: { sellers }, sellers });
  } catch (error) {
    console.error('List sellers error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to load seller accounts' },
    });
  }
};

const handleGetSeller = async (req: AuthRequest, res: import('express').Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid seller ID' },
      });
      return;
    }
    const seller = await getSellerDetail(id);
    if (!seller) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Seller account not found' },
      });
      return;
    }
    res.json({ success: true, data: { seller }, seller });
  } catch (error) {
    console.error('Get seller error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to load seller details' },
    });
  }
};

const handleCreateSeller = async (req: AuthRequest, res: import('express').Response) => {
  try {
    const parsed = createSellerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid seller data',
        },
      });
      return;
    }

    const result = await createSellerAccount(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data,
      req.ip || null
    );
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    res.status(201).json({
      success: true,
      data: { seller: result.seller },
      seller: result.seller,
      message: 'Seller account created',
    });
  } catch (error) {
    console.error('Create seller error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to create seller account' },
    });
  }
};

const handleUpdateSeller = async (req: AuthRequest, res: import('express').Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid seller ID' },
      });
      return;
    }

    const parsed = updateSellerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid seller update',
        },
      });
      return;
    }

    const result = await updateSellerAccount(
      { id: req.authUser!.id, role: req.authUser!.role },
      id,
      parsed.data,
      req.ip || null
    );
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    res.json({
      success: true,
      data: { seller: result.seller },
      seller: result.seller,
      message: 'Seller account updated',
    });
  } catch (error) {
    console.error('Update seller error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to update seller account' },
    });
  }
};

const handleResetSellerPassword = async (req: AuthRequest, res: import('express').Response) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Invalid seller ID' },
      });
      return;
    }

    const parsed = resetSellerPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid password payload',
        },
      });
      return;
    }

    const result = await updateSellerAccount(
      { id: req.authUser!.id, role: req.authUser!.role },
      id,
      { newPassword: parsed.data.newPassword },
      req.ip || null
    );
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        error: { code: result.code, message: result.error },
      });
      return;
    }

    res.json({
      success: true,
      data: { seller: result.seller, sessionsRevoked: true },
      seller: result.seller,
      message: 'Temporary password updated and seller sessions revoked',
    });
  } catch (error) {
    console.error('Reset seller password error:', error);
    res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Failed to reset seller password' },
    });
  }
};

router.get('/sellers', requireAuth, requireOwner, requirePermission('sellers:manage'), handleListSellers);
router.post('/sellers', requireAuth, requireOwner, requirePermission('sellers:manage'), handleCreateSeller);
router.get('/sellers/:id', requireAuth, requireOwner, requirePermission('sellers:manage'), handleGetSeller);
router.patch('/sellers/:id', requireAuth, requireOwner, requirePermission('sellers:manage'), handleUpdateSeller);

router.get('/owner/sellers', requireAuth, requireOwner, requirePermission('sellers:manage'), handleListSellers);
router.post('/owner/sellers', requireAuth, requireOwner, requirePermission('sellers:manage'), handleCreateSeller);
router.get('/owner/sellers/:id', requireAuth, requireOwner, requirePermission('sellers:manage'), handleGetSeller);
router.patch('/owner/sellers/:id', requireAuth, requireOwner, requirePermission('sellers:manage'), handleUpdateSeller);
router.post(
  '/owner/sellers/:id/reset-password',
  requireAuth,
  requireOwner,
  requirePermission('sellers:manage'),
  handleResetSellerPassword
);

// Payment & Refund Ledger
router.get('/payments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const db = getRuntimeDb();
    const { customers, payments, users } = getRuntimeTables();
    const typeFilter = String(req.query.type || 'all');
    const rows = await db
      .select({
        id: payments.id,
        paymentNumber: payments.paymentNumber,
        referenceType: payments.referenceType,
        referenceId: payments.referenceId,
        orderId: payments.orderId,
        returnId: payments.returnId,
        customerName: customers.name,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        amountPaisa: payments.amountPaisa,
        sellerId: payments.sellerId,
        sellerName: users.fullName,
        notes: payments.notes,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .leftJoin(customers, eq(payments.customerId, customers.id))
      .leftJoin(users, eq(payments.sellerId, users.id))
      .orderBy(desc(payments.createdAt))
      .limit(300);

    const filtered = rows.filter((r) => {
      if (req.authUser!.role === 'seller' && r.sellerId !== req.authUser!.id) return false;
      if (typeFilter !== 'all' && r.transactionType !== typeFilter) return false;
      return true;
    });

    res.json({ payments: filtered });
  } catch (error) {
    console.error('List payments error:', error);
    res.status(500).json({ error: 'Failed to load payment ledger' });
  }
});

// Immutable Audit Logs (Owner only)
router.get('/audit-logs', requireAuth, requireOwner, requirePermission('audit_logs:read'), async (req, res) => {
  try {
    const db = getRuntimeDb();
    const { auditLogs, users } = getRuntimeTables();
    const entityType = String(req.query.entityType || 'all');
    const actionSearch = String(req.query.q || '').trim().toLowerCase();

    const rows = await db
      .select({
        id: auditLogs.id,
        userId: auditLogs.userId,
        userName: users.fullName,
        userRole: auditLogs.userRole,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        previousValues: auditLogs.previousValues,
        newValues: auditLogs.newValues,
        ipAddress: auditLogs.ipAddress,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .leftJoin(users, eq(auditLogs.userId, users.id))
      .orderBy(desc(auditLogs.createdAt))
      .limit(400);

    const filtered = rows.filter((r) => {
      if (entityType !== 'all' && r.entityType !== entityType) return false;
      if (actionSearch) {
        const hay = `${r.action} ${r.entityType} ${r.userName || ''} ${r.entityId || ''}`.toLowerCase();
        if (!hay.includes(actionSearch)) return false;
      }
      return true;
    });

    res.json({ logs: filtered });
  } catch (error) {
    console.error('List audit logs error:', error);
    res.status(500).json({ error: 'Failed to load audit logs' });
  }
});

// Shop Settings (Owner receives full settings; Seller receives safe operational POS/receipt/theme fields)
router.get('/settings', requireAuth, async (req: AuthRequest, res) => {
  try {
    await ensureShopDefaults();
    const db = getRuntimeDb();
    const { shopSettings } = getRuntimeTables();
    const rows = await db.select().from(shopSettings).limit(1);
    const s = rows[0];
    if (!s) {
      res.status(404).json({ error: 'Shop settings not found' });
      return;
    }

    if (req.authUser!.role === 'owner') {
      res.json({ settings: s });
      return;
    }

    res.json({
      settings: {
        id: s.id,
        appName: s.appName,
        shopName: s.shopName,
        shopLogoUrl: s.shopLogoUrl,
        contactNumber: s.contactNumber,
        shopEmail: s.shopEmail,
        shopAddress: s.shopAddress,
        currency: s.currency,
        timezone: s.timezone,
        invoiceFooter: s.invoiceFooter,
        returnPolicy: s.returnPolicy,
        thankYouMessage: s.thankYouMessage,
        defaultInvoiceLayout: s.defaultInvoiceLayout,
        thermalPaperWidth: s.thermalPaperWidth,
        showSkuOnInvoice: s.showSkuOnInvoice,
        showSellerOnInvoice: s.showSellerOnInvoice,
        showReturnPolicyOnInvoice: s.showReturnPolicyOnInvoice,
        defaultLowStockLevel: s.defaultLowStockLevel,
        sellerMaxDiscountPercent: s.sellerMaxDiscountPercent,
        allowSellerPriceOverride: s.allowSellerPriceOverride,
        paymentMethods: s.paymentMethods,
        defaultPaymentMethod: s.defaultPaymentMethod,
        customerSelectionOptional: s.customerSelectionOptional,
        defaultWalkInCustomerEnabled: s.defaultWalkInCustomerEnabled,
        autoPrintReceipt: s.autoPrintReceipt,
        posSearchMode: s.posSearchMode,
        supportedRefundMethods: s.supportedRefundMethods,
        defaultDashboardPreset: s.defaultDashboardPreset,
        themePreference: s.themePreference,
        currencyDisplayFormat: s.currencyDisplayFormat,
        dateFormat: s.dateFormat,
        updatedAt: s.updatedAt,
      },
    });
  } catch (error) {
    console.error('Get settings error:', error);
    res.status(500).json({ error: 'Failed to load shop settings' });
  }
});

const updateSettingsSchema = z.object({
  shopName: z.string().trim().min(2).max(120).optional(),
  shopLogoUrl: z.string().trim().max(500).optional().nullable(),
  contactNumber: z.string().trim().min(3).max(40).optional(),
  shopEmail: z
    .union([z.string().trim().email().max(120), z.literal('')])
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v)),
  shopAddress: z.string().trim().min(3).max(250).optional(),
  invoiceFooter: z.string().trim().max(300).optional(),
  returnPolicy: z.string().trim().max(500).optional(),
  thankYouMessage: z.string().trim().max(250).optional(),
  defaultInvoiceLayout: z.enum(['classic', 'compact', 'modern']).optional(),
  thermalPaperWidth: z.enum(['58mm', '80mm', 'A4']).optional(),
  showSkuOnInvoice: z.boolean().optional(),
  showSellerOnInvoice: z.boolean().optional(),
  defaultLowStockLevel: z.number().int().min(0).max(1000).optional(),
  sellerMaxDiscountPercent: z.number().int().min(0).max(100).optional(),
  allowSellerPriceOverride: z.boolean().optional(),
  paymentMethods: z.array(z.string().trim().min(1).max(40)).min(1).optional(),
});

router.patch('/settings', requireAuth, requireOwner, requirePermission('settings:manage'), async (req: AuthRequest, res) => {
  try {
    await ensureShopDefaults();
    const parsed = updateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
      return;
    }

    const db = getRuntimeDb();
    const { shopSettings } = getRuntimeTables();
    const currentRows = await db.select().from(shopSettings).limit(1);
    const current = currentRows[0];
    const d = parsed.data;

    const [updated] = await db
      .update(shopSettings)
      .set({
        shopName: d.shopName ?? current.shopName,
        shopLogoUrl: d.shopLogoUrl !== undefined ? d.shopLogoUrl : current.shopLogoUrl,
        contactNumber: d.contactNumber ?? current.contactNumber,
        shopEmail: d.shopEmail !== undefined ? d.shopEmail : current.shopEmail,
        shopAddress: d.shopAddress ?? current.shopAddress,
        invoiceFooter: d.invoiceFooter ?? current.invoiceFooter,
        returnPolicy: d.returnPolicy ?? current.returnPolicy,
        thankYouMessage: d.thankYouMessage ?? current.thankYouMessage,
        defaultInvoiceLayout: d.defaultInvoiceLayout ?? current.defaultInvoiceLayout,
        thermalPaperWidth: d.thermalPaperWidth ?? current.thermalPaperWidth,
        showSkuOnInvoice: d.showSkuOnInvoice ?? current.showSkuOnInvoice,
        showSellerOnInvoice: d.showSellerOnInvoice ?? current.showSellerOnInvoice,
        defaultLowStockLevel: d.defaultLowStockLevel ?? current.defaultLowStockLevel,
        sellerMaxDiscountPercent: d.sellerMaxDiscountPercent ?? current.sellerMaxDiscountPercent,
        allowSellerPriceOverride: d.allowSellerPriceOverride ?? current.allowSellerPriceOverride,
        paymentMethods: d.paymentMethods ?? current.paymentMethods,
        updatedAt: new Date(),
      })
      .where(eq(shopSettings.id, current.id))
      .returning();

    await writeAuditLog({
      userId: req.authUser!.id,
      userRole: req.authUser!.role,
      action: 'SETTINGS_UPDATED',
      entityType: 'shop_settings',
      entityId: current.id,
      previousValues: sanitizeAuditPayload(current as unknown as Record<string, unknown>),
      newValues: sanitizeAuditPayload(updated as unknown as Record<string, unknown>),
      ipAddress: req.ip,
    });

    res.json({ settings: updated });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// CSV Exports (Owner only)
router.get('/exports/:type', requireAuth, requireOwner, requirePermission('backups:export'), async (req: AuthRequest, res) => {
  try {
    const type = String(req.params.type);
    const toCsv = (headers: string[], rows: unknown[][]) => {
      const lines = [headers.map(sanitizeCsvCell).join(',')];
      for (const r of rows) {
        lines.push(r.map(sanitizeCsvCell).join(','));
      }
      return lines.join('\n');
    };

    const q = typeof req.query.q === 'string' ? req.query.q : undefined;
    const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
    const cityParam = typeof req.query.city === 'string' ? req.query.city : undefined;
    const balanceParam =
      req.query.balanceStatus === 'has_balance' || req.query.balanceStatus === 'clear'
        ? req.query.balanceStatus
        : 'all';
    const preset = typeof req.query.preset === 'string' ? req.query.preset : 'this_year';
    const startParam = typeof req.query.start === 'string' ? req.query.start : undefined;
    const endParam = typeof req.query.end === 'string' ? req.query.end : undefined;
    const customerIdParam = req.query.customerId ? Number(req.query.customerId) : undefined;
    const supplierIdParam = req.query.supplierId ? Number(req.query.supplierId) : undefined;
    const purchaseStatusParam =
      req.query.purchaseStatus === 'draft' ||
      req.query.purchaseStatus === 'received' ||
      req.query.purchaseStatus === 'cancelled'
        ? req.query.purchaseStatus
        : 'all';

    let csv = '';
    const filename = `velacore-${type.replace(/_/g, '-')}.csv`;
    let auditCrmExport = false;

    const db = getRuntimeDb();
    const {
      customers,
      expenses,
      inventoryMovements,
      orders,
      products,
      returns,
      users,
    } = getRuntimeTables();

    if (type === 'products') {
      const rows = await db.select().from(products);
      csv = toCsv(
        ['ID', 'SKU', 'Barcode', 'Name', 'Brand', 'Unit', 'Purchase (PKR)', 'Selling (PKR)', 'Qty', 'Min Stock', 'Status'],
        rows.map((p) => [
          p.id,
          p.sku,
          p.barcode || '',
          p.name,
          p.brand || '',
          p.unit,
          (p.purchasePricePaisa / 100).toFixed(2),
          (p.sellingPricePaisa / 100).toFixed(2),
          p.currentQty,
          p.minStockLevel,
          p.status,
        ])
      );
    } else if (type === 'inventory') {
      const rows = await db
        .select({
          id: inventoryMovements.id,
          productName: products.name,
          sku: products.sku,
          movementType: inventoryMovements.movementType,
          quantityChange: inventoryMovements.quantityChange,
          previousQty: inventoryMovements.previousQty,
          newQty: inventoryMovements.newQty,
          reason: inventoryMovements.reason,
          createdAt: inventoryMovements.createdAt,
        })
        .from(inventoryMovements)
        .innerJoin(products, eq(inventoryMovements.productId, products.id))
        .orderBy(desc(inventoryMovements.createdAt));

      csv = toCsv(
        ['Movement ID', 'Product', 'SKU', 'Type', 'Delta', 'Previous Qty', 'New Qty', 'Reason', 'Timestamp'],
        rows.map((m) => [
          m.id,
          m.productName,
          m.sku,
          m.movementType,
          m.quantityChange,
          m.previousQty,
          m.newQty,
          m.reason,
          toDateValue(m.createdAt).toISOString(),
        ])
      );
    } else if (type === 'orders') {
      const rows = await db
        .select({
          orderNumber: orders.orderNumber,
          invoiceNumber: orders.invoiceNumber,
          customerName: customers.name,
          sellerName: users.fullName,
          grandTotalPaisa: orders.grandTotalPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          paymentStatus: orders.paymentStatus,
          returnStatus: orders.returnStatus,
          orderStatus: orders.orderStatus,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .innerJoin(users, eq(orders.sellerId, users.id))
        .orderBy(desc(orders.createdAt));

      csv = toCsv(
        ['Order ID', 'Invoice', 'Customer', 'Seller', 'Original (PKR)', 'Returned (PKR)', 'Net (PKR)', 'Paid (PKR)', 'Payment Status', 'Return Status', 'Order Status', 'Date'],
        rows.map((o) => [
          o.orderNumber,
          o.invoiceNumber,
          o.customerName,
          o.sellerName,
          (o.grandTotalPaisa / 100).toFixed(2),
          (o.returnedAmountPaisa / 100).toFixed(2),
          ((o.grandTotalPaisa - o.returnedAmountPaisa) / 100).toFixed(2),
          (o.paidAmountPaisa / 100).toFixed(2),
          o.paymentStatus,
          o.returnStatus,
          o.orderStatus,
          o.createdAt.toISOString(),
        ])
      );
    } else if (type === 'returns') {
      const rows = await db
        .select({
          returnNumber: returns.returnNumber,
          invoiceNumber: returns.invoiceNumber,
          sellerName: users.fullName,
          customerName: customers.name,
          reason: returns.reason,
          reasonNote: returns.reasonNote,
          refundStatus: returns.refundStatus,
          refundMethod: returns.refundMethod,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          flaggedForReview: returns.flaggedForReview,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .innerJoin(users, eq(returns.sellerId, users.id))
        .innerJoin(customers, eq(returns.customerId, customers.id))
        .orderBy(desc(returns.createdAt));

      csv = toCsv(
        [
          'Return ID',
          'Invoice',
          'Seller',
          'Customer',
          'Reason',
          'Reason Note',
          'Refund Status',
          'Refund Method',
          'Return Value (PKR)',
          'Refunded (PKR)',
          'Remaining (PKR)',
          'Flagged',
          'Timestamp',
        ],
        rows.map((r) => [
          r.returnNumber,
          r.invoiceNumber,
          r.sellerName,
          r.customerName,
          r.reason,
          r.reasonNote || '',
          r.refundStatus,
          r.refundMethod,
          (r.totalRefundPaisa / 100).toFixed(2),
          (r.refundedAmountPaisa / 100).toFixed(2),
          (Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa) / 100).toFixed(2),
          r.flaggedForReview ? 'Yes' : 'No',
          r.createdAt.toISOString(),
        ])
      );
    } else if (type === 'customers' || type === 'customer_balances') {
      auditCrmExport = true;
      const custStatus = statusParam === 'active' || statusParam === 'inactive' ? statusParam : 'all';
      const effectiveBalance = type === 'customer_balances' && balanceParam === 'all' ? 'has_balance' : balanceParam;
      const resData = await listCustomersWithStats(
        { id: req.authUser!.id, role: 'owner' },
        {
          q,
          status: custStatus,
          city: cityParam,
          balanceStatus: effectiveBalance,
          page: 1,
          pageSize: 200,
        }
      );
      csv = toCsv(
        [
          'Customer Code',
          'Name',
          'Phone',
          'Alternate Phone',
          'Email',
          'City',
          'Address',
          'Status',
          'Walk-in',
          'Orders',
          'Total Purchases (PKR)',
          'Returns (PKR)',
          'Net Purchases (PKR)',
          'Total Paid (PKR)',
          'Outstanding Balance (PKR)',
          'Store Credit (PKR)',
          'Last Purchase',
          'Notes',
        ],
        resData.customers.map((c) => [
          c.customerCode || '',
          c.name,
          c.phone || '',
          c.alternatePhone || '',
          c.email || '',
          c.city || '',
          c.address || '',
          c.status,
          c.isWalkIn ? 'Yes' : 'No',
          c.orderCount,
          (c.totalPurchasesPaisa / 100).toFixed(2),
          (c.totalReturnsPaisa / 100).toFixed(2),
          (c.netPurchasesPaisa / 100).toFixed(2),
          (c.totalPaidPaisa / 100).toFixed(2),
          (c.outstandingBalancePaisa / 100).toFixed(2),
          (c.storeCreditPaisa / 100).toFixed(2),
          c.lastPurchaseDate ? c.lastPurchaseDate.toISOString() : '',
          c.notes || '',
        ])
      );
    } else if (type === 'customer_purchases') {
      auditCrmExport = true;
      const bounds = getDateRangeBounds(preset, startParam, endParam);
      const conditions = [gte(orders.soldAt, bounds.start), lte(orders.soldAt, bounds.end)];
      if (customerIdParam && Number.isInteger(customerIdParam)) {
        conditions.push(eq(orders.customerId, customerIdParam));
      }
      const rows = await db
        .select({
          orderNumber: orders.orderNumber,
          invoiceNumber: orders.invoiceNumber,
          customerCode: customers.customerCode,
          customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
          customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
          customerCity: customers.city,
          sellerName: users.fullName,
          subtotalPaisa: orders.subtotalPaisa,
          discountPaisa: orders.discountPaisa,
          extraChargesPaisa: orders.extraChargesPaisa,
          grandTotalPaisa: orders.grandTotalPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          paymentStatus: orders.paymentStatus,
          orderStatus: orders.orderStatus,
          soldAt: orders.soldAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .innerJoin(users, eq(orders.sellerId, users.id))
        .where(and(...conditions))
        .orderBy(desc(orders.soldAt));

      const filteredRows = rows.filter((r) =>
        cityParam ? (r.customerCity || '').trim().toLowerCase() === cityParam.trim().toLowerCase() : true
      );

      csv = toCsv(
        [
          'Order Number',
          'Invoice Number',
          'Customer Code',
          'Customer Name',
          'Phone',
          'City',
          'Seller',
          'Subtotal (PKR)',
          'Discount (PKR)',
          'Extra Charges (PKR)',
          'Grand Total (PKR)',
          'Returned (PKR)',
          'Net Total (PKR)',
          'Paid (PKR)',
          'Payment Status',
          'Order Status',
          'Sold At',
        ],
        filteredRows.map((o) => [
          o.orderNumber,
          o.invoiceNumber,
          o.customerCode || '',
          o.customerName,
          o.customerPhone || '',
          o.customerCity || '',
          o.sellerName,
          (o.subtotalPaisa / 100).toFixed(2),
          (o.discountPaisa / 100).toFixed(2),
          (o.extraChargesPaisa / 100).toFixed(2),
          (o.grandTotalPaisa / 100).toFixed(2),
          (o.returnedAmountPaisa / 100).toFixed(2),
          (Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa) / 100).toFixed(2),
          (o.paidAmountPaisa / 100).toFixed(2),
          o.paymentStatus,
          o.orderStatus,
          o.soldAt.toISOString(),
        ])
      );
    } else if (type === 'customer_returns') {
      auditCrmExport = true;
      const bounds = getDateRangeBounds(preset, startParam, endParam);
      const conditions = [gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end)];
      if (customerIdParam && Number.isInteger(customerIdParam)) {
        conditions.push(eq(returns.customerId, customerIdParam));
      }
      const rows = await db
        .select({
          returnNumber: returns.returnNumber,
          invoiceNumber: returns.invoiceNumber,
          customerCode: customers.customerCode,
          customerName: customers.name,
          customerPhone: customers.phone,
          sellerName: users.fullName,
          reason: returns.reason,
          reasonNote: returns.reasonNote,
          refundMethod: returns.refundMethod,
          refundStatus: returns.refundStatus,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .innerJoin(customers, eq(returns.customerId, customers.id))
        .innerJoin(users, eq(returns.sellerId, users.id))
        .where(and(...conditions))
        .orderBy(desc(returns.createdAt));

      csv = toCsv(
        [
          'Return Number',
          'Invoice Number',
          'Customer Code',
          'Customer Name',
          'Phone',
          'Seller',
          'Reason',
          'Reason Note',
          'Refund Method',
          'Refund Status',
          'Return Value (PKR)',
          'Refunded (PKR)',
          'Remaining Refund (PKR)',
          'Date',
        ],
        rows.map((r) => [
          r.returnNumber,
          r.invoiceNumber,
          r.customerCode || '',
          r.customerName,
          r.customerPhone || '',
          r.sellerName,
          r.reason,
          r.reasonNote || '',
          r.refundMethod,
          r.refundStatus,
          (r.totalRefundPaisa / 100).toFixed(2),
          (r.refundedAmountPaisa / 100).toFixed(2),
          (Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa) / 100).toFixed(2),
          r.createdAt.toISOString(),
        ])
      );
    } else if (type === 'suppliers' || type === 'supplier_balances') {
      auditCrmExport = true;
      const supStatus =
        statusParam === 'active' || statusParam === 'inactive' || statusParam === 'archived'
          ? statusParam
          : 'all';
      const effectiveBalance = type === 'supplier_balances' && balanceParam === 'all' ? 'has_balance' : balanceParam;
      const resData = await listSuppliers({
        q,
        status: supStatus,
        city: cityParam,
        balanceStatus: effectiveBalance,
        page: 1,
        pageSize: 200,
      });
      csv = toCsv(
        [
          'Supplier Code',
          'Name',
          'Contact Person',
          'Phone',
          'Alternate Phone',
          'Email',
          'City',
          'Tax / NTN',
          'Address',
          'Status',
          'Purchase Orders',
          'Received Orders',
          'Total Purchased (PKR)',
          'Total Paid (PKR)',
          'Outstanding Payable (PKR)',
          'Last Purchase',
          'Notes',
        ],
        resData.suppliers.map((s) => [
          s.supplierCode || '',
          s.name,
          s.contactPerson || '',
          s.phone || '',
          s.alternatePhone || '',
          s.email || '',
          s.city || '',
          s.taxRegistrationNumber || '',
          s.address || '',
          s.status,
          s.purchaseCount,
          s.receivedCount,
          (s.totalPurchasedPaisa / 100).toFixed(2),
          (s.totalPaidPaisa / 100).toFixed(2),
          (s.outstandingBalancePaisa / 100).toFixed(2),
          s.lastPurchaseDate ? s.lastPurchaseDate.toISOString() : '',
          s.notes || '',
        ])
      );
    } else if (type === 'supplier_purchases') {
      auditCrmExport = true;
      const report = await getSupplierReports({
        preset,
        start: startParam,
        end: endParam,
        supplierId: supplierIdParam && Number.isInteger(supplierIdParam) ? supplierIdParam : undefined,
        purchaseStatus: purchaseStatusParam,
        balanceStatus: balanceParam,
        status:
          statusParam === 'active' || statusParam === 'inactive' || statusParam === 'archived'
            ? statusParam
            : 'all',
      });
      csv = toCsv(
        [
          'Purchase Number',
          'Supplier Invoice #',
          'Supplier Name',
          'Purchase Date',
          'Purchase Status',
          'Payment Status',
          'Items',
          'Units',
          'Total Amount (PKR)',
          'Paid Amount (PKR)',
          'Remaining Payable (PKR)',
        ],
        report.recentPurchases.map((p) => [
          p.purchaseNumber,
          p.supplierInvoiceNumber || '',
          p.supplierName || '',
          p.purchaseDate.toISOString(),
          p.purchaseStatus,
          p.paymentStatus,
          p.itemCount,
          p.unitCount,
          (p.totalAmountPaisa / 100).toFixed(2),
          (p.paidAmountPaisa / 100).toFixed(2),
          (p.remainingBalancePaisa / 100).toFixed(2),
        ])
      );
    } else if (type === 'supplier_payments') {
      auditCrmExport = true;
      const report = await getSupplierReports({
        preset,
        start: startParam,
        end: endParam,
        supplierId: supplierIdParam && Number.isInteger(supplierIdParam) ? supplierIdParam : undefined,
        purchaseStatus: purchaseStatusParam,
        balanceStatus: balanceParam,
        status:
          statusParam === 'active' || statusParam === 'inactive' || statusParam === 'archived'
            ? statusParam
            : 'all',
      });
      csv = toCsv(
        [
          'Payment Number',
          'Purchase Number',
          'Supplier Name',
          'Entry Type',
          'Payment Method',
          'Reference #',
          'Amount (PKR)',
          'Paid At',
        ],
        report.recentPayments.map((pay) => [
          pay.paymentNumber,
          pay.purchaseNumber,
          pay.supplierName || '',
          pay.entryType,
          pay.paymentMethod,
          pay.referenceNumber || '',
          (pay.amountPaisa / 100).toFixed(2),
          pay.paidAt.toISOString(),
        ])
      );
    } else if (type === 'inventory_batches') {
      const resData = await listBatches({
        q,
        status: statusParam || 'all',
        expiryWindow: 'all',
        page: 1,
        pageSize: 500,
        role: 'owner',
      });
      csv = toCsv(
        [
          'Batch Number',
          'SKU',
          'Product',
          'Supplier',
          'Purchase #',
          'Mfg Date',
          'Expiry Date',
          'Effective Status',
          'Initial Qty',
          'Remaining Qty',
          'Unit Cost (PKR)',
          'Remaining Value (PKR)',
          'Written Off Qty',
          'Legacy',
        ],
        resData.batches.map((b) => [
          b.batchNumber,
          b.sku,
          b.productName,
          ('supplierName' in b && b.supplierName) || '',
          ('purchaseNumber' in b && b.purchaseNumber) || '',
          b.manufacturingDate || '',
          b.expiryDate || '',
          b.effectiveStatus,
          b.initialQuantity,
          b.remainingQuantity,
          ('unitCostSnapshotPaisa' in b ? (Number(b.unitCostSnapshotPaisa || 0) / 100).toFixed(2) : '0.00'),
          ('remainingCostValuePaisa' in b ? (Number(b.remainingCostValuePaisa || 0) / 100).toFixed(2) : '0.00'),
          b.writtenOffQty,
          b.isLegacy ? 'Yes' : 'No',
        ])
      );
    } else if (type === 'inventory_expiry') {
      const winRaw = typeof req.query.window === 'string' ? req.query.window : 'all';
      const win =
        winRaw === 'expired' || winRaw === '7' || winRaw === '30' || winRaw === '60' || winRaw === '90' || winRaw === 'missing'
          ? winRaw
          : 'all';
      const expRes = await getExpirySummaryAndList({
        window: win,
        q,
        status: 'non_depleted',
        page: 1,
        pageSize: 500,
      });
      csv = toCsv(
        [
          'Batch Number',
          'SKU',
          'Product',
          'Category',
          'Supplier',
          'Expiry Date',
          'Days Until Expiry',
          'Status',
          'Remaining Qty',
          'Unit Cost (PKR)',
          'At-Risk Value (PKR)',
        ],
        expRes.items.map((b) => [
          b.batchNumber,
          b.sku,
          b.productName,
          b.categoryName || '',
          ('supplierName' in b && b.supplierName) || '',
          b.expiryDate || '',
          b.daysUntilExpiry ?? '',
          b.effectiveStatus,
          b.remainingQuantity,
          ('unitCostSnapshotPaisa' in b ? (Number(b.unitCostSnapshotPaisa || 0) / 100).toFixed(2) : '0.00'),
          ('remainingCostValuePaisa' in b ? (Number(b.remainingCostValuePaisa || 0) / 100).toFixed(2) : '0.00'),
        ])
      );
    } else if (type === 'reorder_suggestions') {
      const urgRaw = typeof req.query.urgency === 'string' ? req.query.urgency : 'all';
      const urgency =
        urgRaw === 'out_of_stock' || urgRaw === 'low_stock' || urgRaw === 'below_target' ? urgRaw : 'all';
      const reRes = await getReorderSuggestions({ q, urgency });
      csv = toCsv(
        [
          'SKU',
          'Product',
          'Category',
          'Saleable Qty',
          'On-Hand Qty',
          'Expired Qty',
          'Quarantined Qty',
          'Min Stock',
          'Target Stock',
          'Suggested Order Qty',
          'Urgency',
          'Preferred Supplier',
          'Ref Unit Cost (PKR)',
          'Est Order Cost (PKR)',
        ],
        reRes.suggestions.map((s) => [
          s.sku,
          s.name,
          s.categoryName || '',
          s.saleableQty,
          s.onHandQty,
          s.expiredOnHandQty,
          s.quarantinedQty,
          s.minStockLevel,
          s.targetStockLevel,
          s.suggestedOrderQty,
          s.urgency,
          s.preferredSupplierName || '',
          (s.referenceUnitCostPaisa / 100).toFixed(2),
          (s.estimatedLineCostPaisa / 100).toFixed(2),
        ])
      );
    } else if (type === 'stock_counts') {
      const scRes = await listStockCounts({ status: statusParam || 'all', page: 1, pageSize: 200 });
      csv = toCsv(
        [
          'Count Number',
          'Status',
          'Scope',
          'Category',
          'Started By',
          'Started At',
          'Completed At',
          'Total Lines',
          'Counted Lines',
          'Variance Lines',
          'Net Variance Qty',
        ],
        scRes.stockCounts.map((c) => [
          c.countNumber,
          c.status,
          c.scopeType,
          c.categoryName || '',
          c.startedByName || '',
          c.startedAt.toISOString(),
          c.completedAt ? c.completedAt.toISOString() : '',
          c.totalLines,
          c.countedLines,
          c.varianceLines,
          c.netVarianceQty,
        ])
      );
    } else if (type === 'financial') {
      const rows = await db
        .select()
        .from(expenses)
        .where(eq(expenses.status, 'posted'))
        .orderBy(desc(expenses.expenseDate));
      csv = toCsv(
        ['Expense ID', 'Category', 'Description', 'Amount (PKR)', 'Paid (PKR)', 'Paid Status', 'Payment Method', 'Date'],
        rows.map((e) => [
          e.expenseNumber,
          e.category,
          e.description,
          (e.amountPaisa / 100).toFixed(2),
          (e.paidAmountPaisa / 100).toFixed(2),
          e.paidStatus,
          e.paymentMethod,
          e.expenseDate.toISOString(),
        ])
      );
    } else {
      res.status(400).json({ error: 'Unsupported export type' });
      return;
    }

    if (auditCrmExport) {
      await writeAuditLog({
        userId: req.authUser!.id,
        userRole: req.authUser!.role,
        action: 'CRM_EXPORT_GENERATED',
        entityType: 'export',
        entityId: type,
        newValues: {
          exportType: type,
          filters: { q, status: statusParam, city: cityParam, balanceStatus: balanceParam, preset },
        },
        ipAddress: req.ip || null,
      });
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (error) {
    console.error('CSV export error:', error);
    res.status(500).json({ error: 'Failed to generate CSV export' });
  }
});

// Verified Database Backup Export (JSON snapshot with SHA-256 checksum & table counts)
router.get('/backup/export', requireAuth, requireOwner, requirePermission('backups:export'), async (req: AuthRequest, res) => {
  try {
    const db = getRuntimeDb();
    const {
      auditLogs,
      cashAccountMovements,
      categories,
      chartOfAccounts,
      customerNotes,
      customers,
      expenseCategories,
      expensePayments,
      expenses,
      inventoryBalances,
      inventoryBatches,
      inventoryMovements,
      invoices,
      journalEntries,
      journalEntryLines,
      orderItems,
      orders,
      paymentReceipts,
      payments,
      productPriceHistory,
      products,
      purchasePayments,
      refunds,
      returnBatchAllocations,
      returnItems,
      returns,
      saleBatchAllocations,
      shopSettings,
      stockCountItems,
      stockCounts,
      stockPurchaseBatchAllocations,
      stockPurchaseItems,
      stockPurchases,
      supplierNotes,
      suppliers,
    } = getRuntimeTables();

    const [
      catRows,
      prodRows,
      balRows,
      batchRows,
      supRows,
      supNoteRows,
      custRows,
      custNoteRows,
      ordRows,
      oiRows,
      saleAllocRows,
      invRows,
      retRows,
      riRows,
      retAllocRows,
      rfdRows,
      payRows,
      rcpRows,
      movRows,
      purRows,
      piRows,
      purAllocRows,
      purPayRows,
      phRows,
      scRows,
      sciRows,
      expRows,
      expCatRows,
      expPayRows,
      coaRows,
      jeRows,
      jelRows,
      cashMovRows,
      setRows,
      audRows,
    ] = await Promise.all([
      db.select().from(categories),
      db.select().from(products),
      db.select().from(inventoryBalances),
      db.select().from(inventoryBatches),
      db.select().from(suppliers),
      db.select().from(supplierNotes),
      db.select().from(customers),
      db.select().from(customerNotes),
      db.select().from(orders),
      db.select().from(orderItems),
      db.select().from(saleBatchAllocations),
      db.select().from(invoices),
      db.select().from(returns),
      db.select().from(returnItems),
      db.select().from(returnBatchAllocations),
      db.select().from(refunds),
      db.select().from(payments),
      db.select().from(paymentReceipts),
      db.select().from(inventoryMovements),
      db.select().from(stockPurchases),
      db.select().from(stockPurchaseItems),
      db.select().from(stockPurchaseBatchAllocations),
      db.select().from(purchasePayments),
      db.select().from(productPriceHistory),
      db.select().from(stockCounts),
      db.select().from(stockCountItems),
      db.select().from(expenses),
      db.select().from(expenseCategories),
      db.select().from(expensePayments),
      db.select().from(chartOfAccounts),
      db.select().from(journalEntries),
      db.select().from(journalEntryLines),
      db.select().from(cashAccountMovements),
      db.select().from(shopSettings),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(2000),
    ]);

    const payload = {
      metadata: {
        app: 'VelaCore',
        databaseEngine: 'Turso (libSQL)',
        exportedAt: new Date().toISOString(),
        exportedBy: req.authUser!.username,
        counts: {
          categories: catRows.length,
          products: prodRows.length,
          inventoryBalances: balRows.length,
          inventoryBatches: batchRows.length,
          suppliers: supRows.length,
          supplierNotes: supNoteRows.length,
          customers: custRows.length,
          customerNotes: custNoteRows.length,
          orders: ordRows.length,
          orderItems: oiRows.length,
          saleBatchAllocations: saleAllocRows.length,
          invoices: invRows.length,
          returns: retRows.length,
          returnItems: riRows.length,
          returnBatchAllocations: retAllocRows.length,
          refunds: rfdRows.length,
          payments: payRows.length,
          paymentReceipts: rcpRows.length,
          inventoryMovements: movRows.length,
          stockPurchases: purRows.length,
          stockPurchaseItems: piRows.length,
          stockPurchaseBatchAllocations: purAllocRows.length,
          purchasePayments: purPayRows.length,
          productPriceHistory: phRows.length,
          stockCounts: scRows.length,
          stockCountItems: sciRows.length,
          expenses: expRows.length,
          expenseCategories: expCatRows.length,
          expensePayments: expPayRows.length,
          chartOfAccounts: coaRows.length,
          journalEntries: jeRows.length,
          journalEntryLines: jelRows.length,
          cashAccountMovements: cashMovRows.length,
          auditLogs: audRows.length,
        },
      },
      data: {
        categories: catRows,
        products: prodRows,
        inventoryBalances: balRows,
        inventoryBatches: batchRows,
        suppliers: supRows,
        supplierNotes: supNoteRows,
        customers: custRows,
        customerNotes: custNoteRows,
        orders: ordRows,
        orderItems: oiRows,
        saleBatchAllocations: saleAllocRows,
        invoices: invRows,
        returns: retRows,
        returnItems: riRows,
        returnBatchAllocations: retAllocRows,
        refunds: rfdRows,
        payments: payRows,
        paymentReceipts: rcpRows,
        inventoryMovements: movRows,
        stockPurchases: purRows,
        stockPurchaseItems: piRows,
        stockPurchaseBatchAllocations: purAllocRows,
        purchasePayments: purPayRows,
        productPriceHistory: phRows,
        stockCounts: scRows,
        stockCountItems: sciRows,
        expenses: expRows,
        expenseCategories: expCatRows,
        expensePayments: expPayRows,
        chartOfAccounts: coaRows,
        journalEntries: jeRows,
        journalEntryLines: jelRows,
        cashAccountMovements: cashMovRows,
        shopSettings: setRows,
        auditLogs: audRows,
      },
    };

    const jsonStr = JSON.stringify(payload, null, 2);
    const sha256 = crypto.createHash('sha256').update(jsonStr).digest('hex');

    await writeAuditLog({
      userId: req.authUser!.id,
      userRole: req.authUser!.role,
      action: 'DATABASE_BACKUP_EXPORTED',
      entityType: 'backup',
      entityId: sha256.slice(0, 16),
      newValues: { counts: payload.metadata.counts, sha256 },
      ipAddress: req.ip,
    });

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="velacore-backup-${new Date().toISOString().slice(0, 10)}.json"`
    );
    res.setHeader('X-Backup-SHA256', sha256);
    res.send(jsonStr);
  } catch (error) {
    console.error('Database backup error:', error);
    try {
      await createSystemFailureNotification({
        title: 'Database Backup Generation Failed',
        message: `Backup export triggered by ${req.authUser?.username || 'owner'} failed: ${
          error instanceof Error ? error.message.slice(0, 200) : 'Unexpected error'
        }`,
        entityType: 'backup',
        dedupKey: `backup-fail:${Math.floor(Date.now() / 60_000)}`,
      });
    } catch (notifErr) {
      console.error('Non-fatal backup alert failure:', notifErr);
    }
    res.status(500).json({ error: 'Backup verification failed — database snapshot could not be generated' });
  }
});

export default router;
