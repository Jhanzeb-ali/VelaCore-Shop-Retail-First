import { and, asc, desc, eq, gte, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import { ciLike, sqlCountAllInt, toBool } from '../../db/dialect.ts';
import { ensureShopDefaults, getDateRangeBounds, nextSequenceCode } from '../format.ts';
import { writeAuditLog } from '../security.ts';

export interface InvoiceActor {
  id: number;
  role: 'owner' | 'seller';
}

type DbExecutor = Pick<
  RuntimeDb,
  'select' | 'insert' | 'update' | 'run'
>;

export async function issueInvoiceInTx(
  tx: DbExecutor,
  actor: InvoiceActor,
  params: {
    orderId: number;
    invoiceNumber: string;
    orderNumber: string;
    sellerId: number;
    customerId: number;
    customerName: string;
    customerPhone: string | null;
    subtotalPaisa: number;
    discountPaisa: number;
    extraChargesPaisa: number;
    grandTotalPaisa: number;
    paidAtIssuancePaisa: number;
    paymentStatusAtIssuance: string;
    paymentMethodAtIssuance: string;
    issuedAt: Date;
  },
  ipAddress?: string | null
) {
  const { invoices, shopSettings, users } = getRuntimeTables();
  const existing = await tx
    .select()
    .from(invoices)
    .where(eq(invoices.orderId, params.orderId))
    .limit(1);

  if (existing.length > 0) {
    return existing[0];
  }

  const [settingsRow] = await tx.select().from(shopSettings).limit(1);
  const [sellerRow] = await tx
    .select({ fullName: users.fullName })
    .from(users)
    .where(eq(users.id, params.sellerId))
    .limit(1);

  const balanceAtIssuancePaisa = Math.max(0, params.grandTotalPaisa - params.paidAtIssuancePaisa);

  const [created] = await tx
    .insert(invoices)
    .values({
      invoiceNumber: params.invoiceNumber,
      orderId: params.orderId,
      orderNumberSnapshot: params.orderNumber,
      sellerId: params.sellerId,
      customerId: params.customerId,
      invoiceStatus: 'issued',
      shopNameSnapshot: settingsRow?.shopName || 'VelaCore Retail Store',
      shopAddressSnapshot: settingsRow?.shopAddress || 'Main Boulevard, Karachi, Pakistan',
      shopPhoneSnapshot: settingsRow?.contactNumber || '+92 300 0000000',
      shopEmailSnapshot: settingsRow?.shopEmail || null,
      shopLogoUrlSnapshot: settingsRow?.shopLogoUrl || null,
      invoiceFooterSnapshot: settingsRow?.invoiceFooter || 'Thank you for shopping with VelaCore!',
      returnPolicySnapshot:
        settingsRow?.returnPolicy || 'Valid returns accepted within 7 days with original invoice.',
      thankYouMessageSnapshot:
        settingsRow?.thankYouMessage ||
        settingsRow?.invoiceFooter ||
        'Thank you for shopping with VelaCore!',
      layoutSnapshot: settingsRow?.defaultInvoiceLayout || 'classic',
      paperSizeSnapshot: settingsRow?.thermalPaperWidth || '80mm',
      showSkuSnapshot: settingsRow?.showSkuOnInvoice ?? true,
      showSellerSnapshot: settingsRow?.showSellerOnInvoice ?? true,
      customerNameSnapshot: params.customerName,
      customerPhoneSnapshot: params.customerPhone,
      sellerNameSnapshot: sellerRow?.fullName || 'Counter Staff',
      subtotalPaisa: params.subtotalPaisa,
      discountPaisa: params.discountPaisa,
      extraChargesPaisa: params.extraChargesPaisa,
      grandTotalPaisa: params.grandTotalPaisa,
      paidAtIssuancePaisa: params.paidAtIssuancePaisa,
      balanceAtIssuancePaisa,
      paymentStatusAtIssuance: params.paymentStatusAtIssuance,
      paymentMethodAtIssuance: params.paymentMethodAtIssuance,
      reprintCount: 0,
      issuedAt: params.issuedAt,
      createdAt: params.issuedAt,
      updatedAt: params.issuedAt,
    })
    .returning();

  await writeAuditLog(
    {
      userId: actor.id,
      userRole: actor.role,
      action: 'INVOICE_ISSUED',
      entityType: 'invoice',
      entityId: created.id,
      newValues: {
        invoiceNumber: created.invoiceNumber,
        orderId: created.orderId,
        orderNumber: created.orderNumberSnapshot,
        grandTotalPaisa: created.grandTotalPaisa,
        paidAtIssuancePaisa: created.paidAtIssuancePaisa,
        balanceAtIssuancePaisa: created.balanceAtIssuancePaisa,
      },
      ipAddress: ipAddress || null,
    },
    tx as unknown as RuntimeDb
  );

  return created;
}

export async function markInvoiceVoidInTx(tx: DbExecutor, orderId: number) {
  const { invoices } = getRuntimeTables();
  await tx
    .update(invoices)
    .set({
      invoiceStatus: 'void',
      updatedAt: new Date(),
    })
    .where(eq(invoices.orderId, orderId));
}

export async function createPaymentReceiptInTx(
  tx: DbExecutor,
  actor: InvoiceActor,
  params: {
    paymentId: number;
    orderId: number;
    sellerId: number;
    customerName: string;
    customerPhone: string | null;
    invoiceNumber: string;
    orderNumber: string;
    amountReceivedPaisa: number;
    paymentMethod: string;
    referenceNumber: string | null;
    remainingBalanceAfterPaisa: number;
    receivedAt: Date;
  },
  ipAddress?: string | null
) {
  const { invoices, paymentReceipts, shopSettings, users } = getRuntimeTables();
  const existing = await tx
    .select()
    .from(paymentReceipts)
    .where(eq(paymentReceipts.paymentId, params.paymentId))
    .limit(1);

  if (existing.length > 0) {
    return { receipt: existing[0], created: false };
  }

  const [settingsRow] = await tx.select().from(shopSettings).limit(1);
  const [invoiceRow] = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .where(eq(invoices.orderId, params.orderId))
    .limit(1);
  const [receiverRow] = await tx
    .select({ fullName: users.fullName })
    .from(users)
    .where(eq(users.id, actor.id))
    .limit(1);

  const receiptNumber = await nextSequenceCode(
    tx as unknown as RuntimeDb,
    'RCP',
    'payment_receipts',
    'receipt_number'
  );

  const [created] = await tx
    .insert(paymentReceipts)
    .values({
      receiptNumber,
      paymentId: params.paymentId,
      orderId: params.orderId,
      invoiceId: invoiceRow?.id ?? null,
      sellerId: params.sellerId,
      invoiceNumberSnapshot: params.invoiceNumber,
      orderNumberSnapshot: params.orderNumber,
      customerNameSnapshot: params.customerName,
      customerPhoneSnapshot: params.customerPhone,
      shopNameSnapshot: settingsRow?.shopName || 'VelaCore Retail Store',
      shopAddressSnapshot: settingsRow?.shopAddress || 'Main Boulevard, Karachi, Pakistan',
      shopPhoneSnapshot: settingsRow?.contactNumber || '+92 300 0000000',
      amountReceivedPaisa: params.amountReceivedPaisa,
      paymentMethod: params.paymentMethod,
      referenceNumber: params.referenceNumber,
      receivedByNameSnapshot: receiverRow?.fullName || 'Counter Staff',
      remainingBalanceAfterPaisa: Math.max(0, params.remainingBalanceAfterPaisa),
      receivedAt: params.receivedAt,
      createdAt: new Date(),
    })
    .returning();

  await writeAuditLog(
    {
      userId: actor.id,
      userRole: actor.role,
      action: 'PAYMENT_RECEIPT_GENERATED',
      entityType: 'payment_receipt',
      entityId: created.id,
      newValues: {
        receiptNumber: created.receiptNumber,
        paymentId: created.paymentId,
        orderId: created.orderId,
        invoiceNumber: created.invoiceNumberSnapshot,
        amountReceivedPaisa: created.amountReceivedPaisa,
        remainingBalanceAfterPaisa: created.remainingBalanceAfterPaisa,
      },
      ipAddress: ipAddress || null,
    },
    tx as unknown as RuntimeDb
  );

  return { receipt: created, created: true };
}

export async function issuePaymentReceiptForPayment(
  actor: InvoiceActor,
  paymentId: number,
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { customers, orders, paymentReceipts, payments } = getRuntimeTables();
  const [payRow] = await db
    .select()
    .from(payments)
    .where(eq(payments.id, paymentId))
    .limit(1);

  if (!payRow || !payRow.orderId) {
    return {
      ok: false as const,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Order payment record not found',
    };
  }

  if (payRow.entryType !== 'payment') {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_PAYMENT_ENTRY',
      error: 'Payment receipts can only be issued for incoming customer payments',
    };
  }

  if (actor.role === 'seller' && payRow.sellerId !== actor.id) {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: You can only generate receipts for your own orders',
    };
  }

  const existing = await db
    .select()
    .from(paymentReceipts)
    .where(eq(paymentReceipts.paymentId, paymentId))
    .limit(1);

  if (existing.length > 0) {
    return {
      ok: true as const,
      status: 200 as const,
      receipt: existing[0],
      deduplicated: true,
    };
  }

  return runInRuntimeTransaction(async (tx) => {
    const [ord] = await tx
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        sellerId: orders.sellerId,
        customerId: orders.customerId,
        customerNameSnapshot: orders.customerNameSnapshot,
        customerPhoneSnapshot: orders.customerPhoneSnapshot,
        grandTotalPaisa: orders.grandTotalPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        orderStatus: orders.orderStatus,
      })
      .from(orders)
      .where(eq(orders.id, payRow.orderId!))
      .limit(1);

    if (!ord) {
      return {
        ok: false as const,
        status: 404,
        code: 'ORDER_NOT_FOUND',
        error: 'Linked order not found',
      };
    }

    const [cust] = await tx
      .select({ name: customers.name, phone: customers.phone })
      .from(customers)
      .where(eq(customers.id, ord.customerId))
      .limit(1);

    const netOrderPaisa =
      ord.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, ord.grandTotalPaisa - ord.returnedAmountPaisa);
    const remainingBalanceAfter = Math.max(0, netOrderPaisa - ord.paidAmountPaisa);

    const res = await createPaymentReceiptInTx(
      tx,
      { id: payRow.userId, role: actor.role },
      {
        paymentId: payRow.id,
        orderId: ord.id,
        sellerId: ord.sellerId,
        customerName: ord.customerNameSnapshot || cust?.name || 'Walk-in Customer',
        customerPhone: ord.customerPhoneSnapshot || cust?.phone || null,
        invoiceNumber: ord.invoiceNumber,
        orderNumber: ord.orderNumber,
        amountReceivedPaisa: payRow.amountPaisa,
        paymentMethod: payRow.paymentMethod,
        referenceNumber: payRow.referenceNumber,
        remainingBalanceAfterPaisa: remainingBalanceAfter,
        receivedAt: payRow.receivedAt || payRow.createdAt,
      },
      ipAddress
    );

    return {
      ok: true as const,
      status: res.created ? (201 as const) : (200 as const),
      receipt: res.receipt,
      deduplicated: !res.created,
    };
  });
}

export async function listInvoices(
  actor: InvoiceActor,
  params: {
    preset: string;
    start?: string;
    end?: string;
    q?: string;
    paymentStatus: 'all' | 'paid' | 'partial' | 'unpaid';
    invoiceStatus: 'all' | 'issued' | 'void';
    sellerId?: number;
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { invoices, orders } = getRuntimeTables();
  const { start, end } = getDateRangeBounds(params.preset, params.start, params.end);

  const conditions: SQL[] = [gte(invoices.issuedAt, start), lte(invoices.issuedAt, end)];

  if (actor.role === 'seller') {
    conditions.push(eq(invoices.sellerId, actor.id));
  } else if (params.sellerId) {
    conditions.push(eq(invoices.sellerId, params.sellerId));
  }

  if (params.paymentStatus !== 'all') {
    conditions.push(eq(orders.paymentStatus, params.paymentStatus));
  }

  if (params.invoiceStatus !== 'all') {
    conditions.push(eq(invoices.invoiceStatus, params.invoiceStatus));
  }

  const search = (params.q || '').trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ciLike(invoices.invoiceNumber, pattern),
        ciLike(invoices.orderNumberSnapshot, pattern),
        ciLike(invoices.customerNameSnapshot, pattern),
        ciLike(invoices.customerPhoneSnapshot, pattern)
      )!
    );
  }

  const whereClause = and(...conditions);
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows, summaryRows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(invoices)
      .innerJoin(orders, eq(invoices.orderId, orders.id))
      .where(whereClause),
    db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        orderId: invoices.orderId,
        orderNumber: invoices.orderNumberSnapshot,
        sellerId: invoices.sellerId,
        sellerName: invoices.sellerNameSnapshot,
        customerId: invoices.customerId,
        customerName: invoices.customerNameSnapshot,
        customerPhone: invoices.customerPhoneSnapshot,
        invoiceStatus: invoices.invoiceStatus,
        grandTotalPaisa: invoices.grandTotalPaisa,
        paidAtIssuancePaisa: invoices.paidAtIssuancePaisa,
        balanceAtIssuancePaisa: invoices.balanceAtIssuancePaisa,
        paymentStatusAtIssuance: invoices.paymentStatusAtIssuance,
        currentPaymentStatus: orders.paymentStatus,
        currentPaidAmountPaisa: orders.paidAmountPaisa,
        currentOrderStatus: orders.orderStatus,
        paperSizeSnapshot: invoices.paperSizeSnapshot,
        reprintCount: invoices.reprintCount,
        issuedAt: invoices.issuedAt,
      })
      .from(invoices)
      .innerJoin(orders, eq(invoices.orderId, orders.id))
      .where(whereClause)
      .orderBy(desc(invoices.issuedAt), desc(invoices.id))
      .limit(params.pageSize)
      .offset(offset),
    db
      .select({
        invoiceStatus: invoices.invoiceStatus,
        grandTotalPaisa: invoices.grandTotalPaisa,
        currentPaymentStatus: orders.paymentStatus,
      })
      .from(invoices)
      .innerJoin(orders, eq(invoices.orderId, orders.id))
      .where(whereClause),
  ]);

  const total = countRes[0]?.total ?? 0;
  let issuedCount = 0;
  let voidCount = 0;
  let totalInvoicedPaisa = 0;
  let unpaidOrPartialCount = 0;

  for (const s of summaryRows) {
    if (s.invoiceStatus === 'void') {
      voidCount += 1;
    } else {
      issuedCount += 1;
      totalInvoicedPaisa += s.grandTotalPaisa;
      if (s.currentPaymentStatus !== 'paid') {
        unpaidOrPartialCount += 1;
      }
    }
  }

  return {
    invoices: rows,
    summary: {
      totalInvoices: total,
      issuedCount,
      voidCount,
      totalInvoicedPaisa,
      unpaidOrPartialCount,
    },
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getInvoiceDetail(
  actor: InvoiceActor,
  idOrOrder: { invoiceId?: number; orderId?: number }
) {
  const db = getRuntimeDb();
  const { invoices, orderItems, orders, paymentReceipts, payments, users } = getRuntimeTables();
  const whereCond =
    idOrOrder.invoiceId !== undefined
      ? eq(invoices.id, idOrOrder.invoiceId)
      : eq(invoices.orderId, idOrOrder.orderId!);

  const rows = await db
    .select()
    .from(invoices)
    .where(whereCond)
    .limit(1);

  if (rows.length === 0) {
    return { ok: false as const, status: 404, error: 'Invoice not found' };
  }

  const invoice = rows[0];

  if (actor.role === 'seller' && invoice.sellerId !== actor.id) {
    return {
      ok: false as const,
      status: 403,
      error: 'Forbidden: You can only view invoices for your own sales',
    };
  }

  // Strictly customer-safe columns ONLY — never select unitPurchaseCostPaisa or totalCostSnapshotPaisa
  const [safeItems, [currentOrder], orderPayments, receipts] = await Promise.all([
    db
      .select({
        id: orderItems.id,
        productId: orderItems.productId,
        productNameSnapshot: orderItems.productNameSnapshot,
        skuSnapshot: orderItems.skuSnapshot,
        unitSnapshot: orderItems.unitSnapshot,
        quantity: orderItems.quantity,
        unitSellingPricePaisa: orderItems.unitSellingPricePaisa,
        lineSubtotalPaisa: orderItems.lineSubtotalPaisa,
        lineDiscountPaisa: orderItems.lineDiscountPaisa,
        allocatedDiscountPaisa: orderItems.allocatedDiscountPaisa,
        netLineTotalPaisa: orderItems.netLineTotalPaisa,
        returnedQty: orderItems.returnedQty,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, invoice.orderId))
      .orderBy(asc(orderItems.id)),
    db
      .select({
        orderStatus: orders.orderStatus,
        paymentStatus: orders.paymentStatus,
        returnStatus: orders.returnStatus,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        notes: orders.notes,
      })
      .from(orders)
      .where(eq(orders.id, invoice.orderId))
      .limit(1),
    db
      .select({
        id: payments.id,
        paymentNumber: payments.paymentNumber,
        paymentMethod: payments.paymentMethod,
        transactionType: payments.transactionType,
        entryType: payments.entryType,
        amountPaisa: payments.amountPaisa,
        referenceNumber: payments.referenceNumber,
        receivedAt: payments.receivedAt,
        createdAt: payments.createdAt,
        userName: users.fullName,
      })
      .from(payments)
      .innerJoin(users, eq(payments.userId, users.id))
      .where(eq(payments.orderId, invoice.orderId))
      .orderBy(asc(payments.createdAt), asc(payments.id)),
    db
      .select()
      .from(paymentReceipts)
      .where(eq(paymentReceipts.orderId, invoice.orderId))
      .orderBy(desc(paymentReceipts.receivedAt), desc(paymentReceipts.id)),
  ]);

  const netOrderPaisa =
    currentOrder?.orderStatus === 'cancelled'
      ? 0
      : Math.max(0, (currentOrder?.grandTotalPaisa ?? invoice.grandTotalPaisa) - (currentOrder?.returnedAmountPaisa ?? 0));
  const currentPaidPaisa = currentOrder?.paidAmountPaisa ?? invoice.paidAtIssuancePaisa;
  const currentRemainingBalancePaisa =
    currentOrder?.orderStatus === 'cancelled' ? 0 : Math.max(0, netOrderPaisa - currentPaidPaisa);

  return {
    ok: true as const,
    invoice,
    items: safeItems,
    currentPaymentStatement: {
      orderStatus: currentOrder?.orderStatus || (invoice.invoiceStatus === 'void' ? 'cancelled' : 'completed'),
      paymentStatus: currentOrder?.paymentStatus || invoice.paymentStatusAtIssuance,
      returnStatus: currentOrder?.returnStatus || 'none',
      returnedAmountPaisa: currentOrder?.returnedAmountPaisa ?? 0,
      netOrderPaisa,
      currentPaidPaisa,
      currentRemainingBalancePaisa,
      hasPostIssuanceChanges:
        currentPaidPaisa !== invoice.paidAtIssuancePaisa ||
        (currentOrder?.returnedAmountPaisa ?? 0) > 0 ||
        currentOrder?.orderStatus === 'cancelled',
    },
    payments: orderPayments,
    receipts,
  };
}

export async function recordInvoiceReprint(
  actor: InvoiceActor,
  invoiceId: number,
  options: { paperSize?: string; layout?: string },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { invoices } = getRuntimeTables();
  const [inv] = await db
    .select()
    .from(invoices)
    .where(eq(invoices.id, invoiceId))
    .limit(1);

  if (!inv) {
    return { ok: false as const, status: 404, error: 'Invoice not found' };
  }

  if (actor.role === 'seller' && inv.sellerId !== actor.id) {
    return {
      ok: false as const,
      status: 403,
      error: 'Forbidden: You can only reprint invoices for your own sales',
    };
  }

  const now = new Date();
  const [updated] = await db
    .update(invoices)
    .set({
      reprintCount: sql`${invoices.reprintCount} + 1`,
      lastReprintedAt: now,
      updatedAt: now,
    })
    .where(eq(invoices.id, invoiceId))
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'INVOICE_REPRINTED',
    entityType: 'invoice',
    entityId: inv.id,
    newValues: {
      invoiceNumber: inv.invoiceNumber,
      orderId: inv.orderId,
      reprintCount: updated.reprintCount,
      paperSize: options.paperSize || inv.paperSizeSnapshot,
      layout: options.layout || inv.layoutSnapshot,
    },
    ipAddress: ipAddress || null,
  });

  return {
    ok: true as const,
    invoice: updated,
  };
}

export async function listPaymentReceipts(
  actor: InvoiceActor,
  params: { q?: string; orderId?: number; page: number; pageSize: number }
) {
  const db = getRuntimeDb();
  const { paymentReceipts } = getRuntimeTables();
  const conditions: SQL[] = [];

  if (actor.role === 'seller') {
    conditions.push(eq(paymentReceipts.sellerId, actor.id));
  }

  if (params.orderId) {
    conditions.push(eq(paymentReceipts.orderId, params.orderId));
  }

  const search = (params.q || '').trim();
  if (search) {
    const pattern = `%${search}%`;
    conditions.push(
      or(
        ciLike(paymentReceipts.receiptNumber, pattern),
        ciLike(paymentReceipts.invoiceNumberSnapshot, pattern),
        ciLike(paymentReceipts.orderNumberSnapshot, pattern),
        ciLike(paymentReceipts.customerNameSnapshot, pattern),
        ciLike(paymentReceipts.referenceNumber, pattern)
      )!
    );
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(paymentReceipts)
      .where(whereClause),
    db
      .select()
      .from(paymentReceipts)
      .where(whereClause)
      .orderBy(desc(paymentReceipts.receivedAt), desc(paymentReceipts.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;

  return {
    receipts: rows,
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getPaymentReceiptDetail(actor: InvoiceActor, receiptId: number) {
  const db = getRuntimeDb();
  const { paymentReceipts } = getRuntimeTables();
  const [receipt] = await db
    .select()
    .from(paymentReceipts)
    .where(eq(paymentReceipts.id, receiptId))
    .limit(1);

  if (!receipt) {
    return { ok: false as const, status: 404, error: 'Payment receipt not found' };
  }

  if (actor.role === 'seller' && receipt.sellerId !== actor.id) {
    return {
      ok: false as const,
      status: 403,
      error: 'Forbidden: You can only view payment receipts for your own orders',
    };
  }

  return { ok: true as const, receipt };
}

export async function getInvoiceSettings() {
  await ensureShopDefaults();
  const db = getRuntimeDb();
  const { shopSettings } = getRuntimeTables();
  const [row] = await db.select().from(shopSettings).limit(1);
  return {
    id: row.id,
    shopName: row.shopName,
    shopLogoUrl: row.shopLogoUrl,
    contactNumber: row.contactNumber,
    shopEmail: row.shopEmail,
    shopAddress: row.shopAddress,
    invoiceFooter: row.invoiceFooter,
    returnPolicy: row.returnPolicy,
    thankYouMessage: row.thankYouMessage,
    defaultInvoiceLayout: row.defaultInvoiceLayout as 'classic' | 'compact' | 'modern',
    defaultPaperSize: row.thermalPaperWidth as '58mm' | '80mm' | 'A4',
    thermalPaperWidth: row.thermalPaperWidth as '58mm' | '80mm' | 'A4',
    showSkuOnInvoice: toBool(row.showSkuOnInvoice),
    showSellerOnInvoice: toBool(row.showSellerOnInvoice),
    updatedAt: row.updatedAt,
  };
}

export async function updateInvoiceSettings(
  actor: InvoiceActor,
  input: {
    shopName?: string;
    shopLogoUrl?: string | null;
    contactNumber?: string;
    shopEmail?: string | null;
    shopAddress?: string;
    invoiceFooter?: string;
    returnPolicy?: string;
    thankYouMessage?: string;
    defaultInvoiceLayout?: 'classic' | 'compact' | 'modern';
    defaultPaperSize?: '58mm' | '80mm' | 'A4';
    thermalPaperWidth?: '58mm' | '80mm' | 'A4';
    showSkuOnInvoice?: boolean;
    showSellerOnInvoice?: boolean;
  },
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      error: 'Forbidden: Only the Shop Owner can modify invoice settings',
    };
  }

  await ensureShopDefaults();
  const db = getRuntimeDb();
  const { shopSettings } = getRuntimeTables();
  const [current] = await db.select().from(shopSettings).limit(1);
  const nextPaperSize =
    input.defaultPaperSize ?? input.thermalPaperWidth ?? current.thermalPaperWidth;

  const [updated] = await db
    .update(shopSettings)
    .set({
      shopName: input.shopName ?? current.shopName,
      shopLogoUrl: input.shopLogoUrl !== undefined ? input.shopLogoUrl : current.shopLogoUrl,
      contactNumber: input.contactNumber ?? current.contactNumber,
      shopEmail: input.shopEmail !== undefined ? input.shopEmail : current.shopEmail,
      shopAddress: input.shopAddress ?? current.shopAddress,
      invoiceFooter: input.invoiceFooter ?? current.invoiceFooter,
      returnPolicy: input.returnPolicy ?? current.returnPolicy,
      thankYouMessage: input.thankYouMessage ?? current.thankYouMessage,
      defaultInvoiceLayout: input.defaultInvoiceLayout ?? current.defaultInvoiceLayout,
      thermalPaperWidth: nextPaperSize,
      showSkuOnInvoice: input.showSkuOnInvoice ?? current.showSkuOnInvoice,
      showSellerOnInvoice: input.showSellerOnInvoice ?? current.showSellerOnInvoice,
      updatedAt: new Date(),
    })
    .where(eq(shopSettings.id, current.id))
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'INVOICE_SETTINGS_UPDATED',
    entityType: 'shop_settings',
    entityId: current.id,
    previousValues: {
      shopName: current.shopName,
      shopEmail: current.shopEmail,
      shopAddress: current.shopAddress,
      contactNumber: current.contactNumber,
      defaultInvoiceLayout: current.defaultInvoiceLayout,
      thermalPaperWidth: current.thermalPaperWidth,
      showSkuOnInvoice: current.showSkuOnInvoice,
      showSellerOnInvoice: current.showSellerOnInvoice,
      thankYouMessage: current.thankYouMessage,
      invoiceFooter: current.invoiceFooter,
      returnPolicy: current.returnPolicy,
    },
    newValues: {
      shopName: updated.shopName,
      shopEmail: updated.shopEmail,
      shopAddress: updated.shopAddress,
      contactNumber: updated.contactNumber,
      defaultInvoiceLayout: updated.defaultInvoiceLayout,
      thermalPaperWidth: updated.thermalPaperWidth,
      showSkuOnInvoice: updated.showSkuOnInvoice,
      showSellerOnInvoice: updated.showSellerOnInvoice,
      thankYouMessage: updated.thankYouMessage,
      invoiceFooter: updated.invoiceFooter,
      returnPolicy: updated.returnPolicy,
    },
    ipAddress: ipAddress || null,
  });

  return {
    ok: true as const,
    settings: {
      id: updated.id,
      shopName: updated.shopName,
      shopLogoUrl: updated.shopLogoUrl,
      contactNumber: updated.contactNumber,
      shopEmail: updated.shopEmail,
      shopAddress: updated.shopAddress,
      invoiceFooter: updated.invoiceFooter,
      returnPolicy: updated.returnPolicy,
      thankYouMessage: updated.thankYouMessage,
      defaultInvoiceLayout: updated.defaultInvoiceLayout as 'classic' | 'compact' | 'modern',
      defaultPaperSize: updated.thermalPaperWidth as '58mm' | '80mm' | 'A4',
      thermalPaperWidth: updated.thermalPaperWidth as '58mm' | '80mm' | 'A4',
      showSkuOnInvoice: toBool(updated.showSkuOnInvoice),
      showSellerOnInvoice: toBool(updated.showSellerOnInvoice),
      updatedAt: updated.updatedAt,
    },
  };
}
