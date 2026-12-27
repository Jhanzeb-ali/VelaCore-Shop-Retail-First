import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { formatQty } from '../../shared/catalog.ts';
import { generateQrMatrix } from '../../shared/qr.ts';
import { loadAssetBufferForPdf } from './image.service.ts';
import type { getInvoiceDetail, getPaymentReceiptDetail } from './invoice.service.ts';

type InvoiceDetailData = Extract<
  Awaited<ReturnType<typeof getInvoiceDetail>>,
  { ok: true }
>;
type ReceiptData = Extract<
  Awaited<ReturnType<typeof getPaymentReceiptDetail>>,
  { ok: true }
>['receipt'];

export type PdfPaperSize = '58mm' | '80mm' | 'A4';

function formatPkrAscii(paisa: number | null | undefined): string {
  const val = Number(paisa || 0) / 100;
  const formatted = new Intl.NumberFormat('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(val));
  return val < 0 ? `-Rs. ${formatted}` : `Rs. ${formatted}`;
}

function formatDateTimeKarachiAscii(dateInput: Date | string | null | undefined): string {
  if (!dateInput) return '-';
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

function sanitizeWinAnsi(text: string): string {
  return String(text || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .trim();
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const clean = sanitizeWinAnsi(text);
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        current = word;
      } else {
        // Hard-wrap extremely long unbroken tokens
        let chunk = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function tryEmbedShopLogo(
  pdfDoc: PDFDocument,
  logoUrl: string | null | undefined
): Promise<PDFImage | null> {
  if (!logoUrl) return null;
  try {
    const asset = await loadAssetBufferForPdf(logoUrl);
    if (!asset) return null;
    if (asset.mimeType === 'image/png') {
      return await pdfDoc.embedPng(asset.buffer);
    }
    if (asset.mimeType === 'image/jpeg' || asset.mimeType === 'image/jpg') {
      return await pdfDoc.embedJpg(asset.buffer);
    }
    console.warn(`[PDF Logo] Unsupported logo format "${asset.mimeType}" for PDF embedding; skipping logo.`);
  } catch (err) {
    console.warn('[PDF Logo] Failed embedding logo into PDF:', err instanceof Error ? err.message : err);
    return null;
  }
  return null;
}

/**
 * Renders a razor-sharp vector QR code directly into a PDF page with a pure white
 * background quiet zone so thermal and laser printouts scan reliably.
 */
function drawQrCodeOnPdf(
  page: PDFPage,
  value: string,
  x: number,
  yBottom: number,
  boxSize: number
): boolean {
  try {
    const matrix = generateQrMatrix(value, 1);
    if (!matrix) return false;
    const { size, modules } = matrix;
    const pad = Math.max(2, boxSize * 0.04);
    const innerSize = boxSize - pad * 2;
    const cell = innerSize / size;

    page.drawRectangle({
      x,
      y: yBottom,
      width: boxSize,
      height: boxSize,
      color: rgb(1, 1, 1),
      borderColor: rgb(0.8, 0.84, 0.88),
      borderWidth: 0.5,
    });

    const black = rgb(0, 0, 0);
    for (let row = 0; row < size; row++) {
      let col = 0;
      while (col < size) {
        if (!modules[row * size + col]) {
          col++;
          continue;
        }
        const startCol = col;
        while (col < size && modules[row * size + col]) {
          col++;
        }
        const runLen = col - startCol;
        page.drawRectangle({
          x: x + pad + startCol * cell,
          y: yBottom + pad + (size - 1 - row) * cell,
          width: runLen * cell,
          height: cell,
          color: black,
        });
      }
    }
    return true;
  } catch (err) {
    console.warn('[PDF QR] Failed rendering QR code:', err instanceof Error ? err.message : err);
    return false;
  }
}

export async function generateInvoicePdfBuffer(
  detail: InvoiceDetailData,
  paperSize: PdfPaperSize = 'A4'
): Promise<Buffer> {
  const { invoice, items, currentPaymentStatement } = detail;
  const branchLabel =
    invoice.shopCode && invoice.shopName
      ? `${invoice.shopCode} - ${invoice.shopName}`
      : invoice.shopCode || invoice.shopName || null;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Invoice ${invoice.invoiceNumber}`);
  pdfDoc.setSubject(`VelaCore Invoice ${invoice.invoiceNumber}`);

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);
  const fontMonoBold = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const logoImage = await tryEmbedShopLogo(pdfDoc, invoice.shopLogoUrlSnapshot);

  // Page dimensions in PDF points (1 mm = 2.83465 pt)
  const isThermal = paperSize === '58mm' || paperSize === '80mm';
  const pageWidth = paperSize === '58mm' ? 164.4 : paperSize === '80mm' ? 226.8 : 595.28;
  const pageHeight = isThermal ? 640 : 841.89;
  const margin = paperSize === '58mm' ? 8 : paperSize === '80mm' ? 10 : 38;
  const contentWidth = pageWidth - margin * 2;

  const dark = rgb(0.06, 0.09, 0.16);
  const muted = rgb(0.39, 0.45, 0.55);
  const lineColor = rgb(0.85, 0.88, 0.92);
  const accent = rgb(0.11, 0.25, 0.69);
  const danger = rgb(0.75, 0.12, 0.18);

  let page: PDFPage = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin + 22) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
      page.drawText(
        `${sanitizeWinAnsi(invoice.shopNameSnapshot)} - Invoice ${sanitizeWinAnsi(
          invoice.invoiceNumber
        )} (cont.)`,
        {
          x: margin,
          y: y - 10,
          size: isThermal ? 7 : 8.5,
          font: fontBold,
          color: muted,
        }
      );
      y -= isThermal ? 18 : 22;
      page.drawLine({
        start: { x: margin, y },
        end: { x: pageWidth - margin, y },
        thickness: 0.5,
        color: lineColor,
      });
      y -= 10;
    }
  };

  const drawRightText = (text: string, rightX: number, yPos: number, size: number, font: PDFFont, color = dark) => {
    const clean = sanitizeWinAnsi(text);
    const w = font.widthOfTextAtSize(clean, size);
    page.drawText(clean, { x: Math.max(margin, rightX - w), y: yPos, size, font, color });
  };

  if (isThermal) {
    const baseSize = paperSize === '58mm' ? 7 : 8;
    const smallSize = paperSize === '58mm' ? 6.2 : 7;
    const titleSize = paperSize === '58mm' ? 10 : 11.5;

    if (logoImage) {
      const dims = logoImage.scaleToFit(32, 32);
      page.drawImage(logoImage, {
        x: (pageWidth - dims.width) / 2,
        y: y - dims.height,
        width: dims.width,
        height: dims.height,
      });
      y -= dims.height + 5;
    }

    const shopName = sanitizeWinAnsi(invoice.shopNameSnapshot);
    const shopNameW = fontBold.widthOfTextAtSize(shopName, titleSize);
    page.drawText(shopName, {
      x: Math.max(margin, (pageWidth - shopNameW) / 2),
      y: y - titleSize,
      size: titleSize,
      font: fontBold,
      color: dark,
    });
    y -= titleSize + 4;

    for (const addrLine of wrapText(invoice.shopAddressSnapshot, fontRegular, smallSize, contentWidth)) {
      const w = fontRegular.widthOfTextAtSize(addrLine, smallSize);
      page.drawText(addrLine, {
        x: Math.max(margin, (pageWidth - w) / 2),
        y: y - smallSize,
        size: smallSize,
        font: fontRegular,
        color: muted,
      });
      y -= smallSize + 2.5;
    }

    const phoneLine = sanitizeWinAnsi(`Tel: ${invoice.shopPhoneSnapshot}`);
    const phoneW = fontMono.widthOfTextAtSize(phoneLine, smallSize);
    page.drawText(phoneLine, {
      x: Math.max(margin, (pageWidth - phoneW) / 2),
      y: y - smallSize,
      size: smallSize,
      font: fontMono,
      color: muted,
    });
    y -= smallSize + 6;

    if (invoice.invoiceStatus === 'void') {
      const voidText = 'VOID / CANCELLED INVOICE';
      const vw = fontBold.widthOfTextAtSize(voidText, baseSize);
      page.drawText(voidText, {
        x: Math.max(margin, (pageWidth - vw) / 2),
        y: y - baseSize,
        size: baseSize,
        font: fontBold,
        color: danger,
      });
      y -= baseSize + 6;
    }

    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.6, color: lineColor });
    y -= 9;

    const metaPairs: Array<[string, string]> = [
      ['Invoice:', invoice.invoiceNumber],
      ['Order:', invoice.orderNumberSnapshot],
      ...(branchLabel ? [['Branch:', branchLabel] as [string, string]] : []),
      ['Date:', formatDateTimeKarachiAscii(invoice.issuedAt)],
      [
        'Customer:',
        `${invoice.customerNameSnapshot}${
          invoice.customerPhoneSnapshot ? ` (${invoice.customerPhoneSnapshot})` : ''
        }`,
      ],
    ];
    if (invoice.showSellerSnapshot) {
      metaPairs.push(['Shopkeeper:', invoice.sellerNameSnapshot]);
    }

    for (const [k, v] of metaPairs) {
      const lines = wrapText(v, fontRegular, smallSize, contentWidth - 42);
      page.drawText(k, { x: margin, y: y - smallSize, size: smallSize, font: fontRegular, color: muted });
      for (let i = 0; i < lines.length; i++) {
        drawRightText(lines[i], pageWidth - margin, y - smallSize, smallSize, fontRegular, dark);
        y -= smallSize + 3;
      }
    }

    y -= 2;
    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.6, color: lineColor });
    y -= 9;

    page.drawText('Item', { x: margin, y: y - smallSize, size: smallSize, font: fontBold, color: muted });
    drawRightText('Qty x Rate', pageWidth - margin - 46, y - smallSize, smallSize, fontBold, muted);
    drawRightText('Total', pageWidth - margin, y - smallSize, smallSize, fontBold, muted);
    y -= smallSize + 4;
    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.4, color: lineColor });
    y -= 7;

    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      const nameLabel = `${idx + 1}. ${item.productNameSnapshot}`;
      const nameLines = wrapText(nameLabel, fontBold, baseSize, contentWidth);
      const itemRowHeight = nameLines.length * (baseSize + 2.5) + 16;
      ensureSpace(itemRowHeight);

      for (const nl of nameLines) {
        page.drawText(nl, { x: margin, y: y - baseSize, size: baseSize, font: fontBold, color: dark });
        y -= baseSize + 2.5;
      }

      if (invoice.showSkuSnapshot) {
        page.drawText(sanitizeWinAnsi(`${item.skuSnapshot} (${item.unitSnapshot})`), {
          x: margin,
          y: y - smallSize,
          size: smallSize,
          font: fontMono,
          color: muted,
        });
        y -= smallSize + 2.5;
      }

      const qtyRate = `${formatQty(item.quantity)} x ${formatPkrAscii(item.unitSellingPricePaisa)}`;
      page.drawText(sanitizeWinAnsi(qtyRate), {
        x: margin,
        y: y - smallSize,
        size: smallSize,
        font: fontMono,
        color: muted,
      });
      drawRightText(
        formatPkrAscii(item.netLineTotalPaisa ?? item.lineSubtotalPaisa),
        pageWidth - margin,
        y - smallSize,
        smallSize,
        fontMonoBold,
        dark
      );
      y -= smallSize + 5;
    }

    ensureSpace(88);
    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.6, color: lineColor });
    y -= 9;

    const totalsRows: Array<[string, string, boolean]> = [
      ['Subtotal', formatPkrAscii(invoice.subtotalPaisa), false],
    ];
    if (invoice.discountPaisa > 0) {
      totalsRows.push(['Discount', `-${formatPkrAscii(invoice.discountPaisa)}`, false]);
    }
    if (invoice.extraChargesPaisa > 0) {
      totalsRows.push(['Extra Charges', formatPkrAscii(invoice.extraChargesPaisa), false]);
    }
    totalsRows.push(['Grand Total', formatPkrAscii(invoice.grandTotalPaisa), true]);
    totalsRows.push([
      `Paid (${invoice.paymentMethodAtIssuance})`,
      formatPkrAscii(invoice.paidAtIssuancePaisa),
      false,
    ]);
    totalsRows.push(['Balance at Sale', formatPkrAscii(invoice.balanceAtIssuancePaisa), false]);

    for (const [label, val, bold] of totalsRows) {
      const sz = bold ? baseSize + 1 : smallSize;
      page.drawText(sanitizeWinAnsi(label), {
        x: margin,
        y: y - sz,
        size: sz,
        font: bold ? fontBold : fontRegular,
        color: bold ? dark : muted,
      });
      drawRightText(val, pageWidth - margin, y - sz, sz, bold ? fontMonoBold : fontMono, dark);
      y -= sz + 4;
    }

    y -= 4;
    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.6, color: lineColor });
    y -= 9;

    for (const fl of [
      ...wrapText(invoice.thankYouMessageSnapshot, fontBold, smallSize, contentWidth),
      ...wrapText(invoice.returnPolicySnapshot, fontRegular, smallSize, contentWidth),
    ]) {
      ensureSpace(12);
      const w = fontRegular.widthOfTextAtSize(fl, smallSize);
      page.drawText(fl, {
        x: Math.max(margin, (pageWidth - w) / 2),
        y: y - smallSize,
        size: smallSize,
        font: fontRegular,
        color: muted,
      });
      y -= smallSize + 3;
    }

    // Scannable QR Code for rapid order/return lookup
    if (invoice.invoiceNumber) {
      const qrSize = paperSize === '58mm' ? 64 : 74;
      ensureSpace(qrSize + 24);
      y -= 5;
      const qrX = (pageWidth - qrSize) / 2;
      if (drawQrCodeOnPdf(page, invoice.invoiceNumber, qrX, y - qrSize, qrSize)) {
        y -= qrSize + 8;
        const cap = sanitizeWinAnsi(invoice.invoiceNumber);
        const capW = fontMonoBold.widthOfTextAtSize(cap, smallSize);
        page.drawText(cap, {
          x: Math.max(margin, (pageWidth - capW) / 2),
          y,
          size: smallSize,
          font: fontMonoBold,
          color: dark,
        });
        y -= smallSize + 2;
        const hint = 'Scan for order / return';
        const hintW = fontRegular.widthOfTextAtSize(hint, Math.max(5.5, smallSize - 0.8));
        page.drawText(hint, {
          x: Math.max(margin, (pageWidth - hintW) / 2),
          y,
          size: Math.max(5.5, smallSize - 0.8),
          font: fontRegular,
          color: muted,
        });
        y -= smallSize + 2;
      }
    }
  } else {
    // Professional A4 Layout
    let headerLeftX = margin;
    if (logoImage) {
      const dims = logoImage.scaleToFit(46, 46);
      page.drawImage(logoImage, {
        x: margin,
        y: y - dims.height,
        width: dims.width,
        height: dims.height,
      });
      headerLeftX += dims.width + 12;
    }

    page.drawText(sanitizeWinAnsi(invoice.shopNameSnapshot), {
      x: headerLeftX,
      y: y - 16,
      size: 16,
      font: fontBold,
      color: dark,
    });
    let leftHeaderY = y - 30;
    for (const line of wrapText(invoice.shopAddressSnapshot, fontRegular, 9, 270)) {
      page.drawText(line, { x: headerLeftX, y: leftHeaderY, size: 9, font: fontRegular, color: muted });
      leftHeaderY -= 12;
    }
    const contactLine = invoice.shopEmailSnapshot
      ? `Tel: ${invoice.shopPhoneSnapshot}  |  ${invoice.shopEmailSnapshot}`
      : `Tel: ${invoice.shopPhoneSnapshot}`;
    page.drawText(sanitizeWinAnsi(contactLine), {
      x: headerLeftX,
      y: leftHeaderY,
      size: 9,
      font: fontMono,
      color: muted,
    });

    drawRightText('INVOICE', pageWidth - margin, y - 16, 18, fontBold, accent);
    drawRightText(invoice.invoiceNumber, pageWidth - margin, y - 32, 10, fontMonoBold, dark);
    drawRightText(
      invoice.invoiceStatus === 'void' ? 'STATUS: VOID / CANCELLED' : `STATUS: ${invoice.paymentStatusAtIssuance.toUpperCase()}`,
      pageWidth - margin,
      y - 46,
      8.5,
      fontBold,
      invoice.invoiceStatus === 'void' ? danger : accent
    );

    y = Math.min(leftHeaderY - 14, y - 62);
    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 1, color: lineColor });
    y -= 18;

    // Customer & Sale Info two-column block
    page.drawText('BILL TO', { x: margin, y, size: 8, font: fontBold, color: muted });
    page.drawText('SALE DETAILS', { x: margin + 275, y, size: 8, font: fontBold, color: muted });
    y -= 14;

    page.drawText(sanitizeWinAnsi(invoice.customerNameSnapshot), {
      x: margin,
      y,
      size: 10.5,
      font: fontBold,
      color: dark,
    });
    page.drawText(sanitizeWinAnsi(`Order Number: ${invoice.orderNumberSnapshot}`), {
      x: margin + 275,
      y,
      size: 9.5,
      font: fontRegular,
      color: dark,
    });
    y -= 13;

    if (invoice.customerPhoneSnapshot) {
      page.drawText(sanitizeWinAnsi(`Phone: ${invoice.customerPhoneSnapshot}`), {
        x: margin,
        y,
        size: 9,
        font: fontMono,
        color: muted,
      });
    }
    page.drawText(sanitizeWinAnsi(`Issued (PKT): ${formatDateTimeKarachiAscii(invoice.issuedAt)}`), {
      x: margin + 275,
      y,
      size: 9,
      font: fontRegular,
      color: muted,
    });
    y -= 13;

    if (branchLabel) {
      page.drawText(sanitizeWinAnsi(`Branch: ${branchLabel}`), {
        x: margin + 275,
        y,
        size: 9,
        font: fontBold,
        color: accent,
      });
      y -= 13;
    }

    if (invoice.showSellerSnapshot) {
      page.drawText(sanitizeWinAnsi(`Served By: ${invoice.sellerNameSnapshot}`), {
        x: margin + 275,
        y,
        size: 9,
        font: fontRegular,
        color: muted,
      });
      y -= 16;
    } else {
      y -= 8;
    }

    // Table Header
    const colIdx = margin;
    const colName = margin + 24;
    const colQtyRight = margin + 305;
    const colRateRight = margin + 375;
    const colDiscRight = margin + 440;
    const colTotalRight = pageWidth - margin;

    const drawTableHeader = () => {
      page.drawRectangle({
        x: margin,
        y: y - 16,
        width: contentWidth,
        height: 20,
        color: rgb(0.96, 0.97, 0.98),
      });
      page.drawText('#', { x: colIdx + 4, y: y - 10, size: 8.5, font: fontBold, color: muted });
      page.drawText('Product Name', { x: colName, y: y - 10, size: 8.5, font: fontBold, color: muted });
      drawRightText('Qty', colQtyRight, y - 10, 8.5, fontBold, muted);
      drawRightText('Unit Price', colRateRight, y - 10, 8.5, fontBold, muted);
      drawRightText('Discount', colDiscRight, y - 10, 8.5, fontBold, muted);
      drawRightText('Total', colTotalRight - 4, y - 10, 8.5, fontBold, muted);
      y -= 24;
    };

    drawTableHeader();

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const nameLines = wrapText(item.productNameSnapshot, fontBold, 9.5, 225);
      const rowHeight = nameLines.length * 12 + (invoice.showSkuSnapshot ? 12 : 4) + 6;
      if (y - rowHeight < margin + 24) {
        ensureSpace(rowHeight + 24);
        drawTableHeader();
      }

      page.drawText(String(i + 1), { x: colIdx + 4, y: y - 9, size: 9, font: fontMono, color: muted });
      let itemY = y - 9;
      for (const nl of nameLines) {
        page.drawText(nl, { x: colName, y: itemY, size: 9.5, font: fontBold, color: dark });
        itemY -= 12;
      }
      if (invoice.showSkuSnapshot) {
        page.drawText(sanitizeWinAnsi(`${item.skuSnapshot} - ${item.unitSnapshot}`), {
          x: colName,
          y: itemY,
          size: 8,
          font: fontMono,
          color: muted,
        });
      }

      drawRightText(formatQty(item.quantity), colQtyRight, y - 9, 9, fontMono, dark);
      drawRightText(formatPkrAscii(item.unitSellingPricePaisa), colRateRight, y - 9, 9, fontMono, dark);
      drawRightText(
        item.allocatedDiscountPaisa > 0 ? `-${formatPkrAscii(item.allocatedDiscountPaisa)}` : '-',
        colDiscRight,
        y - 9,
        9,
        fontMono,
        muted
      );
      drawRightText(
        formatPkrAscii(item.netLineTotalPaisa ?? item.lineSubtotalPaisa),
        colTotalRight - 4,
        y - 9,
        9,
        fontMonoBold,
        dark
      );

      y -= rowHeight;
      page.drawLine({
        start: { x: margin, y: y + 3 },
        end: { x: pageWidth - margin, y: y + 3 },
        thickness: 0.4,
        color: lineColor,
      });
    }

    ensureSpace(140);
    y -= 10;

    // Summary block right-aligned
    const sumLeft = pageWidth - margin - 230;
    const sumRows: Array<[string, string, boolean]> = [
      ['Subtotal', formatPkrAscii(invoice.subtotalPaisa), false],
    ];
    if (invoice.discountPaisa > 0) {
      sumRows.push(['Total Discount', `-${formatPkrAscii(invoice.discountPaisa)}`, false]);
    }
    if (invoice.extraChargesPaisa > 0) {
      sumRows.push(['Extra Charges', formatPkrAscii(invoice.extraChargesPaisa), false]);
    }
    sumRows.push(['Grand Total', formatPkrAscii(invoice.grandTotalPaisa), true]);
    sumRows.push([
      `Paid at Sale (${invoice.paymentMethodAtIssuance})`,
      formatPkrAscii(invoice.paidAtIssuancePaisa),
      false,
    ]);
    sumRows.push(['Balance at Issuance', formatPkrAscii(invoice.balanceAtIssuancePaisa), false]);

    if (currentPaymentStatement.hasPostIssuanceChanges) {
      sumRows.push([
        'Current Paid (Statement)',
        formatPkrAscii(currentPaymentStatement.currentPaidPaisa),
        false,
      ]);
      sumRows.push([
        'Current Remaining Balance',
        formatPkrAscii(currentPaymentStatement.currentRemainingBalancePaisa),
        false,
      ]);
    }

    for (const [label, val, bold] of sumRows) {
      const sz = bold ? 11 : 9.5;
      if (bold) {
        page.drawLine({
          start: { x: sumLeft, y: y + 5 },
          end: { x: pageWidth - margin, y: y + 5 },
          thickness: 0.7,
          color: lineColor,
        });
      }
      page.drawText(sanitizeWinAnsi(label), {
        x: sumLeft,
        y: y - sz,
        size: sz,
        font: bold ? fontBold : fontRegular,
        color: bold ? dark : muted,
      });
      drawRightText(val, pageWidth - margin, y - sz, sz, bold ? fontMonoBold : fontMono, dark);
      y -= sz + 7;
    }

    y -= 10;
    page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 0.6, color: lineColor });
    y -= 14;

    const qrSize = 72;
    const footerTextWidth = contentWidth - qrSize - 24;
    ensureSpace(qrSize + 28);
    const footerTopY = y;

    let textY = footerTopY;
    for (const fl of wrapText(invoice.thankYouMessageSnapshot, fontBold, 9.5, footerTextWidth)) {
      page.drawText(fl, { x: margin, y: textY, size: 9.5, font: fontBold, color: dark });
      textY -= 13;
    }
    for (const pl of wrapText(`Return Policy: ${invoice.returnPolicySnapshot}`, fontRegular, 8.5, footerTextWidth)) {
      page.drawText(pl, { x: margin, y: textY, size: 8.5, font: fontRegular, color: muted });
      textY -= 11;
    }
    if (invoice.invoiceFooterSnapshot && invoice.invoiceFooterSnapshot !== invoice.thankYouMessageSnapshot) {
      for (const ft of wrapText(invoice.invoiceFooterSnapshot, fontRegular, 8.5, footerTextWidth)) {
        page.drawText(ft, { x: margin, y: textY, size: 8.5, font: fontRegular, color: muted });
        textY -= 11;
      }
    }

    if (invoice.invoiceNumber) {
      const qrX = pageWidth - margin - qrSize;
      const qrBottomY = footerTopY - qrSize + 8;
      if (drawQrCodeOnPdf(page, invoice.invoiceNumber, qrX, qrBottomY, qrSize)) {
        const cap = sanitizeWinAnsi(invoice.invoiceNumber);
        const capW = fontMonoBold.widthOfTextAtSize(cap, 7.2);
        page.drawText(cap, {
          x: qrX + (qrSize - capW) / 2,
          y: qrBottomY - 9,
          size: 7.2,
          font: fontMonoBold,
          color: dark,
        });
        const hint = 'Scan for order / return';
        const hintW = fontRegular.widthOfTextAtSize(hint, 6.8);
        page.drawText(hint, {
          x: qrX + (qrSize - hintW) / 2,
          y: qrBottomY - 17,
          size: 6.8,
          font: fontRegular,
          color: muted,
        });
      }
    }
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

export async function generatePaymentReceiptPdfBuffer(receipt: ReceiptData): Promise<Buffer> {
  const branchLabel =
    receipt.shopCode && receipt.shopName
      ? `${receipt.shopCode} - ${receipt.shopName}`
      : receipt.shopCode || receipt.shopName || null;
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`Payment Receipt ${receipt.receiptNumber}`);
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);
  const fontMonoBold = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const pageWidth = 420;
  const pageHeight = branchLabel ? 540 : 520;
  const margin = 32;
  const page = pdfDoc.addPage([pageWidth, pageHeight]);
  const dark = rgb(0.06, 0.09, 0.16);
  const muted = rgb(0.39, 0.45, 0.55);
  const accent = rgb(0.08, 0.45, 0.25);
  const lineColor = rgb(0.85, 0.88, 0.92);

  let y = pageHeight - margin;
  page.drawText(sanitizeWinAnsi(receipt.shopNameSnapshot), {
    x: margin,
    y: y - 14,
    size: 14,
    font: fontBold,
    color: dark,
  });
  page.drawText('PAYMENT RECEIPT', {
    x: pageWidth - margin - fontBold.widthOfTextAtSize('PAYMENT RECEIPT', 11),
    y: y - 14,
    size: 11,
    font: fontBold,
    color: accent,
  });
  y -= 28;

  page.drawText(sanitizeWinAnsi(`${receipt.shopAddressSnapshot} | Tel: ${receipt.shopPhoneSnapshot}`), {
    x: margin,
    y,
    size: 8.5,
    font: fontRegular,
    color: muted,
  });
  y -= 14;
  page.drawLine({ start: { x: margin, y }, end: { x: pageWidth - margin, y }, thickness: 1, color: lineColor });
  y -= 22;

  const rows: Array<[string, string, boolean]> = [
    ['Receipt Number', receipt.receiptNumber, true],
    ...(branchLabel ? [['Branch', branchLabel, false] as [string, string, boolean]] : []),
    ['Original Invoice', receipt.invoiceNumberSnapshot, false],
    ['Order Number', receipt.orderNumberSnapshot, false],
    ['Customer', `${receipt.customerNameSnapshot}${receipt.customerPhoneSnapshot ? ` (${receipt.customerPhoneSnapshot})` : ''}`, false],
    ['Payment Date (PKT)', formatDateTimeKarachiAscii(receipt.receivedAt), false],
    ['Payment Method', receipt.paymentMethod, false],
    ...(receipt.referenceNumber ? [['Reference #', receipt.referenceNumber, false] as [string, string, boolean]] : []),
    ['Received By', receipt.receivedByNameSnapshot, false],
    ['Amount Received', formatPkrAscii(receipt.amountReceivedPaisa), true],
    ['Remaining Balance After Payment', formatPkrAscii(receipt.remainingBalanceAfterPaisa), true],
  ];

  for (const [label, val, bold] of rows) {
    page.drawText(sanitizeWinAnsi(label), {
      x: margin,
      y,
      size: 9.5,
      font: fontRegular,
      color: muted,
    });
    const cleanVal = sanitizeWinAnsi(val);
    const vf = bold ? fontMonoBold : fontMono;
    const vw = vf.widthOfTextAtSize(cleanVal, 9.5);
    page.drawText(cleanVal, {
      x: Math.max(margin + 150, pageWidth - margin - vw),
      y,
      size: 9.5,
      font: vf,
      color: dark,
    });
    y -= 20;
    page.drawLine({ start: { x: margin, y: y + 8 }, end: { x: pageWidth - margin, y: y + 8 }, thickness: 0.4, color: lineColor });
  }

  y -= 10;
  const receiptQrValue = receipt.invoiceNumberSnapshot || receipt.receiptNumber;
  const receiptQrSize = 68;
  const noteMaxW = pageWidth - margin * 2 - receiptQrSize - 16;
  const noteLines = wrapText(
    'Note: This payment receipt supplements your original invoice without altering it.',
    fontRegular,
    8,
    noteMaxW
  );
  let noteY = y;
  for (const nl of noteLines) {
    page.drawText(nl, { x: margin, y: noteY, size: 8, font: fontRegular, color: muted });
    noteY -= 11;
  }
  if (receiptQrValue) {
    const qrX = pageWidth - margin - receiptQrSize;
    const qrBottomY = Math.max(margin + 14, y - receiptQrSize + 8);
    if (drawQrCodeOnPdf(page, receiptQrValue, qrX, qrBottomY, receiptQrSize)) {
      const cap = sanitizeWinAnsi(receiptQrValue);
      const capW = fontMonoBold.widthOfTextAtSize(cap, 6.8);
      page.drawText(cap, {
        x: qrX + (receiptQrSize - capW) / 2,
        y: qrBottomY - 9,
        size: 6.8,
        font: fontMonoBold,
        color: dark,
      });
      const hint = 'Scan to open invoice';
      const hintW = fontRegular.widthOfTextAtSize(hint, 6.4);
      page.drawText(hint, {
        x: qrX + (receiptQrSize - hintW) / 2,
        y: qrBottomY - 16,
        size: 6.4,
        font: fontRegular,
        color: muted,
      });
    }
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

export async function generateFinancialStatementPdfBuffer(params: {
  reportType: 'profit_loss' | 'cash_flow' | 'expenses';
  shopName: string;
  shopAddress: string;
  shopPhone: string;
  branchLabel?: string | null;
  rangeLabel: string;
  generatedBy: string;
  sections: Array<{
    heading: string;
    rows: Array<{ label: string; value: string; bold?: boolean; indent?: boolean }>;
  }>;
  footnotes: string[];
}): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const titleMap = {
    profit_loss: 'Profit & Loss Statement (Accrual)',
    cash_flow: 'Cash Flow Statement',
    expenses: 'Operating Expense Ledger',
  } as const;
  pdfDoc.setTitle(
    `${params.shopName}${params.branchLabel ? ` (${params.branchLabel})` : ''} - ${titleMap[params.reportType]}`
  );

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);
  const fontMonoBold = await pdfDoc.embedFont(StandardFonts.CourierBold);

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const margin = 42;
  const contentWidth = pageWidth - margin * 2;
  const dark = rgb(0.06, 0.09, 0.16);
  const muted = rgb(0.39, 0.45, 0.55);
  const accent = rgb(0.09, 0.32, 0.58);
  const lineColor = rgb(0.84, 0.87, 0.91);

  let page: PDFPage = pdfDoc.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;

  const ensureSpace = (needed: number) => {
    if (y - needed < margin + 18) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  page.drawText(sanitizeWinAnsi(params.shopName), {
    x: margin,
    y: y - 16,
    size: 16,
    font: fontBold,
    color: dark,
  });
  const docTitle = titleMap[params.reportType].toUpperCase();
  const titleW = fontBold.widthOfTextAtSize(docTitle, 11);
  page.drawText(docTitle, {
    x: pageWidth - margin - titleW,
    y: y - 15,
    size: 11,
    font: fontBold,
    color: accent,
  });
  y -= 28;

  page.drawText(sanitizeWinAnsi(`${params.shopAddress} | Tel: ${params.shopPhone}`), {
    x: margin,
    y,
    size: 9,
    font: fontRegular,
    color: muted,
  });
  y -= 14;
  const branchPrefix = params.branchLabel ? `Branch: ${params.branchLabel} | ` : '';
  page.drawText(
    sanitizeWinAnsi(
      `${branchPrefix}Period: ${params.rangeLabel} | Generated (PKT): ${formatDateTimeKarachiAscii(new Date())} | By: ${params.generatedBy}`
    ),
    { x: margin, y, size: 8.5, font: fontRegular, color: muted }
  );
  y -= 10;
  page.drawLine({
    start: { x: margin, y },
    end: { x: pageWidth - margin, y },
    thickness: 1,
    color: lineColor,
  });
  y -= 18;

  for (const section of params.sections) {
    ensureSpace(44);
    page.drawRectangle({
      x: margin,
      y: y - 15,
      width: contentWidth,
      height: 20,
      color: rgb(0.95, 0.96, 0.98),
    });
    page.drawText(sanitizeWinAnsi(section.heading), {
      x: margin + 6,
      y: y - 10,
      size: 9.5,
      font: fontBold,
      color: dark,
    });
    y -= 26;

    for (const row of section.rows) {
      ensureSpace(20);
      const sz = row.bold ? 10 : 9.2;
      const lblX = row.indent ? margin + 18 : margin + 6;
      const lbl = sanitizeWinAnsi(row.label);
      const val = sanitizeWinAnsi(row.value);
      page.drawText(lbl, {
        x: lblX,
        y: y - sz,
        size: sz,
        font: row.bold ? fontBold : fontRegular,
        color: row.bold ? dark : muted,
      });
      const vf = row.bold ? fontMonoBold : fontMono;
      const vw = vf.widthOfTextAtSize(val, sz);
      page.drawText(val, {
        x: pageWidth - margin - 6 - vw,
        y: y - sz,
        size: sz,
        font: vf,
        color: dark,
      });
      y -= sz + 7;
      page.drawLine({
        start: { x: margin, y: y + 3 },
        end: { x: pageWidth - margin, y: y + 3 },
        thickness: row.bold ? 0.7 : 0.3,
        color: lineColor,
      });
    }
    y -= 10;
  }

  if (params.footnotes.length > 0) {
    y -= 4;
    for (const note of params.footnotes) {
      const wrapped = wrapText(note, fontRegular, 8, contentWidth);
      for (const ln of wrapped) {
        ensureSpace(14);
        page.drawText(ln, { x: margin, y, size: 8, font: fontRegular, color: muted });
        y -= 11;
      }
    }
  }

  const pdfBytes = await pdfDoc.save();
  return Buffer.from(pdfBytes);
}

