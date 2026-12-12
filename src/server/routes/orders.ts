import { Router } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  addOrderPaymentSchema,
  cancelOrderSchema,
  checkoutSchema,
  listOrdersQuerySchema,
  posCatalogQuerySchema,
} from '../lib/validations/sales.ts';
import {
  cancelOrder,
  getOrderDetail,
  getPosCatalog,
  getPosCategories,
  listOrders,
  processCheckout,
  recordOrderPayment,
} from '../services/sales.service.ts';
import { getActiveSaleableBatchesForProduct } from '../services/batch.service.ts';

const router = Router();

function sendError(res: import('express').Response, status: number, code: string, message: string) {
  res.status(status).json({
    success: false,
    error: message,
    errorDetail: { code, message },
    message,
  });
}

// ---------------------------------------------------------------------------
// POS Endpoints
// ---------------------------------------------------------------------------

router.get(
  '/pos/categories',
  requireAuth,
  requirePermission('pos:sell'),
  async (_req, res) => {
    try {
      const categories = await getPosCategories();
      res.json({ success: true, categories });
    } catch (error) {
      console.error('POS categories error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load POS categories');
    }
  }
);

router.get(
  '/pos/products',
  requireAuth,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = posCatalogQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid POS query');
        return;
      }

      const products = await getPosCatalog({
        q: parsed.data.q,
        categoryId: parsed.data.categoryId,
        inStockOnly: parsed.data.inStockOnly,
      });

      res.json({ success: true, products });
    } catch (error) {
      console.error('POS products error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load POS catalog');
    }
  }
);

router.get(
  '/pos/products/:id/batches',
  requireAuth,
  requirePermission('pos:sell'),
  async (req: AuthRequest, res) => {
    try {
      const productId = Number(req.params.id);
      if (!Number.isInteger(productId) || productId <= 0) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid product ID');
        return;
      }
      const batches = await getActiveSaleableBatchesForProduct(productId, req.authUser!.role);
      res.json({ success: true, batches });
    } catch (error) {
      console.error('POS product batches error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load product batches');
    }
  }
);

const handleCheckout = async (req: AuthRequest, res: import('express').Response) => {
  try {
    const parsed = checkoutSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid sale request');
      return;
    }

    const result = await processCheckout(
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
      order: result.order,
      invoice: result.invoice,
      items: result.items,
      payments: result.payments,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('POS checkout error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to complete sale');
  }
};

router.post('/pos/checkout', requireAuth, requirePermission('pos:sell'), handleCheckout);
router.post('/orders', requireAuth, requirePermission('pos:sell'), handleCheckout);

// ---------------------------------------------------------------------------
// Orders & Sales Management Endpoints
// ---------------------------------------------------------------------------

router.get('/orders', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = listOrdersQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid order filters');
      return;
    }

    const result = await listOrders(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data
    );

    res.json({
      success: true,
      orders: result.orders,
      summary: result.summary,
      pagination: result.pagination,
    });
  } catch (error) {
    console.error('List orders error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load orders');
  }
});

router.get('/orders/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID');
      return;
    }

    const result = await getOrderDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      id
    );

    if (!result.ok) {
      sendError(res, result.status, 'ORDER_ERROR', result.error);
      return;
    }

    res.json({
      success: true,
      order: result.order,
      invoice: result.invoice,
      receipts: result.receipts,
      items: result.items,
      returns: result.returns,
      payments: result.payments,
    });
  } catch (error) {
    console.error('Get order detail error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to load order details');
  }
});

router.post('/orders/:id/payments', requireAuth, async (req: AuthRequest, res) => {
  try {
    const orderId = Number(req.params.id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID');
      return;
    }

    const parsed = addOrderPaymentSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid payment input');
      return;
    }

    const result = await recordOrderPayment(
      { id: req.authUser!.id, role: req.authUser!.role },
      orderId,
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
      receipt: result.receipt,
      paidAmountPaisa: result.paidAmountPaisa,
      paymentStatus: result.paymentStatus,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('Add order payment error:', error);
    sendError(res, 500, 'INTERNAL_ERROR', 'Failed to record payment');
  }
});

router.post(
  '/orders/:id/cancel',
  requireAuth,
  requireOwner,
  requirePermission('orders:cancel'),
  async (req: AuthRequest, res) => {
    try {
      const orderId = Number(req.params.id);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID');
        return;
      }

      const parsed = cancelOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(res, 400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Cancellation reason required');
        return;
      }

      const result = await cancelOrder(
        { id: req.authUser!.id, role: req.authUser!.role },
        orderId,
        parsed.data.reason,
        req.ip || null
      );

      if (!result.ok) {
        sendError(res, result.status, result.code, result.error);
        return;
      }

      res.json({
        success: true,
        order: result.order,
        message: 'Order cancelled and sold stock restored to inventory',
      });
    } catch (error) {
      console.error('Cancel order error:', error);
      sendError(res, 500, 'INTERNAL_ERROR', 'Failed to cancel order');
    }
  }
);

export default router;
