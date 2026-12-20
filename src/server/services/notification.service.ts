import { and, desc, eq, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { ciLike, sqlCountAllInt, toBool } from '../../db/dialect.ts';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
  type RuntimeTables,
} from '../../db/runtime.ts';
import {
  SELLER_PERMITTED_NOTIFICATION_TYPES,
  type NotificationSeverity,
  type NotificationType,
} from '../../shared/catalog.ts';
import { writeAuditLog } from '../security.ts';
import { getProductStockBreakdownMap } from './batch.service.ts';
import {
  dispatchNotificationChannels,
  getConfiguredExternalProviders,
  type OptionalChannelsConfig,
} from './notification-channel.service.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';

type DbLike = RuntimeDb;

export interface NotificationActor {
  id: number;
  role: 'owner' | 'seller';
  assignedShopId?: number | null;
}

export interface CreateNotificationInput {
  recipientUserId: number;
  shopId?: number | null;
  title: string;
  message: string;
  notificationType: NotificationType;
  severity?: NotificationSeverity;
  relatedEntityType?: string | null;
  relatedEntityId?: string | number | null;
  actionUrl?: string | null;
  metadataJson?: Record<string, unknown> | null;
  deduplicationKey?: string | null;
  bypassUserPreference?: boolean;
  summaryKind?: 'daily' | 'weekly';
  expiresAt?: Date | null;
}

const DEFAULT_OPTIONAL_CHANNELS: OptionalChannelsConfig = {
  emailEnabled: false,
  smsEnabled: false,
  whatsappEnabled: false,
};

function sanitizeActionUrl(url: string | null | undefined, recipientRole: 'owner' | 'seller'): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return null;
  }
  if (recipientRole === 'seller' && trimmed.startsWith('/owner')) {
    return null;
  }
  return trimmed;
}

export function isSellerPermittedNotificationType(type: string): type is NotificationType {
  return (SELLER_PERMITTED_NOTIFICATION_TYPES as readonly string[]).includes(type);
}

export async function ensureShopNotificationDefaults(
  executor?: DbLike,
  shopId?: number | null
) {
  if (!shopId || !Number.isInteger(shopId) || shopId <= 0) {
    throw new ShopAccessError(
      400,
      'SHOP_REQUIRED_FOR_WRITE',
      'A valid shopId is required to access shop notification settings.'
    );
  }
  const db = executor ?? getRuntimeDb();
  const { shopNotificationSettings } = getRuntimeTables();
  try {
    const existing = await db
      .select()
      .from(shopNotificationSettings)
      .where(eq(shopNotificationSettings.shopId, shopId))
      .limit(1);
    if (existing.length > 0) return existing[0];

    const [created] = await db
      .insert(shopNotificationSettings)
      .values({
        shopId,
        lowStockAlertEnabled: true,
        lowStockThresholdOverride: null,
        expiryAlertDaysJson: [7, 30, 60, 90],
        expiryAlertsEnabled: true,
        pendingRefundAlertHours: 24,
        pendingRefundAlertsEnabled: true,
        customerBalanceThresholdPaisa: 500_000,
        customerOverdueDays: 14,
        customerBalanceAlertsEnabled: true,
        supplierPaymentAlertDays: 7,
        supplierBalanceThresholdPaisa: 500_000,
        supplierAlertsEnabled: true,
        largeAdjustmentThresholdUnits: 20,
        largeStockLossThresholdPaisa: 500_000,
        dailySummaryEnabled: true,
        weeklySummaryEnabled: true,
        dailySummaryTimeKarachi: '21:00',
        weeklySummaryDayOfWeek: 0,
        retentionDays: 90,
        optionalChannelsJson: DEFAULT_OPTIONAL_CHANNELS,
      })
      .returning();
    return created;
  } catch {
    const byShop = await db
      .select()
      .from(shopNotificationSettings)
      .where(eq(shopNotificationSettings.shopId, shopId))
      .limit(1);
    if (byShop.length > 0) return byShop[0];
    throw new Error(`Failed to initialize notification settings for shop #${shopId}`);
  }
}

export async function getShopNotificationSettings(shopId?: number | null) {
  if (!shopId || !Number.isInteger(shopId) || shopId <= 0) {
    throw new ShopAccessError(
      400,
      'SHOP_REQUIRED_FOR_WRITE',
      'A valid shopId is required to load shop notification settings.'
    );
  }
  const row = await ensureShopNotificationDefaults(undefined, shopId);
  return {
    shopId,
    settings: row,
    providersConfigured: getConfiguredExternalProviders(),
  };
}

export async function updateShopNotificationSettings(
  actor: NotificationActor,
  input: {
    lowStockAlertEnabled?: boolean;
    lowStockThresholdOverride?: number | null;
    expiryAlertDaysJson?: number[];
    expiryAlertsEnabled?: boolean;
    pendingRefundAlertHours?: number;
    pendingRefundAlertsEnabled?: boolean;
    customerBalanceThresholdPkr?: number;
    customerOverdueDays?: number;
    customerBalanceAlertsEnabled?: boolean;
    supplierPaymentAlertDays?: number;
    supplierBalanceThresholdPkr?: number;
    supplierAlertsEnabled?: boolean;
    largeAdjustmentThresholdUnits?: number;
    largeStockLossThresholdPkr?: number;
    dailySummaryEnabled?: boolean;
    weeklySummaryEnabled?: boolean;
    dailySummaryTimeKarachi?: string;
    weeklySummaryDayOfWeek?: number;
    retentionDays?: number;
    optionalChannelsJson?: OptionalChannelsConfig;
  },
  ipAddress?: string | null,
  shopId?: number | null
) {
  if (!shopId || !Number.isInteger(shopId) || shopId <= 0) {
    throw new ShopAccessError(
      400,
      'SHOP_REQUIRED_FOR_WRITE',
      'Please select a specific active shop before updating shop notification settings.'
    );
  }
  const db = getRuntimeDb();
  await assertShopActiveForWrite(db, shopId, actor);
  const current = await ensureShopNotificationDefaults(undefined, shopId);
  const { shopNotificationSettings } = getRuntimeTables();
  const normalizedExpiryDays = input.expiryAlertDaysJson
    ? Array.from(new Set(input.expiryAlertDaysJson)).sort((a, b) => a - b)
    : current.expiryAlertDaysJson;

  const [updated] = await db
    .update(shopNotificationSettings)
    .set({
      lowStockAlertEnabled: input.lowStockAlertEnabled ?? current.lowStockAlertEnabled,
      lowStockThresholdOverride:
        input.lowStockThresholdOverride !== undefined
          ? input.lowStockThresholdOverride
          : current.lowStockThresholdOverride,
      expiryAlertDaysJson: normalizedExpiryDays,
      expiryAlertsEnabled: input.expiryAlertsEnabled ?? current.expiryAlertsEnabled,
      pendingRefundAlertHours: input.pendingRefundAlertHours ?? current.pendingRefundAlertHours,
      pendingRefundAlertsEnabled: input.pendingRefundAlertsEnabled ?? current.pendingRefundAlertsEnabled,
      customerBalanceThresholdPaisa:
        input.customerBalanceThresholdPkr !== undefined
          ? input.customerBalanceThresholdPkr
          : current.customerBalanceThresholdPaisa,
      customerOverdueDays: input.customerOverdueDays ?? current.customerOverdueDays,
      customerBalanceAlertsEnabled:
        input.customerBalanceAlertsEnabled ?? current.customerBalanceAlertsEnabled,
      supplierPaymentAlertDays: input.supplierPaymentAlertDays ?? current.supplierPaymentAlertDays,
      supplierBalanceThresholdPaisa:
        input.supplierBalanceThresholdPkr !== undefined
          ? input.supplierBalanceThresholdPkr
          : current.supplierBalanceThresholdPaisa,
      supplierAlertsEnabled: input.supplierAlertsEnabled ?? current.supplierAlertsEnabled,
      largeAdjustmentThresholdUnits:
        input.largeAdjustmentThresholdUnits ?? current.largeAdjustmentThresholdUnits,
      largeStockLossThresholdPaisa:
        input.largeStockLossThresholdPkr !== undefined
          ? input.largeStockLossThresholdPkr
          : current.largeStockLossThresholdPaisa,
      dailySummaryEnabled: input.dailySummaryEnabled ?? current.dailySummaryEnabled,
      weeklySummaryEnabled: input.weeklySummaryEnabled ?? current.weeklySummaryEnabled,
      dailySummaryTimeKarachi: input.dailySummaryTimeKarachi ?? current.dailySummaryTimeKarachi,
      weeklySummaryDayOfWeek: input.weeklySummaryDayOfWeek ?? current.weeklySummaryDayOfWeek,
      retentionDays: input.retentionDays ?? current.retentionDays,
      optionalChannelsJson: input.optionalChannelsJson ?? current.optionalChannelsJson,
      updatedBy: actor.id,
      updatedAt: new Date(),
    })
    .where(eq(shopNotificationSettings.id, current.id))
    .returning();

  await writeAuditLog({
    shopId,
    userId: actor.id,
    userRole: actor.role,
    action: 'SHOP_NOTIFICATION_SETTINGS_UPDATED',
    entityType: 'shop_notification_settings',
    entityId: current.id,
    previousValues: current,
    newValues: updated,
    ipAddress: ipAddress || null,
  });

  return {
    shopId,
    settings: updated,
    providersConfigured: getConfiguredExternalProviders(),
  };
}

export async function ensureUserNotificationPreferences(userId: number, role: 'owner' | 'seller') {
  const db = getRuntimeDb();
  const { userNotificationPreferences } = getRuntimeTables();
  const existing = await db
    .select()
    .from(userNotificationPreferences)
    .where(eq(userNotificationPreferences.userId, userId))
    .limit(1);

  if (existing.length > 0) {
    return existing[0];
  }

  const isOwner = role === 'owner';
  await db
    .insert(userNotificationPreferences)
    .values({
      userId,
      inventoryEnabled: true,
      expiryEnabled: isOwner,
      salesEnabled: true,
      returnsEnabled: true,
      refundsEnabled: true,
      customersEnabled: isOwner,
      suppliersEnabled: isOwner,
      accountingEnabled: isOwner,
      systemEnabled: true,
      securityEnabled: true,
      dailySummaryEnabled: isOwner,
      weeklySummaryEnabled: isOwner,
    })
    .onConflictDoNothing({ target: userNotificationPreferences.userId });

  const [row] = await db
    .select()
    .from(userNotificationPreferences)
    .where(eq(userNotificationPreferences.userId, userId))
    .limit(1);
  return row;
}

function sanitizePreferencesForRole(
  prefs: RuntimeTables['userNotificationPreferences']['$inferSelect'],
  role: 'owner' | 'seller'
) {
  if (role === 'owner') {
    return {
      ...prefs,
      securityEnabled: true,
    };
  }
  return {
    ...prefs,
    expiryEnabled: false,
    customersEnabled: false,
    suppliersEnabled: false,
    accountingEnabled: false,
    dailySummaryEnabled: false,
    weeklySummaryEnabled: false,
    securityEnabled: true,
  };
}

export async function getUserNotificationPreferences(userId: number, role: 'owner' | 'seller') {
  const row = await ensureUserNotificationPreferences(userId, role);
  return sanitizePreferencesForRole(row, role);
}

export async function updateUserNotificationPreferences(
  actor: NotificationActor,
  input: {
    inventoryEnabled?: boolean;
    expiryEnabled?: boolean;
    salesEnabled?: boolean;
    returnsEnabled?: boolean;
    refundsEnabled?: boolean;
    customersEnabled?: boolean;
    suppliersEnabled?: boolean;
    accountingEnabled?: boolean;
    systemEnabled?: boolean;
    dailySummaryEnabled?: boolean;
    weeklySummaryEnabled?: boolean;
  },
  ipAddress?: string | null
) {
  const current = await ensureUserNotificationPreferences(actor.id, actor.role);
  const db = getRuntimeDb();
  const { userNotificationPreferences } = getRuntimeTables();
  const isOwner = actor.role === 'owner';

  const [updated] = await db
    .update(userNotificationPreferences)
    .set({
      inventoryEnabled: input.inventoryEnabled ?? current.inventoryEnabled,
      expiryEnabled: isOwner ? input.expiryEnabled ?? current.expiryEnabled : false,
      salesEnabled: input.salesEnabled ?? current.salesEnabled,
      returnsEnabled: input.returnsEnabled ?? current.returnsEnabled,
      refundsEnabled: input.refundsEnabled ?? current.refundsEnabled,
      customersEnabled: isOwner ? input.customersEnabled ?? current.customersEnabled : false,
      suppliersEnabled: isOwner ? input.suppliersEnabled ?? current.suppliersEnabled : false,
      accountingEnabled: isOwner ? input.accountingEnabled ?? current.accountingEnabled : false,
      systemEnabled: input.systemEnabled ?? current.systemEnabled,
      securityEnabled: true, // Always enforced ON
      dailySummaryEnabled: isOwner ? input.dailySummaryEnabled ?? current.dailySummaryEnabled : false,
      weeklySummaryEnabled: isOwner ? input.weeklySummaryEnabled ?? current.weeklySummaryEnabled : false,
      updatedAt: new Date(),
    })
    .where(eq(userNotificationPreferences.userId, actor.id))
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'NOTIFICATION_PREFERENCES_UPDATED',
    entityType: 'user_notification_preferences',
    entityId: actor.id,
    previousValues: sanitizePreferencesForRole(current, actor.role),
    newValues: sanitizePreferencesForRole(updated, actor.role),
    ipAddress: ipAddress || null,
  });

  return sanitizePreferencesForRole(updated, actor.role);
}

function isPreferenceEnabledForType(
  prefs: RuntimeTables['userNotificationPreferences']['$inferSelect'],
  type: NotificationType
): boolean {
  switch (type) {
    case 'inventory':
      return prefs.inventoryEnabled;
    case 'expiry':
      return prefs.expiryEnabled;
    case 'sales':
      return prefs.salesEnabled;
    case 'returns':
      return prefs.returnsEnabled;
    case 'refunds':
      return prefs.refundsEnabled;
    case 'customers':
      return prefs.customersEnabled;
    case 'suppliers':
      return prefs.suppliersEnabled;
    case 'accounting':
      return prefs.accountingEnabled;
    case 'system':
      return prefs.systemEnabled;
    case 'security':
      return true; // Mandatory security alerts cannot be suppressed
    default:
      return true;
  }
}

export async function getActiveOwnerUsers() {
  const db = getRuntimeDb();
  const { users } = getRuntimeTables();
  return db
    .select({ id: users.id, fullName: users.fullName, username: users.username, role: users.role })
    .from(users)
    .where(and(eq(users.role, 'owner'), eq(users.isActive, true)));
}

export async function getActiveSellerUsers(shopId?: number | null) {
  const db = getRuntimeDb();
  const { users } = getRuntimeTables();
  const conds: SQL[] = [
    eq(users.role, 'seller'),
    eq(users.isActive, true),
    isNull(users.archivedAt),
  ];
  if (shopId != null) {
    conds.push(eq(users.assignedShopId, shopId));
  }
  return db
    .select({
      id: users.id,
      fullName: users.fullName,
      username: users.username,
      role: users.role,
      assignedShopId: users.assignedShopId,
    })
    .from(users)
    .where(and(...conds));
}

export async function createNotification(input: CreateNotificationInput) {
  const db = getRuntimeDb();
  const { notifications, users } = getRuntimeTables();
  const [recipient] = await db
    .select({
      id: users.id,
      role: users.role,
      isActive: users.isActive,
      assignedShopId: users.assignedShopId,
      archivedAt: users.archivedAt,
    })
    .from(users)
    .where(eq(users.id, input.recipientUserId))
    .limit(1);

  if (!recipient || !recipient.isActive || recipient.archivedAt) {
    return { created: false as const, reason: 'inactive_or_missing_recipient' as const };
  }

  const role: 'owner' | 'seller' = recipient.role === 'owner' ? 'owner' : 'seller';

  // Hard RBAC safety guard: sellers can NEVER receive Owner-only notification types
  if (role === 'seller' && !isSellerPermittedNotificationType(input.notificationType)) {
    return { created: false as const, reason: 'forbidden_for_role' as const };
  }

  // Shop isolation guard for Shopkeepers
  if (role === 'seller' && input.shopId != null && recipient.assignedShopId !== input.shopId) {
    return { created: false as const, reason: 'cross_shop_mismatch' as const };
  }

  if (role === 'seller' && !recipient.assignedShopId && !input.shopId) {
    return { created: false as const, reason: 'missing_shop_scope' as const };
  }

  const effectiveShopIdForSettings =
    input.shopId !== undefined && input.shopId !== null
      ? input.shopId
      : role === 'seller'
      ? (recipient.assignedShopId ?? null)
      : null;
  const resolvedNotificationShopId =
    input.shopId !== undefined
      ? input.shopId
      : role === 'seller'
      ? (recipient.assignedShopId ?? null)
      : null;

  const [shopSettingsRow, prefs] = await Promise.all([
    effectiveShopIdForSettings && effectiveShopIdForSettings > 0
      ? ensureShopNotificationDefaults(undefined, effectiveShopIdForSettings)
      : Promise.resolve({
          retentionDays: 90,
          optionalChannelsJson: DEFAULT_OPTIONAL_CHANNELS,
        }),
    ensureUserNotificationPreferences(recipient.id, role),
  ]);

  const severity: NotificationSeverity = input.severity ?? 'info';
  const mustDeliver =
    Boolean(input.bypassUserPreference) ||
    input.notificationType === 'security' ||
    (input.notificationType === 'system' && severity === 'critical');

  if (!mustDeliver && !isPreferenceEnabledForType(prefs, input.notificationType)) {
    return { created: false as const, reason: 'muted_by_user_preference' as const };
  }
  if (!mustDeliver && input.summaryKind === 'daily' && !prefs.dailySummaryEnabled) {
    return { created: false as const, reason: 'muted_by_user_preference' as const };
  }
  if (!mustDeliver && input.summaryKind === 'weekly' && !prefs.weeklySummaryEnabled) {
    return { created: false as const, reason: 'muted_by_user_preference' as const };
  }

  const now = new Date();
  const retentionDays = Math.max(1, shopSettingsRow.retentionDays || 90);
  const expiresAt =
    input.expiresAt !== undefined
      ? input.expiresAt
      : new Date(now.getTime() + retentionDays * 86_400_000);

  const safeActionUrl = sanitizeActionUrl(input.actionUrl, role);
  const relatedEntityId =
    input.relatedEntityId !== undefined && input.relatedEntityId !== null
      ? String(input.relatedEntityId)
      : null;

  const inserted = await db
    .insert(notifications)
    .values({
      shopId: resolvedNotificationShopId,
      recipientUserId: recipient.id,
      title: input.title.trim().slice(0, 180),
      message: input.message.trim().slice(0, 1200),
      notificationType: input.notificationType,
      severity,
      relatedEntityType: input.relatedEntityType ?? null,
      relatedEntityId,
      actionUrl: safeActionUrl,
      metadataJson: input.metadataJson ?? null,
      isRead: false,
      readAt: null,
      expiresAt,
      deduplicationKey: input.deduplicationKey ?? null,
      createdAt: now,
    })
    .onConflictDoNothing({
      target: [notifications.recipientUserId, notifications.deduplicationKey],
    })
    .returning();

  if (inserted.length === 0) {
    return { created: false as const, reason: 'deduplicated' as const };
  }

  const createdRow = inserted[0];
  try {
    await dispatchNotificationChannels(
      {
        notificationId: createdRow.id,
        recipientUserId: recipient.id,
        title: createdRow.title,
        message: createdRow.message,
        severity: createdRow.severity,
        actionUrl: createdRow.actionUrl,
      },
      shopSettingsRow.optionalChannelsJson || DEFAULT_OPTIONAL_CHANNELS
    );
  } catch (err) {
    console.error('Non-fatal notification delivery log error:', err);
  }

  return { created: true as const, notification: createdRow };
}

export async function notifyOwners(
  builder: (ownerId: number) => Omit<CreateNotificationInput, 'recipientUserId'>
): Promise<{ createdCount: number; deduplicatedCount: number }> {
  const owners = await getActiveOwnerUsers();
  let createdCount = 0;
  let deduplicatedCount = 0;

  for (const owner of owners) {
    const res = await createNotification({
      recipientUserId: owner.id,
      ...builder(owner.id),
    });
    if (res.created) createdCount += 1;
    else if (res.reason === 'deduplicated') deduplicatedCount += 1;
  }

  return { createdCount, deduplicatedCount };
}

export async function listUserNotifications(
  actor: NotificationActor,
  params: {
    shopId?: number | null;
    shopIds?: number[] | null;
    type: string;
    isRead: 'all' | 'unread' | 'read';
    severity: string;
    q?: string;
    page: number;
    pageSize: number;
  }
) {
  const db = getRuntimeDb();
  const { notifications, shops } = getRuntimeTables();
  const conditions: SQL[] = [eq(notifications.recipientUserId, actor.id)];
  const unreadBaseConds: SQL[] = [
    eq(notifications.recipientUserId, actor.id),
    eq(notifications.isRead, false),
  ];

  if (actor.role === 'seller') {
    conditions.push(inArray(notifications.notificationType, [...SELLER_PERMITTED_NOTIFICATION_TYPES]));
    unreadBaseConds.push(inArray(notifications.notificationType, [...SELLER_PERMITTED_NOTIFICATION_TYPES]));
    if (actor.assignedShopId) {
      const sellerShopCond = eq(notifications.shopId, actor.assignedShopId);
      conditions.push(sellerShopCond);
      unreadBaseConds.push(sellerShopCond);
    } else {
      conditions.push(sql`1 = 0`);
      unreadBaseConds.push(sql`1 = 0`);
    }
  } else {
    if (params.shopId != null) {
      conditions.push(eq(notifications.shopId, params.shopId));
      unreadBaseConds.push(eq(notifications.shopId, params.shopId));
    } else if (params.shopIds && params.shopIds.length > 0) {
      const ownerShopsCond = or(
        inArray(notifications.shopId, params.shopIds),
        isNull(notifications.shopId)
      )!;
      conditions.push(ownerShopsCond);
      unreadBaseConds.push(ownerShopsCond);
    }
  }

  if (params.type && params.type !== 'all') {
    if (actor.role === 'seller' && !isSellerPermittedNotificationType(params.type)) {
      conditions.push(sql`1 = 0`);
    } else {
      conditions.push(eq(notifications.notificationType, params.type));
    }
  }

  if (params.isRead === 'unread') {
    conditions.push(eq(notifications.isRead, false));
  } else if (params.isRead === 'read') {
    conditions.push(eq(notifications.isRead, true));
  }

  if (params.severity && params.severity !== 'all') {
    conditions.push(eq(notifications.severity, params.severity));
  }

  const q = params.q?.trim();
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(
      or(
        ciLike(notifications.title, pattern),
        ciLike(notifications.message, pattern),
        ciLike(notifications.relatedEntityId, pattern)
      )!
    );
  }

  const whereClause = and(...conditions);
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, unreadRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(notifications)
      .where(whereClause),
    db
      .select({ unread: sqlCountAllInt() })
      .from(notifications)
      .where(and(...unreadBaseConds)),
    db
      .select({
        id: notifications.id,
        shopId: notifications.shopId,
        shopName: shops.name,
        shopCode: shops.code,
        recipientUserId: notifications.recipientUserId,
        title: notifications.title,
        message: notifications.message,
        notificationType: notifications.notificationType,
        severity: notifications.severity,
        relatedEntityType: notifications.relatedEntityType,
        relatedEntityId: notifications.relatedEntityId,
        actionUrl: notifications.actionUrl,
        metadataJson: notifications.metadataJson,
        isRead: notifications.isRead,
        readAt: notifications.readAt,
        expiresAt: notifications.expiresAt,
        deduplicationKey: notifications.deduplicationKey,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .leftJoin(shops, eq(notifications.shopId, shops.id))
      .where(whereClause)
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const total = countRes[0]?.total ?? 0;
  const unreadCount = unreadRes[0]?.unread ?? 0;

  return {
    notifications: rows,
    unreadCount,
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

export async function getUnreadNotificationCount(
  actor: NotificationActor,
  options?: { shopId?: number | null; shopIds?: number[] | null }
): Promise<number> {
  const db = getRuntimeDb();
  const { notifications } = getRuntimeTables();
  const conds: SQL[] = [
    eq(notifications.recipientUserId, actor.id),
    eq(notifications.isRead, false),
  ];
  if (actor.role === 'seller') {
    conds.push(inArray(notifications.notificationType, [...SELLER_PERMITTED_NOTIFICATION_TYPES]));
    if (actor.assignedShopId) {
      conds.push(eq(notifications.shopId, actor.assignedShopId));
    } else {
      conds.push(sql`1 = 0`);
    }
  } else {
    if (options?.shopId != null) {
      conds.push(eq(notifications.shopId, options.shopId));
    } else if (options?.shopIds && options.shopIds.length > 0) {
      conds.push(
        or(inArray(notifications.shopId, options.shopIds), isNull(notifications.shopId))!
      );
    }
  }

  const [row] = await db
    .select({ unread: sqlCountAllInt() })
    .from(notifications)
    .where(and(...conds));
  return row?.unread ?? 0;
}

export async function markNotificationAsRead(
  actor: NotificationActor,
  notificationId: number,
  isRead: boolean = true
) {
  const db = getRuntimeDb();
  const { notifications } = getRuntimeTables();
  const [existing] = await db
    .select()
    .from(notifications)
    .where(eq(notifications.id, notificationId))
    .limit(1);

  if (!existing) {
    return {
      ok: false as const,
      status: 404,
      code: 'NOT_FOUND',
      error: 'Notification not found',
    };
  }

  if (existing.recipientUserId !== actor.id) {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: You cannot modify notifications belonging to another user',
    };
  }

  if (actor.role === 'seller' && (!actor.assignedShopId || existing.shopId !== actor.assignedShopId)) {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: You cannot modify notifications belonging to another branch',
    };
  }

  if (actor.role === 'seller' && !isSellerPermittedNotificationType(existing.notificationType)) {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Forbidden: You do not have access to this notification category',
    };
  }

  const now = new Date();
  const [updated] = await db
    .update(notifications)
    .set({
      isRead,
      readAt: isRead ? existing.readAt ?? now : null,
    })
    .where(and(eq(notifications.id, notificationId), eq(notifications.recipientUserId, actor.id)))
    .returning();

  const unreadCount = await getUnreadNotificationCount(actor);
  return {
    ok: true as const,
    status: 200 as const,
    notification: updated,
    unreadCount,
  };
}

export async function markAllNotificationsAsRead(
  actor: NotificationActor,
  options?: {
    category?: NotificationType | 'all';
    shopId?: number | null;
    shopIds?: number[] | null;
  }
) {
  const db = getRuntimeDb();
  const { notifications } = getRuntimeTables();
  const now = new Date();
  const conds: SQL[] = [
    eq(notifications.recipientUserId, actor.id),
    eq(notifications.isRead, false),
  ];
  if (actor.role === 'seller') {
    conds.push(inArray(notifications.notificationType, [...SELLER_PERMITTED_NOTIFICATION_TYPES]));
    if (actor.assignedShopId) {
      conds.push(eq(notifications.shopId, actor.assignedShopId));
    } else {
      conds.push(sql`1 = 0`);
    }
    if (options?.category && options.category !== 'all') {
      if (!isSellerPermittedNotificationType(options.category)) {
        const unreadCount = await getUnreadNotificationCount(actor);
        return { updatedCount: 0, unreadCount };
      }
      conds.push(eq(notifications.notificationType, options.category));
    }
  } else {
    if (options?.shopId != null) {
      conds.push(eq(notifications.shopId, options.shopId));
    } else if (options?.shopIds && options.shopIds.length > 0) {
      conds.push(
        or(inArray(notifications.shopId, options.shopIds), isNull(notifications.shopId))!
      );
    }
    if (options?.category && options.category !== 'all') {
      conds.push(eq(notifications.notificationType, options.category));
    }
  }

  const updated = await db
    .update(notifications)
    .set({
      isRead: true,
      readAt: now,
    })
    .where(and(...conds))
    .returning({ id: notifications.id });

  const unreadCount = await getUnreadNotificationCount(
    actor,
    actor.role === 'owner'
      ? { shopId: options?.shopId ?? null, shopIds: options?.shopIds ?? null }
      : undefined
  );
  return {
    updatedCount: updated.length,
    unreadCount,
  };
}

export async function cleanupNotifications(params: {
  actor?: NotificationActor;
  mode: 'expired' | 'read_older';
  scope: 'global' | 'mine';
  olderThanDays?: number;
  ipAddress?: string | null;
  triggeredBy?: 'cron' | 'manual' | 'system';
}) {
  const db = getRuntimeDb();
  const { notifications, shopNotificationSettings } = getRuntimeTables();
  const retentionRows = await db
    .select({
      shopId: shopNotificationSettings.shopId,
      retentionDays: shopNotificationSettings.retentionDays,
    })
    .from(shopNotificationSettings);
  const maxConfiguredRetention = retentionRows.reduce(
    (max, r) => Math.max(max, Number(r.retentionDays || 0)),
    0
  );
  const defaultRetentionDays = maxConfiguredRetention > 0 ? maxConfiguredRetention : 90;
  const effectiveScope = params.actor && params.actor.role !== 'owner' ? 'mine' : params.scope;
  const now = new Date();

  let deletedCount = 0;

  if (params.mode === 'expired') {
    const conds: SQL[] = [lt(notifications.expiresAt, now)];
    if (effectiveScope === 'mine' && params.actor) {
      conds.push(eq(notifications.recipientUserId, params.actor.id));
    }
    const deleted = await db
      .delete(notifications)
      .where(and(...conds))
      .returning({ id: notifications.id });
    deletedCount = deleted.length;
  } else if (
    effectiveScope === 'global' &&
    params.olderThanDays == null &&
    retentionRows.length > 0
  ) {
    // Honor each shop's configured retention_days individually
    const configuredShopIds: number[] = [];
    for (const cfg of retentionRows) {
      const days = Number(cfg.retentionDays || 0) > 0 ? Number(cfg.retentionDays) : 90;
      configuredShopIds.push(cfg.shopId);
      const shopCutoff = new Date(now.getTime() - days * 86_400_000);
      const deletedShop = await db
        .delete(notifications)
        .where(
          and(
            eq(notifications.isRead, true),
            eq(notifications.shopId, cfg.shopId),
            lt(notifications.createdAt, shopCutoff)
          )
        )
        .returning({ id: notifications.id });
      deletedCount += deletedShop.length;
    }

    // Fallback cleanup for platform/unscoped (shop_id IS NULL) or unconfigured shop rows
    const fallbackCutoff = new Date(now.getTime() - 90 * 86_400_000);
    const unscopedConds: SQL[] = [
      eq(notifications.isRead, true),
      lt(notifications.createdAt, fallbackCutoff),
    ];
    if (configuredShopIds.length > 0) {
      unscopedConds.push(
        or(
          isNull(notifications.shopId),
          sql`${notifications.shopId} NOT IN (${sql.join(
            configuredShopIds.map((id) => sql`${id}`),
            sql`, `
          )})`
        )!
      );
    }
    const deletedFallback = await db
      .delete(notifications)
      .where(and(...unscopedConds))
      .returning({ id: notifications.id });
    deletedCount += deletedFallback.length;
  } else {
    let days = params.olderThanDays;
    if (days == null) {
      const actorShopRow =
        effectiveScope === 'mine' && params.actor?.assignedShopId
          ? retentionRows.find((r) => r.shopId === params.actor?.assignedShopId)
          : undefined;
      days =
        actorShopRow && Number(actorShopRow.retentionDays || 0) > 0
          ? Number(actorShopRow.retentionDays)
          : defaultRetentionDays;
    }
    const cutoff = new Date(now.getTime() - days * 86_400_000);
    const conds: SQL[] = [eq(notifications.isRead, true), lt(notifications.createdAt, cutoff)];
    if (effectiveScope === 'mine' && params.actor) {
      conds.push(eq(notifications.recipientUserId, params.actor.id));
    }
    const deleted = await db
      .delete(notifications)
      .where(and(...conds))
      .returning({ id: notifications.id });
    deletedCount = deleted.length;
  }

  await writeAuditLog({
    userId: params.actor?.id ?? null,
    userRole: params.actor?.role ?? 'system',
    action: 'NOTIFICATIONS_CLEANED_UP',
    entityType: 'notification',
    entityId: effectiveScope,
    newValues: {
      mode: params.mode,
      scope: effectiveScope,
      deletedCount,
      triggeredBy: params.triggeredBy ?? (params.actor ? 'manual' : 'cron'),
    },
    ipAddress: params.ipAddress ?? null,
  });

  return {
    deletedCount,
    mode: params.mode,
    scope: effectiveScope,
  };
}

/**
 * Evaluates a product's current saleable stock level against thresholds with cycle-based
 * deduplication and automatic recovery reset when restocked above threshold.
 * Never triggers duplicate notifications during consecutive low-stock sales;
 * resets cleanly once replenished above threshold so future drops alert again.
 */
export async function evaluateProductStockNotifications(
  productId: number,
  options?: { notifySellers?: boolean }
): Promise<{
  action: 'none' | 'low_stock_alert' | 'out_of_stock_alert' | 'recovered';
  saleableQty: number;
  threshold: number;
}> {
  const db = getRuntimeDb();
  const { inventoryBalances, productAlertStates, products, shops } = getRuntimeTables();
  const [prodRows, breakdownMap] = await Promise.all([
    db
      .select({
        id: products.id,
        shopId: products.shopId,
        shopName: shops.name,
        shopCode: shops.code,
        name: products.name,
        sku: products.sku,
        unit: products.unit,
        minStockLevel: products.minStockLevel,
        status: products.status,
        balanceQty: inventoryBalances.quantityOnHand,
        currentQty: products.currentQty,
      })
      .from(products)
      .leftJoin(shops, eq(products.shopId, shops.id))
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(eq(products.id, productId))
      .limit(1),
    getProductStockBreakdownMap(db, [productId]),
  ]);

  if (prodRows.length === 0) {
    return { action: 'none', saleableQty: 0, threshold: 0 };
  }

  const p = prodRows[0];
  if (p.status !== 'active') {
    return { action: 'none', saleableQty: 0, threshold: p.minStockLevel };
  }

  const shopCfg = await ensureShopNotificationDefaults(undefined, p.shopId);
  const shopLabel = p.shopName || `Shop #${p.shopId}`;

  const rawQty = p.balanceQty ?? p.currentQty;
  const bd = breakdownMap.get(productId);
  const saleableQty = bd ? bd.saleableQty : Math.max(0, rawQty);
  const threshold =
    shopCfg.lowStockThresholdOverride !== null && shopCfg.lowStockThresholdOverride !== undefined
      ? shopCfg.lowStockThresholdOverride
      : p.minStockLevel;

  const stateAction = await runInRuntimeTransaction(async (tx) => {
    await tx
      .insert(productAlertStates)
      .values({
        productId,
        lowStockAlertActive: false,
        outOfStockAlertActive: false,
        alertCycle: 1,
      })
      .onConflictDoNothing({ target: productAlertStates.productId });

    const [st] = await tx
      .select({
        productId: productAlertStates.productId,
        lowStockAlertActive: productAlertStates.lowStockAlertActive,
        outOfStockAlertActive: productAlertStates.outOfStockAlertActive,
        alertCycle: productAlertStates.alertCycle,
      })
      .from(productAlertStates)
      .where(eq(productAlertStates.productId, productId))
      .limit(1);
    const lowAlertActive = toBool(st.lowStockAlertActive);
    const outAlertActive = toBool(st.outOfStockAlertActive);

    const now = new Date();
    const cycle = Number(st.alertCycle || 1);

    if (saleableQty <= 0) {
      if (!outAlertActive) {
        await tx
          .update(productAlertStates)
          .set({
            lowStockAlertActive: true,
            outOfStockAlertActive: true,
            lastAlertQty: saleableQty,
            lastAlertAt: now,
            updatedAt: now,
          })
          .where(eq(productAlertStates.productId, productId));
        return { kind: 'out_of_stock_alert' as const, cycle };
      }
      return { kind: 'none' as const, cycle };
    }

    if (threshold > 0 && saleableQty <= threshold) {
      if (!lowAlertActive) {
        await tx
          .update(productAlertStates)
          .set({
            lowStockAlertActive: true,
            outOfStockAlertActive: false,
            lastAlertQty: saleableQty,
            lastAlertAt: now,
            updatedAt: now,
          })
          .where(eq(productAlertStates.productId, productId));
        return { kind: 'low_stock_alert' as const, cycle };
      }
      if (outAlertActive) {
        await tx
          .update(productAlertStates)
          .set({
            outOfStockAlertActive: false,
            lowStockAlertActive: true,
            lastAlertQty: saleableQty,
            updatedAt: now,
          })
          .where(eq(productAlertStates.productId, productId));
      }
      return { kind: 'none' as const, cycle };
    }

    if (lowAlertActive || outAlertActive) {
      await tx
        .update(productAlertStates)
        .set({
          lowStockAlertActive: false,
          outOfStockAlertActive: false,
          alertCycle: cycle + 1,
          lastRecoveredAt: now,
          updatedAt: now,
        })
        .where(eq(productAlertStates.productId, productId));
      return { kind: 'recovered' as const, cycle: cycle + 1 };
    }

    return { kind: 'none' as const, cycle };
  });

  if (!shopCfg.lowStockAlertEnabled) {
    return { action: stateAction.kind, saleableQty, threshold };
  }

  if (stateAction.kind === 'out_of_stock_alert') {
    const dedupKey = `out-of-stock:p${productId}:c${stateAction.cycle}`;
    await notifyOwners(() => ({
      shopId: p.shopId,
      title: `[${shopLabel}] Out of Stock: ${p.name}`,
      message: `${p.name} (${p.sku}) in ${shopLabel} has 0 saleable ${p.unit}(s) remaining and needs restocking.`,
      notificationType: 'inventory',
      severity: 'critical',
      relatedEntityType: 'product',
      relatedEntityId: productId,
      actionUrl: '/owner/inventory/reorder',
      metadataJson: {
        shopId: p.shopId,
        shopName: shopLabel,
        shopCode: p.shopCode ?? null,
        productId,
        sku: p.sku,
        saleableQty,
        threshold,
        alertCycle: stateAction.cycle,
        stockState: 'out',
      },
      deduplicationKey: dedupKey,
    }));

    if (options?.notifySellers) {
      const sellers = await getActiveSellerUsers(p.shopId);
      for (const seller of sellers) {
        await createNotification({
          recipientUserId: seller.id,
          shopId: p.shopId,
          title: `Out of Stock: ${p.name}`,
          message: `${p.name} (${p.sku}) currently has 0 saleable units available for POS checkout.`,
          notificationType: 'inventory',
          severity: 'warning',
          relatedEntityType: 'product',
          relatedEntityId: productId,
          actionUrl: '/seller/products',
          metadataJson: {
            shopId: p.shopId,
            shopName: shopLabel,
            productId,
            sku: p.sku,
            saleableQty,
            stockState: 'out',
          },
          deduplicationKey: dedupKey,
        });
      }
    }
  } else if (stateAction.kind === 'low_stock_alert') {
    const dedupKey = `low-stock:p${productId}:c${stateAction.cycle}`;
    await notifyOwners(() => ({
      shopId: p.shopId,
      title: `[${shopLabel}] Low Stock Alert: ${p.name}`,
      message: `${p.name} (${p.sku}) in ${shopLabel} is down to ${saleableQty} ${p.unit}(s) (minimum threshold: ${threshold}).`,
      notificationType: 'inventory',
      severity: 'warning',
      relatedEntityType: 'product',
      relatedEntityId: productId,
      actionUrl: '/owner/analytics/inventory',
      metadataJson: {
        shopId: p.shopId,
        shopName: shopLabel,
        shopCode: p.shopCode ?? null,
        productId,
        sku: p.sku,
        saleableQty,
        threshold,
        alertCycle: stateAction.cycle,
        stockState: 'low',
      },
      deduplicationKey: dedupKey,
    }));

    if (options?.notifySellers) {
      const sellers = await getActiveSellerUsers(p.shopId);
      for (const seller of sellers) {
        await createNotification({
          recipientUserId: seller.id,
          shopId: p.shopId,
          title: `Low Stock Warning: ${p.name}`,
          message: `${p.name} (${p.sku}) has only ${saleableQty} ${p.unit}(s) left in saleable stock.`,
          notificationType: 'inventory',
          severity: 'info',
          relatedEntityType: 'product',
          relatedEntityId: productId,
          actionUrl: '/seller/products',
          metadataJson: {
            shopId: p.shopId,
            shopName: shopLabel,
            productId,
            sku: p.sku,
            saleableQty,
            stockState: 'low',
          },
          deduplicationKey: dedupKey,
        });
      }
    }
  }

  return {
    action: stateAction.kind,
    saleableQty,
    threshold,
  };
}
