import { Router } from 'express';
import { requireAuth, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  createReturnSchema,
  listReturnsQuerySchema,
  lookupReturnOrdersQuerySchema,
  recordRefundSchema,
} from '../lib/validations/returns.ts';
import {
  createReturn,
  getOrderReturnEligibility,
  getReturnDetail,
  getReturnsDashboardSummary,
  listOrderReturns,
  listReturnRefunds,
  listReturns,
  lookupEligibleOrders,
  recordReturnRefund,
} from '../services/return.service.ts';

const router = Router();

function sendError(res: import('express').Response, status: number, code: string, message: string) {
  res.status(status).json({
    success: false,
    error: message,
    errorDetail: { code, message },
    message,
  });
}

// Returns Dashboard summary (role-scoped)
router.get('/returns/summary', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const summary = await getReturnsDashboardSummary({
      id: req.authUser!.id,
      role: req.authUser!.role,
    });
    res.json({ success: true, summary });
  } catch (error) {
    console.error('Returns summary error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load returns dashboard summary');
  }
});

// Lookup eligible orders by invoice #, order ID, customer name, or customer phone (role-scoped)
router.get('/returns/lookup', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const parsed = lookupReturnOrdersQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Enter an invoice number, order ID, customer name, or phone number'
      );
      return;
    }

    const matchedOrders = await lookupEligibleOrders(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data.q
    );
    res.json({ success: true, orders: matchedOrders });
  } catch (error) {
    console.error('Return lookup error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to look up order for return');
  }
});

// Order return eligibility & previously returned summary
router.get('/orders/:id/return-eligibility', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID');
      return;
    }

    const result = await getOrderReturnEligibility(
      { id: req.authUser!.id, role: req.authUser!.role },
      orderId
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.error);
      return;
    }

    res.json({
      success: true,
      eligible: result.eligible,
      ineligibleReason: result.ineligibleReason,
      order: result.order,
      items: result.items,
      returns: result.returns,
    });
  } catch (error) {
    console.error('Order return eligibility error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load order return eligibility');
  }
});

// List returns linked to a specific order
router.get('/orders/:id/returns', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID');
      return;
    }

    const result = await listOrderReturns(
      { id: req.authUser!.id, role: req.authUser!.role },
      orderId
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.error);
      return;
    }

    res.json({ success: true, order: result.order, returns: result.returns });
  } catch (error) {
    console.error('Order returns list error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load order returns');
  }
});

// Create return (Seller & Owner authorized, idempotent, FOR UPDATE locked, supports pending or immediate refund)
router.post('/returns', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const parsed = createReturnSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid return payload'
      );
      return;
    }

    const result = await createReturn(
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
      returnRecord: result.returnRecord,
      items: result.items,
      refunds: result.refunds,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('Create return error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to process customer return');
  }
});

// List returns with search, date presets, seller filter, reason filter, refund status filter, pagination
router.get('/returns', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const parsed = listReturnsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid return filter query'
      );
      return;
    }

    const result = await listReturns(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data
    );
    res.json({
      success: true,
      returns: result.returns,
      summary: result.summary,
      pagination: result.pagination,
    });
  } catch (error) {
    console.error('List returns error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load returns');
  }
});

// Get single return detail + items + linked refunds
router.get('/returns/:id', requireAuth, requirePermission('returns:process'), async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid return ID');
      return;
    }

    const result = await getReturnDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      id
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.error);
      return;
    }

    res.json({
      success: true,
      returnRecord: result.returnRecord,
      items: result.items,
      refunds: result.refunds,
    });
  } catch (error) {
    console.error('Get return detail error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load return details');
  }
});

// List refund transactions for a return
router.get('/returns/:id/refunds', requireAuth, requirePermission('refunds:process'), async (req: AuthRequest, res) => {
  try {
    const returnId = Number(req.params.id);
    if (!Number.isInteger(returnId) || returnId <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid return ID');
      return;
    }

    const result = await listReturnRefunds(
      { id: req.authUser!.id, role: req.authUser!.role },
      returnId
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.error);
      return;
    }

    res.json({
      success: true,
      returnSummary: result.returnSummary,
      refunds: result.refunds,
    });
  } catch (error) {
    console.error('List return refunds error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load refund records');
  }
});

// Record a partial or full refund against an existing return (FOR UPDATE locked + idempotent)
router.post('/returns/:id/refunds', requireAuth, requirePermission('refunds:process'), async (req: AuthRequest, res) => {
  try {
    const returnId = Number(req.params.id);
    if (!Number.isInteger(returnId) || returnId <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid return ID');
      return;
    }

    const parsed = recordRefundSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(
        res,
        400,
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message || 'Invalid refund payload'
      );
      return;
    }

    const result = await recordReturnRefund(
      { id: req.authUser!.id, role: req.authUser!.role },
      returnId,
      parsed.data,
      req.ip || null
    );
    if (!result.ok) {
      sendError(res, result.status, result.code, result.error);
      return;
    }

    res.status(result.status).json({
      success: true,
      refund: result.refund,
      returnRecord: result.returnRecord,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('Record refund error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to record refund payout');
  }
});

export default router;
