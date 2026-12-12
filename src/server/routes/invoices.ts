import { Router } from 'express';
import { requireAuth, requireOwner, type AuthRequest } from '../auth-middleware.ts';
import { requirePermission } from '../lib/auth/permissions.ts';
import {
  issuePaymentReceiptSchema,
  listInvoicesQuerySchema,
  listPaymentReceiptsQuerySchema,
  PAPER_SIZES,
  reprintInvoiceSchema,
  updateInvoiceSettingsSchema,
} from '../lib/validations/invoices.ts';
import {
  getInvoiceDetail,
  getInvoiceSettings,
  getPaymentReceiptDetail,
  issuePaymentReceiptForPayment,
  listInvoices,
  listPaymentReceipts,
  recordInvoiceReprint,
  updateInvoiceSettings,
} from '../services/invoice.service.ts';
import {
  generateInvoicePdfBuffer,
  generatePaymentReceiptPdfBuffer,
  type PdfPaperSize,
} from '../services/pdf.service.ts';

const router = Router();

// List Invoices (Owner sees all, Seller sees own only)
router.get('/invoices', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = listInvoicesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invoice filters' });
      return;
    }

    const result = await listInvoices(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data
    );
    res.json(result);
  } catch (error) {
    console.error('List invoices error:', error);
    res.status(500).json({ error: 'Failed to load invoices' });
  }
});

// Lookup invoice by Order ID
router.get('/invoices/by-order/:orderId', requireAuth, async (req: AuthRequest, res) => {
  try {
    const orderId = Number(req.params.orderId);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      res.status(400).json({ error: 'Invalid order ID' });
      return;
    }

    const detail = await getInvoiceDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      { orderId }
    );
    if (!detail.ok) {
      res.status(detail.status).json({ error: detail.error });
      return;
    }

    res.json(detail);
  } catch (error) {
    console.error('Get invoice by order error:', error);
    res.status(500).json({ error: 'Failed to load invoice' });
  }
});

// Get full immutable Invoice detail + separate current payment statement
router.get('/invoices/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      res.status(400).json({ error: 'Invalid invoice ID' });
      return;
    }

    const detail = await getInvoiceDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      { invoiceId }
    );
    if (!detail.ok) {
      res.status(detail.status).json({ error: detail.error });
      return;
    }

    res.json(detail);
  } catch (error) {
    console.error('Get invoice detail error:', error);
    res.status(500).json({ error: 'Failed to load invoice detail' });
  }
});

// Dedicated formatted print-data endpoint
router.get('/invoices/:id/print-data', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      res.status(400).json({ error: 'Invalid invoice ID' });
      return;
    }

    const detail = await getInvoiceDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      { invoiceId }
    );
    if (!detail.ok) {
      res.status(detail.status).json({ error: detail.error });
      return;
    }

    res.json({
      invoice: detail.invoice,
      items: detail.items,
      currentPaymentStatement: detail.currentPaymentStatement,
      receipts: detail.receipts,
      supportedPaperSizes: ['58mm', '80mm', 'A4'],
      supportedLayouts: ['classic', 'compact', 'modern'],
    });
  } catch (error) {
    console.error('Get invoice print data error:', error);
    res.status(500).json({ error: 'Failed to load invoice print data' });
  }
});

// Record an invoice reprint (audit-logged only; never creates orders, payments, or stock movements)
router.post('/invoices/:id/reprint', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      res.status(400).json({ error: 'Invalid invoice ID' });
      return;
    }

    const parsed = reprintInvoiceSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reprint options' });
      return;
    }

    const result = await recordInvoiceReprint(
      { id: req.authUser!.id, role: req.authUser!.role },
      invoiceId,
      parsed.data,
      req.ip
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    res.json({ success: true, invoice: result.invoice });
  } catch (error) {
    console.error('Reprint invoice error:', error);
    res.status(500).json({ error: 'Failed to record invoice reprint' });
  }
});

// Stream real in-memory generated PDF for an invoice (?paperSize=58mm|80mm|A4)
router.get('/invoices/:id/pdf', requireAuth, async (req: AuthRequest, res) => {
  try {
    const invoiceId = Number(req.params.id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      res.status(400).json({ error: 'Invalid invoice ID' });
      return;
    }

    const detail = await getInvoiceDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      { invoiceId }
    );
    if (!detail.ok) {
      res.status(detail.status).json({ error: detail.error });
      return;
    }

    const rawSize = typeof req.query.paperSize === 'string' ? req.query.paperSize : undefined;
    const requestedSize = PAPER_SIZES.includes(rawSize as PdfPaperSize)
      ? (rawSize as PdfPaperSize)
      : undefined;
    const defaultSize = PAPER_SIZES.includes(detail.invoice.paperSizeSnapshot as PdfPaperSize)
      ? (detail.invoice.paperSizeSnapshot as PdfPaperSize)
      : 'A4';
    const paperSize: PdfPaperSize = requestedSize ?? defaultSize;

    const pdfBuffer = await generateInvoicePdfBuffer(detail, paperSize);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="VelaCore-Invoice-${detail.invoice.invoiceNumber}-${paperSize}.pdf"`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  } catch (error) {
    console.error('Generate invoice PDF error:', error);
    res.status(500).json({ error: 'Failed to generate invoice PDF' });
  }
});

// Explicit immutability guard
router.delete('/invoices/:id', requireAuth, (_req, res) => {
  res.status(405).json({
    success: false,
    error: {
      code: 'IMMUTABLE_INVOICE',
      message: 'Invoices are immutable financial records and cannot be deleted.',
    },
  });
});

// Payment Receipts
router.get('/payment-receipts', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = listPaymentReceiptsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid receipt query' });
      return;
    }
    const result = await listPaymentReceipts(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data
    );
    res.json(result);
  } catch (error) {
    console.error('List payment receipts error:', error);
    res.status(500).json({ error: 'Failed to load payment receipts' });
  }
});

router.post('/payment-receipts/issue', requireAuth, async (req: AuthRequest, res) => {
  try {
    const parsed = issuePaymentReceiptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid payment ID required' });
      return;
    }

    const result = await issuePaymentReceiptForPayment(
      { id: req.authUser!.id, role: req.authUser!.role },
      parsed.data.paymentId,
      req.ip
    );
    if (!result.ok) {
      res.status(result.status).json({ error: result.error, code: result.code });
      return;
    }

    res.status(result.status).json({
      success: true,
      receipt: result.receipt,
      deduplicated: result.deduplicated,
    });
  } catch (error) {
    console.error('Issue payment receipt error:', error);
    res.status(500).json({ error: 'Failed to issue payment receipt' });
  }
});

router.get('/payment-receipts/:id', requireAuth, async (req: AuthRequest, res) => {
  try {
    const receiptId = Number(req.params.id);
    if (!Number.isInteger(receiptId) || receiptId <= 0) {
      res.status(400).json({ error: 'Invalid payment receipt ID' });
      return;
    }

    const detail = await getPaymentReceiptDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      receiptId
    );
    if (!detail.ok) {
      res.status(detail.status).json({ error: detail.error });
      return;
    }

    res.json(detail);
  } catch (error) {
    console.error('Get payment receipt error:', error);
    res.status(500).json({ error: 'Failed to load payment receipt' });
  }
});

router.get('/payment-receipts/:id/pdf', requireAuth, async (req: AuthRequest, res) => {
  try {
    const receiptId = Number(req.params.id);
    if (!Number.isInteger(receiptId) || receiptId <= 0) {
      res.status(400).json({ error: 'Invalid payment receipt ID' });
      return;
    }

    const detail = await getPaymentReceiptDetail(
      { id: req.authUser!.id, role: req.authUser!.role },
      receiptId
    );
    if (!detail.ok) {
      res.status(detail.status).json({ error: detail.error });
      return;
    }

    const pdfBuffer = await generatePaymentReceiptPdfBuffer(detail.receipt);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="VelaCore-Receipt-${detail.receipt.receiptNumber}.pdf"`
    );
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  } catch (error) {
    console.error('Generate payment receipt PDF error:', error);
    res.status(500).json({ error: 'Failed to generate payment receipt PDF' });
  }
});

// Invoice Template & Branding Settings
router.get('/settings/invoice', requireAuth, async (_req, res) => {
  try {
    const settings = await getInvoiceSettings();
    res.json({ settings });
  } catch (error) {
    console.error('Get invoice settings error:', error);
    res.status(500).json({ error: 'Failed to load invoice settings' });
  }
});

router.patch(
  '/settings/invoice',
  requireAuth,
  requireOwner,
  requirePermission('settings:manage'),
  async (req: AuthRequest, res) => {
    try {
      const parsed = updateInvoiceSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid invoice settings' });
        return;
      }

      const result = await updateInvoiceSettings(
        { id: req.authUser!.id, role: req.authUser!.role },
        parsed.data,
        req.ip
      );
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }

      res.json({ settings: result.settings });
    } catch (error) {
      console.error('Update invoice settings error:', error);
      res.status(500).json({ error: 'Failed to update invoice settings' });
    }
  }
);

export default router;
