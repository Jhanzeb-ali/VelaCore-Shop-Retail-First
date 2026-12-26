import { eq } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables } from '../../db/runtime.ts';
import { writeAuditLog } from '../security.ts';
import {
  createNotification,
  ensureShopNotificationDefaults,
  evaluateProductStockNotifications,
  notifyOwners,
} from './notification.service.ts';

function formatPkrCompact(paisa: number): string {
  const rupees = paisa / 100;
  return `Rs. ${rupees.toLocaleString('en-PK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

async function resolveShopLabel(
  shopId?: number | null,
  providedName?: string | null
): Promise<{ shopId: number | null; shopName: string | null }> {
  if (!shopId) {
    return { shopId: null, shopName: providedName ?? null };
  }
  if (providedName) {
    return { shopId, shopName: providedName };
  }
  try {
    const db = getRuntimeDb();
    const { shops } = getRuntimeTables();
    const [row] = await db
      .select({ name: shops.name })
      .from(shops)
      .where(eq(shops.id, shopId))
      .limit(1);
    return { shopId, shopName: row?.name ?? `Shop #${shopId}` };
  } catch {
    return { shopId, shopName: `Shop #${shopId}` };
  }
}

export async function triggerProductStockEvaluationsSafe(
  productIds: number[],
  options?: { notifySellers?: boolean }
): Promise<void> {
  const uniqueIds = Array.from(new Set(productIds.filter((id) => Number.isInteger(id) && id > 0)));
  for (const pid of uniqueIds) {
    try {
      await evaluateProductStockNotifications(pid, options);
    } catch (err) {
      console.error(`Non-fatal stock notification evaluation error for product ${pid}:`, err);
    }
  }
}

export async function triggerInventoryAdjustmentNotificationSafe(params: {
  shopId?: number | null;
  shopName?: string | null;
  productId: number;
  productName: string;
  sku: string;
  movementId: number;
  movementType: string;
  quantityChange: number;
  totalCostPaisa: number;
  reason: string;
  batchNumber?: string | null;
  actorRole?: string | null;
  actorUserId?: number | null;
}): Promise<void> {
  try {
    await evaluateProductStockNotifications(params.productId);
    let resolvedShopId = params.shopId ?? null;
    if (!resolvedShopId) {
      const db = getRuntimeDb();
      const { products } = getRuntimeTables();
      const [prod] = await db
        .select({ shopId: products.shopId })
        .from(products)
        .where(eq(products.id, params.productId))
        .limit(1);
      resolvedShopId = prod?.shopId ?? null;
    }
    const shopInfo = await resolveShopLabel(resolvedShopId, params.shopName);
    const shopCfg =
      shopInfo.shopId && shopInfo.shopId > 0
        ? await ensureShopNotificationDefaults(undefined, shopInfo.shopId)
        : { largeAdjustmentThresholdUnits: 20, largeStockLossThresholdPaisa: 500_000 };
    const absQty = Math.abs(params.quantityChange);
    const isLoss = ['damaged', 'expired', 'lost'].includes(params.movementType);
    const isShopkeeperAction = params.actorRole === 'seller';
    const exceedsUnits = absQty >= shopCfg.largeAdjustmentThresholdUnits;
    const exceedsLossCost = isLoss && params.totalCostPaisa >= shopCfg.largeStockLossThresholdPaisa;

    if (exceedsUnits || exceedsLossCost || isShopkeeperAction) {
      let actorLabel = '';
      if (isShopkeeperAction && params.actorUserId) {
        try {
          const db = getRuntimeDb();
          const { users } = getRuntimeTables();
          const [u] = await db
            .select({ fullName: users.fullName, username: users.username })
            .from(users)
            .where(eq(users.id, params.actorUserId))
            .limit(1);
          actorLabel = u ? ` by shopkeeper ${u.fullName || u.username}` : ' by shopkeeper';
        } catch {
          actorLabel = ' by shopkeeper';
        }
      }

      const severity =
        isLoss || params.quantityChange < 0 ? 'critical' : 'warning';
      const directionLabel = params.quantityChange < 0 ? 'Reduction / Write-Off' : 'Stock Added';
      const batchPart = params.batchNumber ? ` (Batch ${params.batchNumber})` : '';
      const branchPrefix = shopInfo.shopName ? `[${shopInfo.shopName}] ` : '';

      const res = await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title: `${branchPrefix}${isShopkeeperAction ? 'Shopkeeper ' : 'Large '}Stock ${directionLabel}: ${params.productName}`,
        message: `${params.movementType.replace(/_/g, ' ')}${actorLabel} on ${params.productName} (${params.sku})${batchPart}: ${
          params.quantityChange > 0 ? '+' : ''
        }${params.quantityChange} unit(s), cost impact ${formatPkrCompact(params.totalCostPaisa)}. Reason: ${params.reason}`,
        notificationType: 'inventory',
        severity,
        relatedEntityType: 'inventory_movement',
        relatedEntityId: params.movementId,
        actionUrl: `/owner/products/${params.productId}`,
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          productId: params.productId,
          sku: params.sku,
          movementId: params.movementId,
          movementType: params.movementType,
          quantityChange: params.quantityChange,
          totalCostPaisa: params.totalCostPaisa,
          actorRole: params.actorRole ?? null,
          actorUserId: params.actorUserId ?? null,
        },
        bypassUserPreference: isShopkeeperAction && params.quantityChange < 0,
        deduplicationKey: `large-inv-adj:m${params.movementId}`,
      }));

      if (res.createdCount > 0) {
        await writeAuditLog({
          shopId: shopInfo.shopId,
          userId: params.actorUserId ?? null,
          userRole: 'system',
          action: 'OWNER_ALERT_NOTIFICATION_TRIGGERED',
          entityType: 'inventory_movement',
          entityId: params.movementId,
          newValues: {
            shopId: shopInfo.shopId,
            alertKind: isShopkeeperAction
              ? 'shopkeeper_inventory_adjustment'
              : 'large_inventory_adjustment',
            quantityChange: params.quantityChange,
            totalCostPaisa: params.totalCostPaisa,
            actorRole: params.actorRole ?? null,
          },
        });
      }
    }
  } catch (err) {
    console.error('Non-fatal inventory adjustment notification error:', err);
  }
}

export async function triggerShopkeeperProductChangeNotificationSafe(params: {
  shopId: number;
  productId: number;
  productName: string;
  sku: string;
  actorUserId: number;
  eventKind: 'PRODUCT_EDITED' | 'IMAGE_REMOVED' | 'BLOCKED_SENSITIVE_EDIT' | 'BLOCKED_ARCHIVE' | 'BLOCKED_STOCK_REDUCTION';
  summary: string;
}): Promise<void> {
  try {
    const db = getRuntimeDb();
    const { users } = getRuntimeTables();
    const [shopInfo, actorRows] = await Promise.all([
      resolveShopLabel(params.shopId, null),
      db
        .select({ fullName: users.fullName, username: users.username })
        .from(users)
        .where(eq(users.id, params.actorUserId))
        .limit(1),
    ]);
    const actorName = actorRows[0]?.fullName || actorRows[0]?.username || `User #${params.actorUserId}`;
    const branchPrefix = shopInfo.shopName ? `[${shopInfo.shopName}] ` : '';
    const isBlocked = params.eventKind.startsWith('BLOCKED_');

    const titleMap: Record<typeof params.eventKind, string> = {
      PRODUCT_EDITED: `${branchPrefix}Shopkeeper Updated Product: ${params.productName}`,
      IMAGE_REMOVED: `${branchPrefix}Shopkeeper Removed Image: ${params.productName}`,
      BLOCKED_SENSITIVE_EDIT: `${branchPrefix}Blocked Price/SKU Change Attempt: ${params.productName}`,
      BLOCKED_ARCHIVE: `${branchPrefix}Blocked Archive/Restore Attempt: ${params.productName}`,
      BLOCKED_STOCK_REDUCTION: `${branchPrefix}Blocked Stock Reduction Attempt: ${params.productName}`,
    };

    await notifyOwners(() => ({
      shopId: shopInfo.shopId,
      title: titleMap[params.eventKind],
      message: `${actorName} on ${params.productName} (${params.sku}): ${params.summary}`,
      notificationType: isBlocked ? 'security' : 'inventory',
      severity: isBlocked ? 'critical' : 'info',
      relatedEntityType: 'product',
      relatedEntityId: params.productId,
      actionUrl: `/owner/products/${params.productId}`,
      metadataJson: {
        shopId: shopInfo.shopId,
        shopName: shopInfo.shopName,
        productId: params.productId,
        sku: params.sku,
        actorUserId: params.actorUserId,
        eventKind: params.eventKind,
      },
      bypassUserPreference: isBlocked,
      deduplicationKey: `sk-prod:${params.eventKind}:p${params.productId}:u${params.actorUserId}:${Date.now()}`,
    }));
  } catch (err) {
    console.error('Non-fatal shopkeeper product notification error:', err);
  }
}

export async function triggerStockCountCompletedNotificationSafe(params: {
  shopId?: number | null;
  shopName?: string | null;
  stockCountId: number;
  countNumber: string;
  adjustmentsApplied: number;
  productIds: number[];
  totalAbsVarianceUnits: number;
  totalLossCostPaisa: number;
}): Promise<void> {
  try {
    await triggerProductStockEvaluationsSafe(params.productIds);
    let resolvedShopId = params.shopId ?? null;
    if (!resolvedShopId) {
      const db = getRuntimeDb();
      const { stockCounts } = getRuntimeTables();
      const [sc] = await db
        .select({ shopId: stockCounts.shopId })
        .from(stockCounts)
        .where(eq(stockCounts.id, params.stockCountId))
        .limit(1);
      resolvedShopId = sc?.shopId ?? null;
    }
    const shopInfo = await resolveShopLabel(resolvedShopId, params.shopName);
    const shopCfg =
      shopInfo.shopId && shopInfo.shopId > 0
        ? await ensureShopNotificationDefaults(undefined, shopInfo.shopId)
        : { largeAdjustmentThresholdUnits: 20, largeStockLossThresholdPaisa: 500_000 };
    const branchPrefix = shopInfo.shopName ? `[${shopInfo.shopName}] ` : '';

    if (
      params.adjustmentsApplied > 0 &&
      (params.totalAbsVarianceUnits >= shopCfg.largeAdjustmentThresholdUnits ||
        params.totalLossCostPaisa >= shopCfg.largeStockLossThresholdPaisa ||
        params.adjustmentsApplied >= 3)
    ) {
      await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title: `${branchPrefix}Stock Count Discrepancy Recorded: ${params.countNumber}`,
        message: `Stock count ${params.countNumber} applied ${params.adjustmentsApplied} variance adjustment(s) totaling ${params.totalAbsVarianceUnits} unit(s) (cost impact: ${formatPkrCompact(
          params.totalLossCostPaisa
        )}).`,
        notificationType: 'inventory',
        severity: params.totalLossCostPaisa >= shopCfg.largeStockLossThresholdPaisa ? 'critical' : 'warning',
        relatedEntityType: 'stock_count',
        relatedEntityId: params.stockCountId,
        actionUrl: '/owner/inventory/stock-counts',
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          stockCountId: params.stockCountId,
          countNumber: params.countNumber,
          adjustmentsApplied: params.adjustmentsApplied,
          totalAbsVarianceUnits: params.totalAbsVarianceUnits,
          totalLossCostPaisa: params.totalLossCostPaisa,
        },
        deduplicationKey: `stock-count-variance:${params.stockCountId}`,
      }));
    }
  } catch (err) {
    console.error('Non-fatal stock count notification error:', err);
  }
}

export async function triggerReturnCreatedNotificationSafe(params: {
  shopId?: number | null;
  shopName?: string | null;
  returnId: number;
  returnNumber: string;
  invoiceNumber: string;
  sellerId: number;
  totalRefundPaisa: number;
  refundedAmountPaisa: number;
  refundStatus: string;
  flaggedForReview: boolean;
  flagReason?: string | null;
  productIds: number[];
}): Promise<void> {
  try {
    await triggerProductStockEvaluationsSafe(params.productIds);
    let resolvedShopId = params.shopId ?? null;
    if (!resolvedShopId) {
      const db = getRuntimeDb();
      const { returns } = getRuntimeTables();
      const [ret] = await db
        .select({ shopId: returns.shopId })
        .from(returns)
        .where(eq(returns.id, params.returnId))
        .limit(1);
      resolvedShopId = ret?.shopId ?? null;
    }
    const shopInfo = await resolveShopLabel(resolvedShopId, params.shopName);
    const branchPrefix = shopInfo.shopName ? `[${shopInfo.shopName}] ` : '';

    if (params.flaggedForReview) {
      await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title: `${branchPrefix}Flagged Return Requires Review: ${params.returnNumber}`,
        message: `Return ${params.returnNumber} for invoice ${params.invoiceNumber} (${formatPkrCompact(
          params.totalRefundPaisa
        )}) was flagged: ${params.flagReason || 'Repeated or high-value return pattern detected.'}`,
        notificationType: 'returns',
        severity: 'warning',
        relatedEntityType: 'return',
        relatedEntityId: params.returnId,
        actionUrl: `/owner/returns/${params.returnId}`,
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          returnId: params.returnId,
          returnNumber: params.returnNumber,
          invoiceNumber: params.invoiceNumber,
          totalRefundPaisa: params.totalRefundPaisa,
          flaggedForReview: true,
        },
        deduplicationKey: `return-flagged:r${params.returnId}`,
      }));
    }

    const remainingPaisa = Math.max(0, params.totalRefundPaisa - params.refundedAmountPaisa);
    if ((params.refundStatus === 'pending' || params.refundStatus === 'partial') && remainingPaisa > 0) {
      await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title: `${branchPrefix}Return Created With ${params.refundStatus === 'partial' ? 'Partial' : 'Pending'} Refund: ${params.returnNumber}`,
        message: `Return ${params.returnNumber} (${params.invoiceNumber}) has ${formatPkrCompact(
          remainingPaisa
        )} refund awaiting completion.`,
        notificationType: 'returns',
        severity: 'info',
        relatedEntityType: 'return',
        relatedEntityId: params.returnId,
        actionUrl: `/owner/returns/${params.returnId}`,
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          returnId: params.returnId,
          returnNumber: params.returnNumber,
          remainingPaisa,
          refundStatus: params.refundStatus,
        },
        deduplicationKey: `return-open-refund:r${params.returnId}`,
      }));
    }
  } catch (err) {
    console.error('Non-fatal return notification error:', err);
  }
}

export async function triggerSecurityEventNotificationSafe(
  event:
    | {
        kind: 'LOGIN_FAILED_BURST' | 'LOGIN_LOCKED';
        userId: number;
        username: string;
        userRole: string;
        shopId?: number | null;
        shopName?: string | null;
        attempts: number;
        ipAddress?: string | null;
      }
    | {
        kind: 'PASSWORD_CHANGED';
        userId: number;
        username: string;
        userRole: 'owner' | 'seller';
        shopId?: number | null;
      }
    | {
        kind: 'SELLER_CREATED' | 'SELLER_DEACTIVATED' | 'SELLER_REACTIVATED' | 'SELLER_PASSWORD_RESET';
        sellerId: number;
        sellerUsername: string;
        sellerFullName: string;
        shopId?: number | null;
        shopName?: string | null;
        actorId: number;
      }
): Promise<void> {
  try {
    let resolvedShopId: number | null = event.shopId ?? null;
    if (!resolvedShopId) {
      const targetUserId = 'sellerId' in event ? event.sellerId : event.userId;
      const db = getRuntimeDb();
      const { users } = getRuntimeTables();
      const [u] = await db
        .select({ assignedShopId: users.assignedShopId })
        .from(users)
        .where(eq(users.id, targetUserId))
        .limit(1);
      resolvedShopId = u?.assignedShopId ?? null;
    }

    const shopInfo = await resolveShopLabel(
      resolvedShopId,
      'shopName' in event ? event.shopName : null
    );
    const branchPrefix = shopInfo.shopName ? `[${shopInfo.shopName}] ` : '';

    if (event.kind === 'LOGIN_FAILED_BURST' || event.kind === 'LOGIN_LOCKED') {
      const isLocked = event.kind === 'LOGIN_LOCKED';
      const roleDisplay = event.userRole === 'seller' ? 'Shopkeeper' : event.userRole;
      const title = isLocked
        ? `${branchPrefix}Security Alert: Account Temporarily Locked (${event.username})`
        : `${branchPrefix}Security Alert: Repeated Failed Logins (${event.username})`;
      const message = isLocked
        ? `Account "${event.username}" (${roleDisplay}) has been temporarily locked after ${event.attempts} consecutive failed login attempts.`
        : `Account "${event.username}" (${roleDisplay}) recorded ${event.attempts} consecutive failed login attempts.`;

      await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title,
        message,
        notificationType: 'security',
        severity: isLocked ? 'critical' : 'warning',
        relatedEntityType: 'user',
        relatedEntityId: event.userId,
        actionUrl: '/owner/activity-logs',
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          eventKind: event.kind,
          targetUserId: event.userId,
          username: event.username,
          attempts: event.attempts,
        },
        bypassUserPreference: true,
        deduplicationKey: `sec:${event.kind}:u${event.userId}:${Math.floor(Date.now() / 60_000)}`,
      }));

      if (isLocked) {
        await createNotification({
          recipientUserId: event.userId,
          shopId: shopInfo.shopId,
          title: 'Account Temporarily Locked',
          message:
            'Multiple failed sign-in attempts temporarily locked your account for 15 minutes. Contact the owner if this was not you.',
          notificationType: 'security',
          severity: 'critical',
          relatedEntityType: 'user',
          relatedEntityId: event.userId,
          actionUrl: event.userRole === 'owner' ? '/owner/account/password' : '/seller/account/password',
          bypassUserPreference: true,
          deduplicationKey: `sec:self-lock:u${event.userId}:${Math.floor(Date.now() / 60_000)}`,
        });
      }
      return;
    }

    if (event.kind === 'PASSWORD_CHANGED') {
      await createNotification({
        recipientUserId: event.userId,
        shopId: shopInfo.shopId,
        title: 'Password Updated',
        message: `Password for account "${event.username}" was changed and other active sessions were signed out.`,
        notificationType: 'security',
        severity: 'info',
        relatedEntityType: 'user',
        relatedEntityId: event.userId,
        actionUrl: event.userRole === 'owner' ? '/owner/account/password' : '/seller/account/password',
        bypassUserPreference: true,
        deduplicationKey: `sec:pw-chg:u${event.userId}:${Date.now()}`,
      });
      return;
    }

    if (event.kind === 'SELLER_CREATED') {
      await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title: `${branchPrefix}Shopkeeper Account Created: ${event.sellerUsername}`,
        message: `A new shopkeeper account "${event.sellerUsername}" (${event.sellerFullName}) was provisioned.`,
        notificationType: 'security',
        severity: 'info',
        relatedEntityType: 'user',
        relatedEntityId: event.sellerId,
        actionUrl: '/owner/sellers',
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          sellerId: event.sellerId,
        },
        bypassUserPreference: true,
        deduplicationKey: `sec:seller-created:u${event.sellerId}`,
      }));
      return;
    }

    if (
      event.kind === 'SELLER_DEACTIVATED' ||
      event.kind === 'SELLER_REACTIVATED' ||
      event.kind === 'SELLER_PASSWORD_RESET'
    ) {
      const label =
        event.kind === 'SELLER_DEACTIVATED'
          ? 'Deactivated'
          : event.kind === 'SELLER_REACTIVATED'
          ? 'Reactivated'
          : 'Temporary Password Reset';
      const severity = event.kind === 'SELLER_DEACTIVATED' ? 'warning' : 'info';

      await notifyOwners(() => ({
        shopId: shopInfo.shopId,
        title: `${branchPrefix}Shopkeeper Account ${label}: ${event.sellerUsername}`,
        message: `Account "${event.sellerUsername}" (${event.sellerFullName}) status updated (${label}).`,
        notificationType: 'security',
        severity,
        relatedEntityType: 'user',
        relatedEntityId: event.sellerId,
        actionUrl: '/owner/sellers',
        metadataJson: {
          shopId: shopInfo.shopId,
          shopName: shopInfo.shopName,
          sellerId: event.sellerId,
        },
        bypassUserPreference: true,
        deduplicationKey: `sec:${event.kind}:u${event.sellerId}:${Date.now()}`,
      }));

      if (event.kind === 'SELLER_REACTIVATED' || event.kind === 'SELLER_PASSWORD_RESET') {
        await createNotification({
          recipientUserId: event.sellerId,
          shopId: shopInfo.shopId,
          title:
            event.kind === 'SELLER_REACTIVATED'
              ? 'Account Reactivated'
              : 'Password Reset By Owner',
          message:
            event.kind === 'SELLER_REACTIVATED'
              ? 'Your shopkeeper account has been reactivated by the owner.'
              : 'Your temporary password was reset by the owner. You will be prompted to set a new password upon sign-in.',
          notificationType: 'security',
          severity: 'info',
          relatedEntityType: 'user',
          relatedEntityId: event.sellerId,
          actionUrl: '/seller/account/password',
          bypassUserPreference: true,
          deduplicationKey: `sec:target-${event.kind}:u${event.sellerId}:${Date.now()}`,
        });
      }
    }
  } catch (err) {
    console.error('Non-fatal security notification error:', err);
  }
}
