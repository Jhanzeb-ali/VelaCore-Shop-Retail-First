import { and, asc, eq, ne, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
} from '../../db/runtime.ts';
import { ciLike, isUniqueConstraintError } from '../../db/dialect.ts';
import { writeAuditLog } from '../security.ts';
import { normalizeCategoryName, slugifyCategoryName } from '../lib/validations/catalog.ts';

export async function listCategories(params: {
  q?: string;
  status: 'active' | 'archived' | 'all';
  role: 'owner' | 'seller';
}) {
  if (params.role !== 'owner' && params.status !== 'active') {
    return {
      ok: false as const,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Sellers can only view active categories',
    };
  }

  const db = getRuntimeDb();
  const { categories, products } = getRuntimeTables();

  const conditions: SQL[] = [];
  if (params.role !== 'owner') {
    conditions.push(eq(categories.status, 'active'));
  } else if (params.status !== 'all') {
    conditions.push(eq(categories.status, params.status));
  }

  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conditions.push(or(ciLike(categories.name, pattern), ciLike(categories.description, pattern))!);
  }

  const rows = await db
    .select({
      id: categories.id,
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
    .leftJoin(products, eq(products.categoryId, categories.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .groupBy(categories.id)
    .orderBy(asc(categories.name));

  return { ok: true as const, categories: rows };
}

export async function getCategoryById(id: number, role: 'owner' | 'seller') {
  const db = getRuntimeDb();
  const { categories, products } = getRuntimeTables();

  const rows = await db
    .select({
      id: categories.id,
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
    .leftJoin(products, eq(products.categoryId, categories.id))
    .where(eq(categories.id, id))
    .groupBy(categories.id)
    .limit(1);

  if (rows.length === 0) return null;
  const cat = rows[0];
  if (role !== 'owner' && cat.status !== 'active') return null;
  return cat;
}

export async function createCategory(
  actor: { id: number; role: string },
  input: { name: string; description?: string | null },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();

  const cleanName = input.name.trim().replace(/\s+/g, ' ');
  const normalizedName = normalizeCategoryName(cleanName);
  const baseSlug = slugifyCategoryName(cleanName);

  const existing = await db
    .select({ id: categories.id })
    .from(categories)
    .where(eq(categories.normalizedName, normalizedName))
    .limit(1);

  if (existing.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_CATEGORY',
      error: 'A category with this name already exists',
    };
  }

  try {
    const created = await runInRuntimeTransaction(async (tx) => {
      const [row] = await tx
        .insert(categories)
        .values({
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
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CATEGORY',
        error: 'A category with this name already exists',
      };
    }
    throw err;
  }
}

export async function updateCategory(
  actor: { id: number; role: string },
  id: number,
  input: {
    name?: string;
    description?: string | null;
    status?: 'active' | 'archived';
    isActive?: boolean;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();

  const existingRows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Category not found' };
  }
  const existing = existingRows[0];

  const nextName = input.name ? input.name.trim().replace(/\s+/g, ' ') : existing.name;
  const nextNormalizedName = normalizeCategoryName(nextName);
  const nextSlug = input.name ? slugifyCategoryName(nextName) : existing.slug;

  if (nextNormalizedName !== existing.normalizedName) {
    const duplicate = await db
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.normalizedName, nextNormalizedName), ne(categories.id, id)))
      .limit(1);
    if (duplicate.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CATEGORY',
        error: 'Another category with this name already exists',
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
    if (isUniqueConstraintError(err)) {
      return {
        ok: false as const,
        status: 409,
        code: 'DUPLICATE_CATEGORY',
        error: 'Another category with this name already exists',
      };
    }
    throw err;
  }
}

export async function setCategoryStatus(
  actor: { id: number; role: string },
  id: number,
  targetStatus: 'active' | 'archived',
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { categories } = getRuntimeTables();

  const existingRows = await db.select().from(categories).where(eq(categories.id, id)).limit(1);
  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Category not found' };
  }
  const existing = existingRows[0];

  const updated = await runInRuntimeTransaction(async (tx) => {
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

  const detail = await getCategoryById(id, 'owner');
  return { ok: true as const, category: detail ?? { ...updated, productCount: 0, activeProductCount: 0 } };
}
