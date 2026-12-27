import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractLookupCodeFromQr,
  generateQrMatrix,
  qrMatrixToSvgPath,
} from '../src/shared/qr.ts';
import {
  generateInvoicePdfBuffer,
  generatePaymentReceiptPdfBuffer,
} from '../src/server/services/pdf.service.ts';

describe('Invoice & Receipt QR Code Generation and Lookup Parsing', () => {
  it('generates a square QR matrix and compact SVG path for invoice numbers', () => {
    const matrix = generateQrMatrix('INV-2026-000123');
    assert.ok(matrix, 'Expected QR matrix to be generated');
    assert.ok(matrix.size >= 21, `Expected QR size >= 21, got ${matrix.size}`);
    assert.equal(matrix.modules.length, matrix.size * matrix.size);
    assert.ok(matrix.modules.some(Boolean), 'Expected dark modules in QR matrix');

    const path = qrMatrixToSvgPath(matrix);
    assert.ok(path.startsWith('M'), 'Expected SVG path commands');
    assert.ok(path.includes('h') && path.includes('v1h-'));

    assert.equal(generateQrMatrix(''), null);
    assert.equal(generateQrMatrix('—'), null);
  });

  it('extracts lookup codes cleanly from plain text, prefixed QR, and URL payloads', () => {
    assert.deepEqual(extractLookupCodeFromQr('  INV-2026-000123\r\n'), {
      code: 'INV-2026-000123',
      kind: 'invoice',
    });
    assert.deepEqual(extractLookupCodeFromQr('VEL-2026-000045'), {
      code: 'VEL-2026-000045',
      kind: 'order',
    });
    assert.deepEqual(extractLookupCodeFromQr('VELACORE:INV:INV-2026-000999'), {
      code: 'INV-2026-000999',
      kind: 'invoice',
    });
    assert.deepEqual(
      extractLookupCodeFromQr('https://shop.example.com/owner/orders?q=INV-2026-000777'),
      {
        code: 'INV-2026-000777',
        kind: 'invoice',
      }
    );
    assert.deepEqual(extractLookupCodeFromQr('RET-2026-000010'), {
      code: 'RET-2026-000010',
      kind: 'return',
    });
  });

  it('embeds vector QR codes in A4, 80mm thermal, 58mm thermal invoices and payment receipts', async () => {
    const sampleInvoiceDetail = {
      ok: true as const,
      invoice: {
        id: 1,
        shopId: 1,
        shopCode: 'SHP-01',
        shopName: 'Main Branch',
        invoiceNumber: 'INV-2026-000123',
        orderId: 10,
        orderNumberSnapshot: 'VEL-2026-000123',
        sellerId: 2,
        customerId: 5,
        invoiceStatus: 'issued' as const,
        shopNameSnapshot: 'Lahore Silk & Lace',
        shopAddressSnapshot: 'Anarkali Bazaar, Lahore',
        shopPhoneSnapshot: '+92 300 1234567',
        shopEmailSnapshot: null,
        shopLogoUrlSnapshot: null,
        invoiceFooterSnapshot: 'Goods once sold can be exchanged within 7 days.',
        returnPolicySnapshot: 'Return with original invoice within 7 days.',
        thankYouMessageSnapshot: 'Thank you for shopping with us!',
        layoutSnapshot: 'classic' as const,
        paperSizeSnapshot: '80mm' as const,
        showSkuSnapshot: true,
        showSellerSnapshot: true,
        customerNameSnapshot: 'Ayesha Khan',
        customerPhoneSnapshot: '0300-1234567',
        sellerNameSnapshot: 'Bilal',
        subtotalPaisa: 150000,
        discountPaisa: 0,
        extraChargesPaisa: 0,
        grandTotalPaisa: 150000,
        paidAtIssuancePaisa: 150000,
        balanceAtIssuancePaisa: 0,
        paymentStatusAtIssuance: 'paid',
        paymentMethodAtIssuance: 'Cash',
        reprintCount: 0,
        lastReprintedAt: null,
        issuedAt: new Date('2026-12-27T10:00:00Z'),
        createdAt: new Date('2026-12-27T10:00:00Z'),
        updatedAt: new Date('2026-12-27T10:00:00Z'),
      },
      items: [
        {
          id: 1,
          productId: 42,
          productNameSnapshot: 'Organza Lace',
          skuSnapshot: 'LACE-01',
          unitSnapshot: 'Meter',
          quantity: 4.25,
          unitSellingPricePaisa: 35000,
          lineSubtotalPaisa: 148750,
          lineDiscountPaisa: 0,
          allocatedDiscountPaisa: 0,
          netLineTotalPaisa: 148750,
          returnedQty: 0,
        },
      ],
      currentPaymentStatement: {
        orderStatus: 'completed',
        paymentStatus: 'paid',
        returnStatus: 'none',
        returnedAmountPaisa: 0,
        netOrderPaisa: 150000,
        currentPaidPaisa: 150000,
        currentRemainingBalancePaisa: 0,
        hasPostIssuanceChanges: false,
      },
      payments: [],
      receipts: [],
    } as Parameters<typeof generateInvoicePdfBuffer>[0];

    for (const size of ['58mm', '80mm', 'A4'] as const) {
      const pdfBuf = await generateInvoicePdfBuffer(sampleInvoiceDetail, size);
      assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
      assert.ok(pdfBuf.length > 2000, `Expected substantial PDF with vector QR for ${size}`);
    }

    const receiptPdf = await generatePaymentReceiptPdfBuffer({
      id: 1,
      receiptNumber: 'RCP-2026-000001',
      paymentId: 1,
      orderId: 10,
      invoiceId: 1,
      shopId: 1,
      shopCode: 'SHP-01',
      shopName: 'Main Branch',
      invoiceNumberSnapshot: 'INV-2026-000123',
      orderNumberSnapshot: 'VEL-2026-000123',
      customerNameSnapshot: 'Ayesha Khan',
      customerPhoneSnapshot: '0300-1234567',
      shopNameSnapshot: 'Lahore Silk & Lace',
      shopAddressSnapshot: 'Anarkali Bazaar, Lahore',
      shopPhoneSnapshot: '+92 300 1234567',
      amountReceivedPaisa: 50000,
      paymentMethod: 'Cash',
      referenceNumber: null,
      receivedByNameSnapshot: 'Bilal',
      remainingBalanceAfterPaisa: 100000,
      receivedAt: new Date('2026-12-27T10:00:00Z'),
    } as Parameters<typeof generatePaymentReceiptPdfBuffer>[0]);

    assert.equal(receiptPdf.subarray(0, 5).toString('ascii'), '%PDF-');
    assert.ok(receiptPdf.length > 2000, 'Expected substantial receipt PDF with vector QR');
  });
});
