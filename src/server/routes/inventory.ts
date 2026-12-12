import { Router } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  cancelPurchaseSchema,
  cancelStockCountSchema,
  completeStockCountSchema,
  createPurchaseSchema,
  createStockCountSchema,
  createSupplierNoteSchema,
  createSupplierSchema,
  damagedExpiredSchema,
  listBatchesQuerySchema,
  listExpiryQuerySchema,
  listInventoryQuerySchema,
  listMovementsQuerySchema,
  listPurchasesQuerySchema,
  listSuppliersQuerySchema,
  openingStockSchema,
  quarantineBatchSchema,
  receivePurchaseSchema,
  recordPurchasePaymentSchema,
  releaseBatchSchema,
  reorderSuggestionsQuerySchema,
  stockAdjustmentSchema,
  supplierReportsQuerySchema,
  updatePurchaseSchema,
  updateStockCountItemsSchema,
  updateSupplierSchema,
  writeOffBatchSchema,
} from '../lib/validations/inventory.ts';
import {
  getInventorySummary,
  getProductInventoryDetail,
  listInventory,
  listInventoryMovements,
  recordInventoryAdjustment,
  recordOpeningStock,
} from '../services/inventory.service.ts';
import {
  getBatchAndInventoryReports,
  getBatchDetail,
  getExpirySummaryAndList,
  getReorderSuggestions,
  listBatches,
  quarantineBatch,
  releaseBatchFromQuarantine,
  writeOffBatch,
} from '../services/batch.service.ts';
import {
  cancelStockCount,
  completeStockCount,
  createStockCountSession,
  getStockCountDetail,
  listStockCounts,
  updateStockCountItems,
} from '../services/stock-count.service.ts';
import {
  addSupplierNote,
  createSupplier,
  getSupplierById,
  getSupplierReports,
  listSuppliers,
  setSupplierStatus,
  updateSupplier,
} from '../services/supplier.service.ts';
import {
  cancelPurchase,
  createPurchase,
  getPurchaseById,
  listPurchasePayments,
  listPurchases,
  receivePurchase,
  recordPurchasePayment,
  updateDraftPurchase,
} from '../services/purchase.service.ts';

const router = Router();

function sendError(res: import('express').Response, status: number, code: string, message: string) {
  res.status(status).json({
    success: false,
    error: { code, message },
    message,
  });
}

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// ---------------------------------------------------------------------------
// Inventory Overview, Balances, Movements, Opening Stock & Adjustments
// ---------------------------------------------------------------------------

// GET /api/inventory — Role-aware (Owner sees WAC & valuation; Seller sees active stock availability only)
router.get(
  '/inventory',
  requireAuth,
  requirePermission('products:read'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = listInventoryQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query');
        return;
      }

      const result = await listInventory({
        ...parsed.data,
        role: req.authUser!.role,
      });

      res.json({
        success: true,
        items: result.items,
        pagination: result.pagination,
      });
    } catch (error) {
      console.error('List inventory error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load inventory');
    }
  }
);

// GET /api/inventory/summary — Owner only
router.get(
  '/inventory/summary',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (_req, res) => {
    try {
      const data = await getInventorySummary();
      res.json({ success: true, ...data });
    } catch (error) {
      console.error('Inventory summary error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load inventory overview');
    }
  }
);

// GET /api/inventory/movements — Owner only
router.get(
  '/inventory/movements',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const parsed = listMovementsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query');
        return;
      }
      const result = await listInventoryMovements(parsed.data);
      res.json({
        success: true,
        movements: result.movements,
        pagination: result.pagination,
      });
    } catch (error) {
      console.error('Fetch movements error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load inventory movements');
    }
  }
);

// Immutable Ledger Enforcement: block editing or deleting historical movements
const rejectMovementMutation = (_req: AuthRequest, res: import('express').Response) => {
  sendError(
    res,
    405,
    'IMMUTABLE_LEDGER',
    'Historical inventory movements cannot be edited or deleted. Record a new adjustment movement instead.'
  );
};
router.patch('/inventory/movements/:id', requireAuth, requireOwner, rejectMovementMutation);
router.put('/inventory/movements/:id', requireAuth, requireOwner, rejectMovementMutation);
router.delete('/inventory/movements/:id', requireAuth, requireOwner, rejectMovementMutation);

// ---------------------------------------------------------------------------
// Phase 11: Batch Tracking, Expiry Monitoring, Reorder & Physical Stock Counts (Owner only)
// Must be mounted BEFORE /inventory/:productId
// ---------------------------------------------------------------------------

router.get(
  '/inventory/batches',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const parsed = listBatchesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid batch query');
        return;
      }
      const result = await listBatches({ ...parsed.data, role: 'owner' });
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('List inventory batches error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load inventory batches');
    }
  }
);

router.get(
  '/inventory/batches/:id',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const batchId = parsePositiveId(String(req.params.id));
      if (!batchId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid batch ID');
        return;
      }
      const detail = await getBatchDetail(batchId, 'owner');
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Batch not found');
        return;
      }
      res.json({ success: true, ...detail });
    } catch (error) {
      console.error('Get batch detail error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load batch detail');
    }
  }
);

router.post(
  '/inventory/batches/:id/quarantine',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const batchId = parsePositiveId(String(req.params.id));
      if (!batchId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid batch ID');
        return;
      }
      const parsed = quarantineBatchSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid quarantine payload');
        return;
      }
      const result = await quarantineBatch(
        { id: req.authUser!.id, role: req.authUser!.role },
        batchId,
        {
          ...parsed.data,
          idempotencyKey: parsed.data.idempotencyKey || req.header('idempotency-key') || undefined,
        },
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({ success: true, ...result });
    } catch (error) {
      console.error('Quarantine batch error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to quarantine batch');
    }
  }
);

router.post(
  '/inventory/batches/:id/release',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const batchId = parsePositiveId(String(req.params.id));
      if (!batchId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid batch ID');
        return;
      }
      const parsed = releaseBatchSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid release payload');
        return;
      }
      const result = await releaseBatchFromQuarantine(
        { id: req.authUser!.id, role: req.authUser!.role },
        batchId,
        {
          ...parsed.data,
          idempotencyKey: parsed.data.idempotencyKey || req.header('idempotency-key') || undefined,
        },
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({ success: true, ...result });
    } catch (error) {
      console.error('Release batch error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to release batch from quarantine');
    }
  }
);

router.post(
  '/inventory/batches/:id/write-off',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const batchId = parsePositiveId(String(req.params.id));
      if (!batchId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid batch ID');
        return;
      }
      const parsed = writeOffBatchSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid write-off payload');
        return;
      }
      const result = await writeOffBatch(
        { id: req.authUser!.id, role: req.authUser!.role },
        batchId,
        {
          ...parsed.data,
          idempotencyKey: parsed.data.idempotencyKey || req.header('idempotency-key') || undefined,
        },
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({ success: true, ...result });
    } catch (error) {
      console.error('Write off batch error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to write off batch');
    }
  }
);

router.get(
  '/inventory/expiry',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const parsed = listExpiryQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid expiry query');
        return;
      }
      const result = await getExpirySummaryAndList(parsed.data);
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Get expiry monitor error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load expiry data');
    }
  }
);

router.get(
  '/inventory/reorder-suggestions',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const parsed = reorderSuggestionsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid reorder query');
        return;
      }
      const result = await getReorderSuggestions(parsed.data);
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Get reorder suggestions error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load reorder suggestions');
    }
  }
);

router.get(
  '/inventory/reports/batches',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (_req, res) => {
    try {
      const report = await getBatchAndInventoryReports();
      res.json({ success: true, ...report });
    } catch (error) {
      console.error('Get batch reports error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load batch inventory reports');
    }
  }
);

router.get(
  '/inventory/stock-counts',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : 'all';
      const page = req.query.page ? Math.max(1, Number(req.query.page) || 1) : 1;
      const pageSize = req.query.pageSize ? Math.min(100, Math.max(1, Number(req.query.pageSize) || 30)) : 30;
      const result = await listStockCounts({ status, page, pageSize });
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('List stock counts error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load stock counts');
    }
  }
);

router.post(
  '/inventory/stock-counts',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createStockCountSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid stock count payload');
        return;
      }
      const result = await createStockCountSession(
        { id: req.authUser!.id, role: req.authUser!.role },
        {
          ...parsed.data,
          idempotencyKey: parsed.data.idempotencyKey || req.header('idempotency-key') || undefined,
        },
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({ success: true, ...result });
    } catch (error) {
      console.error('Create stock count error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to start stock count session');
    }
  }
);

router.get(
  '/inventory/stock-counts/:id',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const countId = parsePositiveId(String(req.params.id));
      if (!countId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid stock count ID');
        return;
      }
      const detail = await getStockCountDetail(countId);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Stock count session not found');
        return;
      }
      res.json({ success: true, ...detail });
    } catch (error) {
      console.error('Get stock count detail error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load stock count detail');
    }
  }
);

router.patch(
  '/inventory/stock-counts/:id',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const countId = parsePositiveId(String(req.params.id));
      if (!countId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid stock count ID');
        return;
      }
      const parsed = updateStockCountItemsSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid stock count items');
        return;
      }
      const result = await updateStockCountItems(
        { id: req.authUser!.id, role: req.authUser!.role },
        countId,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, ...(result.detail || {}) });
    } catch (error) {
      console.error('Update stock count items error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to save stock count entries');
    }
  }
);

router.post(
  '/inventory/stock-counts/:id/complete',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const countId = parsePositiveId(String(req.params.id));
      if (!countId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid stock count ID');
        return;
      }
      const parsed = completeStockCountSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid completion options');
        return;
      }
      const result = await completeStockCount(
        { id: req.authUser!.id, role: req.authUser!.role },
        countId,
        {
          ...parsed.data,
          idempotencyKey: parsed.data.idempotencyKey || req.header('idempotency-key') || undefined,
        },
        req.ip || null
      );
      if (!result.ok) {
        res.status(result.status).json({
          success: false,
          error: { code: result.code, message: result.error },
          message: result.error,
          ...('staleItems' in result && result.staleItems ? { staleItems: result.staleItems } : {}),
        });
        return;
      }
      res.status(result.status).json({ success: true, ...result });
    } catch (error) {
      console.error('Complete stock count error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to complete stock count');
    }
  }
);

router.post(
  '/inventory/stock-counts/:id/cancel',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const countId = parsePositiveId(String(req.params.id));
      if (!countId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid stock count ID');
        return;
      }
      const parsed = cancelStockCountSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Cancellation reason required');
        return;
      }
      const result = await cancelStockCount(
        { id: req.authUser!.id, role: req.authUser!.role },
        countId,
        parsed.data.reason,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Cancel stock count error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to cancel stock count');
    }
  }
);

// GET /api/inventory/:productId/movements — Owner only
router.get(
  '/inventory/:productId/movements',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req, res) => {
    try {
      const productId = parsePositiveId(String(req.params.productId));
      if (!productId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const parsed = listMovementsQuerySchema.safeParse({ ...req.query, productId });
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query');
        return;
      }
      const result = await listInventoryMovements(parsed.data);
      res.json({
        success: true,
        movements: result.movements,
        pagination: result.pagination,
      });
    } catch (error) {
      console.error('Fetch product movements error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load product movements');
    }
  }
);

// GET /api/inventory/:productId — Role-aware (Owner sees WAC/valuation/movements; Seller sees availability only)
router.get(
  '/inventory/:productId',
  requireAuth,
  requirePermission('products:read'),
  async (req: AuthRequest, res) => {
    try {
      const productId = parsePositiveId(String(req.params.productId));
      if (!productId) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const detail = await getProductInventoryDetail(productId, req.authUser!.role);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Product inventory not found');
        return;
      }
      res.json({ success: true, ...detail });
    } catch (error) {
      console.error('Product inventory detail error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load product inventory details');
    }
  }
);

// POST /api/inventory/opening-stock — Owner only
router.post(
  '/inventory/opening-stock',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = openingStockSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid opening stock data');
        return;
      }

      const result = await recordOpeningStock(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.status(result.status).json({
        success: true,
        movement: result.movement,
        balance: 'balance' in result ? result.balance : undefined,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Opening stock error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to record opening stock');
    }
  }
);

// POST /api/inventory/adjustments (and legacy /api/inventory/adjust alias) — Owner only
const handleAdjustment = async (req: AuthRequest, res: import('express').Response) => {
  try {
    // Support legacy payload key movementType as alias for adjustmentType
    const rawBody = {
      ...req.body,
      adjustmentType: req.body?.adjustmentType ?? req.body?.movementType,
    };

    if (rawBody.adjustmentType === 'opening_stock') {
      const openingParsed = openingStockSchema.safeParse({
        productId: rawBody.productId,
        quantity: rawBody.quantity,
        unitCostPkr: rawBody.unitCostPkr ?? 0,
        openingDate: rawBody.openingDate,
        notes: rawBody.notes ?? rawBody.reason,
        idempotencyKey: rawBody.idempotencyKey,
      });
      if (!openingParsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          openingParsed.error.issues[0]?.message || 'Invalid opening stock payload'
        );
        return;
      }
      const resOpen = await recordOpeningStock(
        { id: req.authUser!.id, role: req.authUser!.role },
        openingParsed.data,
        req.ip || null
      );
      if (!resOpen.ok) {
        sendError(res, resOpen.status, resOpen.code, resOpen.error);
        return;
      }
      res.status(resOpen.status).json({
        success: true,
        movement: resOpen.movement,
        newQty: resOpen.movement.newQty,
        deduplicated: resOpen.deduplicated,
      });
      return;
    }

    const parsed = stockAdjustmentSchema.safeParse(rawBody);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid adjustment input');
      return;
    }

    const result = await recordInventoryAdjustment(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data,
      req.ip || null
    );

    if (!result.ok) {
      sendError(res, result.status, result.code, result.error);
      return;
    }

    res.status(result.status).json({
      success: true,
      movement: result.movement,
      newQty: result.newQty,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('Inventory adjust error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to adjust inventory');
  }
};

router.post(
  '/inventory/adjustments',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  handleAdjustment
);
router.post(
  '/inventory/adjust',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  handleAdjustment
);

// POST /api/inventory/damaged — Owner only
router.post(
  '/inventory/damaged',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = damagedExpiredSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid damaged stock data');
        return;
      }
      const result = await recordInventoryAdjustment(
        { id: req.authUser!.id, role: req.authUser!.role },
        {
          ...parsed.data,
          adjustmentType: 'damaged',
        },
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({
        success: true,
        movement: result.movement,
        newQty: result.newQty,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Damaged stock error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to record damaged stock');
    }
  }
);

// POST /api/inventory/expired — Owner only
router.post(
  '/inventory/expired',
  requireAuth,
  requireOwner,
  requirePermission('inventory:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = damagedExpiredSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid expired stock data');
        return;
      }
      const result = await recordInventoryAdjustment(
        { id: req.authUser!.id, role: req.authUser!.role },
        {
          ...parsed.data,
          adjustmentType: 'expired',
        },
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({
        success: true,
        movement: result.movement,
        newQty: result.newQty,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Expired stock error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to record expired stock');
    }
  }
);

// ---------------------------------------------------------------------------
// Suppliers (Owner only)
// ---------------------------------------------------------------------------

router.get(
  '/suppliers',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const parsed = listSuppliersQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query');
        return;
      }
      const result = await listSuppliers(parsed.data);
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('List suppliers error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load suppliers');
    }
  }
);

router.get(
  '/suppliers/reports',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const parsed = supplierReportsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message || 'Invalid supplier report filters'
        );
        return;
      }
      const report = await getSupplierReports(parsed.data);
      res.json({ success: true, ...report });
    } catch (error) {
      console.error('Supplier reports error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load supplier reports');
    }
  }
);

router.get(
  '/suppliers/:id',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const detail = await getSupplierById(id);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Supplier not found');
        return;
      }
      res.json({ success: true, ...detail });
    } catch (error) {
      console.error('Get supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load supplier');
    }
  }
);

router.post(
  '/suppliers',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createSupplierSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid supplier data');
        return;
      }
      const result = await createSupplier(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(201).json({ success: true, supplier: result.supplier });
    } catch (error) {
      console.error('Create supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create supplier');
    }
  }
);

router.patch(
  '/suppliers/:id',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const parsed = updateSupplierSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid supplier update');
        return;
      }
      const result = await updateSupplier(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, supplier: result.supplier });
    } catch (error) {
      console.error('Update supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update supplier');
    }
  }
);

router.post(
  '/suppliers/:id/deactivate',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const result = await setSupplierStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'inactive',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, supplier: result.supplier });
    } catch (error) {
      console.error('Deactivate supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to deactivate supplier');
    }
  }
);

router.post(
  '/suppliers/:id/activate',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const result = await setSupplierStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'active',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, supplier: result.supplier });
    } catch (error) {
      console.error('Activate supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to activate supplier');
    }
  }
);

router.post(
  '/suppliers/:id/archive',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const result = await setSupplierStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'archived',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, supplier: result.supplier });
    } catch (error) {
      console.error('Archive supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to archive supplier');
    }
  }
);

router.post(
  '/suppliers/:id/restore',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const result = await setSupplierStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'active',
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, supplier: result.supplier });
    } catch (error) {
      console.error('Restore supplier error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to restore supplier');
    }
  }
);

router.get(
  '/suppliers/:id/purchases',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const detail = await getSupplierById(id);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Supplier not found');
        return;
      }
      res.json({ success: true, purchases: detail.purchases, summary: detail.summary });
    } catch (error) {
      console.error('Get supplier purchases error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load supplier purchases');
    }
  }
);

router.get(
  '/suppliers/:id/payments',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const detail = await getSupplierById(id);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Supplier not found');
        return;
      }
      res.json({ success: true, payments: detail.payments });
    } catch (error) {
      console.error('Get supplier payments error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load supplier payments');
    }
  }
);

router.get(
  '/suppliers/:id/activity',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const detail = await getSupplierById(id);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Supplier not found');
        return;
      }
      const activity = [
        ...detail.purchases.map((p) => ({
          type: 'purchase' as const,
          id: `purchase-${p.id}`,
          timestamp: p.purchaseDate,
          title: `Purchase ${p.purchaseNumber}`,
          amountPaisa: p.totalAmountPaisa,
          status: p.purchaseStatus,
          detail: `${p.items.length} item(s) · ${p.paymentStatus}`,
        })),
        ...detail.payments.map((pay) => ({
          type: 'payment' as const,
          id: `payment-${pay.id}`,
          timestamp: pay.paidAt,
          title: `Payment ${pay.paymentNumber}`,
          amountPaisa: pay.amountPaisa,
          status: pay.entryType,
          detail: `${pay.paymentMethod} · ${pay.purchaseNumber}`,
        })),
        ...detail.notes.map((n) => ({
          type: 'note' as const,
          id: `note-${n.id}`,
          timestamp: n.createdAt,
          title: `Supplier Note (${n.noteType})`,
          amountPaisa: null,
          status: 'note',
          detail: n.note,
        })),
      ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

      res.json({ success: true, activity, notes: detail.notes });
    } catch (error) {
      console.error('Get supplier activity error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load supplier activity');
    }
  }
);

router.post(
  '/suppliers/:id/notes',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid supplier ID');
        return;
      }
      const parsed = createSupplierNoteSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid supplier note');
        return;
      }
      const result = await addSupplierNote(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(201).json({ success: true, note: result.note });
    } catch (error) {
      console.error('Add supplier note error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to add supplier note');
    }
  }
);

router.delete(
  '/suppliers/:id',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  (_req, res) => {
    sendError(
      res,
      405,
      'ARCHIVE_ONLY',
      'Permanent deletion of suppliers is disabled to preserve historical purchase records. Deactivate or archive the supplier instead.'
    );
  }
);

// ---------------------------------------------------------------------------
// Stock Purchases & Purchase Payments (Owner only)
// ---------------------------------------------------------------------------

router.get(
  '/purchases',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const parsed = listPurchasesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid query');
        return;
      }
      const result = await listPurchases(parsed.data);
      res.json({
        success: true,
        purchases: result.purchases,
        pagination: result.pagination,
      });
    } catch (error) {
      console.error('List purchases error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load stock purchases');
    }
  }
);

router.get(
  '/purchases/:id',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid purchase ID');
        return;
      }
      const detail = await getPurchaseById(id);
      if (!detail) {
        sendError(res, 404, 'NOT_FOUND', 'Purchase not found');
        return;
      }
      res.json({ success: true, ...detail });
    } catch (error) {
      console.error('Get purchase detail error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load purchase details');
    }
  }
);

router.post(
  '/purchases',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createPurchaseSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid stock purchase');
        return;
      }
      const result = await createPurchase(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({
        success: true,
        purchase: result.purchase,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Create stock purchase error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to create stock purchase');
    }
  }
);

router.patch(
  '/purchases/:id',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid purchase ID');
        return;
      }
      const parsed = updatePurchaseSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid purchase update');
        return;
      }
      const result = await updateDraftPurchase(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, purchase: result.purchase });
    } catch (error) {
      console.error('Update purchase error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to update stock purchase');
    }
  }
);

router.post(
  '/purchases/:id/receive',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid purchase ID');
        return;
      }
      const parsed = receivePurchaseSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid receive options');
        return;
      }
      const result = await receivePurchase(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({
        success: true,
        purchase: result.purchase,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Receive purchase error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to receive stock purchase');
    }
  }
);

router.post(
  '/purchases/:id/cancel',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid purchase ID');
        return;
      }
      const parsed = cancelPurchaseSchema.safeParse(req.body || {});
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid cancel payload');
        return;
      }
      const result = await cancelPurchase(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data.reason,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.json({ success: true, purchase: result.purchase });
    } catch (error) {
      console.error('Cancel purchase error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to cancel stock purchase');
    }
  }
);

router.delete(
  '/purchases/:id',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  (_req, res) => {
    sendError(
      res,
      405,
      'CANCEL_ONLY',
      'Permanent deletion of purchases is disabled. Cancel draft purchases instead.'
    );
  }
);

router.get(
  '/purchases/:id/payments',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid purchase ID');
        return;
      }
      const paymentList = await listPurchasePayments(id);
      if (!paymentList) {
        sendError(res, 404, 'NOT_FOUND', 'Purchase not found');
        return;
      }
      res.json({ success: true, payments: paymentList });
    } catch (error) {
      console.error('List purchase payments error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load purchase payments');
    }
  }
);

router.post(
  '/purchases/:id/payments',
  requireAuth,
  requireOwner,
  requirePermission('purchases:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid purchase ID');
        return;
      }
      const parsed = recordPurchasePaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid payment payload');
        return;
      }
      const result = await recordPurchasePayment(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );
      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }
      res.status(result.status).json({
        success: true,
        payment: result.payment,
        purchase: result.purchase,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Record purchase payment error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to record purchase payment');
    }
  }
);

export default router;
