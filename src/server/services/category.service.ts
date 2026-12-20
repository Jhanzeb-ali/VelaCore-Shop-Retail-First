import { and, asc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import { ciLike, isUniqueConstraintError } from '../../db/dialect.ts';
import { writeAuditLog } from '../security.ts';
import { normalizeCategoryName, slugifyCategoryName } from '../lib/validations/catalog.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';

export async function listCategories(params: {
  q?: string;
  status: 'active' | 'archived' | 'all';
  role: 'owner' | 'seller';
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  const db = getRuntimeDb();
  const { categories, products, shops } = getRuntimeTables();

  const conditions: SQL[] = [];
  if (params.shopId && params.shopId > 0) {
    conditions.push(eq(categories.shopId, params.shopId));
  } else if (params.shopIds && params.shopIds.length > 0) {
    conditions.push(inArray(categories.shopId, params.shopIds));
  }

  if (params.status !== 'all') {
    conditions.push(eq(categories.status, params.status));
  }

  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(or(ciLike(categories.name, pattern), ciLike(categories.description, pattern))!);
  }

  const rows = await db
    .select({
      id: categories.id,
      shopId: categories.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      name: categories.name,
      slug: categories.slug,
      description: categories.description,
      status: categories.status,
      isActive: categories.isActive,
      createdAt: categories.createdAt,
      updatedAt: categories.updatedAt,
      productCount: sql<number>`CAST(COUNT(${products.id}) AS INTEGER)`,
      activeProductCount: sql<number>`CAST(COALESCE(SUM(CASE WHEN ${products.status} = 'active' THEN 1 ELSE 0 END), 0) AS INTEGER)`,
    })
    .from(categories)
    .leftJoin(shops, eq(categories.shopId, shops.id))
    .leftJoin(products, eq(products.categoryId, categories.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .groupBy(categories.id, shops.code, shops.name)
    .orderBy(asc(categories.name), asc(categories.id));

  return { ok: true as const, categories: rows };
}

export async function getCategoryById(
  id: number,
  role: 'owner' | 'seller',
  shopId?: number | null,
  actor?: { id: number; role: string; ipAddress?: string | null }
) {
  const db = getRuntimeDb();
  const { categories, products, shops } = getRuntimeTables();

  const rows = await db
    .select({
      id: categories.id,
      shopId: categories.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      name: categories.name,
      slug: categories.slug,
      description: categories.description,
      status: categories.status,
      isActive: categories.isActive,
      createdAt: categories.createdAt,
      updatedAt: categories.updatedAt,
      productCount: sql<number>`CAST(COUNT(${products.id}) AS INTEGER)`,
      activeProductCount: sql<number>`CAST(COALESCE(SUM(CASE WHEN ${products.status} = 'active' THEN 1 ELSE 0 END), 0) AS INTEGER)`,
    })
    .from(categories)
    .leftJoin(shops, eq(categories.shopId, shops.id))
    .leftJoin(products, eq(products.categoryId, categories.id))
    .where(eq(categories.id, id))
    .groupBy(categories.id, shops.code, shops.name)
    .limit(1);

  if (rows.length === 0) return null;
  const cat = rows[0];
  if (shopId && cat.shopId !== shopId) {
    if (actor?.role === 'seller') {
      await writeAuditLog({
        shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'category',
        entityId: id,
        newValues: { requestedId: id, recordShopId: cat.shopId, actorShopId: shopId },
        ipAddress: actor.ipAddress ?? null,
      }).catch(() => {});
    }
    throw new ShopAccessError(
      403,
      'CROSS_SHOP_ACCESS_DENIED',
      'Access denied: Category belongs to another shop.'
    );
  }
  if (role !== 'owner' && cat.status !== 'active' && !shopId) return null;
  return cat;
}

export async function createCategory(
  actor: { id: number; role: string; shopId?: number | null },
  input: { name: string; description?: string | null; shopId?: number | null },
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const targetShopId = actor.role === 'seller' ? actor.shopId : (input.shopId ?? actor.shopId ?? null);
  if (!targetShopId || targetShopId <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'A specific active shop must be selected to create a category',
    };
  }

  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();

  const cleanName = input.name.trim().replace(/\s+/g, ' ');
  const normalizedName = normalizeCategoryName(cleanName);
  const baseSlug = slugifyCategoryName(cleanName);

  const existing = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.shopId, targetShopId), eq(categories.normalizedName, normalizedName)))
    .limit(1);

  if (existing.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_CATEGORY',
      error: 'A category with this name already exists in this shop',
    };
  }

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, targetShopId, actor);
      const [row] = await tx
        .insert(categories)
        .values({
          shopId: targetShopId,
          name: cleanName,
          normalizedName,
          slug: baseSlug,
          description: input.description?.trim() ? input.description.trim() : null,
          status: 'active',
          isActive: true,
        })
        .returning();

      await writeAuditLog(
        {
          shopId: targetShopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CATEGORY_CREATED',
          entityType: 'category',
          entityId: row.id,
          newValues: row,
          ipAddress,
        },
        tx
      );

      return row;
    });

    return { ok: true as const, category: { ...created, productCount: 0, activeProductCount: 0 } };
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CATEGORY',
        error: 'A category with this name already exists in this shop',
      };
    }
    throw err;
  }
}

export async function updateCategory(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  input: {
    name?: string;
    description?: string | null;
    status?: 'active' | 'archived';
    isActive?: boolean;
  },
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();

  const existingRows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Category not found' };
  }
  const existing = existingRows[0];

  if (actor.shopId && existing.shopId !== actor.shopId) {
    if (actor.role === 'seller') {
      await writeAuditLog({
        shopId: actor.shopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CROSS_SHOP_ACCESS_DENIED',
        actionResult: 'denied',
        entityType: 'category',
        entityId: id,
        newValues: { recordShopId: existing.shopId, actorShopId: actor.shopId },
        ipAddress,
      }).catch(() => {});
    }
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Category belongs to another shop.',
    };
  }

  const nextName = input.name ? input.name.trim().replace(/\s+/g, ' ') : existing.name;
  const nextNormalizedName = normalizeCategoryName(nextName);
  const nextSlug = input.name ? slugifyCategoryName(nextName) : existing.slug;

  if (nextNormalizedName !== existing.normalizedName) {
    const duplicate = await db
      .select({ id: categories.id })
      .from(categories)
      .where(
        and(
          eq(categories.shopId, existing.shopId),
          eq(categories.normalizedName, nextNormalizedName),
          ne(categories.id, id)
        )
      )
      .limit(1);
    if (duplicate.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CATEGORY',
        error: 'Another category with this name already exists in this shop',
      };
    }
  }

  let nextStatus = existing.status as 'active' | 'archived';
  if (input.status !== undefined) {
    nextStatus = input.status;
  } else if (input.isActive !== undefined) {
    nextStatus = input.isActive ? 'active' : 'archived';
  }
  const nextIsActive = nextStatus === 'active';

  try {
    const updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [row] = await tx
        .update(categories)
        .set({
          name: nextName,
          normalizedName: nextNormalizedName,
          slug: nextSlug,
          description:
            input.description !== undefined
              ? input.description?.trim() || null
              : existing.description,
          status: nextStatus,
          isActive: nextIsActive,
          updatedAt: new Date(),
        })
        .where(eq(categories.id, id))
        .returning();

      const action =
        nextStatus !== existing.status
          ? nextStatus === 'archived'
            ? 'CATEGORY_ARCHIVED'
            : 'CATEGORY_RESTORED'
          : 'CATEGORY_UPDATED';

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action,
          entityType: 'category',
          entityId: id,
          previousValues: existing,
          newValues: row,
          ipAddress,
        },
        tx
      );

      return row;
    });

    const detail = await getCategoryById(id, 'owner');
    return { ok: true as const, category: detail ?? { ...updated, productCount: 0, activeProductCount: 0 } };
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CATEGORY',
        error: 'Another category with this name already exists in this shop',
      };
    }
    throw err;
  }
}

export async function setCategoryStatus(
  actor: { id: number; role: string; shopId?: number | null },
  id: number,
  targetStatus: 'active' | 'archived',
  ipAddress?: string | null
) {
  if (actor.role === 'seller' && (!actor.shopId || actor.shopId <= 0)) {
    return {
      ok: false as const,
      status: 403,
      code: 'SHOP_NOT_ASSIGNED',
      error: 'No active shop is assigned to this shopkeeper account.',
    };
  }
  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();

  const existingRows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Category not found' };
  }
  const existing = existingRows[0];

  if (actor.shopId && existing.shopId !== actor.shopId) {
    return {
      ok: false as const,
      status: 403,
      code: 'CROSS_SHOP_ACCESS_DENIED',
      error: 'Access denied: Category belongs to another shop.',
    };
  }

  let updated;
  try {
    updated = await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      const [row] = await tx
        .update(categories)
        .set({
          status: targetStatus,
          isActive: targetStatus === 'active',
          updatedAt: new Date(),
        })
        .where(eq(categories.id, id))
        .returning();

      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: targetStatus === 'archived' ? 'CATEGORY_ARCHIVED' : 'CATEGORY_RESTORED',
          entityType: 'category',
          entityId: id,
          previousValues: { status: existing.status, isActive: existing.isActive },
          newValues: { status: row.status, isActive: row.isActive },
          ipAddress,
        },
        tx
      );

      return row;
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  const detail = await getCategoryById(id, 'owner');
  return { ok: true as const, category: detail ?? { ...updated, productCount: 0, activeProductCount: 0 } };
}

export async function deleteCategorySafe(
  actor: { id: number; role: string },
  id: number,
  ipAddress?: string | null
) {
  if (actor.role !== 'owner') {
    return { ok: false as const, status: 403, code: 'FORBIDDEN', error: 'Only the owner can delete categories.' };
  }

  const db = getRuntimeDb();
  const { categories, products } = getRuntimeTables();

  const [existing] = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  if (!existing) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Category not found' };
  }

  const [linkedProd] = await db
    .select({ id: products.id })
    .from(products)
    .where(eq(products.categoryId, id))
    .limit(1);
  if (linkedProd) {
    return {
      ok: false as const,
      status: 409,
      code: 'CATEGORY_IN_USE',
      error: 'Cannot delete category while products are assigned to it. Archive it instead.',
    };
  }

  try {
    await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, existing.shopId, actor);
      await tx.delete(categories).where(eq(categories.id, id));
      await writeAuditLog(
        {
          shopId: existing.shopId,
          userId: actor.id,
          userRole: actor.role,
          action: 'CATEGORY_DELETED',
          entityType: 'category',
          entityId: id,
          previousValues: existing,
          ipAddress,
        },
        tx
      );
    });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }

  return { ok: true as const };
}
