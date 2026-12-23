import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import { ciLike, sqlCountAllInt, toBool } from '../../db/dialect.ts';
import { ensureShopDefaults, getDateRangeBounds, nextSequenceCode } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';

export interface InvoiceActor {
  id: number;
  role: 'owner' | 'seller';
  shopId?: number | null;
}

type DbExecutor = Pick<
  RuntimeDb,
  'select' | 'insert' | 'update' | 'run'
>;

export async function issueInvoiceInTx(
  tx: DbExecutor,
  actor: InvoiceActor,
  params: {
    shopId: number;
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

  let [settingsRow] = await tx
    .select()
    .from(shopSettings)
    .where(eq(shopSettings.shopId, params.shopId))
    .limit(1);
  if (!settingsRow) {
    await ensureShopDefaults(params.shopId, tx as unknown as RuntimeDb);
    [settingsRow] = await tx
      .select()
      .from(shopSettings)
      .where(eq(shopSettings.shopId, params.shopId))
      .limit(1);
  }
  const [sellerRow] = await tx
    .select({ fullName: users.fullName })
    .from(users)
    .where(eq(users.id, params.sellerId))
    .limit(1);

  const balanceAtIssuancePaisa = Math.max(0, params.grandTotalPaisa - params.paidAtIssuancePaisa);

  const [created] = await tx
    .insert(invoices)
    .values({
      shopId: params.shopId,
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
      shopId: params.shopId,
      userId: actor.id,
      userRole: actor.role,
      action: 'INVOICE_ISSUED',
      entityType: 'invoice',
      entityId: created.id,
      newValues: {
        shopId: params.shopId,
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
    shopId: number;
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

  let [settingsRow] = await tx
    .select()
    .from(shopSettings)
    .where(eq(shopSettings.shopId, params.shopId))
    .limit(1);
  if (!settingsRow) {
    await ensureShopDefaults(params.shopId, tx as unknown as RuntimeDb);
    [settingsRow] = await tx
      .select()
      .from(shopSettings)
      .where(eq(shopSettings.shopId, params.shopId))
      .limit(1);
  }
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
    'receipt_number',
    { shopId: params.shopId }
  );

  const [created] = await tx
    .insert(paymentReceipts)
    .values({
      shopId: params.shopId,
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
      shopId: params.shopId,
      userId: actor.id,
      userRole: actor.role,
      action: 'PAYMENT_RECEIPT_GENERATED',
      entityType: 'payment_receipt',
      entityId: created.id,
      newValues: {
        shopId: params.shopId,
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

  if (actor.role === 'seller') {
    if (!actor.shopId || actor.shopId <= 0) {
      return {
        ok: false as const,
        status: 403,
        code: 'SHOP_NOT_ASSIGNED',
        error: 'No active shop is assigned to this shopkeeper account.',
      };
    }
    if (Number(payRow.shopId) !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'payment',
        entityId: paymentId,
        newValues: { recordShopId: payRow.shopId, actorShopId: actor.shopId },
        ipAddress: ipAddress ?? null,
      }).catch(() => {});
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Payment belongs to another shop.',
      };
    }
  } else if (actor.shopId && Number(payRow.shopId) !== actor.shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Payment belongs to another shop.',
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

  try {
    return await runInRuntimeTransaction(async (tx) => {
      const [ord] = await tx
        .select({
          id: orders.id,
          shopId: orders.shopId,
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

      await assertShopActiveForWrite(tx, Number(ord.shopId), actor);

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
        { id: payRow.userId, role: actor.role, shopId: Number(ord.shopId) },
        {
          shopId: Number(ord.shopId),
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
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }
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
    shopId?: number | null;
    shopIds?: number[] | null;
    ownOnly?: boolean;
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { invoices, orders, shops } = getRuntimeTables();
  const { start, end } = getDateRangeBounds(params.preset, params.start, params.end);

  const conditions: SQL[] = [gte(invoices.issuedAt, start), lte(invoices.issuedAt, end)];

  if (actor.role === 'seller') {
    if (actor.shopId && params.shopId && params.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'invoice',
        entityId: 'list',
        newValues: { requestedShopId: params.shopId, actorShopId: actor.shopId },
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only view invoices for their assigned shop.'
      );
    }
    const effShopId = actor.shopId ?? params.shopId ?? null;
    if (effShopId) {
      conditions.push(eq(invoices.shopId, effShopId));
      if (params.ownOnly) {
        conditions.push(eq(invoices.sellerId, actor.id));
      } else if (params.sellerId) {
        conditions.push(eq(invoices.sellerId, params.sellerId));
      }
    } else {
      conditions.push(eq(invoices.sellerId, actor.id));
    }
  } else {
    if (params.shopId && params.shopId > 0) {
      conditions.push(eq(invoices.shopId, params.shopId));
    } else if (params.shopIds && params.shopIds.length > 0) {
      conditions.push(inArray(invoices.shopId, params.shopIds));
    }
    if (params.sellerId) {
      conditions.push(eq(invoices.sellerId, params.sellerId));
    }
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
        shopId: invoices.shopId,
        shopCode: shops.code,
        shopName: shops.name,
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
      .leftJoin(shops, eq(invoices.shopId, shops.id))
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
  idOrOrder: { invoiceId?: number; orderId?: number },
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { invoices, orderItems, orders, paymentReceipts, payments, shops, users } =
    getRuntimeTables();
  const whereCond =
    idOrOrder.invoiceId !== undefined
      ? eq(invoices.id, idOrOrder.invoiceId)
      : eq(invoices.orderId, idOrOrder.orderId!);

  const rows = await db
    .select({
      invoice: invoices,
      shopCode: shops.code,
      shopName: shops.name,
    })
    .from(invoices)
    .leftJoin(shops, eq(invoices.shopId, shops.id))
    .where(whereCond)
    .limit(1);

  if (rows.length === 0) {
    return { ok: false as const, status: 404, error: 'Invoice not found' };
  }

  const invoice = {
    ...rows[0].invoice,
    shopCode: rows[0].shopCode,
    shopName: rows[0].shopName,
  };

  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(invoice.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'invoice',
          entityId: invoice.id,
          newValues: { recordShopId: invoice.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Invoice belongs to another shop.',
        };
      }
    } else if (invoice.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        error: 'Forbidden: You can only view invoices for your own sales',
      };
    }
  } else if (shopId && Number(invoice.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Invoice belongs to another shop.',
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
  ipAddress?: string | null,
  shopId?: number | null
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

  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(inv.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'invoice',
          entityId: invoiceId,
          newValues: { recordShopId: inv.shopId, actorShopId: effShop },
          ipAddress: ipAddress || null,
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Invoice belongs to another shop.',
        };
      }
    } else if (inv.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        error: 'Forbidden: You can only reprint invoices for your own sales',
      };
    }
  } else if (shopId && Number(inv.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Invoice belongs to another shop.',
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
    shopId: Number(inv.shopId),
    userId: actor.id,
    userRole: actor.role,
    action: 'INVOICE_REPRINTED',
    entityType: 'invoice',
    entityId: inv.id,
    newValues: {
      shopId: Number(inv.shopId),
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
  params: {
    q?: string;
    orderId?: number;
    shopId?: number | null;
    shopIds?: number[] | null;
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { paymentReceipts, shops } = getRuntimeTables();
  const conditions: SQL[] = [];

  if (actor.role === 'seller') {
    if (actor.shopId && params.shopId && params.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'payment_receipt',
        entityId: 'list',
        newValues: { requestedShopId: params.shopId, actorShopId: actor.shopId },
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only view receipts for their assigned shop.'
      );
    }
    const effShopId = actor.shopId ?? params.shopId ?? null;
    if (effShopId) {
      conditions.push(eq(paymentReceipts.shopId, effShopId));
    } else {
      conditions.push(eq(paymentReceipts.sellerId, actor.id));
    }
  } else if (params.shopId && params.shopId > 0) {
    conditions.push(eq(paymentReceipts.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(paymentReceipts.shopId, params.shopIds));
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
      .select({
        receipt: paymentReceipts,
        shopCode: shops.code,
        shopName: shops.name,
      })
      .from(paymentReceipts)
      .leftJoin(shops, eq(paymentReceipts.shopId, shops.id))
      .where(whereClause)
      .orderBy(desc(paymentReceipts.receivedAt), desc(paymentReceipts.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;

  return {
    receipts: rows.map((r) => ({
      ...r.receipt,
      shopCode: r.shopCode,
      shopName: r.shopName,
    })),
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getPaymentReceiptDetail(
  actor: InvoiceActor,
  receiptId: number,
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const { paymentReceipts, shops } = getRuntimeTables();
  const [row] = await db
    .select({
      receipt: paymentReceipts,
      shopCode: shops.code,
      shopName: shops.name,
    })
    .from(paymentReceipts)
    .leftJoin(shops, eq(paymentReceipts.shopId, shops.id))
    .where(eq(paymentReceipts.id, receiptId))
    .limit(1);

  if (!row) {
    return { ok: false as const, status: 404, error: 'Payment receipt not found' };
  }

  const receipt = {
    ...row.receipt,
    shopCode: row.shopCode,
    shopName: row.shopName,
  };

  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(receipt.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'payment_receipt',
          entityId: receiptId,
          newValues: { recordShopId: receipt.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Receipt belongs to another shop.',
        };
      }
    } else if (receipt.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        error: 'Forbidden: You can only view payment receipts for your own orders',
      };
    }
  } else if (shopId && Number(receipt.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Receipt belongs to another shop.',
    };
  }

  return { ok: true as const, receipt };
}

export async function getInvoiceSettings(shopId?: number | null) {
  const db = getRuntimeDb();
  const { shopSettings } = getRuntimeTables();
  const targetShopId = shopId && Number.isInteger(shopId) && shopId > 0 ? shopId : null;
  if (!targetShopId) {
    return null;
  }
  await ensureShopDefaults(targetShopId);
  const [row] = await db
    .select()
    .from(shopSettings)
    .where(eq(shopSettings.shopId, targetShopId))
    .limit(1);
  if (!row) {
    return null;
  }
  return {
    id: row.id,
    shopId: row.shopId,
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
    showReturnPolicyOnInvoice: toBool(row.showReturnPolicyOnInvoice),
    autoPrintReceipt: toBool(row.autoPrintReceipt),
    updatedAt: row.updatedAt,
  };
}

export async function updateInvoiceSettings(
  actor: InvoiceActor,
  input: {
    shopId?: number | null;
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
    showReturnPolicyOnInvoice?: boolean;
    autoPrintReceipt?: boolean;
  },
  ipAddress?: string | null,
  explicitShopId?: number | null
) {
  const targetShopId =
    actor.role === 'seller'
      ? (actor.shopId ?? null)
      : (explicitShopId ?? input.shopId ?? actor.shopId ?? null);

  if (actor.role === 'seller') {
    if (!targetShopId || targetShopId <= 0) {
      return {
        ok: false as const,
        status: 403,
        error: 'Forbidden: Only the Shop Owner or an assigned Shopkeeper can modify receipt settings',
      };
    }
    if (
      (explicitShopId && explicitShopId !== targetShopId) ||
      (input.shopId && input.shopId !== targetShopId)
    ) {
      await writeAuditLog({
        shopId: targetShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'shop_settings',
        entityId: String(explicitShopId ?? input.shopId),
        newValues: { requestedShopId: explicitShopId ?? input.shopId, actorShopId: targetShopId },
        ipAddress: ipAddress || null,
      }).catch(() => {});
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Cannot modify receipt settings for another shop.',
      };
    }
  } else if (!targetShopId || targetShopId <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'A specific shop must be selected to modify invoice settings',
    };
  }

  const db = getRuntimeDb();
  try {
    await assertShopActiveForWrite(db, targetShopId, actor);
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.status, code: err.code, error: err.message };
    }
    throw err;
  }

  await ensureShopDefaults(targetShopId);
  const { shopSettings, shops } = getRuntimeTables();
  const [current] = await db
    .select()
    .from(shopSettings)
    .where(eq(shopSettings.shopId, targetShopId))
    .limit(1);
  if (!current) {
    return {
      ok: false as const,
      status: 404,
      code: 'SHOP_NOT_FOUND',
      error: `Shop settings for shop #${targetShopId} not found`,
    };
  }

  if (actor.role === 'seller') {
    const submittedShopName =
      input.shopName !== undefined ? input.shopName.trim().replace(/\s+/g, ' ') : undefined;
    if (
      (submittedShopName !== undefined && submittedShopName !== current.shopName.trim().replace(/\s+/g, ' ')) ||
      (input.shopLogoUrl !== undefined && input.shopLogoUrl !== current.shopLogoUrl)
    ) {
      return {
        ok: false as const,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Only the Shop Owner can modify shop display name or branding logo.',
      };
    }
  }

  const cleanShopName =
    actor.role === 'owner' && input.shopName !== undefined
      ? input.shopName.trim().replace(/\s+/g, ' ')
      : undefined;

  if (cleanShopName !== undefined) {
    const norm = cleanShopName.toLowerCase();
    const [dup] = await db
      .select({ id: shops.id })
      .from(shops)
      .where(and(eq(shops.normalizedName, norm), ne(shops.id, targetShopId)))
      .limit(1);
    if (dup) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_SHOP_NAME',
        error: `Another shop named "${cleanShopName}" already exists.`,
      };
    }
  }

  const nextPaperSize =
    input.defaultPaperSize ?? input.thermalPaperWidth ?? current.thermalPaperWidth;

  const [updated] = await db
    .update(shopSettings)
    .set({
      shopName: cleanShopName ?? current.shopName,
      shopLogoUrl:
        actor.role === 'owner' && input.shopLogoUrl !== undefined
          ? input.shopLogoUrl
          : current.shopLogoUrl,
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
      showReturnPolicyOnInvoice:
        input.showReturnPolicyOnInvoice ?? current.showReturnPolicyOnInvoice,
      autoPrintReceipt: input.autoPrintReceipt ?? current.autoPrintReceipt,
      updatedAt: new Date(),
    })
    .where(eq(shopSettings.id, current.id))
    .returning();

  if (
    actor.role === 'owner' &&
    (cleanShopName !== undefined ||
      input.contactNumber !== undefined ||
      input.shopEmail !== undefined ||
      input.shopAddress !== undefined)
  ) {
    await db
      .update(shops)
      .set({
        ...(cleanShopName ? { name: cleanShopName, normalizedName: cleanShopName.toLowerCase() } : {}),
        ...(input.contactNumber !== undefined ? { phone: input.contactNumber } : {}),
        ...(input.shopEmail !== undefined ? { email: input.shopEmail } : {}),
        ...(input.shopAddress !== undefined ? { address: input.shopAddress } : {}),
        updatedAt: new Date(),
      })
      .where(eq(shops.id, targetShopId));
  }

  await writeAuditLog({
    shopId: targetShopId,
    userId: actor.id,
    userRole: actor.role,
    action: 'INVOICE_SETTINGS_UPDATED',
    entityType: 'shop_settings',
    entityId: current.id,
    previousValues: {
      shopId: targetShopId,
      shopName: current.shopName,
      shopEmail: current.shopEmail,
      shopAddress: current.shopAddress,
      contactNumber: current.contactNumber,
      defaultInvoiceLayout: current.defaultInvoiceLayout,
      thermalPaperWidth: current.thermalPaperWidth,
      showSkuOnInvoice: current.showSkuOnInvoice,
      showSellerOnInvoice: current.showSellerOnInvoice,
      showReturnPolicyOnInvoice: current.showReturnPolicyOnInvoice,
      autoPrintReceipt: current.autoPrintReceipt,
      thankYouMessage: current.thankYouMessage,
      invoiceFooter: current.invoiceFooter,
      returnPolicy: current.returnPolicy,
    },
    newValues: {
      shopId: targetShopId,
      shopName: updated.shopName,
      shopEmail: updated.shopEmail,
      shopAddress: updated.shopAddress,
      contactNumber: updated.contactNumber,
      defaultInvoiceLayout: updated.defaultInvoiceLayout,
      thermalPaperWidth: updated.thermalPaperWidth,
      showSkuOnInvoice: updated.showSkuOnInvoice,
      showSellerOnInvoice: updated.showSellerOnInvoice,
      showReturnPolicyOnInvoice: updated.showReturnPolicyOnInvoice,
      autoPrintReceipt: updated.autoPrintReceipt,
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
      shopId: updated.shopId,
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
      showReturnPolicyOnInvoice: toBool(updated.showReturnPolicyOnInvoice),
      autoPrintReceipt: toBool(updated.autoPrintReceipt),
      updatedAt: updated.updatedAt,
    },
  };
}
