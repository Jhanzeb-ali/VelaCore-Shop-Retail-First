import { Router } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  createCustomerNoteSchema,
  createCustomerSchema,
  customerReportsQuerySchema,
  listCustomersQuerySchema,
  mergeCustomersSchema,
  updateCustomerSchema,
} from '../lib/validations/sales.ts';
import {
  addCustomerNote,
  createCustomerRecord,
  getCustomerProfile,
  getCustomerReportsAndInsights,
  listCustomersWithStats,
  mergeCustomers,
  setCustomerStatus,
  updateCustomerRecord,
} from '../services/customer.service.ts';

const router = Router();

function parsePositiveId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// GET /api/customers — Search & filter customers (Seller receives own-scoped order metrics only)
router.get(
  '/customers',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = listCustomersQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid query' });
        return;
      }

      const result = await listCustomersWithStats(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data
      );
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('List customers error:', error);
      res.status(500).json({ error: 'Failed to load customers' });
    }
  }
);

// POST /api/customers — Create new customer
router.post(
  '/customers',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createCustomerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid customer data' });
        return;
      }

      const result = await createCustomerRecord(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }

      res.status(201).json({ success: true, customer: result.customer });
    } catch (error) {
      console.error('Create customer error:', error);
      res.status(500).json({ error: 'Failed to create customer' });
    }
  }
);

// GET /api/customers/reports — Owner-only Customer Insights & CRM Reports (MUST precede :id)
router.get(
  '/customers/reports',
  requireAuth,
  requireOwner,
  requirePermission('reports:sales'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = customerReportsQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid report filters' });
        return;
      }
      const report = await getCustomerReportsAndInsights(parsed.data);
      res.json({ success: true, ...report });
    } catch (error) {
      console.error('Customer reports error:', error);
      res.status(500).json({ error: 'Failed to generate customer reports' });
    }
  }
);

// POST /api/customers/merge — Owner-only Duplicate Customer Merge (MUST precede :id)
router.post(
  '/customers/merge',
  requireAuth,
  requireOwner,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = mergeCustomersSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid merge request' });
        return;
      }

      const result = await mergeCustomers(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }

      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Merge customers error:', error);
      res.status(500).json({ error: 'Failed to merge customer records' });
    }
  }
);

// GET /api/customers/:id — Full CRM profile (Seller sees own transactions & non-private notes only)
router.get(
  '/customers/:id',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }

      const profile = await getCustomerProfile(
        { id: req.authUser!.id, role: req.authUser!.role },
        id
      );

      if (!profile) {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }

      res.json({ success: true, ...profile });
    } catch (error) {
      console.error('Get customer profile error:', error);
      res.status(500).json({ error: 'Failed to load customer profile' });
    }
  }
);

// PATCH /api/customers/:id — Update customer contact profile
router.patch(
  '/customers/:id',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }

      const parsed = updateCustomerSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid customer update' });
        return;
      }

      const result = await updateCustomerRecord(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }

      res.json({ success: true, customer: result.customer });
    } catch (error) {
      console.error('Update customer error:', error);
      res.status(500).json({ error: 'Failed to update customer' });
    }
  }
);

// DELETE /api/customers/:id — Block hard deletion to preserve accounting/history integrity
router.delete(
  '/customers/:id',
  requireAuth,
  requirePermission('customers:manage'),
  (_req, res) => {
    res.status(405).json({
      success: false,
      code: 'DEACTIVATE_ONLY',
      error: 'Customers cannot be permanently deleted to protect order, invoice, and ledger history. Deactivate the customer instead.',
    });
  }
);

// POST /api/customers/:id/deactivate — Owner only
router.post(
  '/customers/:id/deactivate',
  requireAuth,
  requireOwner,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const result = await setCustomerStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'inactive',
        req.ip || null
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({ success: true, customer: result.customer });
    } catch (error) {
      console.error('Deactivate customer error:', error);
      res.status(500).json({ error: 'Failed to deactivate customer' });
    }
  }
);

// POST /api/customers/:id/activate — Owner only
router.post(
  '/customers/:id/activate',
  requireAuth,
  requireOwner,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const result = await setCustomerStatus(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        'active',
        req.ip || null
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({ success: true, customer: result.customer });
    } catch (error) {
      console.error('Activate customer error:', error);
      res.status(500).json({ error: 'Failed to activate customer' });
    }
  }
);

// Dedicated Sub-Resource CRM Endpoints
router.get(
  '/customers/:id/orders',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const profile = await getCustomerProfile(
        { id: req.authUser!.id, role: req.authUser!.role },
        id
      );
      if (!profile) {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      res.json({ success: true, orders: profile.orders, summary: profile.summary });
    } catch (error) {
      console.error('Get customer orders error:', error);
      res.status(500).json({ error: 'Failed to load customer orders' });
    }
  }
);

router.get(
  '/customers/:id/returns',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const profile = await getCustomerProfile(
        { id: req.authUser!.id, role: req.authUser!.role },
        id
      );
      if (!profile) {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      res.json({ success: true, returns: profile.returns });
    } catch (error) {
      console.error('Get customer returns error:', error);
      res.status(500).json({ error: 'Failed to load customer returns' });
    }
  }
);

router.get(
  '/customers/:id/payments',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const profile = await getCustomerProfile(
        { id: req.authUser!.id, role: req.authUser!.role },
        id
      );
      if (!profile) {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      res.json({ success: true, payments: profile.payments, refunds: profile.refunds });
    } catch (error) {
      console.error('Get customer payments error:', error);
      res.status(500).json({ error: 'Failed to load customer payments' });
    }
  }
);

router.get(
  '/customers/:id/activity',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const profile = await getCustomerProfile(
        { id: req.authUser!.id, role: req.authUser!.role },
        id
      );
      if (!profile) {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }
      const timeline = [
        ...profile.orders.map((o) => ({
          type: 'order' as const,
          id: `order-${o.id}`,
          timestamp: o.soldAt || o.createdAt,
          title: `${o.invoiceNumber} (${o.orderNumber})`,
          amountPaisa: o.grandTotalPaisa,
          status: o.orderStatus,
          detail: `${o.items.length} item(s) · ${o.paymentStatus}`,
        })),
        ...profile.returns.map((r) => ({
          type: 'return' as const,
          id: `return-${r.id}`,
          timestamp: r.createdAt,
          title: `Return ${r.returnNumber}`,
          amountPaisa: r.totalRefundPaisa,
          status: r.refundStatus,
          detail: `${r.invoiceNumber} · ${r.reason}`,
        })),
        ...profile.payments.map((p) => ({
          type: 'payment' as const,
          id: `payment-${p.id}`,
          timestamp: p.receivedAt,
          title: `Payment ${p.paymentNumber}`,
          amountPaisa: p.amountPaisa,
          status: p.transactionType,
          detail: `${p.paymentMethod}${p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}`,
        })),
        ...profile.notes.map((n) => ({
          type: 'note' as const,
          id: `note-${n.id}`,
          timestamp: n.createdAt,
          title: `CRM Note (${n.noteType})`,
          amountPaisa: null,
          status: n.isPrivate ? 'private_owner' : 'shared',
          detail: n.note,
        })),
      ].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

      res.json({ success: true, activity: timeline, notes: profile.notes });
    } catch (error) {
      console.error('Get customer activity error:', error);
      res.status(500).json({ error: 'Failed to load customer activity' });
    }
  }
);

router.post(
  '/customers/:id/notes',
  requireAuth,
  requirePermission('customers:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = parsePositiveId(String(req.params.id));
      if (!id) {
        res.status(400).json({ error: 'Invalid customer ID' });
        return;
      }
      const parsed = createCustomerNoteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid note payload' });
        return;
      }

      const result = await addCustomerNote(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip || null
      );

      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }

      res.status(201).json({ success: true, note: result.note });
    } catch (error) {
      console.error('Add customer note error:', error);
      res.status(500).json({ error: 'Failed to add customer note' });
    }
  }
);

export default router;
