import { Router } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  listExpensesQuerySchema,
  postDraftExpenseSchema,
  recordExpensePaymentSchema,
  reverseExpenseSchema,
  updateDraftExpenseSchema,
  updateExpenseCategorySchema,
  uploadExpenseAttachmentSchema,
} from '../lib/validations/accounting.ts';
import {
  createExpense,
  createExpenseCategory,
  getExpenseDetail,
  listExpenseCategories,
  listExpenses,
  postDraftExpense,
  recordExpensePayment,
  reverseExpense,
  updateDraftExpense,
  updateExpenseCategory,
} from '../services/expense.service.ts';
import { storeValidatedExpenseAttachment } from '../services/image.service.ts';

const router = Router();

// Expense Categories (Owner only)
router.get(
  '/expense-categories',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req, res) => {
    try {
      const includeArchived = req.query.includeArchived === 'true';
      const categories = await listExpenseCategories(includeArchived);
      res.json({ success: true, categories });
    } catch (error) {
      console.error('List expense categories error:', error);
      res.status(500).json({ error: 'Failed to load expense categories' });
    }
  }
);

router.post(
  '/expense-categories',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createExpenseCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid category data' });
        return;
      }
      const result = await createExpenseCategory(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.status(201).json({ success: true, category: result.category });
    } catch (error) {
      console.error('Create expense category error:', error);
      res.status(500).json({ error: 'Failed to create expense category' });
    }
  }
);

router.patch(
  '/expense-categories/:id',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid category ID' });
        return;
      }
      const parsed = updateExpenseCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update data' });
        return;
      }
      const result = await updateExpenseCategory(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({ success: true, category: result.category });
    } catch (error) {
      console.error('Update expense category error:', error);
      res.status(500).json({ error: 'Failed to update expense category' });
    }
  }
);

// Receipt / Bill Attachment Upload (Owner only, JPEG/PNG/WebP/PDF <= 2MB)
router.post(
  '/expenses/attachments',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = uploadExpenseAttachmentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid attachment' });
        return;
      }
      const result = await storeValidatedExpenseAttachment({
        actorId: req.authUser!.id,
        actorRole: req.authUser!.role,
        fileName: parsed.data.fileName,
        declaredMimeType: parsed.data.mimeType,
        dataBase64: parsed.data.dataBase64,
        ipAddress: req.ip,
      });
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.status(201).json({ success: true, attachment: result });
    } catch (error) {
      console.error('Upload expense attachment error:', error);
      res.status(500).json({ error: 'Failed to store expense attachment' });
    }
  }
);

// Expenses List & Detail (Owner only)
router.get(
  '/expenses',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req, res) => {
    try {
      const parsed = listExpensesQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense query' });
        return;
      }
      const data = await listExpenses(parsed.data);
      res.json({ success: true, ...data });
    } catch (error) {
      console.error('List expenses error:', error);
      res.status(500).json({ error: 'Failed to load expenses' });
    }
  }
);

router.get(
  '/expenses/:id',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid expense ID' });
        return;
      }
      const result = await getExpenseDetail(id);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('Expense detail error:', error);
      res.status(500).json({ error: 'Failed to load expense detail' });
    }
  }
);

router.post(
  '/expenses',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = createExpenseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense input' });
        return;
      }
      const result = await createExpense(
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
        expense: result.expense,
        payment: 'payment' in result ? result.payment : null,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Create expense error:', error);
      res.status(500).json({ error: 'Failed to create expense' });
    }
  }
);

router.patch(
  '/expenses/:id',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid expense ID' });
        return;
      }
      const parsed = updateDraftExpenseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense update' });
        return;
      }
      const result = await updateDraftExpense(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({ success: true, expense: result.expense });
    } catch (error) {
      console.error('Update draft expense error:', error);
      res.status(500).json({ error: 'Failed to update draft expense' });
    }
  }
);

router.post(
  '/expenses/:id/post',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid expense ID' });
        return;
      }
      const parsed = postDraftExpenseSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid post request' });
        return;
      }
      const result = await postDraftExpense(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({ success: true, expense: result.expense, payment: result.payment });
    } catch (error) {
      console.error('Post draft expense error:', error);
      res.status(500).json({ error: 'Failed to post expense' });
    }
  }
);

router.post(
  '/expenses/:id/payments',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid expense ID' });
        return;
      }
      const parsed = recordExpensePaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense payment' });
        return;
      }
      const result = await recordExpensePayment(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.status(result.status).json({
        success: true,
        payment: result.payment,
        expense: result.expense,
        deduplicated: result.deduplicated,
      });
    } catch (error) {
      console.error('Record expense payment error:', error);
      res.status(500).json({ error: 'Failed to record expense payment' });
    }
  }
);

router.post(
  '/expenses/:id/reverse',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  async (req: AuthRequest, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        res.status(400).json({ error: 'Invalid expense ID' });
        return;
      }
      const parsed = reverseExpenseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Reversal reason required' });
        return;
      }
      const result = await reverseExpense(
        { id: req.authUser!.id, role: req.authUser!.role },
        id,
        parsed.data.reason,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error, code: result.code });
        return;
      }
      res.json({
        success: true,
        expense: result.expense,
        reversedPayments: result.reversedPayments,
      });
    } catch (error) {
      console.error('Reverse expense error:', error);
      res.status(500).json({ error: 'Failed to reverse expense' });
    }
  }
);

router.delete(
  '/expenses/:id',
  requireAuth,
  requireOwner,
  requirePermission('expenses:manage'),
  (_req, res) => {
    res.status(405).json({
      error: 'Financial records cannot be deleted. Reverse posted expenses with a reason instead.',
      code: 'IMMUTABLE_FINANCIAL_RECORD',
    });
  }
);

export default router;
