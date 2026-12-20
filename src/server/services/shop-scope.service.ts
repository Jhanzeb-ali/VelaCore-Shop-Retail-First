import { eq, ne, sql } from 'drizzle-orm';
import { getRuntimeDb, getRuntimeTables, type RuntimeDb } from '../../db/runtime.ts';
import { ensureShopDefaults } from '../format.ts';
import { writeAuditLog } from '../security.ts';

export interface ShopSummaryRef {
  id: number;
  code: string;
  name: string;
  status: string;
  city: string | null;
  area: string | null;
  isPrimary: boolean;
}

export interface ShopScopedActor {
  id: number;
  role: 'owner' | 'seller';
  assignedShopId?: number | null;
  ipAddress?: string | null;
}

export type EffectiveShopScope =
  | {
      mode: 'single';
      shopId: number;
      shopIds: null;
      shop: ShopSummaryRef;
      shops: null;
    }
  | {
      mode: 'all';
      shopId: null;
      shopIds: number[];
      shop: null;
      shops: ShopSummaryRef[];
    };

export class ShopAccessError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ShopAccessError';
    this.status = status;
    this.code = code;
  }

  get statusCode(): number {
    return this.status;
  }
}

export function isShopAccessError(err: unknown): err is ShopAccessError {
  return err instanceof ShopAccessError;
}

export async function resolveEffectiveShopScope(
  actor: ShopScopedActor,
  requestedShopIdRaw?: string | number | null,
  options: {
    requireSingleShopForWrite?: boolean;
    includeArchivedForOwnerAll?: boolean;
    executor?: Pick<RuntimeDb, 'select'>;
  } = {}
): Promise<EffectiveShopScope> {
  const db = options.executor ?? getRuntimeDb();
  const { shops } = getRuntimeTables();

  const rawNormalized =
    requestedShopIdRaw === undefined || requestedShopIdRaw === null
      ? ''
      : String(requestedShopIdRaw).trim();

  if (actor.role === 'seller') {
    const assignedId = actor.assignedShopId ?? null;
    if (!assignedId || !Number.isInteger(assignedId) || assignedId <= 0) {
      throw new ShopAccessError(
        403,
        'SHOP_NOT_ASSIGNED',
        'No active shop is assigned to this shopkeeper account. Contact the owner.'
      );
    }

    if (rawNormalized !== '') {
      const requestedNumeric = Number(rawNormalized);
      if (
        rawNormalized.toLowerCase() === 'all' ||
        !Number.isInteger(requestedNumeric) ||
        requestedNumeric !== assignedId
      ) {
        await writeAuditLog({
          shopId: assignedId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CROSS_SHOP_ACCESS_DENIED',
          actionResult: 'denied',
          entityType: 'shop',
          entityId: rawNormalized,
          newValues: {
            assignedShopId: assignedId,
            requestedShopId: rawNormalized,
          },
          ipAddress: actor.ipAddress ?? null,
        }).catch(() => {});

        throw new ShopAccessError(
          403,
          'CROSS_SHOP_ACCESS_DENIED',
          'Access denied: Shopkeepers can only access data for their assigned shop.'
        );
      }
    }

    const [shopRow] = await db
      .select({
        id: shops.id,
        code: shops.code,
        name: shops.name,
        status: shops.status,
        city: shops.city,
        area: shops.area,
        isPrimary: shops.isPrimary,
      })
      .from(shops)
      .where(eq(shops.id, assignedId))
      .limit(1);

    if (!shopRow) {
      throw new ShopAccessError(
        403,
        'SHOP_NOT_FOUND',
        'Assigned shop no longer exists. Contact the owner.'
      );
    }
    if (shopRow.status !== 'active') {
      throw new ShopAccessError(
        403,
        'ASSIGNED_SHOP_INACTIVE',
        `Your assigned shop (${shopRow.name}) is currently ${shopRow.status}. Contact the owner.`
      );
    }

    return {
      mode: 'single',
      shopId: shopRow.id,
      shopIds: null,
      shop: shopRow,
      shops: null,
    };
  }

  // Owner path
  if (rawNormalized === '' || rawNormalized.toLowerCase() === 'all') {
    if (options.requireSingleShopForWrite) {
      throw new ShopAccessError(
        400,
        'SHOP_REQUIRED_FOR_WRITE',
        'Please select a specific active shop before performing this operation.'
      );
    }

    let shopRows = await db
      .select({
        id: shops.id,
        code: shops.code,
        name: shops.name,
        status: shops.status,
        city: shops.city,
        area: shops.area,
        isPrimary: shops.isPrimary,
      })
      .from(shops)
      .where(
        options.includeArchivedForOwnerAll ? undefined : ne(shops.status, 'archived')
      );

    if (shopRows.length === 0) {
      const [anyShopCount] = await db.select({ cnt: sql<number>`COUNT(*)` }).from(shops);
      if (Number(anyShopCount?.cnt ?? 0) === 0) {
        await ensureShopDefaults(1);
        shopRows = await db
          .select({
            id: shops.id,
            code: shops.code,
            name: shops.name,
            status: shops.status,
            city: shops.city,
            area: shops.area,
            isPrimary: shops.isPrimary,
          })
          .from(shops)
          .where(
            options.includeArchivedForOwnerAll ? undefined : ne(shops.status, 'archived')
          );
      }
    }

    return {
      mode: 'all',
      shopId: null,
      shopIds: shopRows.map((s) => s.id),
      shop: null,
      shops: shopRows,
    };
  }

  const parsedShopId = Number(rawNormalized);
  if (!Number.isInteger(parsedShopId) || parsedShopId <= 0) {
    throw new ShopAccessError(400, 'INVALID_SHOP_ID', 'Invalid shopId parameter.');
  }

  let [shopRow] = await db
    .select({
      id: shops.id,
      code: shops.code,
      name: shops.name,
      status: shops.status,
      city: shops.city,
      area: shops.area,
      isPrimary: shops.isPrimary,
    })
    .from(shops)
    .where(eq(shops.id, parsedShopId))
    .limit(1);

  if (!shopRow && parsedShopId === 1) {
    const [anyShopCount] = await db.select({ cnt: sql<number>`COUNT(*)` }).from(shops);
    if (Number(anyShopCount?.cnt ?? 0) === 0) {
      await ensureShopDefaults(1);
      [shopRow] = await db
        .select({
          id: shops.id,
          code: shops.code,
          name: shops.name,
          status: shops.status,
          city: shops.city,
          area: shops.area,
          isPrimary: shops.isPrimary,
        })
        .from(shops)
        .where(eq(shops.id, 1))
        .limit(1);
    }
  }

  if (!shopRow) {
    throw new ShopAccessError(404, 'SHOP_NOT_FOUND', `Shop #${parsedShopId} was not found.`);
  }

  if (options.requireSingleShopForWrite && shopRow.status !== 'active') {
    throw new ShopAccessError(
      400,
      'SHOP_NOT_ACTIVE',
      `Shop "${shopRow.name}" is ${shopRow.status}. Activate it before recording new transactions.`
    );
  }

  return {
    mode: 'single',
    shopId: shopRow.id,
    shopIds: null,
    shop: shopRow,
    shops: null,
  };
}

export async function assertRecordMatchesShopScope(params: {
  recordShopId: number;
  scope: EffectiveShopScope;
  actor: ShopScopedActor;
  entityType: string;
  entityId: string | number;
}): Promise<void> {
  if (params.actor.role === 'seller') {
    const assigned = params.actor.assignedShopId ?? null;
    if (!assigned || params.recordShopId !== assigned) {
      await writeAuditLog({
        shopId: assigned,
        userId: params.actor.id,
        userRole: params.actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: params.entityType,
        entityId: params.entityId,
        newValues: {
          assignedShopId: assigned,
          recordShopId: params.recordShopId,
        },
        ipAddress: params.actor.ipAddress ?? null,
      }).catch(() => {});

      throw new ShopAccessError(
        403,
        'CROSS_SHOP_ACCESS_DENIED',
        'Access denied: This record belongs to another shop.'
      );
    }
  }

  if (params.scope.mode === 'single' && params.recordShopId !== params.scope.shopId) {
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      `Record belongs to Shop #${params.recordShopId}, outside selected Shop #${params.scope.shopId}.`
    );
  }
}

export async function assertShopActiveForWrite(
  executor: Pick<RuntimeDb, 'select'>,
  shopId: number | null | undefined,
  actor?: { role?: string }
): Promise<ShopSummaryRef> {
  if (!shopId || !Number.isInteger(shopId) || shopId <= 0) {
    throw new ShopAccessError(
      400,
      'SHOP_REQUIRED_FOR_WRITE',
      'A specific active shop is required before recording or modifying business data.'
    );
  }

  const { shops } = getRuntimeTables();
  const [shopRow] = await executor
    .select({
      id: shops.id,
      code: shops.code,
      name: shops.name,
      status: shops.status,
      city: shops.city,
      area: shops.area,
      isPrimary: shops.isPrimary,
    })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);

  if (!shopRow) {
    throw new ShopAccessError(404, 'SHOP_NOT_FOUND', `Shop #${shopId} was not found.`);
  }

  if (shopRow.status !== 'active') {
    const isSeller = actor?.role === 'seller';
    throw new ShopAccessError(
      isSeller ? 403 : 400,
      isSeller ? 'ASSIGNED_SHOP_INACTIVE' : 'SHOP_NOT_ACTIVE',
      `Shop "${shopRow.name}" is ${shopRow.status}. Activate it before recording or modifying transactions.`
    );
  }

  return shopRow;
}

export async function getShopSummaryMap(
  executor?: Pick<RuntimeDb, 'select'>
): Promise<Map<number, ShopSummaryRef>> {
  const db = executor ?? getRuntimeDb();
  const { shops } = getRuntimeTables();
  const rows = await db
    .select({
      id: shops.id,
      code: shops.code,
      name: shops.name,
      status: shops.status,
      city: shops.city,
      area: shops.area,
      isPrimary: shops.isPrimary,
    })
    .from(shops);
  return new Map(rows.map((s) => [s.id, s]));
}
