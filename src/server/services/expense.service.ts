import { and, asc, desc, eq, gte, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  getRuntimeDb,
  getRuntimeTables,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import {
  ciLike,
  sqlCastInt,
  sqlCountAllInt,
  sqlCountFilterInt,
  sqlGreatestZero,
  toBool,
  toDateValue,
} from '../../db/dialect.ts';
import { getDateRangeBounds, nextSequenceCode } from '../format.ts';
import { writeAuditLog } from '../security.ts';
import {
  ensureAccountingDefaults,
  normalizeNameKey,
  postJournalEntryInTx,
  resolvePaymentCashAccountCode,
} from './accounting.service.ts';
import { isValidStorageKey } from './r2-storage.service.ts';

export interface ExpenseActor {
  id: number;
  role: string;
}

export async function listExpenseCategories(includeArchived = false) {
  const db = getRuntimeDb();
  const { chartOfAccounts, expenseCategories, expenses } = getRuntimeTables();
  await ensureAccountingDefaults();

  const whereClause = includeArchived ? undefined : eq(expenseCategories.status, 'active');

  const [rows, usageRows] = await Promise.all([
    db
      .select({
        id: expenseCategories.id,
        name: expenseCategories.name,
        normalizedName: expenseCategories.normalizedName,
        accountId: expenseCategories.accountId,
        accountCode: chartOfAccounts.code,
        accountName: chartOfAccounts.name,
        accountIsActive: chartOfAccounts.isActive,
        description: expenseCategories.description,
        isDefault: expenseCategories.isDefault,
        status: expenseCategories.status,
        createdAt: expenseCategories.createdAt,
        updatedAt: expenseCategories.updatedAt,
      })
      .from(expenseCategories)
      .innerJoin(chartOfAccounts, eq(expenseCategories.accountId, chartOfAccounts.id))
      .where(whereClause)
      .orderBy(desc(expenseCategories.isDefault), asc(expenseCategories.name)),
    db
      .select({
        categoryId: expenses.categoryId,
        expenseCount: sqlCountAllInt(),
        postedTotalPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${expenses.status} = 'posted' then ${expenses.amountPaisa} else 0 end), 0)`
        ),
      })
      .from(expenses)
      .groupBy(expenses.categoryId),
  ]);

  const usageMap = new Map(usageRows.map((u) => [u.categoryId, u]));

  return rows.map((r) => {
    const usage = usageMap.get(r.id);
    return {
      ...r,
      accountIsActive: toBool(r.accountIsActive),
      isDefault: toBool(r.isDefault),
      expenseCount: Number(usage?.expenseCount || 0),
      postedTotalPaisa: Number(usage?.postedTotalPaisa || 0),
    };
  });
}

export async function createExpenseCategory(
  actor: ExpenseActor,
  input: {
    name: string;
    accountId: number;
    description?: string | null;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { chartOfAccounts, expenseCategories } = getRuntimeTables();
  await ensureAccountingDefaults();

  const norm = normalizeNameKey(input.name);
  const [dup, accRows] = await Promise.all([
    db
      .select({ id: expenseCategories.id, name: expenseCategories.name })
      .from(expenseCategories)
      .where(eq(expenseCategories.normalizedName, norm))
      .limit(1),
    db.select().from(chartOfAccounts).where(eq(chartOfAccounts.id, input.accountId)).limit(1),
  ]);

  if (dup.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_CATEGORY',
      error: `Expense category "${dup[0].name}" already exists`,
    };
  }

  const acc = accRows[0];
  if (!acc || acc.accountType !== 'expense' || !toBool(acc.isActive)) {
    return {
      ok: false as const,
      status: 400,
      code: 'INVALID_EXPENSE_ACCOUNT',
      error: 'Category must be mapped to an active Expense account in Chart of Accounts',
    };
  }

  const [created] = await db
    .insert(expenseCategories)
    .values({
      name: input.name.trim(),
      normalizedName: norm,
      accountId: acc.id,
      description: input.description?.trim() || null,
      isDefault: false,
      status: 'active',
    })
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'EXPENSE_CATEGORY_CREATED',
    entityType: 'expense_category',
    entityId: created.id,
    newValues: { ...created, accountCode: acc.code, accountName: acc.name },
    ipAddress,
  });

  return { ok: true as const, status: 201 as const, category: created };
}

export async function updateExpenseCategory(
  actor: ExpenseActor,
  id: number,
  input: {
    name?: string;
    accountId?: number;
    description?: string | null;
    status?: 'active' | 'archived';
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { chartOfAccounts, expenseCategories } = getRuntimeTables();
  await ensureAccountingDefaults();

  const existingRows = await db
    .select()
    .from(expenseCategories)
    .where(eq(expenseCategories.id, id))
    .limit(1);

  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Expense category not found' };
  }
  const existing = existingRows[0];

  if (existing.normalizedName === 'other' && input.status === 'archived') {
    return {
      ok: false as const,
      status: 400,
      code: 'DEFAULT_CATEGORY_LOCKED',
      error: 'The fallback "Other" expense category cannot be archived',
    };
  }

  let nextAccountId = existing.accountId;
  if (input.accountId !== undefined) {
    const [acc] = await db
      .select()
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.id, input.accountId))
      .limit(1);
    if (!acc || acc.accountType !== 'expense' || !toBool(acc.isActive)) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_EXPENSE_ACCOUNT',
        error: 'Category must map to an active Expense account',
      };
    }
    nextAccountId = acc.id;
  }

  let nextName = existing.name;
  let nextNorm = existing.normalizedName;
  if (input.name !== undefined) {
    const norm = normalizeNameKey(input.name);
    if (norm !== existing.normalizedName) {
      const dup = await db
        .select({ id: expenseCategories.id })
        .from(expenseCategories)
        .where(eq(expenseCategories.normalizedName, norm))
        .limit(1);
      if (dup.length > 0) {
        return {
          ok: false as const,
          status: 409,
          code: 'DUPLICATE_CATEGORY',
          error: 'Another expense category already uses that name',
        };
      }
      nextName = input.name.trim();
      nextNorm = norm;
    }
  }

  const [updated] = await db
    .update(expenseCategories)
    .set({
      name: nextName,
      normalizedName: nextNorm,
      accountId: nextAccountId,
      description:
        input.description !== undefined ? input.description?.trim() || null : existing.description,
      status: input.status ?? existing.status,
      updatedAt: new Date(),
    })
    .where(eq(expenseCategories.id, id))
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'EXPENSE_CATEGORY_UPDATED',
    entityType: 'expense_category',
    entityId: id,
    previousValues: existing,
    newValues: updated,
    ipAddress,
  });

  return { ok: true as const, status: 200 as const, category: updated };
}

export async function listExpenses(query: {
  q?: string;
  categoryId?: number;
  status: 'all' | 'draft' | 'posted' | 'reversed';
  paidStatus: 'all' | 'unpaid' | 'partial' | 'paid';
  paymentMethod?: string;
  preset: string;
  start?: string;
  end?: string;
  page: number;
  pageSize: number;
}) {
  const db = getRuntimeDb();
  const { chartOfAccounts, expenseCategories, expenses, users } = getRuntimeTables();
  await ensureAccountingDefaults();

  const conds: SQL[] = [];
  if (query.categoryId) {
    conds.push(eq(expenses.categoryId, query.categoryId));
  }
  if (query.status !== 'all') {
    conds.push(eq(expenses.status, query.status));
  }
  if (query.paidStatus !== 'all') {
    conds.push(eq(expenses.paidStatus, query.paidStatus));
  }
  if (query.paymentMethod && query.paymentMethod !== 'all') {
    conds.push(ciLike(expenses.paymentMethod, query.paymentMethod));
  }
  if (query.preset && query.preset !== 'all') {
    const bounds = getDateRangeBounds(query.preset, query.start, query.end);
    conds.push(gte(expenses.expenseDate, bounds.start));
    conds.push(lte(expenses.expenseDate, bounds.end));
  } else if (query.start && query.end) {
    const bounds = getDateRangeBounds('custom', query.start, query.end);
    conds.push(gte(expenses.expenseDate, bounds.start));
    conds.push(lte(expenses.expenseDate, bounds.end));
  }

  if (query.q && query.q.trim()) {
    const pattern = `%${query.q.trim()}%`;
    conds.push(
      or(
        ciLike(expenses.expenseNumber, pattern),
        ciLike(expenses.description, pattern),
        ciLike(expenses.category, pattern),
        ciLike(expenses.referenceNumber, pattern),
        ciLike(expenses.notes, pattern)
      )!
    );
  }

  const whereClause = conds.length > 0 ? and(...conds) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [countRes, summaryRows, breakdownRows, rows] = await Promise.all([
    db.select({ total: sqlCountAllInt() }).from(expenses).where(whereClause),
    db
      .select({
        postedCount: sqlCountFilterInt(sql`${expenses.status} = 'posted'`),
        postedTotalPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${expenses.status} = 'posted' then ${expenses.amountPaisa} else 0 end), 0)`
        ),
        postedPaidPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${expenses.status} = 'posted' then ${expenses.paidAmountPaisa} else 0 end), 0)`
        ),
        postedUnpaidPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${expenses.status} = 'posted' then ${sqlGreatestZero(sql`${expenses.amountPaisa} - ${expenses.paidAmountPaisa}`)} else 0 end), 0)`
        ),
        draftCount: sqlCountFilterInt(sql`${expenses.status} = 'draft'`),
        draftTotalPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${expenses.status} = 'draft' then ${expenses.amountPaisa} else 0 end), 0)`
        ),
        reversedCount: sqlCountFilterInt(sql`${expenses.status} = 'reversed'`),
        reversedTotalPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${expenses.status} = 'reversed' then ${expenses.amountPaisa} else 0 end), 0)`
        ),
      })
      .from(expenses)
      .where(whereClause),
    db
      .select({
        categoryId: expenses.categoryId,
        categoryName: sql<string>`coalesce(${expenseCategories.name}, ${expenses.category})`,
        accountCode: sql<string>`coalesce(${chartOfAccounts.code}, '5990')`,
        count: sqlCountAllInt(),
        totalPaisa: sqlCastInt(sql`coalesce(sum(${expenses.amountPaisa}), 0)`),
      })
      .from(expenses)
      .leftJoin(expenseCategories, eq(expenses.categoryId, expenseCategories.id))
      .leftJoin(chartOfAccounts, eq(expenses.accountId, chartOfAccounts.id))
      .where(whereClause ? and(whereClause, eq(expenses.status, 'posted')) : eq(expenses.status, 'posted'))
      .groupBy(
        expenses.categoryId,
        sql`coalesce(${expenseCategories.name}, ${expenses.category})`,
        sql`coalesce(${chartOfAccounts.code}, '5990')`
      ),
    db
      .select({
        id: expenses.id,
        expenseNumber: expenses.expenseNumber,
        categoryId: expenses.categoryId,
        category: expenses.category,
        categoryName: sql<string>`coalesce(${expenseCategories.name}, ${expenses.category})`,
        accountId: expenses.accountId,
        accountCode: chartOfAccounts.code,
        accountName: chartOfAccounts.name,
        description: expenses.description,
        amountPaisa: expenses.amountPaisa,
        expenseDate: expenses.expenseDate,
        paymentMethod: expenses.paymentMethod,
        status: expenses.status,
        paidStatus: expenses.paidStatus,
        paidAmountPaisa: expenses.paidAmountPaisa,
        referenceNumber: expenses.referenceNumber,
        attachmentUrl: expenses.attachmentUrl,
        attachmentStorageKey: expenses.attachmentStorageKey,
        attachmentName: expenses.attachmentName,
        notes: expenses.notes,
        reversedAt: expenses.reversedAt,
        reversalReason: expenses.reversalReason,
        createdByName: users.fullName,
        createdAt: expenses.createdAt,
        updatedAt: expenses.updatedAt,
      })
      .from(expenses)
      .leftJoin(expenseCategories, eq(expenses.categoryId, expenseCategories.id))
      .leftJoin(chartOfAccounts, eq(expenses.accountId, chartOfAccounts.id))
      .leftJoin(users, eq(expenses.createdBy, users.id))
      .where(whereClause)
      .orderBy(desc(expenses.expenseDate), desc(expenses.id))
      .limit(query.pageSize)
      .offset(offset),
  ]);

  const total = Number(countRes[0]?.total || 0);
  const sumRow = summaryRows[0];

  return {
    expenses: rows.map((r) => ({
      ...r,
      remainingPayablePaisa:
        r.status === 'posted' ? Math.max(0, r.amountPaisa - r.paidAmountPaisa) : 0,
    })),
    summary: {
      postedCount: Number(sumRow?.postedCount || 0),
      postedTotalPaisa: Number(sumRow?.postedTotalPaisa || 0),
      postedPaidPaisa: Number(sumRow?.postedPaidPaisa || 0),
      postedUnpaidPaisa: Number(sumRow?.postedUnpaidPaisa || 0),
      draftCount: Number(sumRow?.draftCount || 0),
      draftTotalPaisa: Number(sumRow?.draftTotalPaisa || 0),
      reversedCount: Number(sumRow?.reversedCount || 0),
      reversedTotalPaisa: Number(sumRow?.reversedTotalPaisa || 0),
    },
    categoryBreakdown: breakdownRows
      .map((b) => ({
        categoryId: b.categoryId,
        categoryName: b.categoryName,
        accountCode: b.accountCode,
        count: Number(b.count || 0),
        totalPaisa: Number(b.totalPaisa || 0),
      }))
      .sort((a, b) => b.totalPaisa - a.totalPaisa),
    pagination: {
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    },
  };
}

export async function getExpenseDetail(id: number) {
  const db = getRuntimeDb();
  const {
    chartOfAccounts,
    expenseCategories,
    expensePayments,
    expenses,
    journalEntries,
    journalEntryLines,
    users,
  } = getRuntimeTables();
  await ensureAccountingDefaults();

  const rows = await db
    .select({
      id: expenses.id,
      expenseNumber: expenses.expenseNumber,
      categoryId: expenses.categoryId,
      category: expenses.category,
      categoryName: sql<string>`coalesce(${expenseCategories.name}, ${expenses.category})`,
      accountId: expenses.accountId,
      accountCode: chartOfAccounts.code,
      accountName: chartOfAccounts.name,
      description: expenses.description,
      amountPaisa: expenses.amountPaisa,
      expenseDate: expenses.expenseDate,
      paymentMethod: expenses.paymentMethod,
      status: expenses.status,
      paidStatus: expenses.paidStatus,
      paidAmountPaisa: expenses.paidAmountPaisa,
      referenceNumber: expenses.referenceNumber,
      attachmentUrl: expenses.attachmentUrl,
      attachmentStorageKey: expenses.attachmentStorageKey,
      attachmentName: expenses.attachmentName,
      notes: expenses.notes,
      reversedBy: expenses.reversedBy,
      reversedAt: expenses.reversedAt,
      reversalReason: expenses.reversalReason,
      createdBy: expenses.createdBy,
      createdByName: users.fullName,
      createdAt: expenses.createdAt,
      updatedAt: expenses.updatedAt,
    })
    .from(expenses)
    .leftJoin(expenseCategories, eq(expenses.categoryId, expenseCategories.id))
    .leftJoin(chartOfAccounts, eq(expenses.accountId, chartOfAccounts.id))
    .leftJoin(users, eq(expenses.createdBy, users.id))
    .where(eq(expenses.id, id))
    .limit(1);

  if (rows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Expense not found' };
  }

  const exp = rows[0];
  let reversedByName: string | null = null;
  if (exp.reversedBy) {
    const revUser = await db
      .select({ fullName: users.fullName })
      .from(users)
      .where(eq(users.id, exp.reversedBy))
      .limit(1);
    reversedByName = revUser[0]?.fullName || null;
  }

  const payRows = await db
    .select({
      id: expensePayments.id,
      paymentNumber: expensePayments.paymentNumber,
      amountPaisa: expensePayments.amountPaisa,
      entryType: expensePayments.entryType,
      paymentMethod: expensePayments.paymentMethod,
      accountId: expensePayments.accountId,
      accountCode: chartOfAccounts.code,
      accountName: chartOfAccounts.name,
      referenceNumber: expensePayments.referenceNumber,
      notes: expensePayments.notes,
      paidAt: expensePayments.paidAt,
      recordedByName: users.fullName,
    })
    .from(expensePayments)
    .innerJoin(chartOfAccounts, eq(expensePayments.accountId, chartOfAccounts.id))
    .leftJoin(users, eq(expensePayments.recordedBy, users.id))
    .where(eq(expensePayments.expenseId, id))
    .orderBy(asc(expensePayments.paidAt), asc(expensePayments.id));

  const payIds = payRows.map((p) => String(p.id));
  const idStr = String(id);

  const jeCond =
    payIds.length > 0
      ? or(
          and(eq(journalEntries.sourceType, 'expense'), eq(journalEntries.sourceId, idStr)),
          and(eq(journalEntries.sourceType, 'expense_reversal'), eq(journalEntries.sourceId, idStr)),
          and(eq(journalEntries.sourceType, 'expense_payment'), inArray(journalEntries.sourceId, payIds))
        )
      : or(
          and(eq(journalEntries.sourceType, 'expense'), eq(journalEntries.sourceId, idStr)),
          and(eq(journalEntries.sourceType, 'expense_reversal'), eq(journalEntries.sourceId, idStr))
        );

  const jeRows = await db
    .select()
    .from(journalEntries)
    .where(jeCond)
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id));

  const jeIds = jeRows.map((j) => j.id);
  const lines =
    jeIds.length > 0
      ? await db
          .select()
          .from(journalEntryLines)
          .where(inArray(journalEntryLines.journalEntryId, jeIds))
          .orderBy(asc(journalEntryLines.journalEntryId), asc(journalEntryLines.lineOrder))
      : [];

  const lineMap = new Map<number, typeof lines>();
  for (const l of lines) {
    const arr = lineMap.get(l.journalEntryId) || [];
    arr.push(l);
    lineMap.set(l.journalEntryId, arr);
  }

  return {
    ok: true as const,
    expense: {
      ...exp,
      reversedByName,
      remainingPayablePaisa:
        exp.status === 'posted' ? Math.max(0, exp.amountPaisa - exp.paidAmountPaisa) : 0,
    },
    payments: payRows,
    journalEntries: jeRows.map((j) => ({
      ...j,
      lines: lineMap.get(j.id) || [],
    })),
  };
}

async function resolveExpenseCategoryInTx(
  tx: RuntimeDb,
  input: { categoryId?: number | null; category?: string }
) {
  const { chartOfAccounts, expenseCategories } = getRuntimeTables();
  if (input.categoryId) {
    const rows = await tx
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.id, input.categoryId))
      .limit(1);
    const cat = rows[0];
    if (!cat || cat.status !== 'active') {
      return {
        ok: false as const,
        error: 'Selected expense category was not found or is archived',
      };
    }
    const [acc] = await tx
      .select()
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.id, cat.accountId))
      .limit(1);
    if (!acc || !toBool(acc.isActive) || acc.accountType !== 'expense') {
      return {
        ok: false as const,
        error: 'Mapped expense account in Chart of Accounts is inactive or invalid',
      };
    }
    return { ok: true as const, category: cat, account: acc };
  }

  if (input.category) {
    const norm = normalizeNameKey(input.category);
    const rows = await tx
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.normalizedName, norm))
      .limit(1);
    const cat = rows[0];
    if (!cat || cat.status !== 'active') {
      return {
        ok: false as const,
        error: `Expense category "${input.category}" not found or is archived`,
      };
    }
    const [acc] = await tx
      .select()
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.id, cat.accountId))
      .limit(1);
    if (!acc || !toBool(acc.isActive) || acc.accountType !== 'expense') {
      return {
        ok: false as const,
        error: 'Mapped expense account in Chart of Accounts is inactive or invalid',
      };
    }
    return { ok: true as const, category: cat, account: acc };
  }

  return { ok: false as const, error: 'Expense category is required' };
}

export async function createExpense(
  actor: ExpenseActor,
  input: {
    categoryId?: number | null;
    category?: string;
    description: string;
    amountPkr: number; // paisa via Zod
    expenseDate?: string | null;
    paymentMethod: string;
    status: 'draft' | 'posted';
    paidAmountPkr?: number; // paisa via Zod
    referenceNumber?: string | null;
    attachmentUrl?: string | null;
    attachmentStorageKey?: string | null;
    attachmentName?: string | null;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { expenses, uploadedAssets } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(expenses)
      .where(eq(expenses.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      return { ok: true as const, status: 200 as const, expense: existing[0], deduplicated: true };
    }
  }

  let expenseDate = new Date();
  if (input.expenseDate) {
    const d = new Date(input.expenseDate);
    if (Number.isNaN(d.getTime())) {
      return { ok: false as const, status: 400, code: 'INVALID_DATE', error: 'Invalid expense date' };
    }
    expenseDate = d;
  }

  const amountPaisa = input.amountPkr;
  let paidAmountPaisa = 0;

  if (input.status === 'draft') {
    if (input.paidAmountPkr && input.paidAmountPkr > 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'DRAFT_CANNOT_BE_PAID',
        error: 'Draft expenses cannot have payments recorded until posted',
      };
    }
    paidAmountPaisa = 0;
  } else {
    paidAmountPaisa = input.paidAmountPkr !== undefined ? input.paidAmountPkr : amountPaisa;
    if (paidAmountPaisa > amountPaisa) {
      return {
        ok: false as const,
        status: 400,
        code: 'OVERPAYMENT_NOT_ALLOWED',
        error: 'Paid amount cannot exceed the total expense amount',
      };
    }
  }

  const paidStatus =
    paidAmountPaisa >= amountPaisa ? 'paid' : paidAmountPaisa > 0 ? 'partial' : 'unpaid';

  let validatedAttachmentKey: string | null = null;
  let validatedAttachmentUrl: string | null = null;
  if (input.attachmentStorageKey) {
    if (
      !isValidStorageKey(input.attachmentStorageKey) ||
      input.attachmentStorageKey.startsWith('vc_bkp_') ||
      input.attachmentStorageKey.startsWith('vc_prod_') ||
      input.attachmentStorageKey.startsWith('vc_logo_')
    ) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_ATTACHMENT_KEY',
        error: 'Invalid expense attachment storage key',
      };
    }
    const asset = await db
      .select({ storageKey: uploadedAssets.storageKey })
      .from(uploadedAssets)
      .where(eq(uploadedAssets.storageKey, input.attachmentStorageKey))
      .limit(1);
    if (asset.length === 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'ATTACHMENT_NOT_FOUND',
        error: 'Uploaded receipt attachment was not found. Please upload again.',
      };
    }
    validatedAttachmentKey = asset[0].storageKey;
    validatedAttachmentUrl = `/api/images/${asset[0].storageKey}`;
  }

  return runInRuntimeTransaction(async (tx) => {
    const { chartOfAccounts, expensePayments, expenses } = getRuntimeTables();
    await ensureAccountingDefaults(tx);

    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(expenses)
        .where(eq(expenses.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        return { ok: true as const, status: 200 as const, expense: existingTx[0], deduplicated: true };
      }
    }

    const catRes = await resolveExpenseCategoryInTx(tx, {
      categoryId: input.categoryId,
      category: input.category,
    });
    if (!catRes.ok) {
      return { ok: false as const, status: 400, code: 'INVALID_CATEGORY', error: catRes.error };
    }

    const now = new Date();
    const expenseNumber = await nextSequenceCode(tx, 'EXP', 'expenses', 'expense_number');

    const [created] = await tx
      .insert(expenses)
      .values({
        expenseNumber,
        category: catRes.category.name,
        categoryId: catRes.category.id,
        accountId: catRes.account.id,
        description: input.description.trim(),
        amountPaisa,
        expenseDate,
        paymentMethod: input.paymentMethod.trim(),
        status: input.status,
        paidStatus,
        paidAmountPaisa,
        referenceNumber: input.referenceNumber?.trim() || null,
        attachmentUrl: validatedAttachmentUrl,
        attachmentStorageKey: validatedAttachmentKey,
        attachmentName: validatedAttachmentKey ? input.attachmentName?.trim() || null : null,
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    let createdPayment = null;

    if (input.status === 'posted') {
      await postJournalEntryInTx(tx, {
        entryDate: expenseDate,
        description: `Operating expense ${expenseNumber}: ${created.description}`,
        sourceType: 'expense',
        sourceId: created.id,
        sourceEvent: 'expense_posted',
        referenceNumber: expenseNumber,
        createdBy: actor.id,
        lines: [
          {
            accountId: catRes.account.id,
            debitPaisa: amountPaisa,
            memo: `${catRes.category.name}: ${created.description}`,
          },
          {
            accountCode: '2900',
            creditPaisa: amountPaisa,
            memo: `Expense payable (${expenseNumber})`,
          },
        ],
      });

      if (paidAmountPaisa > 0) {
        const cashCode = resolvePaymentCashAccountCode(created.paymentMethod);
        const [cashAcc] = await tx
          .select()
          .from(chartOfAccounts)
          .where(eq(chartOfAccounts.code, cashCode))
          .limit(1);

        const payNum = await nextSequenceCode(tx, 'EPAY', 'expense_payments', 'payment_number');
        const [epRow] = await tx
          .insert(expensePayments)
          .values({
            paymentNumber: payNum,
            expenseId: created.id,
            amountPaisa: paidAmountPaisa,
            entryType: 'payment',
            paymentMethod: created.paymentMethod,
            accountId: cashAcc.id,
            referenceNumber: created.referenceNumber,
            notes: `Initial payment for ${expenseNumber}`,
            idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}-pay` : null,
            paidAt: expenseDate,
            recordedBy: actor.id,
            createdAt: now,
          })
          .returning();
        createdPayment = epRow;

        await postJournalEntryInTx(tx, {
          entryDate: expenseDate,
          description: `Expense payment ${payNum} for ${expenseNumber}`,
          sourceType: 'expense_payment',
          sourceId: epRow.id,
          sourceEvent: 'expense_payment_recorded',
          referenceNumber: payNum,
          createdBy: actor.id,
          lines: [
            {
              accountCode: '2900',
              debitPaisa: paidAmountPaisa,
              memo: `Settle expense payable ${expenseNumber}`,
            },
            {
              accountId: cashAcc.id,
              creditPaisa: paidAmountPaisa,
              memo: `Paid via ${created.paymentMethod}`,
            },
          ],
        });
      }
    }

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: input.status === 'posted' ? 'EXPENSE_POSTED' : 'EXPENSE_DRAFT_CREATED',
        entityType: 'expense',
        entityId: created.id,
        newValues: {
          ...created,
          accountCode: catRes.account.code,
          paymentNumber: createdPayment?.paymentNumber || null,
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 201 as const,
      expense: created,
      payment: createdPayment,
      deduplicated: false,
    };
  });
}

export async function updateDraftExpense(
  actor: ExpenseActor,
  id: number,
  input: {
    categoryId?: number;
    category?: string;
    description?: string;
    amountPkr?: number; // paisa via Zod
    expenseDate?: string | null;
    paymentMethod?: string;
    referenceNumber?: string | null;
    attachmentUrl?: string | null;
    attachmentStorageKey?: string | null;
    attachmentName?: string | null;
    notes?: string | null;
  },
  ipAddress?: string | null
) {
  return runInRuntimeTransaction(async (tx) => {
    const { expenses, uploadedAssets } = getRuntimeTables();
    await ensureAccountingDefaults(tx);

    const lockedRows = await tx
      .select()
      .from(expenses)
      .where(eq(expenses.id, id))
      .limit(1);
    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Expense not found' };
    }
    const existing = lockedRows[0];
    if (existing.status !== 'draft') {
      return {
        ok: false as const,
        status: 409,
        code: 'ONLY_DRAFTS_EDITABLE',
        error: 'Only draft expenses can be edited. Posted expenses must be reversed instead.',
      };
    }

    let nextCategory = String(existing.category);
    let nextCategoryId = existing.categoryId ? Number(existing.categoryId) : null;
    let nextAccountId = existing.accountId ? Number(existing.accountId) : null;

    if (input.categoryId !== undefined || input.category !== undefined) {
      const catRes = await resolveExpenseCategoryInTx(tx, {
        categoryId: input.categoryId,
        category: input.category,
      });
      if (!catRes.ok) {
        return { ok: false as const, status: 400, code: 'INVALID_CATEGORY', error: catRes.error };
      }
      nextCategory = catRes.category.name;
      nextCategoryId = catRes.category.id;
      nextAccountId = catRes.account.id;
    }

    let nextExpenseDate = toDateValue(existing.expenseDate);
    if (input.expenseDate !== undefined && input.expenseDate !== null) {
      const d = new Date(input.expenseDate);
      if (Number.isNaN(d.getTime())) {
        return { ok: false as const, status: 400, code: 'INVALID_DATE', error: 'Invalid expense date' };
      }
      nextExpenseDate = d;
    }

    let nextAttachmentStorageKey = existing.attachmentStorageKey ?? null;
    let nextAttachmentUrl = existing.attachmentUrl ?? null;
    let nextAttachmentName = existing.attachmentName ?? null;

    if (input.attachmentStorageKey !== undefined) {
      if (input.attachmentStorageKey === null || input.attachmentStorageKey === '') {
        nextAttachmentStorageKey = null;
        nextAttachmentUrl = null;
        nextAttachmentName = null;
      } else {
        if (
          !isValidStorageKey(input.attachmentStorageKey) ||
          input.attachmentStorageKey.startsWith('vc_bkp_') ||
          input.attachmentStorageKey.startsWith('vc_prod_') ||
          input.attachmentStorageKey.startsWith('vc_logo_')
        ) {
          return {
            ok: false as const,
            status: 400,
            code: 'INVALID_ATTACHMENT_KEY',
            error: 'Invalid expense attachment storage key',
          };
        }
        const assetRows = await tx
          .select({ storageKey: uploadedAssets.storageKey })
          .from(uploadedAssets)
          .where(eq(uploadedAssets.storageKey, input.attachmentStorageKey))
          .limit(1);
        if (assetRows.length === 0) {
          return {
            ok: false as const,
            status: 400,
            code: 'ATTACHMENT_NOT_FOUND',
            error: 'Uploaded receipt attachment was not found. Please upload again.',
          };
        }
        nextAttachmentStorageKey = assetRows[0].storageKey;
        nextAttachmentUrl = `/api/images/${assetRows[0].storageKey}`;
        nextAttachmentName =
          input.attachmentName !== undefined
            ? input.attachmentName?.trim() || null
            : nextAttachmentName;
      }
    } else if (input.attachmentName !== undefined) {
      nextAttachmentName = input.attachmentName?.trim() || null;
    }

    const [updated] = await tx
      .update(expenses)
      .set({
        category: nextCategory,
        categoryId: nextCategoryId,
        accountId: nextAccountId,
        description:
          input.description !== undefined ? input.description.trim() : String(existing.description),
        amountPaisa:
          input.amountPkr !== undefined ? input.amountPkr : Number(existing.amountPaisa),
        expenseDate: nextExpenseDate,
        paymentMethod:
          input.paymentMethod !== undefined
            ? input.paymentMethod.trim()
            : String(existing.paymentMethod),
        referenceNumber:
          input.referenceNumber !== undefined
            ? input.referenceNumber?.trim() || null
            : existing.referenceNumber,
        attachmentUrl: nextAttachmentUrl,
        attachmentStorageKey: nextAttachmentStorageKey,
        attachmentName: nextAttachmentName,
        notes:
          input.notes !== undefined
            ? input.notes?.trim() || null
            : existing.notes,
        updatedAt: new Date(),
      })
      .where(eq(expenses.id, id))
      .returning();

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'EXPENSE_DRAFT_UPDATED',
        entityType: 'expense',
        entityId: id,
        previousValues: existing,
        newValues: updated,
        ipAddress,
      },
      tx
    );

    return { ok: true as const, status: 200 as const, expense: updated };
  });
}

export async function postDraftExpense(
  actor: ExpenseActor,
  id: number,
  input: {
    paidAmountPkr?: number; // paisa via Zod
    paymentMethod?: string;
    referenceNumber?: string | null;
    paidAt?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  let paidAtDate: Date | null = null;
  if (input.paidAt) {
    const d = new Date(input.paidAt);
    if (Number.isNaN(d.getTime())) {
      return { ok: false as const, status: 400, code: 'INVALID_DATE', error: 'Invalid payment date' };
    }
    paidAtDate = d;
  }

  return runInRuntimeTransaction(async (tx) => {
    const { chartOfAccounts, expensePayments, expenses } = getRuntimeTables();
    await ensureAccountingDefaults(tx);

    const lockedRows = await tx
      .select({
        id: expenses.id,
        expenseNumber: expenses.expenseNumber,
        category: expenses.category,
        categoryId: expenses.categoryId,
        accountId: expenses.accountId,
        description: expenses.description,
        amountPaisa: expenses.amountPaisa,
        expenseDate: expenses.expenseDate,
        paymentMethod: expenses.paymentMethod,
        status: expenses.status,
        referenceNumber: expenses.referenceNumber,
      })
      .from(expenses)
      .where(eq(expenses.id, id))
      .limit(1);
    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Expense not found' };
    }
    const exp = lockedRows[0];

    if (exp.status !== 'draft') {
      return {
        ok: false as const,
        status: 409,
        code: 'EXPENSE_NOT_DRAFT',
        error: `Expense is already ${exp.status}`,
      };
    }

    const totalAmount = Number(exp.amountPaisa);
    const paidAmountPaisa =
      input.paidAmountPkr !== undefined ? input.paidAmountPkr : totalAmount;

    if (paidAmountPaisa > totalAmount) {
      return {
        ok: false as const,
        status: 400,
        code: 'OVERPAYMENT_NOT_ALLOWED',
        error: 'Paid amount cannot exceed expense total',
      };
    }

    const paidStatus =
      paidAmountPaisa >= totalAmount ? 'paid' : paidAmountPaisa > 0 ? 'partial' : 'unpaid';
    const method = input.paymentMethod?.trim() || exp.paymentMethod;
    const refNum =
      input.referenceNumber !== undefined
        ? input.referenceNumber?.trim() || null
        : exp.referenceNumber;
    const expDate = toDateValue(exp.expenseDate);
    const now = new Date();

    const accRows = exp.accountId
      ? await tx.select().from(chartOfAccounts).where(eq(chartOfAccounts.id, exp.accountId)).limit(1)
      : await tx.select().from(chartOfAccounts).where(eq(chartOfAccounts.code, '5990')).limit(1);
    const expAcc = accRows[0];
    if (!expAcc || !toBool(expAcc.isActive)) {
      return {
        ok: false as const,
        status: 400,
        code: 'INACTIVE_ACCOUNT',
        error: 'Linked expense account is inactive or missing',
      };
    }

    const [updated] = await tx
      .update(expenses)
      .set({
        status: 'posted',
        paidStatus,
        paidAmountPaisa,
        paymentMethod: method,
        referenceNumber: refNum,
        updatedAt: now,
      })
      .where(eq(expenses.id, id))
      .returning();

    await postJournalEntryInTx(tx, {
      entryDate: expDate,
      description: `Operating expense ${exp.expenseNumber}: ${exp.description}`,
      sourceType: 'expense',
      sourceId: id,
      sourceEvent: 'expense_posted',
      referenceNumber: exp.expenseNumber,
      createdBy: actor.id,
      lines: [
        {
          accountId: expAcc.id,
          debitPaisa: totalAmount,
          memo: `${exp.category}: ${exp.description}`,
        },
        {
          accountCode: '2900',
          creditPaisa: totalAmount,
          memo: `Expense payable (${exp.expenseNumber})`,
        },
      ],
    });

    let createdPayment = null;
    if (paidAmountPaisa > 0) {
      const cashCode = resolvePaymentCashAccountCode(method);
      const [cashAcc] = await tx
        .select()
        .from(chartOfAccounts)
        .where(eq(chartOfAccounts.code, cashCode))
        .limit(1);

      const payNum = await nextSequenceCode(tx, 'EPAY', 'expense_payments', 'payment_number');
      const [epRow] = await tx
        .insert(expensePayments)
        .values({
          paymentNumber: payNum,
          expenseId: id,
          amountPaisa: paidAmountPaisa,
          entryType: 'payment',
          paymentMethod: method,
          accountId: cashAcc.id,
          referenceNumber: refNum,
          notes: `Payment on posting ${exp.expenseNumber}`,
          idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}-pay` : null,
          paidAt: paidAtDate || expDate,
          recordedBy: actor.id,
          createdAt: now,
        })
        .returning();
      createdPayment = epRow;

      await postJournalEntryInTx(tx, {
        entryDate: epRow.paidAt,
        description: `Expense payment ${payNum} for ${exp.expenseNumber}`,
        sourceType: 'expense_payment',
        sourceId: epRow.id,
        sourceEvent: 'expense_payment_recorded',
        referenceNumber: payNum,
        createdBy: actor.id,
        lines: [
          {
            accountCode: '2900',
            debitPaisa: paidAmountPaisa,
            memo: `Settle expense payable ${exp.expenseNumber}`,
          },
          {
            accountId: cashAcc.id,
            creditPaisa: paidAmountPaisa,
            memo: `Paid via ${method}`,
          },
        ],
      });
    }

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'EXPENSE_POSTED',
        entityType: 'expense',
        entityId: id,
        previousValues: { status: 'draft' },
        newValues: {
          status: 'posted',
          paidStatus,
          paidAmountPaisa,
          paymentNumber: createdPayment?.paymentNumber || null,
        },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, status: 200 as const, expense: updated, payment: createdPayment };
  });
}

export async function recordExpensePayment(
  actor: ExpenseActor,
  id: number,
  input: {
    amountPkr: number; // paisa via Zod
    paymentMethod: string;
    referenceNumber?: string | null;
    notes?: string | null;
    paidAt?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { expensePayments, expenses } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(expensePayments)
      .where(eq(expensePayments.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      const [exp] = await db.select().from(expenses).where(eq(expenses.id, existing[0].expenseId)).limit(1);
      return { ok: true as const, status: 200 as const, payment: existing[0], expense: exp, deduplicated: true };
    }
  }

  let paidAt = new Date();
  if (input.paidAt) {
    const d = new Date(input.paidAt);
    if (Number.isNaN(d.getTime())) {
      return { ok: false as const, status: 400, code: 'INVALID_DATE', error: 'Invalid payment date' };
    }
    paidAt = d;
  }

  return runInRuntimeTransaction(async (tx) => {
    const { chartOfAccounts, expensePayments, expenses } = getRuntimeTables();
    await ensureAccountingDefaults(tx);

    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(expensePayments)
        .where(eq(expensePayments.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        const [exp] = await tx
          .select()
          .from(expenses)
          .where(eq(expenses.id, existingTx[0].expenseId))
          .limit(1);
        return {
          ok: true as const,
          status: 200 as const,
          payment: existingTx[0],
          expense: exp,
          deduplicated: true,
        };
      }
    }

    const lockedRows = await tx
      .select({
        id: expenses.id,
        expenseNumber: expenses.expenseNumber,
        status: expenses.status,
        amountPaisa: expenses.amountPaisa,
        paidAmountPaisa: expenses.paidAmountPaisa,
        paidStatus: expenses.paidStatus,
      })
      .from(expenses)
      .where(eq(expenses.id, id))
      .limit(1);
    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Expense not found' };
    }

    const exp = lockedRows[0];

    if (exp.status !== 'posted') {
      return {
        ok: false as const,
        status: 409,
        code: 'EXPENSE_NOT_POSTED',
        error: `Payments can only be recorded on posted expenses (current status: ${exp.status})`,
      };
    }

    const totalAmount = Number(exp.amountPaisa);
    const paidSoFar = Number(exp.paidAmountPaisa);
    const remaining = Math.max(0, totalAmount - paidSoFar);

    if (remaining <= 0) {
      return {
        ok: false as const,
        status: 400,
        code: 'ALREADY_PAID',
        error: 'This expense is already fully paid',
      };
    }
    if (input.amountPkr > remaining) {
      return {
        ok: false as const,
        status: 400,
        code: 'OVERPAYMENT_NOT_ALLOWED',
        error: `Payment exceeds remaining payable balance of Rs. ${(remaining / 100).toFixed(2)}`,
      };
    }

    const cashCode = resolvePaymentCashAccountCode(input.paymentMethod);
    const [cashAcc] = await tx
      .select()
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.code, cashCode))
      .limit(1);

    const payNum = await nextSequenceCode(tx, 'EPAY', 'expense_payments', 'payment_number');
    const now = new Date();

    const [payment] = await tx
      .insert(expensePayments)
      .values({
        paymentNumber: payNum,
        expenseId: id,
        amountPaisa: input.amountPkr,
        entryType: 'payment',
        paymentMethod: input.paymentMethod.trim(),
        accountId: cashAcc.id,
        referenceNumber: input.referenceNumber?.trim() || null,
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        paidAt,
        recordedBy: actor.id,
        createdAt: now,
      })
      .returning();

    const nextPaid = paidSoFar + input.amountPkr;
    const nextPaidStatus = nextPaid >= totalAmount ? 'paid' : nextPaid > 0 ? 'partial' : 'unpaid';

    const [updatedExpense] = await tx
      .update(expenses)
      .set({
        paidAmountPaisa: nextPaid,
        paidStatus: nextPaidStatus,
        paymentMethod: input.paymentMethod.trim(),
        updatedAt: now,
      })
      .where(eq(expenses.id, id))
      .returning();

    await postJournalEntryInTx(tx, {
      entryDate: paidAt,
      description: `Expense payment ${payNum} for ${exp.expenseNumber}`,
      sourceType: 'expense_payment',
      sourceId: payment.id,
      sourceEvent: 'expense_payment_recorded',
      referenceNumber: payNum,
      createdBy: actor.id,
      lines: [
        {
          accountCode: '2900',
          debitPaisa: input.amountPkr,
          memo: `Settle expense payable ${exp.expenseNumber}`,
        },
        {
          accountId: cashAcc.id,
          creditPaisa: input.amountPkr,
          memo: `Paid via ${input.paymentMethod.trim()}`,
        },
      ],
    });

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'EXPENSE_PAYMENT_RECORDED',
        entityType: 'expense_payment',
        entityId: payment.id,
        previousValues: { paidAmountPaisa: paidSoFar, paidStatus: exp.paidStatus },
        newValues: {
          expenseId: id,
          expenseNumber: exp.expenseNumber,
          paymentNumber: payNum,
          amountPaisa: input.amountPkr,
          paymentMethod: input.paymentMethod.trim(),
          paidAmountPaisa: nextPaid,
          paidStatus: nextPaidStatus,
        },
        ipAddress,
      },
      tx
    );

    return {
      ok: true as const,
      status: 201 as const,
      payment,
      expense: updatedExpense,
      deduplicated: false,
    };
  });
}

export async function reverseExpense(
  actor: ExpenseActor,
  id: number,
  reason: string,
  ipAddress?: string | null
) {
  return runInRuntimeTransaction(async (tx) => {
    const { chartOfAccounts, expensePayments, expenses, journalEntries } = getRuntimeTables();
    await ensureAccountingDefaults(tx);

    const lockedRows = await tx
      .select({
        id: expenses.id,
        expenseNumber: expenses.expenseNumber,
        category: expenses.category,
        accountId: expenses.accountId,
        description: expenses.description,
        amountPaisa: expenses.amountPaisa,
        paidAmountPaisa: expenses.paidAmountPaisa,
        paymentMethod: expenses.paymentMethod,
        status: expenses.status,
      })
      .from(expenses)
      .where(eq(expenses.id, id))
      .limit(1);
    if (lockedRows.length === 0) {
      return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Expense not found' };
    }

    const exp = lockedRows[0];

    if (exp.status === 'reversed') {
      return {
        ok: false as const,
        status: 409,
        code: 'ALREADY_REVERSED',
        error: 'This expense has already been reversed',
      };
    }

    if (exp.status !== 'posted') {
      return {
        ok: false as const,
        status: 409,
        code: 'ONLY_POSTED_REVERSIBLE',
        error: 'Only posted expenses can be reversed; draft expenses have no ledger impact',
      };
    }

    const cleanReason = reason.trim();
    const now = new Date();
    const totalAmount = Number(exp.amountPaisa);

    const origJeRows = await tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.sourceType, 'expense'),
          eq(journalEntries.sourceId, String(id)),
          eq(journalEntries.sourceEvent, 'expense_posted')
        )
      )
      .limit(1);

    const expAccRows = exp.accountId
      ? await tx.select().from(chartOfAccounts).where(eq(chartOfAccounts.id, exp.accountId)).limit(1)
      : await tx.select().from(chartOfAccounts).where(eq(chartOfAccounts.code, '5990')).limit(1);
    const expAcc = expAccRows[0];

    // Reverse any cash/bank payments already recorded against this expense
    const existingPays = await tx
      .select()
      .from(expensePayments)
      .where(eq(expensePayments.expenseId, id))
      .orderBy(asc(expensePayments.id));

    const netPaidByAcc = new Map<number, { amountPaisa: number; method: string }>();
    for (const ep of existingPays) {
      const cur = netPaidByAcc.get(ep.accountId) || { amountPaisa: 0, method: ep.paymentMethod };
      cur.amountPaisa += ep.entryType === 'reversal' ? -ep.amountPaisa : ep.amountPaisa;
      cur.method = ep.paymentMethod;
      netPaidByAcc.set(ep.accountId, cur);
    }

    const reversedPayments = [];
    for (const [accId, info] of netPaidByAcc.entries()) {
      if (info.amountPaisa <= 0) continue;
      const revPayNum = await nextSequenceCode(tx, 'EPAY', 'expense_payments', 'payment_number');
      const [revPay] = await tx
        .insert(expensePayments)
        .values({
          paymentNumber: revPayNum,
          expenseId: id,
          amountPaisa: info.amountPaisa,
          entryType: 'reversal',
          paymentMethod: info.method,
          accountId: accId,
          referenceNumber: exp.expenseNumber,
          notes: `Payment reversed due to expense reversal: ${cleanReason}`,
          paidAt: now,
          recordedBy: actor.id,
          createdAt: now,
        })
        .returning();
      reversedPayments.push(revPay);

      await postJournalEntryInTx(tx, {
        entryDate: now,
        description: `Expense payment reversal ${revPayNum} for ${exp.expenseNumber}`,
        sourceType: 'expense_payment',
        sourceId: revPay.id,
        sourceEvent: 'expense_payment_reversed',
        referenceNumber: revPayNum,
        createdBy: actor.id,
        lines: [
          {
            accountId: accId,
            debitPaisa: info.amountPaisa,
            memo: `Return funds for reversed expense ${exp.expenseNumber}`,
          },
          {
            accountCode: '2900',
            creditPaisa: info.amountPaisa,
            memo: `Restore payable before reversal (${exp.expenseNumber})`,
          },
        ],
      });
    }

    // Reverse the operating expense recognition itself
    await postJournalEntryInTx(tx, {
      entryDate: now,
      description: `Expense reversed ${exp.expenseNumber}: ${cleanReason}`,
      sourceType: 'expense_reversal',
      sourceId: id,
      sourceEvent: 'expense_reversed',
      referenceNumber: exp.expenseNumber,
      reversalOfEntryId: origJeRows[0]?.id ?? null,
      createdBy: actor.id,
      lines: [
        {
          accountCode: '2900',
          debitPaisa: totalAmount,
          memo: `Cancel payable for reversed ${exp.expenseNumber}`,
        },
        {
          accountId: expAcc.id,
          creditPaisa: totalAmount,
          memo: `Reverse expense ${exp.expenseNumber}: ${cleanReason}`,
        },
      ],
    });

    const [updated] = await tx
      .update(expenses)
      .set({
        status: 'reversed',
        paidStatus: 'unpaid',
        paidAmountPaisa: 0,
        reversedBy: actor.id,
        reversedAt: now,
        reversalReason: cleanReason,
        updatedAt: now,
      })
      .where(eq(expenses.id, id))
      .returning();

    await writeAuditLog(
      {
        userId: actor.id,
        userRole: actor.role,
        action: 'EXPENSE_REVERSED',
        entityType: 'expense',
        entityId: id,
        previousValues: {
          status: exp.status,
          amountPaisa: totalAmount,
          paidAmountPaisa: Number(exp.paidAmountPaisa),
        },
        newValues: {
          status: 'reversed',
          reversalReason: cleanReason,
          reversedPaymentsCount: reversedPayments.length,
        },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, status: 200 as const, expense: updated, reversedPayments };
  });
}
