import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import { ciLike, sqlCountAllInt, toBool } from '../../db/dialect.ts';
import {
  ensurePlatformDefaults,
  ensureShopDefaults,
  getDateRangeBounds,
  isBatchExpiredYmd,
  nextEntityCode,
  nextSequenceCode,
  todayKarachiYmd,
} from '../format.ts';
import { writeAuditLog } from '../security.ts';
import { lockProductAndBalance } from './inventory.service.ts';
import {
  formatCustomerCnic,
  normalizeCustomerCnic,
  normalizeCustomerPhone,
} from '../lib/validations/sales.ts';
import { computeUdharLateCharge, type UdharPolicyConfig } from '../../shared/udhar.ts';
import {
  createPaymentReceiptInTx,
  issueInvoiceInTx,
  markInvoiceVoidInTx,
} from './invoice.service.ts';
import {
  postOrderCancellationJournalInTx,
  postOrderPaymentJournalInTx,
  postOrderSaleJournalInTx,
} from './accounting.service.ts';
import {
  allocateSaleBatchesFefoInTx,
  ensureLegacyStockBatches,
  getProductStockBreakdownMap,
  type BatchSaleAllocationResult,
} from './batch.service.ts';
import { triggerProductStockEvaluationsSafe } from './notification-triggers.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';
import {
  addQty,
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  normalizeQty,
  subQty,
} from '../../shared/catalog.ts';

async function loadUdharPolicy(
  executor: Pick<ReturnType<typeof getRuntimeDb>, 'select' | 'insert' | 'update'>
): Promise<UdharPolicyConfig> {
  await ensurePlatformDefaults(executor);
  const { platformSettings } = getRuntimeTables();
  const [ps] = await executor.select().from(platformSettings).limit(1);
  return {
    enabled: ps ? toBool(ps.udharLateChargeEnabled) : true,
    graceDays: ps?.udharGraceDays ?? 15,
    frequency: ps?.udharChargeFrequency === 'monthly' ? 'monthly' : 'weekly',
    rateBps: ps?.udharChargeRateBps ?? 500,
  };
}

class CheckoutAbortError extends Error {
  readonly payload: {
    ok: false;
    status: number;
    code: string;
    error: string;
  };

  constructor(payload: {
    ok: false;
    status: number;
    code: string;
    error: string;
  }) {
    super(payload.error);
    this.payload = payload;
  }
}

export interface SalesActor {
  id: number;
  role: 'owner' | 'seller';
  shopId?: number | null;
}

function sanitizeOrderItemsForRole<
  T extends {
    unitPurchaseCostPaisa?: number;
    totalCostSnapshotPaisa?: number;
  },
>(items: T[], role: 'owner' | 'seller') {
  if (role === 'owner') return items;
  return items.map(
    ({
      unitPurchaseCostPaisa: _hiddenUnitCost,
      totalCostSnapshotPaisa: _hiddenTotalCost,
      ...rest
    }) => rest
  );
}

export async function getPosCategories(params?: {
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();
  const conditions: SQL[] = [eq(categories.status, 'active')];
  if (params?.shopId && params.shopId > 0) {
    conditions.push(eq(categories.shopId, params.shopId));
  } else if (params?.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(categories.shopId, params.shopIds));
  }

  const rows = await db
    .select({
      id: categories.id,
      shopId: categories.shopId,
      name: categories.name,
      slug: categories.slug,
      description: categories.description,
    })
    .from(categories)
    .where(and(...conditions))
    .orderBy(asc(categories.name));

  return rows;
}

export async function getPosCatalog(params: {
  q?: string;
  categoryId?: number;
  inStockOnly?: boolean;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  await ensureLegacyStockBatches();
  const db = getRuntimeDb();
  const { categories, inventoryBalances, products, shops } = getRuntimeTables();
  const conditions: SQL[] = [eq(products.status, 'active')];

  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(products.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(products.shopId, params.shopIds));
  }

  if (params.categoryId) {
    conditions.push(eq(products.categoryId, params.categoryId));
  }

  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(
      or(
        ciLike(products.name, pattern),
        ciLike(products.sku, pattern),
        ciLike(products.barcode, pattern),
        ciLike(products.brand, pattern)
      )!
    );
  }

  const rows = await db
    .select({
      id: products.id,
      shopId: products.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      sku: products.sku,
      barcode: products.barcode,
      name: products.name,
      brand: products.brand,
      categoryId: products.categoryId,
      categoryName: categories.name,
      unit: products.unit,
      imageUrl: products.imageUrl,
      sellingPricePaisa: products.sellingPricePaisa,
      currentQty: products.currentQty,
      balanceQty: inventoryBalances.quantityOnHand,
      minStockLevel: products.minStockLevel,
      status: products.status,
    })
    .from(products)
    .leftJoin(shops, eq(products.shopId, shops.id))
    .leftJoin(categories, eq(products.categoryId, categories.id))
    .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
    .where(and(...conditions))
    .orderBy(asc(products.name), asc(products.id))
    .limit(params.inStockOnly ? 1000 : 300);

  const breakdownMap = await getProductStockBreakdownMap(
    db,
    rows.map((r) => r.id)
  );

  // Never expose purchase prices, WAC, or inventory valuation on POS endpoints.
  // Available stock reflects only active, non-quarantined, non-expired batches.
  const mapped = rows.map((r) => {
    const bd = breakdownMap.get(r.id);
    const saleableQty = bd ? bd.saleableQty : Math.max(0, Number(r.balanceQty ?? r.currentQty ?? 0));
    const stockStatus =
      saleableQty <= 0 ? 'out' : saleableQty <= r.minStockLevel ? 'low' : 'in';

    return {
      id: r.id,
      shopId: r.shopId,
      shopCode: r.shopCode,
      shopName: r.shopName,
      sku: r.sku,
      barcode: r.barcode,
      name: r.name,
      brand: r.brand,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
      unit: r.unit,
      imageUrl: r.imageUrl,
      sellingPricePaisa: r.sellingPricePaisa,
      availableQty: saleableQty,
      currentQty: saleableQty,
      expiredQty: bd?.expiredOnHandQty || 0,
      quarantinedQty: bd?.quarantinedQty || 0,
      activeBatchCount: bd?.activeBatchCount || 0,
      nearestExpiryDate: bd?.nearestExpiryDate || null,
      minStockLevel: r.minStockLevel,
      stockStatus,
      isSoldOut: saleableQty <= 0,
      status: r.status,
    };
  });

  if (params.inStockOnly) {
    return mapped.filter((item) => item.availableQty > 0).slice(0, 300);
  }
  return mapped.slice(0, 300);
}

export interface CheckoutItemInput {
  productId: number;
  quantity: number;
  lineDiscountPkr: number; // already paisa via Zod transform
  overrideSellingPricePkr?: number; // already paisa via Zod transform
  batchId?: number | null;
}

export interface CheckoutInput {
  shopId?: number | null;
  idempotencyKey?: string;
  customerId?: number | null;
  newCustomer?: {
    customerCode?: string | null;
    name: string;
    phone?: string | null;
    alternatePhone?: string | null;
    cnic?: string | null;
    email?: string | null;
    address?: string | null;
    city?: string | null;
    notes?: string | null;
  } | null;
  customerUpdate?: {
    name?: string;
    phone?: string | null;
    cnic?: string | null;
  } | null;
  items: CheckoutItemInput[];
  discountPkr: number; // already paisa via Zod transform
  discountReason?: string | null;
  extraChargesPkr: number; // already paisa via Zod transform
  paymentMethod: string;
  paidAmountPkr?: number; // already paisa via Zod transform
  referenceNumber?: string | null;
  notes?: string | null;
}

export async function processCheckout(
  actor: SalesActor,
  input: CheckoutInput,
  ipAddress?: string | null
) {
  let targetShopId: number | null = null;
  if (actor.role === 'seller') {
    if (!actor.shopId || actor.shopId <= 0) {
      return {
        ok: false as const,
        status: 403,
        code: 'SHOP_NOT_ASSIGNED',
        error: 'No active shop is assigned to this shopkeeper account. Contact the owner.',
      };
    }
    if (input.shopId && input.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'order',
        entityId: 'checkout',
        newValues: { requestedShopId: input.shopId, actorShopId: actor.shopId },
        ipAddress: ipAddress || null,
      }).catch(() => {});
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Shopkeepers can only process POS sales for their assigned shop.',
      };
    }
    targetShopId = actor.shopId;
  } else {
    targetShopId = input.shopId ?? actor.shopId ?? null;
    if (!targetShopId || targetShopId <= 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'SHOP_REQUIRED_FOR_WRITE',
        error: 'Please select a specific active shop before completing a POS checkout.',
      };
    }
  }

  const db = getRuntimeDb();
  const {
    categories,
    customers,
    inventoryBalances,
    inventoryMovements,
    invoices,
    orderItems,
    orders,
    payments,
    products,
    saleBatchAllocations,
    shopSettings,
    shops,
  } = getRuntimeTables();

  const [shopRow] = await db
    .select({ id: shops.id, name: shops.name, status: shops.status })
    .from(shops)
    .where(eq(shops.id, targetShopId))
    .limit(1);
  if (!shopRow) {
    return {
      ok: false as const,
      status: 404,
      code: 'SHOP_NOT_FOUND',
      error: `Shop #${targetShopId} was not found`,
    };
  }
  if (shopRow.status !== 'active') {
    return {
      ok: false as const,
      status: actor.role === 'seller' ? 403 : 400,
      code: actor.role === 'seller' ? 'ASSIGNED_SHOP_INACTIVE' : 'SHOP_NOT_ACTIVE',
      error: `Shop "${shopRow.name}" is ${shopRow.status}. Activate it before processing sales.`,
    };
  }

  await ensureShopDefaults(targetShopId);
  await ensureLegacyStockBatches();

  // Pre-transaction idempotency replay check
  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(orders)
      .where(eq(orders.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      if (Number(existing[0].shopId) !== targetShopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Order belongs to another shop.',
        };
      }
      const [items, orderPayments, invoiceRows] = await Promise.all([
        db.select().from(orderItems).where(eq(orderItems.orderId, existing[0].id)),
        db.select().from(payments).where(eq(payments.orderId, existing[0].id)),
        db.select().from(invoices).where(eq(invoices.orderId, existing[0].id)).limit(1),
      ]);
      return {
        ok: true as const,
        status: 200 as const,
        order: existing[0],
        items: sanitizeOrderItemsForRole(items, actor.role),
        payments: orderPayments,
        invoice: invoiceRows[0] ?? null,
        deduplicated: true,
      };
    }
  }

  // Merge duplicate product lines while preserving line discounts & rejecting conflicting overrides/batches
  const mergedMap = new Map<
    number,
    {
      productId: number;
      quantity: number;
      lineDiscountPaisa: number;
      overrideSellingPricePaisa?: number;
      batchId: number | null;
    }
  >();

  for (const item of input.items) {
    if (item.overrideSellingPricePkr !== undefined && item.overrideSellingPricePkr <= 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_PRICE_OVERRIDE',
        error: 'Overridden selling price must be greater than zero',
      };
    }

    const reqBatchId = item.batchId ?? null;
    if (reqBatchId && actor.role !== 'owner') {
      return {
        ok: false as const,
        status: 403,
        code: 'BATCH_OVERRIDE_FORBIDDEN',
        error: 'Only the shop owner can override automatic FEFO batch selection',
      };
    }

    const prev = mergedMap.get(item.productId);
    if (prev) {
      if (prev.overrideSellingPricePaisa !== item.overrideSellingPricePkr) {
        return {
          ok: false as const,
          status: 400,
          code: 'CONFLICTING_LINE_OVERRIDE',
          error: 'Conflicting selling price overrides for the same product in cart',
        };
      }
      if (prev.batchId !== reqBatchId) {
        return {
          ok: false as const,
          status: 400,
          code: 'CONFLICTING_LINE_BATCH',
          error: 'Conflicting batch selections for the same product in cart',
        };
      }
      prev.quantity += item.quantity;
      prev.lineDiscountPaisa += item.lineDiscountPkr;
    } else {
      mergedMap.set(item.productId, {
        productId: item.productId,
        quantity: item.quantity,
        lineDiscountPaisa: item.lineDiscountPkr,
        overrideSellingPricePaisa: item.overrideSellingPricePkr,
        batchId: reqBatchId,
      });
    }
  }

  const consolidatedItems = Array.from(mergedMap.values()).sort(
    (a, b) => a.productId - b.productId
  );

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
    // In-transaction idempotency replay check
    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(orders)
        .where(eq(orders.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        const [items, orderPayments, invoiceRows] = await Promise.all([
          tx.select().from(orderItems).where(eq(orderItems.orderId, existingTx[0].id)),
          tx.select().from(payments).where(eq(payments.orderId, existingTx[0].id)),
          tx.select().from(invoices).where(eq(invoices.orderId, existingTx[0].id)).limit(1),
        ]);
        return {
          ok: true as const,
          status: 200 as const,
          order: existingTx[0],
          items: sanitizeOrderItemsForRole(items, actor.role),
          payments: orderPayments,
          invoice: invoiceRows[0] ?? null,
          deduplicated: true,
        };
      }
    }

    await assertShopActiveForWrite(tx, targetShopId, actor);

    // Load shop discount/override policy
    const settingsRows = await tx
      .select()
      .from(shopSettings)
      .where(eq(shopSettings.shopId, targetShopId))
      .limit(1);
    const settings = settingsRows[0];
    const sellerMaxDiscountPercent = settings?.sellerMaxDiscountPercent ?? 0;
    const allowSellerPriceOverride = toBool(settings?.allowSellerPriceOverride);

    // Resolve customer or create inline new customer inside transaction
    let resolvedCustomer: {
      id: number;
      name: string;
      phone: string | null;
      cnic: string | null;
      isWalkIn: boolean;
    };

    if (input.newCustomer) {
      const cleanName = input.newCustomer.name.trim();
      const cleanPhone = input.newCustomer.phone?.trim() || null;
      const normalizedPhone = normalizeCustomerPhone(cleanPhone);
      const cleanAltPhone = input.newCustomer.alternatePhone?.trim() || null;
      const normalizedAlternatePhone = normalizeCustomerPhone(cleanAltPhone);
      const cleanCnic = formatCustomerCnic(input.newCustomer.cnic);
      const normalizedCnic = normalizeCustomerCnic(input.newCustomer.cnic);

      if (normalizedPhone) {
        const dup = await tx
          .select({ id: customers.id, name: customers.name })
          .from(customers)
          .where(
            and(
              eq(customers.shopId, targetShopId),
              eq(customers.normalizedPhone, normalizedPhone)
            )
          )
          .limit(1);
        if (dup.length > 0) {
          throw new CheckoutAbortError({
            ok: false,
            status: 409,
            code: 'DUPLICATE_PHONE',
            error: `Customer "${dup[0].name}" already uses phone ${cleanPhone} in this shop. Select them from the customer list instead.`,
          });
        }
      }

      if (normalizedCnic) {
        const dupCnic = await tx
          .select({ id: customers.id, name: customers.name })
          .from(customers)
          .where(
            and(
              eq(customers.shopId, targetShopId),
              eq(customers.normalizedCnic, normalizedCnic)
            )
          )
          .limit(1);
        if (dupCnic.length > 0) {
          throw new CheckoutAbortError({
            ok: false,
            status: 409,
            code: 'DUPLICATE_CNIC',
            error: `Customer "${dupCnic[0].name}" already uses CNIC ${cleanCnic} in this shop. Select them from the customer list instead.`,
          });
        }
      }

      const customerCode =
        input.newCustomer.customerCode?.trim().toUpperCase() ||
        (await nextEntityCode(tx, 'CUS', 'customers', 'customer_code', targetShopId));

      const [createdCustomer] = await tx
        .insert(customers)
        .values({
          shopId: targetShopId,
          customerCode,
          name: cleanName,
          phone: cleanPhone,
          normalizedPhone,
          alternatePhone: cleanAltPhone,
          normalizedAlternatePhone,
          cnic: cleanCnic,
          normalizedCnic,
          email: input.newCustomer.email?.trim() || null,
          address: input.newCustomer.address?.trim() || null,
          city: input.newCustomer.city?.trim() || null,
          notes: input.newCustomer.notes?.trim() || null,
          status: 'active',
          isWalkIn: false,
        })
        .returning();

      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CUSTOMER_CREATED',
          entityType: 'customer',
          entityId: createdCustomer.id,
          newValues: createdCustomer,
          ipAddress: ipAddress || null,
        },
        tx
      );

      resolvedCustomer = {
        id: createdCustomer.id,
        name: createdCustomer.name,
        phone: createdCustomer.phone,
        cnic: createdCustomer.cnic ?? null,
        isWalkIn: false,
      };
    } else if (input.customerId) {
      const cust = await tx
        .select({
          id: customers.id,
          shopId: customers.shopId,
          name: customers.name,
          phone: customers.phone,
          normalizedPhone: customers.normalizedPhone,
          cnic: customers.cnic,
          normalizedCnic: customers.normalizedCnic,
          status: customers.status,
          isWalkIn: customers.isWalkIn,
        })
        .from(customers)
        .where(eq(customers.id, input.customerId))
        .limit(1);
      if (cust.length === 0) {
        throw new CheckoutAbortError({
          ok: false,
          status: 404,
          code: 'CUSTOMER_NOT_FOUND',
          error: 'Selected customer was not found',
        });
      }
      if (Number(cust[0].shopId) !== targetShopId) {
        if (actor.role === 'seller') {
          await writeAuditLog(
            {
              shopId: targetShopId,
              userId: actor.id,
              userRole: actor.role,
              action: 'CROSS_SHOP_ACCESS_DENIED',
              actionResult: 'denied',
              entityType: 'customer',
              entityId: cust[0].id,
              newValues: { customerShopId: cust[0].shopId, targetShopId },
              ipAddress: ipAddress || null,
            },
            tx
          ).catch(() => {});
        }
        throw new CheckoutAbortError({
          ok: false,
          status: 403,
          code: 'CROSS_SHOP_CUSTOMER_DENIED',
          error: 'Selected customer belongs to another shop and cannot be used for this sale.',
        });
      }
      if (cust[0].status !== 'active') {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'CUSTOMER_INACTIVE',
          error: `Customer "${cust[0].name}" is inactive and cannot be selected for a new sale.`,
        });
      }

      const isWalkIn = toBool(cust[0].isWalkIn);
      let nextName = cust[0].name;
      let nextPhone = cust[0].phone;
      let nextNormPhone = cust[0].normalizedPhone;
      let nextCnic = cust[0].cnic;
      let nextNormCnic = cust[0].normalizedCnic;

      if (input.customerUpdate) {
        if (isWalkIn) {
          throw new CheckoutAbortError({
            ok: false,
            status: 400,
            code: 'WALK_IN_PROTECTED',
            error: 'Default Walk-in Customer cannot store personal contact or CNIC details. Create or select a named customer instead.',
          });
        }
        if (input.customerUpdate.name !== undefined && input.customerUpdate.name.trim()) {
          nextName = input.customerUpdate.name.trim();
        }
        if (input.customerUpdate.phone !== undefined) {
          nextPhone = input.customerUpdate.phone?.trim() || null;
          nextNormPhone = normalizeCustomerPhone(nextPhone);
          if (nextNormPhone) {
            const dupPhone = await tx
              .select({ id: customers.id, name: customers.name })
              .from(customers)
              .where(
                and(
                  eq(customers.shopId, targetShopId),
                  eq(customers.normalizedPhone, nextNormPhone),
                  ne(customers.id, cust[0].id)
                )
              )
              .limit(1);
            if (dupPhone.length > 0) {
              throw new CheckoutAbortError({
                ok: false,
                status: 409,
                code: 'DUPLICATE_PHONE',
                error: `Another customer (${dupPhone[0].name}) already uses phone ${nextPhone} in this shop.`,
              });
            }
          }
        }
        if (input.customerUpdate.cnic !== undefined) {
          nextCnic = formatCustomerCnic(input.customerUpdate.cnic);
          nextNormCnic = normalizeCustomerCnic(input.customerUpdate.cnic);
          if (nextNormCnic) {
            const dupCnic = await tx
              .select({ id: customers.id, name: customers.name })
              .from(customers)
              .where(
                and(
                  eq(customers.shopId, targetShopId),
                  eq(customers.normalizedCnic, nextNormCnic),
                  ne(customers.id, cust[0].id)
                )
              )
              .limit(1);
            if (dupCnic.length > 0) {
              throw new CheckoutAbortError({
                ok: false,
                status: 409,
                code: 'DUPLICATE_CNIC',
                error: `Another customer (${dupCnic[0].name}) already uses CNIC ${nextCnic} in this shop.`,
              });
            }
          }
        }

        const [updatedCustomer] = await tx
          .update(customers)
          .set({
            name: nextName,
            phone: nextPhone,
            normalizedPhone: nextNormPhone,
            cnic: nextCnic,
            normalizedCnic: nextNormCnic,
            updatedAt: new Date(),
          })
          .where(eq(customers.id, cust[0].id))
          .returning();

        await writeAuditLog(
          {
            shopId: targetShopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CUSTOMER_UPDATED',
            entityType: 'customer',
            entityId: cust[0].id,
            previousValues: { name: cust[0].name, phone: cust[0].phone, cnic: cust[0].cnic },
            newValues: {
              name: updatedCustomer.name,
              phone: updatedCustomer.phone,
              cnic: updatedCustomer.cnic,
            },
            ipAddress: ipAddress || null,
          },
          tx
        );
      }

      resolvedCustomer = {
        id: cust[0].id,
        name: nextName,
        phone: nextPhone,
        cnic: nextCnic ?? null,
        isWalkIn,
      };
    } else {
      const customerSelectionOptional = settings
        ? toBool(settings.customerSelectionOptional)
        : true;
      const defaultWalkInCustomerEnabled = settings
        ? toBool(settings.defaultWalkInCustomerEnabled)
        : true;
      if (!customerSelectionOptional || !defaultWalkInCustomerEnabled) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'CUSTOMER_REQUIRED',
          error: !customerSelectionOptional
            ? 'Customer selection is required by shop POS settings. Please select or create a customer.'
            : 'Default Walk-in Customer checkout is disabled in shop POS settings. Please select or create a customer.',
        });
      }

      const walkIn = await tx
        .select({ id: customers.id, name: customers.name, phone: customers.phone })
        .from(customers)
        .where(and(eq(customers.shopId, targetShopId), eq(customers.isWalkIn, true)))
        .limit(1);
      if (walkIn.length === 0) {
        const [createdWalkIn] = await tx
          .insert(customers)
          .values({
            shopId: targetShopId,
            customerCode: 'CUS-WALKIN',
            name: 'Walk-in Customer',
            status: 'active',
            isWalkIn: true,
          })
          .returning();
        resolvedCustomer = {
          id: createdWalkIn.id,
          name: createdWalkIn.name,
          phone: createdWalkIn.phone,
          cnic: null,
          isWalkIn: true,
        };
      } else {
        resolvedCustomer = {
          ...walkIn[0],
          cnic: null,
          isWalkIn: true,
        };
      }
    }

    // Lock all products & inventory balances in sorted productId order
    let rawSubtotalBigInt = 0n;
    let totalLineDiscountBigInt = 0n;
    const overriddenItems: Array<{ productId: number; sku: string; catalogPricePaisa: number; overriddenPricePaisa: number }> = [];

    const todayYmd = todayKarachiYmd();
    const lineSnapshots: Array<{
      productId: number;
      name: string;
      sku: string;
      unit: string;
      categoryId: number | null;
      quantity: number;
      previousQty: number;
      unitSellingPricePaisa: number;
      unitPurchaseCostPaisa: number;
      totalCostSnapshotPaisa: number;
      lineSubtotalPaisa: number;
      lineDiscountPaisa: number;
      netAfterLineDiscountPaisa: number;
      batchAllocations: BatchSaleAllocationResult[];
    }> = [];

    for (const item of consolidatedItems) {
      const locked = await lockProductAndBalance(tx, item.productId);
      if (!locked) {
        throw new CheckoutAbortError({
          ok: false,
          status: 404,
          code: 'PRODUCT_NOT_FOUND',
          error: `Product #${item.productId} not found`,
        });
      }

      const prod = locked.product;
      if (Number(prod.shopId) !== targetShopId) {
        if (actor.role === 'seller') {
          await writeAuditLog(
            {
              shopId: targetShopId,
              userId: actor.id,
              userRole: actor.role,
              action: 'CROSS_SHOP_ACCESS_DENIED',
              actionResult: 'denied',
              entityType: 'product',
              entityId: prod.id,
              newValues: { productShopId: prod.shopId, targetShopId },
              ipAddress: ipAddress || null,
            },
            tx
          ).catch(() => {});
        }
        throw new CheckoutAbortError({
          ok: false,
          status: 403,
          code: 'CROSS_SHOP_PRODUCT_DENIED',
          error: `Product "${prod.name}" belongs to another shop and cannot be sold here.`,
        });
      }

      if (prod.status !== 'active') {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'INACTIVE_PRODUCT',
          error: `Product "${prod.name}" is archived and cannot be sold`,
        });
      }

      const available = normalizeQty(locked.balance.quantityOnHand);
      const requestedQty = normalizeQty(item.quantity);
      if (compareQty(available, 0) <= 0) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'INSUFFICIENT_STOCK',
          error: `"${prod.name}" is Sold Out (0 available)`,
        });
      }
      if (compareQty(available, requestedQty) < 0) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'INSUFFICIENT_STOCK',
          error: `Insufficient stock for "${prod.name}": available ${formatQty(available)}, requested ${formatQty(requestedQty)}`,
        });
      }

      const batchAllocRes = await allocateSaleBatchesFefoInTx(tx, {
        productId: prod.id,
        productName: prod.name,
        quantity: requestedQty,
        preferredBatchId: item.batchId ?? null,
        allowManualOverride: actor.role === 'owner',
        todayYmd,
      });
      if (!batchAllocRes.ok) {
        throw new CheckoutAbortError({
          ok: false,
          status: batchAllocRes.status,
          code: batchAllocRes.code,
          error: batchAllocRes.error,
        });
      }

      // Enforce selling price authority & override policy
      let unitSell = prod.sellingPricePaisa;
      if (
        item.overrideSellingPricePaisa !== undefined &&
        item.overrideSellingPricePaisa !== prod.sellingPricePaisa
      ) {
        if (actor.role !== 'owner' && !allowSellerPriceOverride) {
          throw new CheckoutAbortError({
            ok: false,
            status: 403,
            code: 'PRICE_OVERRIDE_FORBIDDEN',
            error: 'Selling price overrides are restricted to the Shop Owner',
          });
        }
        overriddenItems.push({
          productId: prod.id,
          sku: prod.sku,
          catalogPricePaisa: prod.sellingPricePaisa,
          overriddenPricePaisa: item.overrideSellingPricePaisa,
        });
        unitSell = item.overrideSellingPricePaisa;
      }

      if (unitSell <= 0) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'INVALID_SELLING_PRICE',
          error: `Product "${prod.name}" does not have a valid selling price`,
        });
      }

      const unitCost =
        locked.balance.weightedAverageCostPaisa > 0
          ? locked.balance.weightedAverageCostPaisa
          : prod.purchasePricePaisa;

      const lineSubtotalBigInt = BigInt(calcAmountPaisaForQty(unitSell, requestedQty));
      const lineDiscountBigInt = BigInt(item.lineDiscountPaisa);

      if (lineDiscountBigInt > lineSubtotalBigInt) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'INVALID_LINE_DISCOUNT',
          error: `Line discount for "${prod.name}" cannot exceed its line subtotal`,
        });
      }

      const netAfterLineBigInt = lineSubtotalBigInt - lineDiscountBigInt;
      const totalCostSnapshotBigInt = BigInt(calcAmountPaisaForQty(unitCost, requestedQty));

      rawSubtotalBigInt += lineSubtotalBigInt;
      totalLineDiscountBigInt += lineDiscountBigInt;

      lineSnapshots.push({
        productId: prod.id,
        name: prod.name,
        sku: prod.sku,
        unit: prod.unit,
        categoryId: prod.categoryId ?? null,
        quantity: requestedQty,
        previousQty: available,
        unitSellingPricePaisa: unitSell,
        unitPurchaseCostPaisa: unitCost,
        totalCostSnapshotPaisa: Number(totalCostSnapshotBigInt),
        lineSubtotalPaisa: Number(lineSubtotalBigInt),
        lineDiscountPaisa: Number(lineDiscountBigInt),
        netAfterLineDiscountPaisa: Number(netAfterLineBigInt),
        batchAllocations: batchAllocRes.allocations,
      });
    }

    const catIds = Array.from(
      new Set(lineSnapshots.map((l) => l.categoryId).filter((id): id is number => id !== null))
    );
    const catNameMap = new Map<number, string>();
    if (catIds.length > 0) {
      const catRows = await tx
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(inArray(categories.id, catIds));
      for (const c of catRows) {
        catNameMap.set(c.id, c.name);
      }
    }

    const subtotalAfterLineDiscountsBigInt = rawSubtotalBigInt - totalLineDiscountBigInt;
    const orderDiscountBigInt = BigInt(input.discountPkr);

    if (orderDiscountBigInt > subtotalAfterLineDiscountsBigInt) {
      throw new CheckoutAbortError({
        ok: false,
        status: 400,
        code: 'DISCOUNT_EXCEEDS_SUBTOTAL',
        error: 'Order discount cannot exceed subtotal after line discounts',
      });
    }

    const totalDiscountBigInt = totalLineDiscountBigInt + orderDiscountBigInt;

    // Enforce Seller vs Owner Discount Policy
    if (actor.role !== 'owner' && totalDiscountBigInt > 0n) {
      const maxAllowedDiscountBigInt =
        (rawSubtotalBigInt * BigInt(Math.max(0, sellerMaxDiscountPercent))) / 100n;
      if (totalDiscountBigInt > maxAllowedDiscountBigInt) {
        throw new CheckoutAbortError({
          ok: false,
          status: 403,
          code: 'DISCOUNT_FORBIDDEN',
          error:
            sellerMaxDiscountPercent === 0
              ? 'Discounts require Shop Owner authorization'
              : `Discount exceeds seller limit of ${sellerMaxDiscountPercent}%`,
        });
      }
    }

    const extraChargesBigInt = BigInt(input.extraChargesPkr);
    const grandTotalBigInt = rawSubtotalBigInt - totalDiscountBigInt + extraChargesBigInt;

    if (grandTotalBigInt < 0n) {
      throw new CheckoutAbortError({
        ok: false,
        status: 400,
        code: 'NEGATIVE_TOTAL',
        error: 'Order total cannot be negative',
      });
    }

    const subtotalPaisa = Number(rawSubtotalBigInt);
    const totalDiscountPaisa = Number(totalDiscountBigInt);
    const orderDiscountPaisa = Number(orderDiscountBigInt);
    const extraChargesPaisa = Number(extraChargesBigInt);
    const grandTotalPaisa = Number(grandTotalBigInt);

    const paidAmountPaisa =
      input.paidAmountPkr !== undefined ? input.paidAmountPkr : grandTotalPaisa;

    if (paidAmountPaisa < 0) {
      throw new CheckoutAbortError({
        ok: false,
        status: 400,
        code: 'INVALID_PAYMENT',
        error: 'Paid amount cannot be negative',
      });
    }

    if (paidAmountPaisa > grandTotalPaisa) {
      throw new CheckoutAbortError({
        ok: false,
        status: 400,
        code: 'OVERPAYMENT_NOT_ALLOWED',
        error: 'Paid amount cannot exceed grand total',
      });
    }

    const paymentStatus =
      paidAmountPaisa >= grandTotalPaisa
        ? 'paid'
        : paidAmountPaisa > 0
        ? 'partial'
        : 'unpaid';

    // Udhar (credit / partial / unpaid) sales strictly require a named customer with Phone + 13-digit CNIC.
    // Normal paid-in-full cash/counter customers only require basic name / walk-in.
    if (paidAmountPaisa < grandTotalPaisa) {
      if (resolvedCustomer.isWalkIn) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'UDHAR_CONTACT_CNIC_REQUIRED',
          error:
            'Udhar (partial or unpaid) sales require a named customer with a valid contact phone number and 13-digit CNIC.',
        });
      }
      const hasValidPhone = Boolean(
        resolvedCustomer.phone && normalizeCustomerPhone(resolvedCustomer.phone)
      );
      const hasValidCnic = Boolean(
        resolvedCustomer.cnic && normalizeCustomerCnic(resolvedCustomer.cnic)
      );
      if (!hasValidPhone || !hasValidCnic) {
        throw new CheckoutAbortError({
          ok: false,
          status: 400,
          code: 'UDHAR_CONTACT_CNIC_REQUIRED',
          error:
            'Udhar (partial or unpaid) sales require both a contact phone number and a valid 13-digit CNIC.',
        });
      }
    }

    const discountType =
      totalDiscountPaisa === 0
        ? 'none'
        : totalLineDiscountBigInt > 0n
        ? 'line_and_order'
        : 'fixed';

    const now = new Date();
    const orderNumber = await nextSequenceCode(tx, 'VEL', 'orders', 'order_number', {
      shopId: targetShopId,
    });
    const invoiceNumber = await nextSequenceCode(tx, 'INV', 'orders', 'invoice_number', {
      shopId: targetShopId,
    });

    const [order] = await tx
      .insert(orders)
      .values({
        shopId: targetShopId,
        orderNumber,
        invoiceNumber,
        idempotencyKey: input.idempotencyKey || null,
        customerId: resolvedCustomer.id,
        customerNameSnapshot: resolvedCustomer.name,
        customerPhoneSnapshot: resolvedCustomer.phone,
        customerCnicSnapshot: resolvedCustomer.cnic,
        sellerId: actor.id,
        subtotalPaisa,
        discountPaisa: totalDiscountPaisa,
        discountType,
        discountReason:
          totalDiscountPaisa > 0 ? input.discountReason?.trim() || null : null,
        discountAppliedBy: totalDiscountPaisa > 0 ? actor.id : null,
        extraChargesPaisa,
        grandTotalPaisa,
        paidAmountPaisa,
        returnedAmountPaisa: 0,
        paymentStatus,
        paymentMethodSummary: paidAmountPaisa > 0 ? input.paymentMethod : 'Unpaid',
        returnStatus: 'none',
        orderStatus: 'completed',
        notes: input.notes?.trim() || null,
        soldAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    // Proportionally allocate order-level discount across lines (on top of lineDiscountPaisa)
    const netAfterLinesSum = Number(subtotalAfterLineDiscountsBigInt);
    let orderDiscountAllocatedSum = 0;
    const insertedItems = [];

    for (let i = 0; i < lineSnapshots.length; i++) {
      const line = lineSnapshots[i];
      let orderShareDiscount = 0;
      if (orderDiscountPaisa > 0 && netAfterLinesSum > 0) {
        if (i === lineSnapshots.length - 1) {
          orderShareDiscount = orderDiscountPaisa - orderDiscountAllocatedSum;
        } else {
          orderShareDiscount = Math.floor(
            (orderDiscountPaisa * line.netAfterLineDiscountPaisa) / netAfterLinesSum
          );
          orderDiscountAllocatedSum += orderShareDiscount;
        }
      }

      const totalAllocatedForLine = line.lineDiscountPaisa + orderShareDiscount;
      const netLineTotalPaisa = line.lineSubtotalPaisa - totalAllocatedForLine;

      const [oi] = await tx
        .insert(orderItems)
        .values({
          orderId: order.id,
          productId: line.productId,
          productNameSnapshot: line.name,
          skuSnapshot: line.sku,
          unitSnapshot: line.unit,
          categoryIdSnapshot: line.categoryId,
          categoryNameSnapshot: line.categoryId ? catNameMap.get(line.categoryId) || null : null,
          quantity: line.quantity,
          unitSellingPricePaisa: line.unitSellingPricePaisa,
          unitPurchaseCostPaisa: line.unitPurchaseCostPaisa,
          totalCostSnapshotPaisa: line.totalCostSnapshotPaisa,
          lineSubtotalPaisa: line.lineSubtotalPaisa,
          lineDiscountPaisa: line.lineDiscountPaisa,
          allocatedDiscountPaisa: totalAllocatedForLine,
          netLineTotalPaisa,
          returnedQty: 0,
          createdAt: now,
        })
        .returning();

      insertedItems.push(oi);

      const newQty = subQty(line.previousQty, line.quantity);

      await tx
        .update(products)
        .set({ currentQty: newQty, updatedAt: now })
        .where(eq(products.id, line.productId));

      await tx
        .update(inventoryBalances)
        .set({ quantityOnHand: newQty, updatedAt: now })
        .where(eq(inventoryBalances.productId, line.productId));

      let runningPrevQty = line.previousQty;
      for (const alloc of line.batchAllocations) {
        await tx.insert(saleBatchAllocations).values({
          orderId: order.id,
          orderItemId: oi.id,
          productId: line.productId,
          batchId: alloc.batchId,
          batchNumberSnapshot: alloc.batchNumber,
          expiryDateSnapshot: alloc.expiryDate,
          quantityAllocated: alloc.quantityAllocated,
          returnedQuantity: 0,
          unitCostSnapshotPaisa: alloc.unitCostSnapshotPaisa,
          createdAt: now,
        });

        const nextRunningQty = subQty(runningPrevQty, alloc.quantityAllocated);
        const allocCostTotal = calcAmountPaisaForQty(
          line.unitPurchaseCostPaisa,
          alloc.quantityAllocated
        );
        await tx.insert(inventoryMovements).values({
          shopId: targetShopId,
          productId: line.productId,
          batchId: alloc.batchId,
          batchNumberSnapshot: alloc.batchNumber,
          movementType: 'sale',
          quantityChange: -alloc.quantityAllocated,
          previousQty: runningPrevQty,
          newQty: nextRunningQty,
          unitCostSnapshotPaisa: line.unitPurchaseCostPaisa,
          totalCostPaisa: allocCostTotal,
          referenceType: 'order',
          referenceId: order.id,
          reason: `Sale ${orderNumber} (${invoiceNumber})`,
          notes: `Batch ${alloc.batchNumber} (${formatQty(alloc.quantityAllocated)} units)`,
          userId: actor.id,
          createdAt: now,
        });
        runningPrevQty = nextRunningQty;
      }
    }

    const createdPayments = [];
    if (paidAmountPaisa > 0) {
      const paymentNumber = await nextSequenceCode(tx, 'PAY', 'payments', 'payment_number', {
        shopId: targetShopId,
      });
      const [payRow] = await tx
        .insert(payments)
        .values({
          shopId: targetShopId,
          paymentNumber,
          referenceType: 'order',
          referenceId: order.id,
          orderId: order.id,
          customerId: resolvedCustomer.id,
          paymentMethod: input.paymentMethod,
          transactionType: paidAmountPaisa >= grandTotalPaisa ? 'sale_payment' : 'partial_payment',
          entryType: 'payment',
          amountPaisa: paidAmountPaisa,
          referenceNumber: input.referenceNumber?.trim() || null,
          idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}-init` : null,
          sellerId: actor.id,
          userId: actor.id,
          notes: `Initial payment for ${invoiceNumber}`,
          receivedAt: now,
          createdAt: now,
        })
        .returning();
      createdPayments.push(payRow);
    }

    const totalCogsPaisa = lineSnapshots.reduce((s, l) => s + l.totalCostSnapshotPaisa, 0);
    await postOrderSaleJournalInTx(tx, {
      shopId: targetShopId,
      orderId: order.id,
      orderNumber,
      invoiceNumber,
      soldAt: now,
      subtotalPaisa,
      discountPaisa: totalDiscountPaisa,
      extraChargesPaisa,
      grandTotalPaisa,
      totalCogsPaisa,
      createdBy: actor.id,
    });

    for (const payRow of createdPayments) {
      await postOrderPaymentJournalInTx(tx, {
        shopId: targetShopId,
        paymentId: payRow.id,
        paymentNumber: payRow.paymentNumber,
        orderId: order.id,
        invoiceNumber,
        paymentMethod: payRow.paymentMethod,
        entryType: payRow.entryType,
        transactionType: payRow.transactionType,
        amountPaisa: payRow.amountPaisa,
        receivedAt: payRow.receivedAt,
        createdBy: actor.id,
      });
    }

    await writeAuditLog(
      {
        shopId: targetShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'SALE_CREATED',
        entityType: 'order',
        entityId: order.id,
        newValues: {
          shopId: targetShopId,
          orderNumber,
          invoiceNumber,
          customerId: resolvedCustomer.id,
          customerName: resolvedCustomer.name,
          subtotalPaisa,
          discountPaisa: totalDiscountPaisa,
          extraChargesPaisa,
          grandTotalPaisa,
          paidAmountPaisa,
          paymentStatus,
          itemCount: insertedItems.length,
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    if (totalDiscountPaisa > 0) {
      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'DISCOUNT_APPLIED',
          entityType: 'order',
          entityId: order.id,
          newValues: {
            shopId: targetShopId,
            orderNumber,
            totalDiscountPaisa,
            lineDiscountPaisa: Number(totalLineDiscountBigInt),
            orderDiscountPaisa,
            discountReason: input.discountReason?.trim() || null,
          },
          ipAddress: ipAddress || null,
        },
        tx
      );
    }

    if (overriddenItems.length > 0) {
      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'PRICE_OVERRIDDEN',
          entityType: 'order',
          entityId: order.id,
          newValues: {
            shopId: targetShopId,
            orderNumber,
            overriddenItems,
          },
          ipAddress: ipAddress || null,
        },
        tx
      );
    }

    const issuedInvoice = await issueInvoiceInTx(
      tx,
      { ...actor, shopId: targetShopId },
      {
        shopId: targetShopId,
        orderId: order.id,
        invoiceNumber,
        orderNumber,
        sellerId: actor.id,
        customerId: resolvedCustomer.id,
        customerName: resolvedCustomer.name,
        customerPhone: resolvedCustomer.phone,
        subtotalPaisa,
        discountPaisa: totalDiscountPaisa,
        extraChargesPaisa,
        grandTotalPaisa,
        paidAtIssuancePaisa: paidAmountPaisa,
        paymentStatusAtIssuance: paymentStatus,
        paymentMethodAtIssuance: paidAmountPaisa > 0 ? input.paymentMethod : 'Unpaid',
        issuedAt: now,
      },
      ipAddress
    );

      return {
        ok: true as const,
        status: 201 as const,
        order,
        items: sanitizeOrderItemsForRole(insertedItems, actor.role),
        payments: createdPayments,
        invoice: issuedInvoice,
        deduplicated: false,
      };
    });

    if (txRes.ok && !txRes.deduplicated) {
      await triggerProductStockEvaluationsSafe(consolidatedItems.map((i) => i.productId));
    }
    return txRes;
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (err instanceof CheckoutAbortError) {
      return err.payload;
    }
    throw err;
  }
}

export async function listOrders(
  actor: SalesActor,
  params: {
    preset: string;
    start?: string;
    end?: string;
    q?: string;
    paymentStatus: 'all' | 'paid' | 'partial' | 'unpaid';
    returnStatus: 'all' | 'none' | 'partial' | 'full';
    orderStatus: 'all' | 'completed' | 'cancelled';
    sellerId?: number;
    shopId?: number | null;
    shopIds?: number[] | null;
    ownOnly?: boolean;
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { customers, orderItems, orders, shops, users } = getRuntimeTables();
  const { start, end } = getDateRangeBounds(params.preset, params.start, params.end);

  const conditions: SQL[] = [gte(orders.createdAt, start), lte(orders.createdAt, end)];

  if (actor.role === 'seller') {
    if (actor.shopId && params.shopId && params.shopId !== actor.shopId) {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'order',
        entityId: 'list',
        newValues: { requestedShopId: params.shopId, actorShopId: actor.shopId },
      }).catch(() => {});
      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: Shopkeepers can only view orders for their assigned shop.'
      );
    }
    const effShopId = actor.shopId ?? params.shopId ?? null;
    if (effShopId) {
      conditions.push(eq(orders.shopId, effShopId));
      if (params.ownOnly) {
        conditions.push(eq(orders.sellerId, actor.id));
      } else if (params.sellerId) {
        conditions.push(eq(orders.sellerId, params.sellerId));
      }
    } else {
      conditions.push(eq(orders.sellerId, actor.id));
    }
  } else {
    if (params.shopId && params.shopId > 0) {
      conditions.push(eq(orders.shopId, params.shopId));
    } else if (params.shopIds && params.shopIds.length > 0) {
      conditions.push(inArray(orders.shopId, params.shopIds));
    }
    if (params.sellerId) {
      conditions.push(eq(orders.sellerId, params.sellerId));
    }
  }

  if (params.paymentStatus !== 'all') {
    conditions.push(eq(orders.paymentStatus, params.paymentStatus));
  }

  if (params.returnStatus !== 'all') {
    conditions.push(eq(orders.returnStatus, params.returnStatus));
  }

  if (params.orderStatus !== 'all') {
    conditions.push(eq(orders.orderStatus, params.orderStatus));
  }

  const search = (params.q || '').trim().toLowerCase();
  if (search) {
    const pattern = `%${search}%`;
    const itemMatchSubquery = db
      .select({ orderId: orderItems.orderId })
      .from(orderItems)
      .where(
        or(
          ciLike(orderItems.productNameSnapshot, pattern),
          ciLike(orderItems.skuSnapshot, pattern)
        )
      );

    conditions.push(
      or(
        ciLike(orders.orderNumber, pattern),
        ciLike(orders.invoiceNumber, pattern),
        ciLike(orders.customerNameSnapshot, pattern),
        ciLike(orders.customerPhoneSnapshot, pattern),
        ciLike(orders.customerCnicSnapshot, pattern),
        ciLike(customers.name, pattern),
        ciLike(customers.phone, pattern),
        ciLike(customers.cnic, pattern),
        inArray(orders.id, itemMatchSubquery)
      )!
    );
  }

  const whereClause = and(...conditions);
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows, summaryRows, udharPolicy] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .where(whereClause),
    db
      .select({
        id: orders.id,
        shopId: orders.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerId: orders.customerId,
        customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
        customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
        customerCnic: sql<string | null>`coalesce(${orders.customerCnicSnapshot}, ${customers.cnic})`,
        sellerId: orders.sellerId,
        sellerName: users.fullName,
        subtotalPaisa: orders.subtotalPaisa,
        discountPaisa: orders.discountPaisa,
        extraChargesPaisa: orders.extraChargesPaisa,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        udharFeeChargedPaisa: orders.udharFeeChargedPaisa,
        udharFeePaidPaisa: orders.udharFeePaidPaisa,
        udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
        paymentStatus: orders.paymentStatus,
        paymentMethodSummary: orders.paymentMethodSummary,
        returnStatus: orders.returnStatus,
        orderStatus: orders.orderStatus,
        soldAt: orders.soldAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .leftJoin(shops, eq(orders.shopId, shops.id))
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(users, eq(orders.sellerId, users.id))
      .where(whereClause)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(params.pageSize)
      .offset(offset),
    db
      .select({
        orderStatus: orders.orderStatus,
        grandTotalPaisa: orders.grandTotalPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        udharFeePaidPaisa: orders.udharFeePaidPaisa,
        udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
        soldAt: orders.soldAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .where(whereClause),
    loadUdharPolicy(db),
  ]);

  const total = countRes[0]?.total ?? 0;

  let activeCount = 0;
  let cancelledCount = 0;
  let grossTotalPaisa = 0;
  let netTotalPaisa = 0;
  let collectedTotalPaisa = 0;
  let outstandingTotalPaisa = 0;
  let overdueCount = 0;
  let totalLateFeesDuePaisa = 0;

  for (const s of summaryRows) {
    if (s.orderStatus === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    activeCount += 1;
    grossTotalPaisa += s.grandTotalPaisa;
    const net = Math.max(0, s.grandTotalPaisa - s.returnedAmountPaisa);
    netTotalPaisa += net;
    collectedTotalPaisa += s.paidAmountPaisa;
    outstandingTotalPaisa += Math.max(0, net - s.paidAmountPaisa);
    const u = computeUdharLateCharge({
      grandTotalPaisa: s.grandTotalPaisa,
      returnedAmountPaisa: s.returnedAmountPaisa,
      paidAmountPaisa: s.paidAmountPaisa,
      orderStatus: s.orderStatus,
      soldAt: s.soldAt || s.createdAt,
      udharFeePaidPaisa: s.udharFeePaidPaisa,
      udharFeeWaivedPaisa: s.udharFeeWaivedPaisa,
      policy: udharPolicy,
    });
    if (u.isOverdue) overdueCount += 1;
    totalLateFeesDuePaisa += u.outstandingLateFeePaisa;
  }

  const enrichedOrders = rows.map((r) => {
    const netAmountPaisa =
      r.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, r.grandTotalPaisa - r.returnedAmountPaisa);
    const remainingBalancePaisa =
      r.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, netAmountPaisa - r.paidAmountPaisa);
    const udhar = computeUdharLateCharge({
      grandTotalPaisa: r.grandTotalPaisa,
      returnedAmountPaisa: r.returnedAmountPaisa,
      paidAmountPaisa: r.paidAmountPaisa,
      orderStatus: r.orderStatus,
      soldAt: r.soldAt || r.createdAt,
      udharFeePaidPaisa: r.udharFeePaidPaisa,
      udharFeeWaivedPaisa: r.udharFeeWaivedPaisa,
      policy: udharPolicy,
    });
    return {
      ...r,
      netAmountPaisa,
      remainingBalancePaisa,
      udhar,
    };
  });

  return {
    orders: enrichedOrders,
    udharPolicy,
    summary: {
      totalOrders: total,
      activeCount,
      cancelledCount,
      grossTotalPaisa,
      netTotalPaisa,
      collectedTotalPaisa,
      outstandingTotalPaisa,
      overdueCount,
      totalLateFeesDuePaisa,
    },
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getOrderDetail(
  actor: SalesActor,
  orderId: number,
  shopId?: number | null
) {
  const db = getRuntimeDb();
  const {
    customers,
    invoices,
    orderItems,
    orders,
    paymentReceipts,
    payments,
    returns,
    saleBatchAllocations,
    shops,
    users,
  } = getRuntimeTables();
  const orderRows = await db
    .select({
      id: orders.id,
      shopId: orders.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      orderNumber: orders.orderNumber,
      invoiceNumber: orders.invoiceNumber,
      customerId: orders.customerId,
      customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
      customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
      customerCnic: sql<string | null>`coalesce(${orders.customerCnicSnapshot}, ${customers.cnic})`,
      sellerId: orders.sellerId,
      sellerName: users.fullName,
      subtotalPaisa: orders.subtotalPaisa,
      discountPaisa: orders.discountPaisa,
      discountType: orders.discountType,
      discountReason: orders.discountReason,
      extraChargesPaisa: orders.extraChargesPaisa,
      grandTotalPaisa: orders.grandTotalPaisa,
      paidAmountPaisa: orders.paidAmountPaisa,
      returnedAmountPaisa: orders.returnedAmountPaisa,
      udharFeeChargedPaisa: orders.udharFeeChargedPaisa,
      udharFeePaidPaisa: orders.udharFeePaidPaisa,
      udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
      paymentStatus: orders.paymentStatus,
      paymentMethodSummary: orders.paymentMethodSummary,
      returnStatus: orders.returnStatus,
      orderStatus: orders.orderStatus,
      cancelReason: orders.cancelReason,
      cancelledAt: orders.cancelledAt,
      notes: orders.notes,
      soldAt: orders.soldAt,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .leftJoin(shops, eq(orders.shopId, shops.id))
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .innerJoin(users, eq(orders.sellerId, users.id))
    .where(eq(orders.id, orderId))
    .limit(1);

  if (orderRows.length === 0) {
    return { ok: false as const, status: 404, error: 'Order not found' };
  }

  const order = orderRows[0];

  if (actor.role === 'seller') {
    const effShop = actor.shopId ?? shopId ?? null;
    if (effShop) {
      if (Number(order.shopId) !== effShop) {
        await writeAuditLog({
          shopId: effShop,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'order',
          entityId: orderId,
          newValues: { recordShopId: order.shopId, actorShopId: effShop },
        }).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Order belongs to another shop.',
        };
      }
    } else if (order.sellerId !== actor.id) {
      return {
        ok: false as const,
        status: 403,
        error: 'Forbidden: You can only view your own order details here',
      };
    }
  } else if (shopId && Number(order.shopId) !== shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Order belongs to another shop.',
    };
  }

  const [items, itemBatchAllocs, orderReturns, orderPayments, invoiceRows, receiptRows, udharPolicy] =
    await Promise.all([
      db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id)),
      db
        .select()
        .from(saleBatchAllocations)
        .where(eq(saleBatchAllocations.orderId, orderId))
        .orderBy(asc(saleBatchAllocations.id)),
      db
        .select({
          id: returns.id,
          returnNumber: returns.returnNumber,
          reason: returns.reason,
          reasonNote: returns.reasonNote,
          refundMethod: returns.refundMethod,
          refundStatus: returns.refundStatus,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          flaggedForReview: returns.flaggedForReview,
          sellerName: users.fullName,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .innerJoin(users, eq(returns.sellerId, users.id))
        .where(eq(returns.orderId, orderId))
        .orderBy(desc(returns.createdAt)),
      db
        .select({
          id: payments.id,
          paymentNumber: payments.paymentNumber,
          paymentMethod: payments.paymentMethod,
          transactionType: payments.transactionType,
          entryType: payments.entryType,
          amountPaisa: payments.amountPaisa,
          lateFeePortionPaisa: payments.lateFeePortionPaisa,
          referenceNumber: payments.referenceNumber,
          notes: payments.notes,
          userName: users.fullName,
          receivedAt: payments.receivedAt,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .innerJoin(users, eq(payments.userId, users.id))
        .where(eq(payments.orderId, orderId))
        .orderBy(desc(payments.createdAt), desc(payments.id)),
      db
        .select({
          id: invoices.id,
          invoiceNumber: invoices.invoiceNumber,
          invoiceStatus: invoices.invoiceStatus,
          reprintCount: invoices.reprintCount,
          issuedAt: invoices.issuedAt,
        })
        .from(invoices)
        .where(eq(invoices.orderId, orderId))
        .limit(1),
      db
        .select({
          id: paymentReceipts.id,
          receiptNumber: paymentReceipts.receiptNumber,
          paymentId: paymentReceipts.paymentId,
          amountReceivedPaisa: paymentReceipts.amountReceivedPaisa,
          paymentMethod: paymentReceipts.paymentMethod,
          remainingBalanceAfterPaisa: paymentReceipts.remainingBalanceAfterPaisa,
          receivedAt: paymentReceipts.receivedAt,
        })
        .from(paymentReceipts)
        .where(eq(paymentReceipts.orderId, orderId))
        .orderBy(desc(paymentReceipts.receivedAt), desc(paymentReceipts.id)),
      loadUdharPolicy(db),
    ]);

  const allocsByOrderItem = new Map<
    number,
    Array<{
      id: number;
      batchId: number;
      batchNumberSnapshot: string;
      expiryDateSnapshot: string | null;
      quantityAllocated: number;
      returnedQuantity: number;
      unitCostSnapshotPaisa?: number;
    }>
  >();
  for (const a of itemBatchAllocs) {
    const list = allocsByOrderItem.get(a.orderItemId) || [];
    const safeAlloc = {
      id: a.id,
      batchId: a.batchId,
      batchNumberSnapshot: a.batchNumberSnapshot,
      expiryDateSnapshot: a.expiryDateSnapshot,
      quantityAllocated: a.quantityAllocated,
      returnedQuantity: a.returnedQuantity,
      ...(actor.role === 'owner' ? { unitCostSnapshotPaisa: a.unitCostSnapshotPaisa } : {}),
    };
    list.push(safeAlloc);
    allocsByOrderItem.set(a.orderItemId, list);
  }

  const safeItems = sanitizeOrderItemsForRole(items, actor.role).map((item) => ({
    ...item,
    remainingQty:
      order.orderStatus === 'cancelled'
        ? 0
        : Math.max(0, subQty(item.quantity, item.returnedQty || 0)),
    batchAllocations: allocsByOrderItem.get(item.id) || [],
  }));
  const netAmountPaisa =
    order.orderStatus === 'cancelled'
      ? 0
      : Math.max(0, order.grandTotalPaisa - order.returnedAmountPaisa);
  const remainingBalancePaisa =
    order.orderStatus === 'cancelled'
      ? 0
      : Math.max(0, netAmountPaisa - order.paidAmountPaisa);
  const totalRefundedPaisa = orderReturns.reduce((s, r) => s + r.refundedAmountPaisa, 0);
  const udhar = computeUdharLateCharge({
    grandTotalPaisa: order.grandTotalPaisa,
    returnedAmountPaisa: order.returnedAmountPaisa,
    paidAmountPaisa: order.paidAmountPaisa,
    orderStatus: order.orderStatus,
    soldAt: order.soldAt || order.createdAt,
    udharFeePaidPaisa: order.udharFeePaidPaisa,
    udharFeeWaivedPaisa: order.udharFeeWaivedPaisa,
    policy: udharPolicy,
  });

  let ownerCostSummary:
    | { totalCostPaisa: number; estimatedGrossMarginPaisa: number }
    | undefined;
  if (actor.role === 'owner') {
    const totalCostPaisa = items.reduce(
      (s, i) =>
        s +
        (i.totalCostSnapshotPaisa ||
          calcAmountPaisaForQty(i.unitPurchaseCostPaisa, i.quantity)),
      0
    );
    ownerCostSummary = {
      totalCostPaisa,
      estimatedGrossMarginPaisa: netAmountPaisa - totalCostPaisa,
    };
  }

  return {
    ok: true as const,
    order: {
      ...order,
      netAmountPaisa,
      remainingBalancePaisa,
      totalRefundedPaisa,
      udhar,
      ...(ownerCostSummary ? { cogsSummary: ownerCostSummary } : {}),
    },
    udharPolicy,
    invoice: invoiceRows[0] ?? null,
    receipts: receiptRows,
    items: safeItems,
    returns: orderReturns.map((r) => ({
      ...r,
      remainingRefundablePaisa: Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa),
    })),
    payments: orderPayments,
  };
}

export async function recordOrderPayment(
  actor: SalesActor,
  orderId: number,
  input: {
    idempotencyKey?: string;
    amountPkr: number; // already paisa via Zod transform
    entryType: 'payment' | 'reversal' | 'adjustment';
    paymentMethod: string;
    referenceNumber?: string | null;
    notes?: string | null;
    receivedAt?: string | null;
    waiveLateFee?: boolean;
  },
  ipAddress?: string | null
) {
  if (input.entryType !== 'payment' && actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only the Shop Owner can record payment reversals or adjustments',
    };
  }
  if (input.waiveLateFee && actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only the Shop Owner can waive Udhar late payment charges',
    };
  }

  let receivedAtDate = new Date();
  if (input.receivedAt) {
    const d = new Date(input.receivedAt);
    if (Number.isNaN(d.getTime())) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_DATE',
        error: 'Invalid payment timestamp',
      };
    }
    receivedAtDate = d;
  }

  const db = getRuntimeDb();
  const { customers, orders, paymentReceipts, payments } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(payments)
      .where(eq(payments.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      const [[ord], [receipt]] = await Promise.all([
        db
          .select({
            paidAmountPaisa: orders.paidAmountPaisa,
            paymentStatus: orders.paymentStatus,
            udharFeePaidPaisa: orders.udharFeePaidPaisa,
            udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
          })
          .from(orders)
          .where(eq(orders.id, orderId))
          .limit(1),
        db
          .select()
          .from(paymentReceipts)
          .where(eq(paymentReceipts.paymentId, existing[0].id))
          .limit(1),
      ]);
      return {
        ok: true as const,
        status: 200 as const,
        payment: existing[0],
        receipt: receipt ?? null,
        paidAmountPaisa: ord?.paidAmountPaisa ?? 0,
        paymentStatus: ord?.paymentStatus ?? 'partial',
        udharFeePaidPaisa: ord?.udharFeePaidPaisa ?? 0,
        udharFeeWaivedPaisa: ord?.udharFeeWaivedPaisa ?? 0,
        outstandingLateFeePaisa: 0,
        lateFeePaidNowPaisa: existing[0].lateFeePortionPaisa ?? 0,
        deduplicated: true,
      };
    }
  }

  const amountPaisa = input.amountPkr;

  try {
    return await runInRuntimeTransaction(async (tx) => {
    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(payments)
        .where(eq(payments.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        const [[ord], [receipt]] = await Promise.all([
          tx
            .select({
              paidAmountPaisa: orders.paidAmountPaisa,
              paymentStatus: orders.paymentStatus,
              udharFeePaidPaisa: orders.udharFeePaidPaisa,
              udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
            })
            .from(orders)
            .where(eq(orders.id, orderId))
            .limit(1),
          tx
            .select()
            .from(paymentReceipts)
            .where(eq(paymentReceipts.paymentId, existingTx[0].id))
            .limit(1),
        ]);
        return {
          ok: true as const,
          status: 200 as const,
          payment: existingTx[0],
          receipt: receipt ?? null,
          paidAmountPaisa: ord?.paidAmountPaisa ?? 0,
          paymentStatus: ord?.paymentStatus ?? 'partial',
          udharFeePaidPaisa: ord?.udharFeePaidPaisa ?? 0,
          udharFeeWaivedPaisa: ord?.udharFeeWaivedPaisa ?? 0,
          outstandingLateFeePaisa: 0,
          lateFeePaidNowPaisa: existingTx[0].lateFeePortionPaisa ?? 0,
          deduplicated: true,
        };
      }
    }

    const lockedRows = await tx
      .select({
        id: orders.id,
        shopId: orders.shopId,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerId: orders.customerId,
        customerNameSnapshot: orders.customerNameSnapshot,
        customerPhoneSnapshot: orders.customerPhoneSnapshot,
        sellerId: orders.sellerId,
        grandTotalPaisa: orders.grandTotalPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        udharFeeChargedPaisa: orders.udharFeeChargedPaisa,
        udharFeePaidPaisa: orders.udharFeePaidPaisa,
        udharFeeWaivedPaisa: orders.udharFeeWaivedPaisa,
        orderStatus: orders.orderStatus,
        soldAt: orders.soldAt,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Order not found' };
    }

    const o = lockedRows[0];
    const orderShopId = Number(o.shopId);

    if (actor.role === 'seller') {
      if (!actor.shopId || actor.shopId <= 0) {
        return {
          ok: false as const,
          status: 403,
          code: 'SHOP_NOT_ASSIGNED',
          error: 'No active shop is assigned to this shopkeeper account.',
        };
      }
      if (orderShopId !== actor.shopId) {
        await writeAuditLog(
          {
            shopId: actor.shopId,
            userId: actor.id,
            userRole: actor.role,
            action: 'CROSS_SHOP_ACCESS_DENIED',
            actionResult: 'denied',
            entityType: 'order',
            entityId: orderId,
            newValues: { recordShopId: orderShopId, actorShopId: actor.shopId },
            ipAddress: ipAddress || null,
          },
          tx
        ).catch(() => {});
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Access denied: Order belongs to another shop.',
        };
      }
    } else if (actor.shopId && orderShopId !== actor.shopId) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Order belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, orderShopId, actor);

    if (o.orderStatus === 'cancelled') {
      return {
        ok: false as const,
        status: 400,
        code: 'ORDER_CANCELLED',
        error: 'Cannot record payments on a cancelled order',
      };
    }

    const policy = await loadUdharPolicy(tx);
    const netOrderPaisa = Math.max(0, Number(o.grandTotalPaisa) - Number(o.returnedAmountPaisa));
    const paidSoFar = Number(o.paidAmountPaisa);
    const prevFeeCharged = Math.max(0, Number(o.udharFeeChargedPaisa || 0));
    const prevFeePaid = Math.max(0, Number(o.udharFeePaidPaisa || 0));
    const prevFeeWaived = Math.max(0, Number(o.udharFeeWaivedPaisa || 0));

    let newPaid = paidSoFar;
    let newFeeCharged = prevFeeCharged;
    let newFeePaid = prevFeePaid;
    let newFeeWaived = prevFeeWaived;
    let lateFeePaidNow = 0;
    let waivedNow = 0;
    let remainingLateFeeAfter = 0;
    let transactionType = 'partial_payment';

    if (input.entryType === 'payment') {
      const principalRemaining = Math.max(0, netOrderPaisa - paidSoFar);
      const udharCalc = computeUdharLateCharge({
        grandTotalPaisa: o.grandTotalPaisa,
        returnedAmountPaisa: o.returnedAmountPaisa,
        paidAmountPaisa: paidSoFar,
        orderStatus: o.orderStatus,
        soldAt: o.soldAt || o.createdAt,
        udharFeePaidPaisa: prevFeePaid,
        udharFeeWaivedPaisa: prevFeeWaived,
        policy,
        asOfDate: receivedAtDate,
      });

      const calculatedGrossFee = udharCalc.calculatedGrossFeePaisa;
      const accruedOutstandingFee = udharCalc.outstandingLateFeePaisa;
      waivedNow = input.waiveLateFee ? accruedOutstandingFee : 0;
      const collectibleFee = Math.max(0, accruedOutstandingFee - waivedNow);
      const totalCollectible = principalRemaining + collectibleFee;

      if (totalCollectible === 0) {
        return {
          ok: false as const,
          status: 400,
          code: 'ALREADY_PAID',
          error: 'This order has no remaining unpaid balance or late charges',
        };
      }
      if (amountPaisa > totalCollectible) {
        return {
          ok: false as const,
          status: 400,
          code: 'OVERPAYMENT_NOT_ALLOWED',
          error: `Payment exceeds total collectible amount of Rs. ${(totalCollectible / 100).toFixed(2)}`,
        };
      }

      // Allocate payment to accrued late charges first, then reduce remaining principal
      lateFeePaidNow = Math.min(amountPaisa, collectibleFee);
      const principalPaidNow = amountPaisa - lateFeePaidNow;
      newPaid = paidSoFar + principalPaidNow;
      newFeePaid = prevFeePaid + lateFeePaidNow;
      newFeeWaived = prevFeeWaived + waivedNow;
      newFeeCharged = Math.max(prevFeeCharged, calculatedGrossFee);
      remainingLateFeeAfter = Math.max(0, collectibleFee - lateFeePaidNow);
      transactionType =
        paidSoFar === 0 && newPaid >= netOrderPaisa && lateFeePaidNow === 0
          ? 'sale_payment'
          : 'partial_payment';
    } else if (input.entryType === 'reversal') {
      if (amountPaisa > paidSoFar) {
        return {
          ok: false as const,
          status: 400,
          code: 'EXCEEDS_PAID_AMOUNT',
          error: 'Reversal amount cannot exceed amount paid so far',
        };
      }
      newPaid = paidSoFar - amountPaisa;
      transactionType = 'payment_reversal';
    } else {
      // adjustment reduces remaining paid or records correction carefully within [0, netOrderPaisa]
      const candidate = paidSoFar + amountPaisa;
      if (candidate > netOrderPaisa) {
        return {
          ok: false as const,
          status: 400,
          code: 'OVERPAYMENT_NOT_ALLOWED',
          error: 'Adjustment cannot push paid amount above net order total',
        };
      }
      newPaid = candidate;
      transactionType = 'adjustment';
    }

    const nextStatus =
      newPaid >= netOrderPaisa ? 'paid' : newPaid > 0 ? 'partial' : 'unpaid';

    const now = new Date();
    await tx
      .update(orders)
      .set({
        paidAmountPaisa: newPaid,
        udharFeeChargedPaisa: newFeeCharged,
        udharFeePaidPaisa: newFeePaid,
        udharFeeWaivedPaisa: newFeeWaived,
        paymentStatus: nextStatus,
        paymentMethodSummary: input.paymentMethod,
        updatedAt: now,
      })
      .where(eq(orders.id, orderId));

    const paymentNumber = await nextSequenceCode(tx, 'PAY', 'payments', 'payment_number', {
      shopId: orderShopId,
    });
    const [payment] = await tx
      .insert(payments)
      .values({
        shopId: orderShopId,
        paymentNumber,
        referenceType: 'order',
        referenceId: orderId,
        orderId,
        customerId: o.customerId,
        paymentMethod: input.paymentMethod,
        transactionType,
        entryType: input.entryType,
        amountPaisa,
        lateFeePortionPaisa: lateFeePaidNow,
        referenceNumber: input.referenceNumber?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        sellerId: o.sellerId,
        userId: actor.id,
        notes:
          input.notes?.trim() ||
          (lateFeePaidNow > 0
            ? `Order ${input.entryType} for ${o.invoiceNumber} (incl. Rs. ${(lateFeePaidNow / 100).toFixed(2)} late charge)`
            : `Order ${input.entryType} for ${o.invoiceNumber}`),
        receivedAt: receivedAtDate,
        createdAt: now,
      })
      .returning();

    await postOrderPaymentJournalInTx(tx, {
      shopId: orderShopId,
      paymentId: payment.id,
      paymentNumber,
      orderId,
      invoiceNumber: o.invoiceNumber,
      paymentMethod: input.paymentMethod,
      entryType: input.entryType,
      transactionType,
      amountPaisa,
      lateFeePortionPaisa: lateFeePaidNow,
      receivedAt: receivedAtDate,
      createdBy: actor.id,
    });

    await writeAuditLog(
      {
        shopId: orderShopId,
        userId: actor.id,
        userRole: actor.role,
        action:
          input.entryType === 'reversal'
            ? 'ORDER_PAYMENT_REVERSED'
            : 'ORDER_PAYMENT_RECORDED',
        entityType: 'order',
        entityId: orderId,
        previousValues: {
          paidAmountPaisa: paidSoFar,
          udharFeePaidPaisa: prevFeePaid,
          udharFeeWaivedPaisa: prevFeeWaived,
        },
        newValues: {
          shopId: orderShopId,
          paidAmountPaisa: newPaid,
          udharFeePaidPaisa: newFeePaid,
          udharFeeWaivedPaisa: newFeeWaived,
          lateFeePaidNowPaisa: lateFeePaidNow,
          waivedLateFeePaisa: waivedNow,
          paymentNumber,
          entryType: input.entryType,
          amountPaisa,
          paymentMethod: input.paymentMethod,
          referenceNumber: input.referenceNumber?.trim() || null,
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    let generatedReceipt = null;
    if (input.entryType === 'payment') {
      let customerName = o.customerNameSnapshot;
      let customerPhone = o.customerPhoneSnapshot;
      if (!customerName) {
        const [cust] = await tx
          .select({ name: customers.name, phone: customers.phone })
          .from(customers)
          .where(eq(customers.id, o.customerId))
          .limit(1);
        customerName = cust?.name || 'Walk-in Customer';
        customerPhone = customerPhone ?? cust?.phone ?? null;
      }
      const receiptRes = await createPaymentReceiptInTx(
        tx,
        { ...actor, shopId: orderShopId },
        {
          shopId: orderShopId,
          paymentId: payment.id,
          orderId,
          sellerId: o.sellerId,
          customerName,
          customerPhone,
          invoiceNumber: o.invoiceNumber,
          orderNumber: o.orderNumber,
          amountReceivedPaisa: amountPaisa,
          paymentMethod: input.paymentMethod,
          referenceNumber: input.referenceNumber?.trim() || null,
          remainingBalanceAfterPaisa: Math.max(0, netOrderPaisa - newPaid) + remainingLateFeeAfter,
          receivedAt: receivedAtDate,
        },
        ipAddress
      );
      generatedReceipt = receiptRes.receipt;
    }

    return {
      ok: true as const,
      status: 201 as const,
      payment,
      receipt: generatedReceipt,
      paidAmountPaisa: newPaid,
      paymentStatus: nextStatus,
      udharFeePaidPaisa: newFeePaid,
      udharFeeWaivedPaisa: newFeeWaived,
      outstandingLateFeePaisa: remainingLateFeeAfter,
      lateFeePaidNowPaisa: lateFeePaidNow,
      deduplicated: false,
    };
  });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}

export async function cancelOrder(
  actor: SalesActor,
  orderId: number,
  reason: string,
  ipAddress?: string | null,
  shopId?: number | null
) {
  if (actor.role !== 'owner') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Only the Shop Owner is authorized to cancel completed orders',
    };
  }

  const {
    inventoryBalances,
    inventoryBatches,
    inventoryMovements,
    orderItems,
    orders,
    payments,
    products,
    saleBatchAllocations,
  } = getRuntimeTables();

  try {
    const txRes = await runInRuntimeTransaction(async (tx) => {
    const lockedRows = await tx
      .select({
        id: orders.id,
        shopId: orders.shopId,
        orderNumber: orders.orderNumber,
        invoiceNumber: orders.invoiceNumber,
        customerId: orders.customerId,
        sellerId: orders.sellerId,
        subtotalPaisa: orders.subtotalPaisa,
        discountPaisa: orders.discountPaisa,
        extraChargesPaisa: orders.extraChargesPaisa,
        grandTotalPaisa: orders.grandTotalPaisa,
        paidAmountPaisa: orders.paidAmountPaisa,
        returnedAmountPaisa: orders.returnedAmountPaisa,
        returnStatus: orders.returnStatus,
        orderStatus: orders.orderStatus,
        paymentMethodSummary: orders.paymentMethodSummary,
      })
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Order not found' };
    }

    const ord = lockedRows[0];
    const orderShopId = Number(ord.shopId);
    const scopeShopId = shopId ?? actor.shopId ?? null;
    if (scopeShopId && orderShopId !== scopeShopId) {
      return {
        ok: false as const,
        status: 403,
        code: 'CROSS_SHOP_ACCESS_DENIED',
        error: 'Access denied: Order belongs to another shop.',
      };
    }

    await assertShopActiveForWrite(tx, orderShopId, actor);

    if (ord.orderStatus === 'cancelled') {
      return {
        ok: false as const,
        status: 400,
        code: 'ALREADY_CANCELLED',
        error: 'This order has already been cancelled',
      };
    }

    if (ord.returnStatus !== 'none' || Number(ord.returnedAmountPaisa) > 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'HAS_RETURNS',
        error: 'Orders with processed customer returns cannot be cancelled; process remaining returns instead',
      };
    }

    const items = await tx
      .select()
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId))
      .orderBy(asc(orderItems.productId));

    const orderBatchAllocs = await tx
      .select()
      .from(saleBatchAllocations)
      .where(eq(saleBatchAllocations.orderId, orderId))
      .orderBy(asc(saleBatchAllocations.id));

    const now = new Date();
    const todayYmd = todayKarachiYmd();
    const cleanReason = reason.trim();

    // Restore stock for each item (and its exact sold batches) in deterministic product order
    for (const item of items) {
      const lockedProd = await lockProductAndBalance(tx, item.productId);
      if (!lockedProd) continue;

      const prevQty = normalizeQty(lockedProd.balance.quantityOnHand);
      const newQty = addQty(prevQty, item.quantity);

      await tx
        .update(products)
        .set({ currentQty: newQty, updatedAt: now })
        .where(eq(products.id, item.productId));

      await tx
        .update(inventoryBalances)
        .set({ quantityOnHand: newQty, updatedAt: now })
        .where(eq(inventoryBalances.productId, item.productId));

      const itemAllocs = orderBatchAllocs.filter((a) => a.orderItemId === item.id);
      if (itemAllocs.length > 0) {
        let runningPrevQty = prevQty;
        for (const alloc of itemAllocs) {
          const lockedBatchRows = await tx
            .select({
              id: inventoryBatches.id,
              remainingQuantity: inventoryBatches.remainingQuantity,
              expiryDate: inventoryBatches.expiryDate,
              status: inventoryBatches.status,
            })
            .from(inventoryBatches)
            .where(eq(inventoryBatches.id, alloc.batchId))
            .limit(1);
          if (lockedBatchRows.length > 0) {
            const b = lockedBatchRows[0];
            const nextRem = addQty(Number(b.remainingQuantity), alloc.quantityAllocated);
            const nextStatus =
              b.status === 'quarantined'
                ? 'quarantined'
                : isBatchExpiredYmd(b.expiryDate, todayYmd)
                ? 'expired'
                : 'active';

            await tx
              .update(inventoryBatches)
              .set({
                remainingQuantity: nextRem,
                status: nextStatus,
                updatedAt: now,
              })
              .where(eq(inventoryBatches.id, b.id));
          }

          const nextRunningQty = addQty(runningPrevQty, alloc.quantityAllocated);
          await tx.insert(inventoryMovements).values({
            shopId: orderShopId,
            productId: item.productId,
            batchId: alloc.batchId,
            batchNumberSnapshot: alloc.batchNumberSnapshot,
            movementType: 'sale_cancellation',
            quantityChange: alloc.quantityAllocated,
            previousQty: runningPrevQty,
            newQty: nextRunningQty,
            unitCostSnapshotPaisa: item.unitPurchaseCostPaisa,
            totalCostPaisa: calcAmountPaisaForQty(
              item.unitPurchaseCostPaisa,
              alloc.quantityAllocated
            ),
            referenceType: 'order',
            referenceId: orderId,
            reason: `Order cancelled: ${ord.orderNumber} (${ord.invoiceNumber}) — ${cleanReason}`,
            notes: `Restored batch ${alloc.batchNumberSnapshot} (+${formatQty(alloc.quantityAllocated)})`,
            userId: actor.id,
            createdAt: now,
          });
          runningPrevQty = nextRunningQty;
        }
      } else {
        await tx.insert(inventoryMovements).values({
          shopId: orderShopId,
          productId: item.productId,
          movementType: 'sale_cancellation',
          quantityChange: item.quantity,
          previousQty: prevQty,
          newQty,
          unitCostSnapshotPaisa: item.unitPurchaseCostPaisa,
          totalCostPaisa:
            item.totalCostSnapshotPaisa ||
            calcAmountPaisaForQty(item.unitPurchaseCostPaisa, item.quantity),
          referenceType: 'order',
          referenceId: orderId,
          reason: `Order cancelled: ${ord.orderNumber} (${ord.invoiceNumber}) — ${cleanReason}`,
          userId: actor.id,
          createdAt: now,
        });
      }
    }

    const paidSoFar = Number(ord.paidAmountPaisa);
    let reversalPayment = null;
    if (paidSoFar > 0) {
      const revPayNum = await nextSequenceCode(tx, 'PAY', 'payments', 'payment_number', {
        shopId: orderShopId,
      });
      const [revPay] = await tx
        .insert(payments)
        .values({
          shopId: orderShopId,
          paymentNumber: revPayNum,
          referenceType: 'order',
          referenceId: orderId,
          orderId,
          customerId: ord.customerId,
          paymentMethod: ord.paymentMethodSummary || 'Cash',
          transactionType: 'payment_reversal',
          entryType: 'reversal',
          amountPaisa: paidSoFar,
          sellerId: ord.sellerId,
          userId: actor.id,
          notes: `Payment reversed due to cancellation of ${ord.invoiceNumber}: ${cleanReason}`,
          receivedAt: now,
          createdAt: now,
        })
        .returning();
      reversalPayment = revPay;
    }

    const totalCogsPaisa = items.reduce(
      (s, i) =>
        s +
        (i.totalCostSnapshotPaisa ||
          calcAmountPaisaForQty(i.unitPurchaseCostPaisa, i.quantity)),
      0
    );

    if (reversalPayment) {
      await postOrderPaymentJournalInTx(tx, {
        shopId: orderShopId,
        paymentId: reversalPayment.id,
        paymentNumber: reversalPayment.paymentNumber,
        orderId,
        invoiceNumber: ord.invoiceNumber,
        paymentMethod: reversalPayment.paymentMethod,
        entryType: reversalPayment.entryType,
        transactionType: reversalPayment.transactionType,
        amountPaisa: reversalPayment.amountPaisa,
        receivedAt: now,
        createdBy: actor.id,
      });
    }

    await postOrderCancellationJournalInTx(tx, {
      shopId: orderShopId,
      orderId,
      orderNumber: ord.orderNumber,
      invoiceNumber: ord.invoiceNumber,
      cancelledAt: now,
      subtotalPaisa: Number(ord.subtotalPaisa),
      discountPaisa: Number(ord.discountPaisa),
      extraChargesPaisa: Number(ord.extraChargesPaisa),
      grandTotalPaisa: Number(ord.grandTotalPaisa),
      totalCogsPaisa,
      reason: cleanReason,
      createdBy: actor.id,
    });

    const [updatedOrder] = await tx
      .update(orders)
      .set({
        orderStatus: 'cancelled',
        paidAmountPaisa: 0,
        paymentStatus: 'unpaid',
        cancelledBy: actor.id,
        cancelledAt: now,
        cancelReason: cleanReason,
        updatedAt: now,
      })
      .where(eq(orders.id, orderId))
      .returning();

    await markInvoiceVoidInTx(tx, orderId);

    await writeAuditLog(
      {
        shopId: orderShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'ORDER_CANCELLED',
        entityType: 'order',
        entityId: orderId,
        previousValues: {
          orderStatus: 'completed',
          paidAmountPaisa: paidSoFar,
        },
        newValues: {
          shopId: orderShopId,
          orderStatus: 'cancelled',
          cancelReason: cleanReason,
          restockedItems: items.map((i) => ({
            productId: i.productId,
            quantity: i.quantity,
          })),
          reversedPaymentPaisa: paidSoFar,
        },
        ipAddress: ipAddress || null,
      },
      tx
    );

    return {
      ok: true as const,
      status: 200 as const,
      order: updatedOrder,
      _restockedProductIds: items.map((i) => i.productId),
    };
  });

    if (txRes.ok) {
      await triggerProductStockEvaluationsSafe(txRes._restockedProductIds);
      return {
        ok: true as const,
        status: txRes.status,
        order: txRes.order,
      };
    }
    return txRes;
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}
