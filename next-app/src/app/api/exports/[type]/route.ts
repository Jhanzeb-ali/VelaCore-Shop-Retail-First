import type { NextRequest } from 'next/server';
import { and, desc, eq, gte, inArray, lte, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { toDateValue } from '@velacore/db/dialect.ts';
import { getRuntimeDb, getRuntimeTables } from '@velacore/db/runtime.ts';
import { getDateRangeBounds } from '@velacore/server/format.ts';
import { sanitizeCsvCell, writeAuditLog } from '@velacore/server/security.ts';
import {
  getExpirySummaryAndList,
  getReorderSuggestions,
  listBatches,
} from '@velacore/server/services/batch.service.ts';
import { listCustomersWithStats } from '@velacore/server/services/customer.service.ts';
import { listStockCounts } from '@velacore/server/services/stock-count.service.ts';
import { getSupplierReports, listSuppliers } from '@velacore/server/services/supplier.service.ts';
import {
  apiError,
  authenticateRequest,
  binaryResponse,
  getClientIp,
  handleApiError,
  resolveRouteShopScope,
} from '../../../../lib/api/index.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 45;

function scopeCond(col: AnyColumn, shopId: number | null, shopIds: number[] | null): SQL | undefined {
  if (shopId) return eq(col, shopId);
  if (shopIds && shopIds.length > 0) return inArray(col, shopIds);
  return undefined;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(sanitizeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(r.map(sanitizeCsvCell).join(','));
  }
  return lines.join('\n');
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ type: string }> }
) {
  try {
    const auth = await authenticateRequest(req, {
      checkCsrf: false,
      ownerOnly: true,
      permission: 'backups:export',
    });
    if (!auth.ok) return auth.response;

    const scope = await resolveRouteShopScope(req, auth.auth);
    const { type } = await params;
    const sp = req.nextUrl.searchParams;

    const q = sp.get('q') ?? undefined;
    const statusParam = sp.get('status') ?? 'all';
    const cityParam = sp.get('city') ?? undefined;
    const rawBalance = sp.get('balanceStatus');
    const balanceParam =
      rawBalance === 'has_balance' || rawBalance === 'clear' ? rawBalance : 'all';
    const preset = sp.get('preset') ?? 'this_year';
    const startParam = sp.get('start') ?? undefined;
    const endParam = sp.get('end') ?? undefined;
    const customerIdParam = sp.get('customerId') ? Number(sp.get('customerId')) : undefined;
    const supplierIdParam = sp.get('supplierId') ? Number(sp.get('supplierId')) : undefined;
    const rawPurchaseStatus = sp.get('purchaseStatus');
    const purchaseStatusParam =
      rawPurchaseStatus === 'draft' ||
      rawPurchaseStatus === 'received' ||
      rawPurchaseStatus === 'cancelled'
        ? rawPurchaseStatus
        : 'all';

    let csv = '';
    const filename = `velacore-${type.replace(/_/g, '-')}.csv`;
    let auditCrmExport = false;

    const db = getRuntimeDb();
    const {
      customers,
      expenses,
      inventoryMovements,
      orders,
      products,
      returns,
      users,
    } = getRuntimeTables();

    const prodShop = scopeCond(products.shopId, scope.shopId, scope.shopIds);
    const movShop = scopeCond(inventoryMovements.shopId, scope.shopId, scope.shopIds);
    const ordShop = scopeCond(orders.shopId, scope.shopId, scope.shopIds);
    const retShop = scopeCond(returns.shopId, scope.shopId, scope.shopIds);
    const expShop = scopeCond(expenses.shopId, scope.shopId, scope.shopIds);

    if (type === 'products') {
      const rows = await db.select().from(products).where(prodShop);
      csv = toCsv(
        ['ID', 'SKU', 'Barcode', 'Name', 'Brand', 'Unit', 'Purchase (PKR)', 'Selling (PKR)', 'Qty', 'Min Stock', 'Status'],
        rows.map((p) => [
          p.id,
          p.sku,
          p.barcode || '',
          p.name,
          p.brand || '',
          p.unit,
          (p.purchasePricePaisa / 100).toFixed(2),
          (p.sellingPricePaisa / 100).toFixed(2),
          p.currentQty,
          p.minStockLevel,
          p.status,
        ])
      );
    } else if (type === 'inventory') {
      const rows = await db
        .select({
          id: inventoryMovements.id,
          productName: products.name,
          sku: products.sku,
          movementType: inventoryMovements.movementType,
          quantityChange: inventoryMovements.quantityChange,
          previousQty: inventoryMovements.previousQty,
          newQty: inventoryMovements.newQty,
          reason: inventoryMovements.reason,
          createdAt: inventoryMovements.createdAt,
        })
        .from(inventoryMovements)
        .innerJoin(products, eq(inventoryMovements.productId, products.id))
        .where(movShop)
        .orderBy(desc(inventoryMovements.createdAt));

      csv = toCsv(
        ['Movement ID', 'Product', 'SKU', 'Type', 'Delta', 'Previous Qty', 'New Qty', 'Reason', 'Timestamp'],
        rows.map((m) => [
          m.id,
          m.productName,
          m.sku,
          m.movementType,
          m.quantityChange,
          m.previousQty,
          m.newQty,
          m.reason,
          toDateValue(m.createdAt).toISOString(),
        ])
      );
    } else if (type === 'orders') {
      const rows = await db
        .select({
          orderNumber: orders.orderNumber,
          invoiceNumber: orders.invoiceNumber,
          customerName: customers.name,
          sellerName: users.fullName,
          grandTotalPaisa: orders.grandTotalPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          paymentStatus: orders.paymentStatus,
          returnStatus: orders.returnStatus,
          orderStatus: orders.orderStatus,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .innerJoin(users, eq(orders.sellerId, users.id))
        .where(ordShop)
        .orderBy(desc(orders.createdAt));

      csv = toCsv(
        ['Order ID', 'Invoice', 'Customer', 'Seller', 'Original (PKR)', 'Returned (PKR)', 'Net (PKR)', 'Paid (PKR)', 'Payment Status', 'Return Status', 'Order Status', 'Date'],
        rows.map((o) => [
          o.orderNumber,
          o.invoiceNumber,
          o.customerName,
          o.sellerName,
          (o.grandTotalPaisa / 100).toFixed(2),
          (o.returnedAmountPaisa / 100).toFixed(2),
          ((o.grandTotalPaisa - o.returnedAmountPaisa) / 100).toFixed(2),
          (o.paidAmountPaisa / 100).toFixed(2),
          o.paymentStatus,
          o.returnStatus,
          o.orderStatus,
          o.createdAt.toISOString(),
        ])
      );
    } else if (type === 'returns') {
      const rows = await db
        .select({
          returnNumber: returns.returnNumber,
          invoiceNumber: returns.invoiceNumber,
          sellerName: users.fullName,
          customerName: customers.name,
          reason: returns.reason,
          reasonNote: returns.reasonNote,
          refundStatus: returns.refundStatus,
          refundMethod: returns.refundMethod,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          flaggedForReview: returns.flaggedForReview,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .innerJoin(users, eq(returns.sellerId, users.id))
        .innerJoin(customers, eq(returns.customerId, customers.id))
        .where(retShop)
        .orderBy(desc(returns.createdAt));

      csv = toCsv(
        [
          'Return ID',
          'Invoice',
          'Seller',
          'Customer',
          'Reason',
          'Reason Note',
          'Refund Status',
          'Refund Method',
          'Return Value (PKR)',
          'Refunded (PKR)',
          'Remaining (PKR)',
          'Flagged',
          'Timestamp',
        ],
        rows.map((r) => [
          r.returnNumber,
          r.invoiceNumber,
          r.sellerName,
          r.customerName,
          r.reason,
          r.reasonNote || '',
          r.refundStatus,
          r.refundMethod,
          (r.totalRefundPaisa / 100).toFixed(2),
          (r.refundedAmountPaisa / 100).toFixed(2),
          (Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa) / 100).toFixed(2),
          r.flaggedForReview ? 'Yes' : 'No',
          r.createdAt.toISOString(),
        ])
      );
    } else if (type === 'customers' || type === 'customer_balances') {
      auditCrmExport = true;
      const custStatus = statusParam === 'active' || statusParam === 'inactive' ? statusParam : 'all';
      const effectiveBalance = type === 'customer_balances' && balanceParam === 'all' ? 'has_balance' : balanceParam;
      const resData = await listCustomersWithStats(
        { id: auth.auth.user.id, role: 'owner', shopId: scope.shopId },
        {
          q,
          status: custStatus,
          city: cityParam,
          balanceStatus: effectiveBalance,
          shopId: scope.shopId,
          shopIds: scope.shopIds,
          page: 1,
          pageSize: 200,
        }
      );
      csv = toCsv(
        [
          'Customer Code',
          'Name',
          'Phone',
          'Alternate Phone',
          'Email',
          'City',
          'Address',
          'Status',
          'Walk-in',
          'Orders',
          'Total Purchases (PKR)',
          'Returns (PKR)',
          'Net Purchases (PKR)',
          'Total Paid (PKR)',
          'Outstanding Balance (PKR)',
          'Store Credit (PKR)',
          'Last Purchase',
          'Notes',
        ],
        resData.customers.map((c) => [
          c.customerCode || '',
          c.name,
          c.phone || '',
          c.alternatePhone || '',
          c.email || '',
          c.city || '',
          c.address || '',
          c.status,
          c.isWalkIn ? 'Yes' : 'No',
          c.orderCount,
          (c.totalPurchasesPaisa / 100).toFixed(2),
          (c.totalReturnsPaisa / 100).toFixed(2),
          (c.netPurchasesPaisa / 100).toFixed(2),
          (c.totalPaidPaisa / 100).toFixed(2),
          (c.outstandingBalancePaisa / 100).toFixed(2),
          (c.storeCreditPaisa / 100).toFixed(2),
          c.lastPurchaseDate ? c.lastPurchaseDate.toISOString() : '',
          c.notes || '',
        ])
      );
    } else if (type === 'customer_purchases') {
      auditCrmExport = true;
      const bounds = getDateRangeBounds(preset, startParam, endParam);
      const conditions = [gte(orders.soldAt, bounds.start), lte(orders.soldAt, bounds.end)];
      if (ordShop) conditions.push(ordShop);
      if (customerIdParam && Number.isInteger(customerIdParam)) {
        conditions.push(eq(orders.customerId, customerIdParam));
      }
      const rows = await db
        .select({
          orderNumber: orders.orderNumber,
          invoiceNumber: orders.invoiceNumber,
          customerCode: customers.customerCode,
          customerName: sql<string>`coalesce(${orders.customerNameSnapshot}, ${customers.name})`,
          customerPhone: sql<string | null>`coalesce(${orders.customerPhoneSnapshot}, ${customers.phone})`,
          customerCity: customers.city,
          sellerName: users.fullName,
          subtotalPaisa: orders.subtotalPaisa,
          discountPaisa: orders.discountPaisa,
          extraChargesPaisa: orders.extraChargesPaisa,
          grandTotalPaisa: orders.grandTotalPaisa,
          returnedAmountPaisa: orders.returnedAmountPaisa,
          paidAmountPaisa: orders.paidAmountPaisa,
          paymentStatus: orders.paymentStatus,
          orderStatus: orders.orderStatus,
          soldAt: orders.soldAt,
        })
        .from(orders)
        .innerJoin(customers, eq(orders.customerId, customers.id))
        .innerJoin(users, eq(orders.sellerId, users.id))
        .where(and(...conditions))
        .orderBy(desc(orders.soldAt));

      const filteredRows = rows.filter((r) =>
        cityParam ? (r.customerCity || '').trim().toLowerCase() === cityParam.trim().toLowerCase() : true
      );

      csv = toCsv(
        [
          'Order Number',
          'Invoice Number',
          'Customer Code',
          'Customer Name',
          'Phone',
          'City',
          'Seller',
          'Subtotal (PKR)',
          'Discount (PKR)',
          'Extra Charges (PKR)',
          'Grand Total (PKR)',
          'Returned (PKR)',
          'Net Total (PKR)',
          'Paid (PKR)',
          'Payment Status',
          'Order Status',
          'Sold At',
        ],
        filteredRows.map((o) => [
          o.orderNumber,
          o.invoiceNumber,
          o.customerCode || '',
          o.customerName,
          o.customerPhone || '',
          o.customerCity || '',
          o.sellerName,
          (o.subtotalPaisa / 100).toFixed(2),
          (o.discountPaisa / 100).toFixed(2),
          (o.extraChargesPaisa / 100).toFixed(2),
          (o.grandTotalPaisa / 100).toFixed(2),
          (o.returnedAmountPaisa / 100).toFixed(2),
          (Math.max(0, o.grandTotalPaisa - o.returnedAmountPaisa) / 100).toFixed(2),
          (o.paidAmountPaisa / 100).toFixed(2),
          o.paymentStatus,
          o.orderStatus,
          o.soldAt.toISOString(),
        ])
      );
    } else if (type === 'customer_returns') {
      auditCrmExport = true;
      const bounds = getDateRangeBounds(preset, startParam, endParam);
      const conditions = [gte(returns.createdAt, bounds.start), lte(returns.createdAt, bounds.end)];
      if (retShop) conditions.push(retShop);
      if (customerIdParam && Number.isInteger(customerIdParam)) {
        conditions.push(eq(returns.customerId, customerIdParam));
      }
      const rows = await db
        .select({
          returnNumber: returns.returnNumber,
          invoiceNumber: returns.invoiceNumber,
          customerCode: customers.customerCode,
          customerName: customers.name,
          customerPhone: customers.phone,
          sellerName: users.fullName,
          reason: returns.reason,
          reasonNote: returns.reasonNote,
          refundMethod: returns.refundMethod,
          refundStatus: returns.refundStatus,
          totalRefundPaisa: returns.totalRefundPaisa,
          refundedAmountPaisa: returns.refundedAmountPaisa,
          createdAt: returns.createdAt,
        })
        .from(returns)
        .innerJoin(customers, eq(returns.customerId, customers.id))
        .innerJoin(users, eq(returns.sellerId, users.id))
        .where(and(...conditions))
        .orderBy(desc(returns.createdAt));

      csv = toCsv(
        [
          'Return Number',
          'Invoice Number',
          'Customer Code',
          'Customer Name',
          'Phone',
          'Seller',
          'Reason',
          'Reason Note',
          'Refund Method',
          'Refund Status',
          'Return Value (PKR)',
          'Refunded (PKR)',
          'Remaining Refund (PKR)',
          'Date',
        ],
        rows.map((r) => [
          r.returnNumber,
          r.invoiceNumber,
          r.customerCode || '',
          r.customerName,
          r.customerPhone || '',
          r.sellerName,
          r.reason,
          r.reasonNote || '',
          r.refundMethod,
          r.refundStatus,
          (r.totalRefundPaisa / 100).toFixed(2),
          (r.refundedAmountPaisa / 100).toFixed(2),
          (Math.max(0, r.totalRefundPaisa - r.refundedAmountPaisa) / 100).toFixed(2),
          r.createdAt.toISOString(),
        ])
      );
    } else if (type === 'suppliers' || type === 'supplier_balances') {
      auditCrmExport = true;
      const supStatus =
        statusParam === 'active' || statusParam === 'inactive' || statusParam === 'archived'
          ? statusParam
          : 'all';
      const effectiveBalance = type === 'supplier_balances' && balanceParam === 'all' ? 'has_balance' : balanceParam;
      const resData = await listSuppliers({
        q,
        status: supStatus,
        city: cityParam,
        balanceStatus: effectiveBalance,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
        page: 1,
        pageSize: 200,
      });
      csv = toCsv(
        [
          'Supplier Code',
          'Name',
          'Contact Person',
          'Phone',
          'Alternate Phone',
          'Email',
          'City',
          'Tax / NTN',
          'Address',
          'Status',
          'Purchase Orders',
          'Received Orders',
          'Total Purchased (PKR)',
          'Total Paid (PKR)',
          'Outstanding Payable (PKR)',
          'Last Purchase',
          'Notes',
        ],
        resData.suppliers.map((s) => [
          s.supplierCode || '',
          s.name,
          s.contactPerson || '',
          s.phone || '',
          s.alternatePhone || '',
          s.email || '',
          s.city || '',
          s.taxRegistrationNumber || '',
          s.address || '',
          s.status,
          s.purchaseCount,
          s.receivedCount,
          (s.totalPurchasedPaisa / 100).toFixed(2),
          (s.totalPaidPaisa / 100).toFixed(2),
          (s.outstandingBalancePaisa / 100).toFixed(2),
          s.lastPurchaseDate ? s.lastPurchaseDate.toISOString() : '',
          s.notes || '',
        ])
      );
    } else if (type === 'supplier_purchases') {
      auditCrmExport = true;
      const report = await getSupplierReports({
        preset,
        start: startParam,
        end: endParam,
        supplierId: supplierIdParam && Number.isInteger(supplierIdParam) ? supplierIdParam : undefined,
        purchaseStatus: purchaseStatusParam,
        balanceStatus: balanceParam,
        status:
          statusParam === 'active' || statusParam === 'inactive' || statusParam === 'archived'
            ? statusParam
            : 'all',
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'Purchase Number',
          'Supplier Invoice #',
          'Supplier Name',
          'Purchase Date',
          'Purchase Status',
          'Payment Status',
          'Items',
          'Units',
          'Total Amount (PKR)',
          'Paid Amount (PKR)',
          'Remaining Payable (PKR)',
        ],
        report.recentPurchases.map((p) => [
          p.purchaseNumber,
          p.supplierInvoiceNumber || '',
          p.supplierName || '',
          p.purchaseDate.toISOString(),
          p.purchaseStatus,
          p.paymentStatus,
          p.itemCount,
          p.unitCount,
          (p.totalAmountPaisa / 100).toFixed(2),
          (p.paidAmountPaisa / 100).toFixed(2),
          (p.remainingBalancePaisa / 100).toFixed(2),
        ])
      );
    } else if (type === 'supplier_payments') {
      auditCrmExport = true;
      const report = await getSupplierReports({
        preset,
        start: startParam,
        end: endParam,
        supplierId: supplierIdParam && Number.isInteger(supplierIdParam) ? supplierIdParam : undefined,
        purchaseStatus: purchaseStatusParam,
        balanceStatus: balanceParam,
        status:
          statusParam === 'active' || statusParam === 'inactive' || statusParam === 'archived'
            ? statusParam
            : 'all',
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'Payment Number',
          'Purchase Number',
          'Supplier Name',
          'Entry Type',
          'Payment Method',
          'Reference #',
          'Amount (PKR)',
          'Paid At',
        ],
        report.recentPayments.map((pay) => [
          pay.paymentNumber,
          pay.purchaseNumber,
          pay.supplierName || '',
          pay.entryType,
          pay.paymentMethod,
          pay.referenceNumber || '',
          (pay.amountPaisa / 100).toFixed(2),
          pay.paidAt.toISOString(),
        ])
      );
    } else if (type === 'inventory_batches') {
      const resData = await listBatches({
        q,
        status: statusParam || 'all',
        expiryWindow: 'all',
        page: 1,
        pageSize: 500,
        role: 'owner',
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'Batch Number',
          'SKU',
          'Product',
          'Supplier',
          'Purchase #',
          'Mfg Date',
          'Expiry Date',
          'Effective Status',
          'Initial Qty',
          'Remaining Qty',
          'Unit Cost (PKR)',
          'Remaining Value (PKR)',
          'Written Off Qty',
          'Legacy',
        ],
        resData.batches.map((b) => [
          b.batchNumber,
          b.sku,
          b.productName,
          ('supplierName' in b && b.supplierName) || '',
          ('purchaseNumber' in b && b.purchaseNumber) || '',
          b.manufacturingDate || '',
          b.expiryDate || '',
          b.effectiveStatus,
          b.initialQuantity,
          b.remainingQuantity,
          'unitCostSnapshotPaisa' in b ? (Number(b.unitCostSnapshotPaisa || 0) / 100).toFixed(2) : '0.00',
          'remainingCostValuePaisa' in b ? (Number(b.remainingCostValuePaisa || 0) / 100).toFixed(2) : '0.00',
          b.writtenOffQty,
          b.isLegacy ? 'Yes' : 'No',
        ])
      );
    } else if (type === 'inventory_expiry') {
      const winRaw = sp.get('window') ?? 'all';
      const win =
        winRaw === 'expired' || winRaw === '7' || winRaw === '30' || winRaw === '60' || winRaw === '90' || winRaw === 'missing'
          ? winRaw
          : 'all';
      const expRes = await getExpirySummaryAndList({
        window: win,
        q,
        status: 'non_depleted',
        page: 1,
        pageSize: 500,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'Batch Number',
          'SKU',
          'Product',
          'Category',
          'Supplier',
          'Expiry Date',
          'Days Until Expiry',
          'Status',
          'Remaining Qty',
          'Unit Cost (PKR)',
          'At-Risk Value (PKR)',
        ],
        expRes.items.map((b) => [
          b.batchNumber,
          b.sku,
          b.productName,
          b.categoryName || '',
          ('supplierName' in b && b.supplierName) || '',
          b.expiryDate || '',
          b.daysUntilExpiry ?? '',
          b.effectiveStatus,
          b.remainingQuantity,
          'unitCostSnapshotPaisa' in b ? (Number(b.unitCostSnapshotPaisa || 0) / 100).toFixed(2) : '0.00',
          'remainingCostValuePaisa' in b ? (Number(b.remainingCostValuePaisa || 0) / 100).toFixed(2) : '0.00',
        ])
      );
    } else if (type === 'reorder_suggestions') {
      const urgRaw = sp.get('urgency') ?? 'all';
      const urgency =
        urgRaw === 'out_of_stock' || urgRaw === 'low_stock' || urgRaw === 'below_target' ? urgRaw : 'all';
      const reRes = await getReorderSuggestions({
        q,
        urgency,
        role: auth.auth.user.role,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'SKU',
          'Product',
          'Category',
          'Saleable Qty',
          'On-Hand Qty',
          'Expired Qty',
          'Quarantined Qty',
          'Min Stock',
          'Target Stock',
          'Suggested Order Qty',
          'Urgency',
          'Preferred Supplier',
          'Ref Unit Cost (PKR)',
          'Est Order Cost (PKR)',
        ],
        reRes.suggestions.map((s) => [
          s.sku,
          s.name,
          s.categoryName || '',
          s.saleableQty,
          s.onHandQty,
          s.expiredOnHandQty,
          s.quarantinedQty,
          s.minStockLevel,
          s.targetStockLevel,
          s.suggestedOrderQty,
          s.urgency,
          s.preferredSupplierName || '',
          'referenceUnitCostPaisa' in s
            ? (Number(s.referenceUnitCostPaisa || 0) / 100).toFixed(2)
            : '0.00',
          'estimatedLineCostPaisa' in s
            ? (Number(s.estimatedLineCostPaisa || 0) / 100).toFixed(2)
            : '0.00',
        ])
      );
    } else if (type === 'stock_counts') {
      const scRes = await listStockCounts({
        status: statusParam || 'all',
        page: 1,
        pageSize: 200,
        shopId: scope.shopId,
        shopIds: scope.shopIds,
      });
      csv = toCsv(
        [
          'Count Number',
          'Status',
          'Scope',
          'Category',
          'Started By',
          'Started At',
          'Completed At',
          'Total Lines',
          'Counted Lines',
          'Variance Lines',
          'Net Variance Qty',
        ],
        scRes.stockCounts.map((c) => [
          c.countNumber,
          c.status,
          c.scopeType,
          c.categoryName || '',
          c.startedByName || '',
          c.startedAt.toISOString(),
          c.completedAt ? c.completedAt.toISOString() : '',
          c.totalLines,
          c.countedLines,
          c.varianceLines,
          c.netVarianceQty,
        ])
      );
    } else if (type === 'financial') {
      const rows = await db
        .select()
        .from(expenses)
        .where(expShop ? and(eq(expenses.status, 'posted'), expShop) : eq(expenses.status, 'posted'))
        .orderBy(desc(expenses.expenseDate));
      csv = toCsv(
        ['Expense ID', 'Category', 'Description', 'Amount (PKR)', 'Paid (PKR)', 'Paid Status', 'Payment Method', 'Date'],
        rows.map((e) => [
          e.expenseNumber,
          e.category,
          e.description,
          (e.amountPaisa / 100).toFixed(2),
          (e.paidAmountPaisa / 100).toFixed(2),
          e.paidStatus,
          e.paymentMethod,
          e.expenseDate.toISOString(),
        ])
      );
    } else {
      return apiError(400, 'BAD_REQUEST', 'Unsupported export type', 'legacy', {
        omitCodeInLegacy: true,
      });
    }

    if (auditCrmExport) {
      await writeAuditLog({
        shopId: scope.shopId ?? null,
        userId: auth.auth.user.id,
        userRole: auth.auth.user.role,
        action: 'CRM_EXPORT_GENERATED',
        entityType: 'export',
        entityId: type,
        newValues: {
          exportType: type,
          filters: { q, status: statusParam, city: cityParam, balanceStatus: balanceParam, preset },
        },
        ipAddress: getClientIp(req),
      });
    }

    return binaryResponse(csv, 'text/csv; charset=utf-8', {
      disposition: 'attachment',
      filename,
      cacheControl: 'no-store',
    });
  } catch (error) {
    return handleApiError('Next.js GET /api/exports/[type] error:', error, {
      fallbackMessage: 'Failed to generate CSV export',
      style: 'legacy',
      omitCodeInLegacy: true,
    });
  }
}
