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
  productId: number;
  productName: string;
  sku: string;
  movementId: number;
  movementType: string;
  quantityChange: number;
  totalCostPaisa: number;
  reason: string;
  batchNumber?: string | null;
}): Promise<void> {
  try {
    await evaluateProductStockNotifications(params.productId);
    const shopCfg = await ensureShopNotificationDefaults();
    const absQty = Math.abs(params.quantityChange);
    const isLoss = ['damaged', 'expired', 'lost'].includes(params.movementType);
    const exceedsUnits = absQty >= shopCfg.largeAdjustmentThresholdUnits;
    const exceedsLossCost = isLoss && params.totalCostPaisa >= shopCfg.largeStockLossThresholdPaisa;

    if (exceedsUnits || exceedsLossCost) {
      const severity = isLoss || params.quantityChange < 0 ? 'critical' : 'warning';
      const directionLabel = params.quantityChange < 0 ? 'Reduction / Write-Off' : 'Increase';
      const batchPart = params.batchNumber ? ` (Batch ${params.batchNumber})` : '';

      const res = await notifyOwners(() => ({
        title: `Large Stock ${directionLabel}: ${params.productName}`,
        message: `${params.movementType.replace(/_/g, ' ')} on ${params.productName} (${params.sku})${batchPart}: ${
          params.quantityChange > 0 ? '+' : ''
        }${params.quantityChange} unit(s), cost impact ${formatPkrCompact(params.totalCostPaisa)}. Reason: ${params.reason}`,
        notificationType: 'inventory',
        severity,
        relatedEntityType: 'inventory_movement',
        relatedEntityId: params.movementId,
        actionUrl: '/owner/inventory',
        metadataJson: {
          productId: params.productId,
          sku: params.sku,
          movementId: params.movementId,
          movementType: params.movementType,
          quantityChange: params.quantityChange,
          totalCostPaisa: params.totalCostPaisa,
        },
        deduplicationKey: `large-inv-adj:m${params.movementId}`,
      }));

      if (res.createdCount > 0) {
        await writeAuditLog({
          userId: null,
          userRole: 'system',
          action: 'OWNER_ALERT_NOTIFICATION_TRIGGERED',
          entityType: 'inventory_movement',
          entityId: params.movementId,
          newValues: {
            alertKind: 'large_inventory_adjustment',
            quantityChange: params.quantityChange,
            totalCostPaisa: params.totalCostPaisa,
          },
        });
      }
    }
  } catch (err) {
    console.error('Non-fatal inventory adjustment notification error:', err);
  }
}

export async function triggerStockCountCompletedNotificationSafe(params: {
  stockCountId: number;
  countNumber: string;
  adjustmentsApplied: number;
  productIds: number[];
  totalAbsVarianceUnits: number;
  totalLossCostPaisa: number;
}): Promise<void> {
  try {
    await triggerProductStockEvaluationsSafe(params.productIds);
    const shopCfg = await ensureShopNotificationDefaults();

    if (
      params.adjustmentsApplied > 0 &&
      (params.totalAbsVarianceUnits >= shopCfg.largeAdjustmentThresholdUnits ||
        params.totalLossCostPaisa >= shopCfg.largeStockLossThresholdPaisa ||
        params.adjustmentsApplied >= 3)
    ) {
      await notifyOwners(() => ({
        title: `Stock Count Discrepancy Recorded: ${params.countNumber}`,
        message: `Stock count ${params.countNumber} applied ${params.adjustmentsApplied} variance adjustment(s) totaling ${params.totalAbsVarianceUnits} unit(s) (cost impact: ${formatPkrCompact(
          params.totalLossCostPaisa
        )}).`,
        notificationType: 'inventory',
        severity: params.totalLossCostPaisa >= shopCfg.largeStockLossThresholdPaisa ? 'critical' : 'warning',
        relatedEntityType: 'stock_count',
        relatedEntityId: params.stockCountId,
        actionUrl: '/owner/inventory/stock-counts',
        metadataJson: {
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

    if (params.flaggedForReview) {
      await notifyOwners(() => ({
        title: `Flagged Return Requires Review: ${params.returnNumber}`,
        message: `Return ${params.returnNumber} for invoice ${params.invoiceNumber} (${formatPkrCompact(
          params.totalRefundPaisa
        )}) was flagged: ${params.flagReason || 'Repeated or high-value return pattern detected.'}`,
        notificationType: 'returns',
        severity: 'warning',
        relatedEntityType: 'return',
        relatedEntityId: params.returnId,
        actionUrl: '/owner/returns',
        metadataJson: {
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
        title: `Return Created With ${params.refundStatus === 'partial' ? 'Partial' : 'Pending'} Refund: ${params.returnNumber}`,
        message: `Return ${params.returnNumber} (${params.invoiceNumber}) has ${formatPkrCompact(
          remainingPaisa
        )} refund awaiting completion.`,
        notificationType: 'returns',
        severity: 'info',
        relatedEntityType: 'return',
        relatedEntityId: params.returnId,
        actionUrl: '/owner/returns',
        metadataJson: {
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
        attempts: number;
        ipAddress?: string | null;
      }
    | {
        kind: 'PASSWORD_CHANGED';
        userId: number;
        username: string;
        userRole: 'owner' | 'seller';
      }
    | {
        kind: 'SELLER_CREATED' | 'SELLER_DEACTIVATED' | 'SELLER_REACTIVATED' | 'SELLER_PASSWORD_RESET';
        sellerId: number;
        sellerUsername: string;
        sellerFullName: string;
        actorId: number;
      }
): Promise<void> {
  try {
    if (event.kind === 'LOGIN_FAILED_BURST' || event.kind === 'LOGIN_LOCKED') {
      const isLocked = event.kind === 'LOGIN_LOCKED';
      const title = isLocked
        ? `Security Alert: Account Temporarily Locked (${event.username})`
        : `Security Alert: Repeated Failed Logins (${event.username})`;
      const message = isLocked
        ? `Account "${event.username}" (${event.userRole}) has been temporarily locked after ${event.attempts} consecutive failed login attempts.`
        : `Account "${event.username}" (${event.userRole}) recorded ${event.attempts} consecutive failed login attempts.`;

      await notifyOwners(() => ({
        title,
        message,
        notificationType: 'security',
        severity: isLocked ? 'critical' : 'warning',
        relatedEntityType: 'user',
        relatedEntityId: event.userId,
        actionUrl: '/owner/activity-logs',
        metadataJson: {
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
          title: 'Account Temporarily Locked',
          message:
            'Multiple failed sign-in attempts temporarily locked your account for 15 minutes. Contact the shop owner if this was not you.',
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
        title: `Seller Account Created: ${event.sellerUsername}`,
        message: `A new seller account "${event.sellerUsername}" (${event.sellerFullName}) was provisioned.`,
        notificationType: 'security',
        severity: 'info',
        relatedEntityType: 'user',
        relatedEntityId: event.sellerId,
        actionUrl: '/owner/sellers',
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
        title: `Seller Account ${label}: ${event.sellerUsername}`,
        message: `Account "${event.sellerUsername}" (${event.sellerFullName}) status updated (${label}).`,
        notificationType: 'security',
        severity,
        relatedEntityType: 'user',
        relatedEntityId: event.sellerId,
        actionUrl: '/owner/sellers',
        bypassUserPreference: true,
        deduplicationKey: `sec:${event.kind}:u${event.sellerId}:${Date.now()}`,
      }));

      if (event.kind === 'SELLER_REACTIVATED' || event.kind === 'SELLER_PASSWORD_RESET') {
        await createNotification({
          recipientUserId: event.sellerId,
          title:
            event.kind === 'SELLER_REACTIVATED'
              ? 'Account Reactivated'
              : 'Password Reset By Owner',
          message:
            event.kind === 'SELLER_REACTIVATED'
              ? 'Your seller account has been reactivated by the shop owner.'
              : 'Your temporary password was reset by the shop owner. You will be prompted to set a new password upon sign-in.',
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

