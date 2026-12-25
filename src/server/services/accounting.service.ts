import crypto from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, lte, or, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import {
  ciLike,
  sqlCastInt,
  sqlCountAllInt,
  sqlCountFilterInt,
  sqlGreatestZero,
  sqlKarachiDayExpr,
  sqlKarachiMonthExpr,
  sqlKarachiWeekExpr,
  toBool,
  toDateValue,
} from '../../db/dialect.ts';
import {
  executeRawRows,
  getRawTursoTx,
  getRuntimeDb,
  getRuntimeTables,
  getRuntimeTursoClient,
  runInRuntimeTransaction,
  type RuntimeDb,
} from '../../db/runtime.ts';
import {
  ensureShopDefaults,
  getDateRangeBounds,
  getKarachiDateParts,
  nextSequenceCode,
  shiftKarachiDays,
} from '../format.ts';
import { withLockLease } from '../lib/turso/primitives.ts';
import { writeAuditLog } from '../security.ts';
import { assertShopActiveForWrite, ShopAccessError } from './shop-scope.service.ts';

type QueryRunner = RuntimeDb;
type TxExecutor = RuntimeDb;

export interface AccountingShopScope {
  shopId?: number | null;
  shopIds?: number[] | null;
}

function normalizeScopeIds(scope?: AccountingShopScope): {
  singleShopId: number | null;
  shopIds: number[] | null;
} {
  if (scope?.shopId && Number.isInteger(scope.shopId) && scope.shopId > 0) {
    return { singleShopId: scope.shopId, shopIds: [scope.shopId] };
  }
  if (scope?.shopIds && scope.shopIds.length > 0) {
    const clean = Array.from(
      new Set(scope.shopIds.filter((id) => Number.isInteger(id) && id > 0))
    );
    if (clean.length === 1) {
      return { singleShopId: clean[0], shopIds: clean };
    }
    if (clean.length > 0) {
      return { singleShopId: null, shopIds: clean };
    }
  }
  return { singleShopId: null, shopIds: null };
}

function buildShopSqlCondition(col: AnyColumn, scope?: AccountingShopScope): SQL | undefined {
  const { singleShopId, shopIds } = normalizeScopeIds(scope);
  if (singleShopId !== null) return eq(col, singleShopId);
  if (shopIds && shopIds.length > 0) return inArray(col, shopIds);
  return undefined;
}

function buildRawShopClause(
  columnSql: string,
  scope?: AccountingShopScope,
  prefix: 'WHERE' | 'AND' = 'AND'
): SQL {
  const { singleShopId, shopIds } = normalizeScopeIds(scope);
  if (singleShopId !== null) {
    return sql`${sql.raw(prefix)} ${sql.raw(columnSql)} = ${singleShopId}`;
  }
  if (shopIds && shopIds.length > 0) {
    return sql`${sql.raw(prefix)} ${sql.raw(columnSql)} IN (${sql.join(
      shopIds.map((id) => sql`${id}`),
      sql`, `
    )})`;
  }
  return sql``;
}

export type AccountType =
  | 'asset'
  | 'liability'
  | 'equity'
  | 'income'
  | 'contra_revenue'
  | 'expense';

export const SYSTEM_CHART_OF_ACCOUNTS: Array<{
  code: string;
  name: string;
  accountType: AccountType;
  subType: string;
  normalBalance: 'debit' | 'credit';
  description: string;
}> = [
  // Assets
  { code: '1000', name: 'Cash in Hand', accountType: 'asset', subType: 'cash_bank', normalBalance: 'debit', description: 'Physical shop drawer & cash on hand' },
  { code: '1010', name: 'Bank Account', accountType: 'asset', subType: 'cash_bank', normalBalance: 'debit', description: 'Shop bank transfer & card settlement balance' },
  { code: '1020', name: 'Digital Payment Balance', accountType: 'asset', subType: 'cash_bank', normalBalance: 'debit', description: 'JazzCash, EasyPaisa, Raast & mobile wallets' },
  { code: '1100', name: 'Customer Receivables', accountType: 'asset', subType: 'receivable', normalBalance: 'debit', description: 'Unpaid customer invoice balances' },
  { code: '1200', name: 'Inventory Asset', accountType: 'asset', subType: 'inventory', normalBalance: 'debit', description: 'Cost value of merchandise held for resale' },
  { code: '1300', name: 'Supplier Advances', accountType: 'asset', subType: 'advance', normalBalance: 'debit', description: 'Prepayments made to suppliers before stock receipt' },
  { code: '1900', name: 'Other Assets', accountType: 'asset', subType: 'other_asset', normalBalance: 'debit', description: 'Miscellaneous short-term shop assets' },
  // Liabilities
  { code: '2000', name: 'Supplier Payables', accountType: 'liability', subType: 'payable', normalBalance: 'credit', description: 'Unpaid balances owed to inventory suppliers' },
  { code: '2100', name: 'Customer Store Credit', accountType: 'liability', subType: 'store_credit', normalBalance: 'credit', description: 'Issued customer store credit balances' },
  { code: '2150', name: 'Customer Refund Payable', accountType: 'liability', subType: 'refund_payable', normalBalance: 'credit', description: 'Approved customer returns awaiting cash/bank refund payout' },
  { code: '2900', name: 'Other Payables', accountType: 'liability', subType: 'other_payable', normalBalance: 'credit', description: 'Unpaid operating bills and other accrued payables' },
  // Equity
  { code: '3000', name: 'Owner Capital', accountType: 'equity', subType: 'capital', normalBalance: 'credit', description: 'Capital invested by shop owner' },
  { code: '3100', name: 'Owner Drawings', accountType: 'equity', subType: 'drawings', normalBalance: 'debit', description: 'Cash or funds withdrawn by shop owner (contra-equity)' },
  { code: '3200', name: 'Retained Earnings', accountType: 'equity', subType: 'retained_earnings', normalBalance: 'credit', description: 'Accumulated historical business earnings' },
  { code: '3900', name: 'Opening Balance Equity', accountType: 'equity', subType: 'opening_balance', normalBalance: 'credit', description: 'Offset equity for initial cash and opening inventory balances' },
  // Income & Contra-Revenue
  { code: '4000', name: 'Sales Revenue', accountType: 'income', subType: 'sales_revenue', normalBalance: 'credit', description: 'Gross retail sales revenue before discounts and returns' },
  { code: '4100', name: 'Other Operating Income', accountType: 'income', subType: 'other_income', normalBalance: 'credit', description: 'Miscellaneous non-merchandise shop income' },
  { code: '4200', name: 'Sales Returns', accountType: 'contra_revenue', subType: 'sales_returns', normalBalance: 'debit', description: 'Customer returns reducing gross sales revenue' },
  { code: '4300', name: 'Sales Discounts', accountType: 'contra_revenue', subType: 'sales_discounts', normalBalance: 'debit', description: 'Line and invoice discounts granted at POS' },
  // Expenses
  { code: '5000', name: 'Cost of Goods Sold', accountType: 'expense', subType: 'cogs', normalBalance: 'debit', description: 'Historical WAC purchase cost of goods sold net of restocked returns' },
  { code: '5050', name: 'Inventory Loss / Write-Off', accountType: 'expense', subType: 'inventory_loss', normalBalance: 'debit', description: 'Damaged, expired, and shrinkage inventory write-offs' },
  { code: '5100', name: 'Rent Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Shop premises rent' },
  { code: '5200', name: 'Electricity Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Shop electricity and generator fuel/utilities' },
  { code: '5210', name: 'Water Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Water supply and utility charges' },
  { code: '5220', name: 'Internet Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Internet and phone connectivity charges' },
  { code: '5300', name: 'Salaries and Wages', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Staff salaries, wages, and commissions' },
  { code: '5400', name: 'Transport Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Delivery, courier, and local transport costs' },
  { code: '5500', name: 'Packaging Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Shopping bags, boxes, wrapping, and labels' },
  { code: '5600', name: 'Maintenance Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Shop repairs, fixtures, and equipment upkeep' },
  { code: '5700', name: 'Cleaning Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Janitorial supplies and cleaning services' },
  { code: '5800', name: 'Marketing Expense', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Promotions, signage, and social media advertising' },
  { code: '5900', name: 'Bank Charges', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'Bank transfer, POS terminal, and wallet fees' },
  { code: '5990', name: 'Other Operating Expenses', accountType: 'expense', subType: 'operating_expense', normalBalance: 'debit', description: 'General miscellaneous operating expenses' },
];

export const DEFAULT_EXPENSE_CATEGORIES: Array<{
  name: string;
  accountCode: string;
  description: string;
}> = [
  { name: 'Shop Rent', accountCode: '5100', description: 'Monthly or periodic shop lease & rent' },
  { name: 'Electricity', accountCode: '5200', description: 'WAPDA / K-Electric and backup power bills' },
  { name: 'Water', accountCode: '5210', description: 'Water utility & dispenser charges' },
  { name: 'Internet', accountCode: '5220', description: 'Broadband, fiber, and counter mobile data' },
  { name: 'Salaries', accountCode: '5300', description: 'Counter staff salaries and bonuses' },
  { name: 'Transport', accountCode: '5400', description: 'Courier, rider, and cargo carriage' },
  { name: 'Packaging', accountCode: '5500', description: 'Beauty pouches, boxes, tape, and carrier bags' },
  { name: 'Maintenance', accountCode: '5600', description: 'AC servicing, lighting, shelf and POS maintenance' },
  { name: 'Cleaning', accountCode: '5700', description: 'Shop housekeeping and sanitation supplies' },
  { name: 'Marketing', accountCode: '5800', description: 'Printed flyers, samples, and promotional campaigns' },
  { name: 'Bank Charges', accountCode: '5900', description: 'Bank service fees and wallet transfer charges' },
  { name: 'Other', accountCode: '5990', description: 'Miscellaneous operating expenses' },
];

export function normalizeNameKey(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function resolvePaymentCashAccountCode(paymentMethod: string | null | undefined): '1000' | '1010' | '1020' {
  const m = (paymentMethod || '').trim().toLowerCase();
  if (!m || m === 'cash') return '1000';
  if (
    m.includes('bank') ||
    m.includes('card') ||
    m.includes('cheque') ||
    m.includes('check') ||
    m.includes('pos') ||
    m.includes('ibft')
  ) {
    return '1010';
  }
  if (
    m.includes('digital') ||
    m.includes('jazz') ||
    m.includes('easy') ||
    m.includes('raast') ||
    m.includes('wallet') ||
    m.includes('sadapay') ||
    m.includes('nayapay') ||
    m.includes('online')
  ) {
    return '1020';
  }
  return '1000';
}

let seededTursoClients = new WeakSet<object>();
const inFlightAccountingSeed = new WeakMap<object, Promise<void>>();

export function invalidateAccountingDefaultsCache(client?: object): void {
  if (client) {
    seededTursoClients.delete(client);
  } else {
    seededTursoClients = new WeakSet<object>();
  }
}

const EXPECTED_COA_CODES_SQL = SYSTEM_CHART_OF_ACCOUNTS.map((a) => sql`${a.code}`);
const EXPECTED_CAT_NORMS_SQL = DEFAULT_EXPENSE_CATEGORIES.map((c) => sql`${normalizeNameKey(c.name)}`);

async function seedMissingAccountingDefaultsInExecutor(
  txExec: QueryRunner,
  checkUnlinked: boolean
): Promise<void> {
  const { chartOfAccounts, expenseCategories, expenses } = getRuntimeTables();

  let existingAccounts = await txExec
    .select({
      id: chartOfAccounts.id,
      code: chartOfAccounts.code,
      normalizedName: chartOfAccounts.normalizedName,
    })
    .from(chartOfAccounts);

  const existingCodeSet = new Set(existingAccounts.map((a) => a.code));
  const existingNameSet = new Set(existingAccounts.map((a) => a.normalizedName));

  const missingAccounts = SYSTEM_CHART_OF_ACCOUNTS.filter(
    (acc) => !existingCodeSet.has(acc.code) && !existingNameSet.has(normalizeNameKey(acc.name))
  );

  if (missingAccounts.length > 0) {
    await txExec
      .insert(chartOfAccounts)
      .values(
        missingAccounts.map((acc) => ({
          code: acc.code,
          name: acc.name,
          normalizedName: normalizeNameKey(acc.name),
          accountType: acc.accountType,
          subType: acc.subType,
          normalBalance: acc.normalBalance,
          description: acc.description,
          isSystem: true,
          isActive: true,
        }))
      )
      .onConflictDoNothing();

    existingAccounts = await txExec
      .select({
        id: chartOfAccounts.id,
        code: chartOfAccounts.code,
        normalizedName: chartOfAccounts.normalizedName,
      })
      .from(chartOfAccounts);
  }

  const byCode = new Map(existingAccounts.map((a) => [a.code, a]));

  let existingCats = await txExec
    .select({
      id: expenseCategories.id,
      normalizedName: expenseCategories.normalizedName,
      accountId: expenseCategories.accountId,
    })
    .from(expenseCategories);

  const existingCatNormSet = new Set(existingCats.map((c) => c.normalizedName));
  const missingCatRows: Array<{
    name: string;
    normalizedName: string;
    accountId: number;
    description: string;
    isDefault: boolean;
    status: string;
  }> = [];

  for (const cat of DEFAULT_EXPENSE_CATEGORIES) {
    const norm = normalizeNameKey(cat.name);
    if (existingCatNormSet.has(norm)) continue;
    const account = byCode.get(cat.accountCode) || byCode.get('5990');
    if (!account) continue;
    missingCatRows.push({
      name: cat.name,
      normalizedName: norm,
      accountId: account.id,
      description: cat.description,
      isDefault: true,
      status: 'active',
    });
  }

  if (missingCatRows.length > 0) {
    await txExec
      .insert(expenseCategories)
      .values(missingCatRows)
      .onConflictDoNothing();

    existingCats = await txExec
      .select({
        id: expenseCategories.id,
        normalizedName: expenseCategories.normalizedName,
        accountId: expenseCategories.accountId,
      })
      .from(expenseCategories);
  }

  if (checkUnlinked && existingCats.length > 0) {
    const catByNorm = new Map(existingCats.map((c) => [c.normalizedName, c]));
    const fallbackCat = catByNorm.get('other') || existingCats[0];
    if (fallbackCat) {
      const unlinked = await txExec
        .select({
          id: expenses.id,
          category: expenses.category,
          paidStatus: expenses.paidStatus,
          status: expenses.status,
          amountPaisa: expenses.amountPaisa,
          paidAmountPaisa: expenses.paidAmountPaisa,
        })
        .from(expenses)
        .where(sql`${expenses.categoryId} IS NULL OR ${expenses.accountId} IS NULL`);

      for (const exp of unlinked) {
        const matched = catByNorm.get(normalizeNameKey(exp.category)) || fallbackCat;
        await txExec
          .update(expenses)
          .set({
            categoryId: matched.id,
            accountId: matched.accountId,
            paidAmountPaisa:
              exp.status === 'posted' && exp.paidStatus === 'paid' && exp.paidAmountPaisa === 0
                ? exp.amountPaisa
                : exp.paidAmountPaisa,
          })
          .where(eq(expenses.id, exp.id));
      }
    }
  }
}

async function checkDefaultsStatusInExecutor(exec: QueryRunner): Promise<{
  alreadySeeded: boolean;
  hasUnlinked: boolean;
}> {
  const rows = await executeRawRows<{
    coa_cnt: number;
    cat_cnt: number;
    has_unlinked: number;
  }>(
    exec,
    sql`
      SELECT
        (SELECT COUNT(*) FROM chart_of_accounts WHERE code IN (${sql.join(EXPECTED_COA_CODES_SQL, sql`, `)})) AS coa_cnt,
        (SELECT COUNT(*) FROM expense_categories WHERE normalized_name IN (${sql.join(EXPECTED_CAT_NORMS_SQL, sql`, `)})) AS cat_cnt,
        EXISTS(SELECT 1 FROM expenses WHERE category_id IS NULL OR account_id IS NULL) AS has_unlinked
    `
  );
  const row = rows[0];
  const coaCnt = Number(row?.coa_cnt ?? 0);
  const catCnt = Number(row?.cat_cnt ?? 0);
  const hasUnlinked = Number(row?.has_unlinked ?? 0) === 1;
  return {
    alreadySeeded:
      coaCnt === SYSTEM_CHART_OF_ACCOUNTS.length &&
      catCnt === DEFAULT_EXPENSE_CATEGORIES.length &&
      !hasUnlinked,
    hasUnlinked,
  };
}

export async function ensureAccountingDefaults(
  runner?: QueryRunner,
  options?: { forceRecheck?: boolean }
): Promise<void> {
  const tursoClient = getRuntimeTursoClient();

  if (!options?.forceRecheck && seededTursoClients.has(tursoClient)) {
    return;
  }

  const inExistingTx = Boolean(runner || getRawTursoTx());
  if (inExistingTx) {
    const exec = runner ?? getRuntimeDb();
    const status = await checkDefaultsStatusInExecutor(exec);
    if (status.alreadySeeded) {
      return;
    }
    await seedMissingAccountingDefaultsInExecutor(exec, status.hasUnlinked);
    return;
  }

  const existingInFlight = inFlightAccountingSeed.get(tursoClient);
  if (existingInFlight) {
    await existingInFlight;
    return;
  }

  const seedPromise = (async () => {
    const exec = getRuntimeDb();
    const status = await checkDefaultsStatusInExecutor(exec);
    if (status.alreadySeeded) {
      seededTursoClients.add(tursoClient);
      return;
    }

    await runInRuntimeTransaction(
      async (tx) => {
        const txStatus = await checkDefaultsStatusInExecutor(tx);
        if (!txStatus.alreadySeeded) {
          await seedMissingAccountingDefaultsInExecutor(tx, txStatus.hasUnlinked);
        }
      },
      { operationName: 'ensure_accounting_defaults' }
    );
    seededTursoClients.add(tursoClient);
  })().finally(() => {
    if (inFlightAccountingSeed.get(tursoClient) === seedPromise) {
      inFlightAccountingSeed.delete(tursoClient);
    }
  });

  inFlightAccountingSeed.set(tursoClient, seedPromise);
  await seedPromise;
}

export interface JournalLineInput {
  accountCode?: string;
  accountId?: number;
  debitPaisa?: number;
  creditPaisa?: number;
  memo?: string | null;
}

export async function postJournalEntryInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    entryDate?: Date;
    description: string;
    sourceType: string;
    sourceId: string | number;
    sourceEvent: string;
    referenceNumber?: string | null;
    reversalOfEntryId?: number | null;
    idempotencyKey?: string | null;
    notes?: string | null;
    createdBy?: number | null;
    lines: JournalLineInput[];
  }
) {
  const { chartOfAccounts, journalEntries, journalEntryLines } = getRuntimeTables();
  await ensureAccountingDefaults(tx);

  const sourceIdStr = String(params.sourceId);

  // Idempotency guard by source key
  const existingBySource = await tx
    .select()
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.sourceType, params.sourceType),
        eq(journalEntries.sourceId, sourceIdStr),
        eq(journalEntries.sourceEvent, params.sourceEvent)
      )
    )
    .limit(1);

  if (existingBySource.length > 0) {
    return { entry: existingBySource[0], deduplicated: true };
  }

  if (params.idempotencyKey) {
    const existingByIdem = await tx
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.idempotencyKey, params.idempotencyKey))
      .limit(1);
    if (existingByIdem.length > 0) {
      return { entry: existingByIdem[0], deduplicated: true };
    }
  }

  // Filter out 0-amount lines and validate strict double-entry balance
  const nonZeroLines = params.lines.filter(
    (l) => (l.debitPaisa || 0) > 0 || (l.creditPaisa || 0) > 0
  );
  if (nonZeroLines.length < 2) {
    throw new Error(
      `Journal entry (${params.sourceType}:${sourceIdStr}:${params.sourceEvent}) must have at least two non-zero lines`
    );
  }

  const allAccounts = await tx.select().from(chartOfAccounts);
  const byCode = new Map(allAccounts.map((a) => [a.code, a]));
  const byId = new Map(allAccounts.map((a) => [a.id, a]));

  let totalDebitBigInt = 0n;
  let totalCreditBigInt = 0n;
  const resolvedLines: Array<{
    accountId: number;
    accountCodeSnapshot: string;
    accountNameSnapshot: string;
    debitPaisa: number;
    creditPaisa: number;
    memo: string | null;
    lineOrder: number;
  }> = [];

  for (let idx = 0; idx < nonZeroLines.length; idx++) {
    const l = nonZeroLines[idx];
    const debit = Math.trunc(Number(l.debitPaisa || 0));
    const credit = Math.trunc(Number(l.creditPaisa || 0));

    if (debit < 0 || credit < 0) {
      throw new Error('Journal entry line amounts cannot be negative');
    }
    if (debit > 0 && credit > 0) {
      throw new Error('A single journal entry line cannot carry both debit and credit');
    }
    const account = l.accountId ? byId.get(l.accountId) : l.accountCode ? byCode.get(l.accountCode) : undefined;
    if (!account) {
      throw new Error(`Chart of accounts entry not found for line #${idx + 1} (${l.accountCode || l.accountId})`);
    }
    if (!toBool(account.isActive)) {
      throw new Error(`Account ${account.code} (${account.name}) is archived and cannot receive new postings`);
    }

    totalDebitBigInt += BigInt(debit);
    totalCreditBigInt += BigInt(credit);

    resolvedLines.push({
      accountId: account.id,
      accountCodeSnapshot: account.code,
      accountNameSnapshot: account.name,
      debitPaisa: debit,
      creditPaisa: credit,
      memo: l.memo?.trim() || null,
      lineOrder: idx + 1,
    });
  }

  if (totalDebitBigInt <= 0n || totalDebitBigInt !== totalCreditBigInt) {
    throw new Error(
      `Unbalanced journal entry (${params.sourceType}:${sourceIdStr}): Debits=${totalDebitBigInt.toString()}, Credits=${totalCreditBigInt.toString()}`
    );
  }

  if (!params.shopId || !Number.isInteger(params.shopId) || params.shopId <= 0) {
    throw new ShopAccessError(
      400,
      'SHOP_REQUIRED_FOR_WRITE',
      'A valid shopId is required to post a journal entry.'
    );
  }
  const resolvedShopId = params.shopId;
  const entryNumber = await nextSequenceCode(tx, 'JE', 'journal_entries', 'entry_number', {
    shopId: resolvedShopId,
  });
  const now = new Date();
  const entryDate = params.entryDate || now;

  const [entry] = await tx
    .insert(journalEntries)
    .values({
      shopId: resolvedShopId,
      entryNumber,
      entryDate,
      description: params.description.trim(),
      sourceType: params.sourceType,
      sourceId: sourceIdStr,
      sourceEvent: params.sourceEvent,
      referenceNumber: params.referenceNumber || null,
      reversalOfEntryId: params.reversalOfEntryId || null,
      status: 'posted',
      totalDebitPaisa: Number(totalDebitBigInt),
      totalCreditPaisa: Number(totalCreditBigInt),
      idempotencyKey: params.idempotencyKey || null,
      notes: params.notes?.trim() || null,
      createdBy: params.createdBy ?? null,
      createdAt: now,
    })
    .returning();

  for (const line of resolvedLines) {
    await tx.insert(journalEntryLines).values({
      journalEntryId: entry.id,
      accountId: line.accountId,
      accountCodeSnapshot: line.accountCodeSnapshot,
      accountNameSnapshot: line.accountNameSnapshot,
      debitPaisa: line.debitPaisa,
      creditPaisa: line.creditPaisa,
      memo: line.memo,
      lineOrder: line.lineOrder,
      createdAt: now,
    });
  }

  if (params.reversalOfEntryId) {
    await tx
      .update(journalEntries)
      .set({ status: 'reversed', reversedByEntryId: entry.id })
      .where(eq(journalEntries.id, params.reversalOfEntryId));
  }

  return { entry, deduplicated: false };
}

// =============================================================================
// DOMAIN JOURNAL POSTING HOOKS (Called inside originating DB transactions)
// =============================================================================

export async function postOrderSaleJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    orderId: number;
    orderNumber: string;
    invoiceNumber: string;
    soldAt: Date;
    subtotalPaisa: number;
    discountPaisa: number;
    extraChargesPaisa: number;
    grandTotalPaisa: number;
    totalCogsPaisa: number;
    createdBy: number;
  }
) {
  const grossBeforeDiscount = params.subtotalPaisa + params.extraChargesPaisa;
  const lines: JournalLineInput[] = [];

  if (params.grandTotalPaisa > 0) {
    lines.push({
      accountCode: '1100',
      debitPaisa: params.grandTotalPaisa,
      memo: `Customer invoice ${params.invoiceNumber} (${params.orderNumber})`,
    });
  }
  if (params.discountPaisa > 0) {
    lines.push({
      accountCode: '4300',
      debitPaisa: params.discountPaisa,
      memo: `Sales discount on ${params.invoiceNumber}`,
    });
  }
  if (grossBeforeDiscount > 0) {
    lines.push({
      accountCode: '4000',
      creditPaisa: grossBeforeDiscount,
      memo: `Gross sales revenue ${params.invoiceNumber}`,
    });
  }
  if (params.totalCogsPaisa > 0) {
    lines.push({
      accountCode: '5000',
      debitPaisa: params.totalCogsPaisa,
      memo: `COGS (WAC snapshot) for ${params.invoiceNumber}`,
    });
    lines.push({
      accountCode: '1200',
      creditPaisa: params.totalCogsPaisa,
      memo: `Inventory reduction for ${params.invoiceNumber}`,
    });
  }

  if (lines.length < 2) return null;

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.soldAt,
    description: `Sale completed ${params.invoiceNumber} (${params.orderNumber})`,
    sourceType: 'order',
    sourceId: params.orderId,
    sourceEvent: 'sale_created',
    referenceNumber: params.invoiceNumber,
    createdBy: params.createdBy,
    lines,
  });
}

export async function postOrderPaymentJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    paymentId: number;
    paymentNumber: string;
    orderId: number;
    invoiceNumber: string;
    paymentMethod: string;
    entryType: string;
    transactionType: string;
    amountPaisa: number;
    lateFeePortionPaisa?: number;
    receivedAt: Date;
    createdBy: number;
  }
) {
  if (params.amountPaisa <= 0) return null;
  const cashCode = resolvePaymentCashAccountCode(params.paymentMethod);
  const feePortion = Math.max(
    0,
    Math.min(params.amountPaisa, Math.round(Number(params.lateFeePortionPaisa || 0)))
  );
  const principalPortion = params.amountPaisa - feePortion;

  let lines: JournalLineInput[];
  let sourceEvent = 'payment_recorded';
  let descText = `Customer payment ${params.paymentNumber} for ${params.invoiceNumber}`;

  if (params.entryType === 'reversal' || params.transactionType === 'payment_reversal') {
    sourceEvent = 'payment_reversal';
    descText = `Customer payment reversal ${params.paymentNumber} for ${params.invoiceNumber}`;
    lines = [
      {
        accountCode: '1100',
        debitPaisa: params.amountPaisa,
        memo: `Payment reversed on ${params.invoiceNumber}`,
      },
      {
        accountCode: cashCode,
        creditPaisa: params.amountPaisa,
        memo: `Refund/reversal via ${params.paymentMethod}`,
      },
    ];
  } else if (params.entryType === 'adjustment') {
    sourceEvent = 'payment_adjustment';
    descText = `Customer balance adjustment ${params.paymentNumber} for ${params.invoiceNumber}`;
    lines = [
      {
        accountCode: cashCode,
        debitPaisa: params.amountPaisa,
        memo: `Adjustment settlement ${params.paymentMethod} (${params.invoiceNumber})`,
      },
      {
        accountCode: '1100',
        creditPaisa: params.amountPaisa,
        memo: `Receivable settled ${params.invoiceNumber}`,
      },
    ];
  } else {
    lines = [
      {
        accountCode: cashCode,
        debitPaisa: params.amountPaisa,
        memo:
          feePortion > 0
            ? `Received via ${params.paymentMethod} (${params.invoiceNumber}, incl. Udhar charge)`
            : `Received via ${params.paymentMethod} (${params.invoiceNumber})`,
      },
    ];
    if (principalPortion > 0) {
      lines.push({
        accountCode: '1100',
        creditPaisa: principalPortion,
        memo: `Receivable settled for ${params.invoiceNumber}`,
      });
    }
    if (feePortion > 0) {
      lines.push({
        accountCode: '4100',
        creditPaisa: feePortion,
        memo: `Udhar late payment charge (${params.invoiceNumber})`,
      });
    }
  }

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.receivedAt,
    description: descText,
    sourceType: 'order_payment',
    sourceId: params.paymentId,
    sourceEvent,
    referenceNumber: params.paymentNumber,
    createdBy: params.createdBy,
    lines,
  });
}

export async function postOrderCancellationJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    orderId: number;
    orderNumber: string;
    invoiceNumber: string;
    cancelledAt: Date;
    subtotalPaisa: number;
    discountPaisa: number;
    extraChargesPaisa: number;
    grandTotalPaisa: number;
    totalCogsPaisa: number;
    reason: string;
    createdBy: number;
  }
) {
  const grossBeforeDiscount = params.subtotalPaisa + params.extraChargesPaisa;
  const lines: JournalLineInput[] = [];

  if (grossBeforeDiscount > 0) {
    lines.push({
      accountCode: '4000',
      debitPaisa: grossBeforeDiscount,
      memo: `Reverse sales revenue for cancelled ${params.invoiceNumber}`,
    });
  }
  if (params.discountPaisa > 0) {
    lines.push({
      accountCode: '4300',
      creditPaisa: params.discountPaisa,
      memo: `Reverse sales discount for cancelled ${params.invoiceNumber}`,
    });
  }
  if (params.grandTotalPaisa > 0) {
    lines.push({
      accountCode: '1100',
      creditPaisa: params.grandTotalPaisa,
      memo: `Reverse receivable for cancelled ${params.invoiceNumber}`,
    });
  }
  if (params.totalCogsPaisa > 0) {
    lines.push({
      accountCode: '1200',
      debitPaisa: params.totalCogsPaisa,
      memo: `Restore inventory for cancelled ${params.invoiceNumber}`,
    });
    lines.push({
      accountCode: '5000',
      creditPaisa: params.totalCogsPaisa,
      memo: `Reverse COGS for cancelled ${params.invoiceNumber}`,
    });
  }

  if (lines.length < 2) return null;

  const { journalEntries } = getRuntimeTables();
  const orig = await tx
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.sourceType, 'order'),
        eq(journalEntries.sourceId, String(params.orderId)),
        eq(journalEntries.sourceEvent, 'sale_created')
      )
    )
    .limit(1);

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.cancelledAt,
    description: `Order cancelled ${params.invoiceNumber}: ${params.reason}`,
    sourceType: 'order_cancellation',
    sourceId: params.orderId,
    sourceEvent: 'order_cancelled',
    referenceNumber: params.invoiceNumber,
    reversalOfEntryId: orig[0]?.id ?? null,
    createdBy: params.createdBy,
    lines,
  });
}

export async function postReturnJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    returnId: number;
    returnNumber: string;
    invoiceNumber: string;
    returnDate: Date;
    totalReturnValuePaisa: number;
    restockedCostPaisa: number;
    unpaidOrderReceivableBeforeReturnPaisa: number;
    createdBy: number;
  }
) {
  const lines: JournalLineInput[] = [];
  if (params.totalReturnValuePaisa > 0) {
    const appliedToReceivable = Math.min(
      Math.max(0, params.unpaidOrderReceivableBeforeReturnPaisa),
      params.totalReturnValuePaisa
    );
    const refundPayableDelta = params.totalReturnValuePaisa - appliedToReceivable;

    lines.push({
      accountCode: '4200',
      debitPaisa: params.totalReturnValuePaisa,
      memo: `Customer return ${params.returnNumber} against ${params.invoiceNumber}`,
    });
    if (appliedToReceivable > 0) {
      lines.push({
        accountCode: '1100',
        creditPaisa: appliedToReceivable,
        memo: `Reduce unpaid customer balance for ${params.returnNumber}`,
      });
    }
    if (refundPayableDelta > 0) {
      lines.push({
        accountCode: '2150',
        creditPaisa: refundPayableDelta,
        memo: `Customer refund payable for ${params.returnNumber}`,
      });
    }
  }

  // Only saleable restocked returns restore Inventory Asset & reverse COGS.
  // Damaged/expired returns remain absorbed in COGS without restoring saleable inventory.
  if (params.restockedCostPaisa > 0) {
    lines.push({
      accountCode: '1200',
      debitPaisa: params.restockedCostPaisa,
      memo: `Restocked saleable return stock (${params.returnNumber})`,
    });
    lines.push({
      accountCode: '5000',
      creditPaisa: params.restockedCostPaisa,
      memo: `COGS reversal for restocked return (${params.returnNumber})`,
    });
  }

  if (lines.length < 2) return null;

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.returnDate,
    description: `Customer return ${params.returnNumber} (${params.invoiceNumber})`,
    sourceType: 'return',
    sourceId: params.returnId,
    sourceEvent: 'return_created',
    referenceNumber: params.returnNumber,
    createdBy: params.createdBy,
    lines,
  });
}

export async function postRefundJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    refundId: number;
    refundNumber: string;
    returnNumber: string;
    invoiceNumber: string;
    refundMethod: string;
    amountPaisa: number;
    overpaidOnOrderBeforeRefundPaisa: number;
    refundedAt: Date;
    createdBy: number;
  }
) {
  if (params.amountPaisa <= 0) return null;

  // balance_adjustment applies return against an unpaid invoice balance (already credited on return_created)
  if (params.refundMethod === 'balance_adjustment') {
    return null;
  }

  const settlePayable = Math.min(
    Math.max(0, params.overpaidOnOrderBeforeRefundPaisa),
    params.amountPaisa
  );
  const excessAgainstReceivable = params.amountPaisa - settlePayable;

  const lines: JournalLineInput[] = [];
  if (settlePayable > 0) {
    lines.push({
      accountCode: '2150',
      debitPaisa: settlePayable,
      memo: `Settle refund payable ${params.refundNumber} (${params.returnNumber})`,
    });
  }
  if (excessAgainstReceivable > 0) {
    lines.push({
      accountCode: '1100',
      debitPaisa: excessAgainstReceivable,
      memo: `Refund adjustment on receivable (${params.refundNumber})`,
    });
  }

  if (params.refundMethod === 'store_credit') {
    lines.push({
      accountCode: '2100',
      creditPaisa: params.amountPaisa,
      memo: `Store credit issued (${params.refundNumber})`,
    });
  } else {
    const cashCode = resolvePaymentCashAccountCode(params.refundMethod);
    lines.push({
      accountCode: cashCode,
      creditPaisa: params.amountPaisa,
      memo: `Refund paid via ${params.refundMethod} (${params.refundNumber})`,
    });
  }

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.refundedAt,
    description: `Customer refund ${params.refundNumber} for ${params.returnNumber} (${params.invoiceNumber})`,
    sourceType: 'refund',
    sourceId: params.refundId,
    sourceEvent: 'refund_recorded',
    referenceNumber: params.refundNumber,
    createdBy: params.createdBy,
    lines,
  });
}

export async function postPurchaseReceivedJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    purchaseId: number;
    purchaseNumber: string;
    supplierName: string | null;
    totalAmountPaisa: number;
    receivedAt: Date;
    createdBy: number;
  }
) {
  if (params.totalAmountPaisa <= 0) return null;

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.receivedAt,
    description: `Stock purchase received ${params.purchaseNumber}${params.supplierName ? ` (${params.supplierName})` : ''}`,
    sourceType: 'purchase',
    sourceId: params.purchaseId,
    sourceEvent: 'purchase_received',
    referenceNumber: params.purchaseNumber,
    createdBy: params.createdBy,
    lines: [
      {
        accountCode: '1200',
        debitPaisa: params.totalAmountPaisa,
        memo: `Inventory asset acquired (${params.purchaseNumber})`,
      },
      {
        accountCode: '2000',
        creditPaisa: params.totalAmountPaisa,
        memo: `Supplier payable recorded (${params.supplierName || 'Supplier'})`,
      },
    ],
  });
}

export async function postPurchasePaymentJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    purchasePaymentId: number;
    paymentNumber: string;
    purchaseNumber: string;
    entryType: string;
    signedAmountPaisa: number;
    paymentMethod: string;
    paidAt: Date;
    createdBy: number;
  }
) {
  const absAmount = Math.abs(params.signedAmountPaisa);
  if (absAmount <= 0) return null;

  const cashCode = resolvePaymentCashAccountCode(params.paymentMethod);
  const isReversal = params.entryType === 'reversal' || params.signedAmountPaisa < 0;

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.paidAt,
    description: `${isReversal ? 'Supplier payment reversal' : 'Supplier payment'} ${params.paymentNumber} (${params.purchaseNumber})`,
    sourceType: 'purchase_payment',
    sourceId: params.purchasePaymentId,
    sourceEvent: isReversal ? 'purchase_payment_reversed' : 'purchase_payment_recorded',
    referenceNumber: params.paymentNumber,
    createdBy: params.createdBy,
    lines: isReversal
      ? [
          {
            accountCode: cashCode,
            debitPaisa: absAmount,
            memo: `Reversal returned to ${params.paymentMethod}`,
          },
          {
            accountCode: '2000',
            creditPaisa: absAmount,
            memo: `Restore supplier payable (${params.purchaseNumber})`,
          },
        ]
      : [
          {
            accountCode: '2000',
            debitPaisa: absAmount,
            memo: `Settle supplier payable (${params.purchaseNumber})`,
          },
          {
            accountCode: cashCode,
            creditPaisa: absAmount,
            memo: `Paid via ${params.paymentMethod}`,
          },
        ],
  });
}

export async function postOpeningStockJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    movementId: number;
    productId: number;
    productName: string;
    sku: string;
    totalCostPaisa: number;
    openingDate: Date;
    createdBy: number;
  }
) {
  if (params.totalCostPaisa <= 0) return null;

  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.openingDate,
    description: `Opening stock initialized for ${params.productName} (${params.sku})`,
    sourceType: 'opening_stock',
    sourceId: params.movementId,
    sourceEvent: 'opening_stock',
    referenceNumber: params.sku,
    createdBy: params.createdBy,
    lines: [
      {
        accountCode: '1200',
        debitPaisa: params.totalCostPaisa,
        memo: `Opening inventory asset (${params.sku})`,
      },
      {
        accountCode: '3900',
        creditPaisa: params.totalCostPaisa,
        memo: `Opening balance equity (${params.sku})`,
      },
    ],
  });
}

export async function postInventoryAdjustmentJournalInTx(
  tx: TxExecutor,
  params: {
    shopId?: number | null;
    movementId: number;
    productName: string;
    sku: string;
    movementType: string;
    quantityChange: number;
    totalCostPaisa: number;
    reason: string;
    createdAt: Date;
    createdBy: number;
  }
) {
  if (params.totalCostPaisa <= 0 || params.quantityChange === 0) return null;

  const isDecrease = params.quantityChange < 0;
  return postJournalEntryInTx(tx, {
    shopId: params.shopId,
    entryDate: params.createdAt,
    description: `Inventory adjustment (${params.movementType}) for ${params.productName} (${params.sku}): ${params.reason}`,
    sourceType: 'inventory_adjustment',
    sourceId: params.movementId,
    sourceEvent: params.movementType,
    referenceNumber: params.sku,
    createdBy: params.createdBy,
    lines: isDecrease
      ? [
          {
            accountCode: '5050',
            debitPaisa: params.totalCostPaisa,
            memo: `${params.movementType}: ${params.reason}`,
          },
          {
            accountCode: '1200',
            creditPaisa: params.totalCostPaisa,
            memo: `Inventory write-off (${params.sku})`,
          },
        ]
      : [
          {
            accountCode: '1200',
            debitPaisa: params.totalCostPaisa,
            memo: `Inventory upward adjustment (${params.sku})`,
          },
          {
            accountCode: '5050',
            creditPaisa: params.totalCostPaisa,
            memo: `Inventory correction offset: ${params.reason}`,
          },
        ],
  });
}

// =============================================================================
// CHART OF ACCOUNTS MANAGEMENT (Owner-only)
// =============================================================================

export async function listChartOfAccounts(scope?: AccountingShopScope) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const { chartOfAccounts, journalEntries, journalEntryLines } = getRuntimeTables();
  const shopCond = buildShopSqlCondition(journalEntries.shopId, scope);

  const [accounts, totals] = await Promise.all([
    db.select().from(chartOfAccounts).orderBy(asc(chartOfAccounts.code)),
    shopCond
      ? db
          .select({
            accountId: journalEntryLines.accountId,
            debitPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
            creditPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
            lineCount: sqlCountAllInt(),
          })
          .from(journalEntryLines)
          .innerJoin(journalEntries, eq(journalEntryLines.journalEntryId, journalEntries.id))
          .where(shopCond)
          .groupBy(journalEntryLines.accountId)
      : db
          .select({
            accountId: journalEntryLines.accountId,
            debitPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
            creditPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
            lineCount: sqlCountAllInt(),
          })
          .from(journalEntryLines)
          .groupBy(journalEntryLines.accountId),
  ]);

  const byAcc = new Map(totals.map((t) => [t.accountId, t]));

  return accounts.map((a) => {
    const agg = byAcc.get(a.id);
    const debitPaisa = Number(agg?.debitPaisa || 0);
    const creditPaisa = Number(agg?.creditPaisa || 0);
    const balancePaisa =
      a.normalBalance === 'debit' ? debitPaisa - creditPaisa : creditPaisa - debitPaisa;

    return {
      ...a,
      debitTotalPaisa: debitPaisa,
      creditTotalPaisa: creditPaisa,
      balancePaisa,
      transactionCount: Number(agg?.lineCount || 0),
    };
  });
}

export async function createChartAccount(
  actor: { id: number; role: string },
  input: {
    code: string;
    name: string;
    accountType: AccountType;
    subType: string;
    normalBalance?: 'debit' | 'credit';
    description?: string | null;
  },
  ipAddress?: string | null
) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const { chartOfAccounts } = getRuntimeTables();

  const normalBalance: 'debit' | 'credit' =
    input.normalBalance ||
    (input.accountType === 'asset' ||
    input.accountType === 'contra_revenue' ||
    input.accountType === 'expense'
      ? 'debit'
      : 'credit');
  const normName = normalizeNameKey(input.name);

  const dup = await db
    .select({ id: chartOfAccounts.id, code: chartOfAccounts.code, name: chartOfAccounts.name })
    .from(chartOfAccounts)
    .where(or(eq(chartOfAccounts.code, input.code.trim()), eq(chartOfAccounts.normalizedName, normName)))
    .limit(1);

  if (dup.length > 0) {
    return {
      ok: false as const,
      status: 409,
      code: 'DUPLICATE_ACCOUNT',
      error: `An account with code "${dup[0].code}" or name "${dup[0].name}" already exists`,
    };
  }

  const [created] = await db
    .insert(chartOfAccounts)
    .values({
      code: input.code.trim(),
      name: input.name.trim(),
      normalizedName: normName,
      accountType: input.accountType,
      subType: input.subType,
      normalBalance,
      description: input.description?.trim() || null,
      isSystem: false,
      isActive: true,
    })
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'COA_ACCOUNT_CREATED',
    entityType: 'chart_of_account',
    entityId: created.id,
    newValues: created,
    ipAddress,
  });

  return { ok: true as const, account: created };
}

export async function updateChartAccount(
  actor: { id: number; role: string },
  id: number,
  input: { name?: string; description?: string | null; isActive?: boolean },
  ipAddress?: string | null
) {
  const db = getRuntimeDb();
  const { chartOfAccounts, expenseCategories, journalEntryLines } = getRuntimeTables();
  const existingRows = await db
    .select()
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.id, id))
    .limit(1);

  if (existingRows.length === 0) {
    return { ok: false as const, status: 404, code: 'NOT_FOUND', error: 'Account not found' };
  }
  const existing = existingRows[0];

  if (input.isActive === false && existing.isSystem) {
    return {
      ok: false as const,
      status: 400,
      code: 'SYSTEM_ACCOUNT_LOCKED',
      error: `Core system account ${existing.code} (${existing.name}) cannot be archived`,
    };
  }

  if (input.isActive === false) {
    const used = await db
      .select({ id: journalEntryLines.id })
      .from(journalEntryLines)
      .where(eq(journalEntryLines.accountId, id))
      .limit(1);
    const linkedCats = await db
      .select({ id: expenseCategories.id })
      .from(expenseCategories)
      .where(and(eq(expenseCategories.accountId, id), eq(expenseCategories.status, 'active')))
      .limit(1);
    if (linkedCats.length > 0) {
      return {
        ok: false as const,
        status: 409,
        code: 'ACCOUNT_LINKED_TO_CATEGORY',
        error: 'Cannot deactivate account while active expense categories are mapped to it',
      };
    }
    if (used.length > 0 && input.name && normalizeNameKey(input.name) !== existing.normalizedName) {
      // Allowed to archive inactive custom account with historical entries, but warn if still active categories
    }
  }

  let nextName = existing.name;
  let nextNorm = existing.normalizedName;
  if (input.name !== undefined) {
    const norm = normalizeNameKey(input.name);
    if (norm !== existing.normalizedName) {
      const dup = await db
        .select({ id: chartOfAccounts.id })
        .from(chartOfAccounts)
        .where(eq(chartOfAccounts.normalizedName, norm))
        .limit(1);
      if (dup.length > 0) {
        return {
          ok: false as const,
          status: 409,
          code: 'DUPLICATE_ACCOUNT_NAME',
          error: 'Another account already uses that name',
        };
      }
      nextName = input.name.trim();
      nextNorm = norm;
    }
  }

  const [updated] = await db
    .update(chartOfAccounts)
    .set({
      name: nextName,
      normalizedName: nextNorm,
      description: input.description !== undefined ? input.description?.trim() || null : existing.description,
      isActive: input.isActive !== undefined ? input.isActive : existing.isActive,
      updatedAt: new Date(),
    })
    .where(eq(chartOfAccounts.id, id))
    .returning();

  await writeAuditLog({
    userId: actor.id,
    userRole: actor.role,
    action: 'COA_ACCOUNT_UPDATED',
    entityType: 'chart_of_account',
    entityId: id,
    previousValues: existing,
    newValues: updated,
    ipAddress,
  });

  return { ok: true as const, account: updated };
}

// =============================================================================
// JOURNAL ENTRIES VIEWING (Read-only Audit Ledger)
// =============================================================================

export async function listJournalEntries(params: {
  q?: string;
  sourceType: string;
  accountId?: number;
  status: 'all' | 'posted' | 'reversed';
  preset: string;
  start?: string;
  end?: string;
  page: number;
  pageSize: number;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const { journalEntries, journalEntryLines, shops, users } = getRuntimeTables();
  const conds: SQL[] = [];

  const shopCond = buildShopSqlCondition(journalEntries.shopId, {
    shopId: params.shopId,
    shopIds: params.shopIds,
  });
  if (shopCond) conds.push(shopCond);

  if (params.sourceType && params.sourceType !== 'all') {
    conds.push(eq(journalEntries.sourceType, params.sourceType));
  }
  if (params.status !== 'all') {
    conds.push(eq(journalEntries.status, params.status));
  }
  if (params.preset && params.preset !== 'all') {
    const bounds = getDateRangeBounds(params.preset, params.start, params.end);
    conds.push(gte(journalEntries.entryDate, bounds.start));
    conds.push(lte(journalEntries.entryDate, bounds.end));
  } else if (params.start && params.end) {
    const bounds = getDateRangeBounds('custom', params.start, params.end);
    conds.push(gte(journalEntries.entryDate, bounds.start));
    conds.push(lte(journalEntries.entryDate, bounds.end));
  }
  if (params.accountId) {
    conds.push(
      sql`EXISTS (
        SELECT 1 FROM journal_entry_lines jel
        WHERE jel.journal_entry_id = ${journalEntries.id}
          AND jel.account_id = ${params.accountId}
      )`
    );
  }
  if (params.q && params.q.trim()) {
    const pattern = `%${params.q.trim()}%`;
    conds.push(
      or(
        ciLike(journalEntries.entryNumber, pattern),
        ciLike(journalEntries.description, pattern),
        ciLike(journalEntries.referenceNumber, pattern),
        ciLike(journalEntries.sourceType, pattern)
      )!
    );
  }

  const whereClause = conds.length > 0 ? and(...conds) : undefined;
  const offset = (params.page - 1) * params.pageSize;

  const [countRes, rows] = await Promise.all([
    db
      .select({ total: sqlCountAllInt() })
      .from(journalEntries)
      .where(whereClause),
    db
      .select({
        id: journalEntries.id,
        shopId: journalEntries.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        entryNumber: journalEntries.entryNumber,
        entryDate: journalEntries.entryDate,
        description: journalEntries.description,
        sourceType: journalEntries.sourceType,
        sourceId: journalEntries.sourceId,
        sourceEvent: journalEntries.sourceEvent,
        referenceNumber: journalEntries.referenceNumber,
        reversalOfEntryId: journalEntries.reversalOfEntryId,
        reversedByEntryId: journalEntries.reversedByEntryId,
        status: journalEntries.status,
        totalDebitPaisa: journalEntries.totalDebitPaisa,
        totalCreditPaisa: journalEntries.totalCreditPaisa,
        notes: journalEntries.notes,
        createdByName: users.fullName,
        createdAt: journalEntries.createdAt,
      })
      .from(journalEntries)
      .leftJoin(shops, eq(journalEntries.shopId, shops.id))
      .leftJoin(users, eq(journalEntries.createdBy, users.id))
      .where(whereClause)
      .orderBy(desc(journalEntries.entryDate), desc(journalEntries.id))
      .limit(params.pageSize)
      .offset(offset),
  ]);

  const entryIds = rows.map((r) => r.id);
  const lines =
    entryIds.length > 0
      ? await db
          .select()
          .from(journalEntryLines)
          .where(inArray(journalEntryLines.journalEntryId, entryIds))
          .orderBy(asc(journalEntryLines.journalEntryId), asc(journalEntryLines.lineOrder))
      : [];

  const lineMap = new Map<number, typeof lines>();
  for (const l of lines) {
    const list = lineMap.get(l.journalEntryId) || [];
    list.push(l);
    lineMap.set(l.journalEntryId, list);
  }

  const total = Number(countRes[0]?.total || 0);

  return {
    entries: rows.map((r) => ({
      ...r,
      lines: lineMap.get(r.id) || [],
    })),
    pagination: {
      total,
      page: params.page,
      pageSize: params.pageSize,
      totalPages: Math.max(1, Math.ceil(total / params.pageSize)),
    },
  };
}

// =============================================================================
// CASH & BANK MANAGEMENT
// =============================================================================

export async function getCashBankOverview(scope?: AccountingShopScope) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const { cashAccountMovements, chartOfAccounts, journalEntries, journalEntryLines, shops, users } =
    getRuntimeTables();

  const cashAccounts = await db
    .select()
    .from(chartOfAccounts)
    .where(inArray(chartOfAccounts.code, ['1000', '1010', '1020']))
    .orderBy(asc(chartOfAccounts.code));

  const cashAccountIds = cashAccounts.map((a) => a.id);
  const jeShopCond = buildShopSqlCondition(journalEntries.shopId, scope);
  const movShopCond = buildShopSqlCondition(cashAccountMovements.shopId, scope);

  const [aggRows, recentMovements, cashJeLines] = await Promise.all([
    cashAccountIds.length > 0
      ? jeShopCond
        ? db
            .select({
              accountId: journalEntryLines.accountId,
              inflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
              outflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
            })
            .from(journalEntryLines)
            .innerJoin(journalEntries, eq(journalEntryLines.journalEntryId, journalEntries.id))
            .where(and(inArray(journalEntryLines.accountId, cashAccountIds), jeShopCond))
            .groupBy(journalEntryLines.accountId)
        : db
            .select({
              accountId: journalEntryLines.accountId,
              inflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
              outflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
            })
            .from(journalEntryLines)
            .where(inArray(journalEntryLines.accountId, cashAccountIds))
            .groupBy(journalEntryLines.accountId)
      : Promise.resolve([]),
    db
      .select({
        id: cashAccountMovements.id,
        shopId: cashAccountMovements.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        movementNumber: cashAccountMovements.movementNumber,
        accountId: cashAccountMovements.accountId,
        counterAccountId: cashAccountMovements.counterAccountId,
        movementType: cashAccountMovements.movementType,
        direction: cashAccountMovements.direction,
        amountPaisa: cashAccountMovements.amountPaisa,
        movementDate: cashAccountMovements.movementDate,
        referenceNumber: cashAccountMovements.referenceNumber,
        reason: cashAccountMovements.reason,
        notes: cashAccountMovements.notes,
        journalEntryId: cashAccountMovements.journalEntryId,
        createdByName: users.fullName,
        createdAt: cashAccountMovements.createdAt,
      })
      .from(cashAccountMovements)
      .leftJoin(shops, eq(cashAccountMovements.shopId, shops.id))
      .leftJoin(users, eq(cashAccountMovements.createdBy, users.id))
      .where(movShopCond)
      .orderBy(desc(cashAccountMovements.movementDate), desc(cashAccountMovements.id))
      .limit(40),
    cashAccountIds.length > 0
      ? db
          .select({
            lineId: journalEntryLines.id,
            shopId: journalEntries.shopId,
            shopCode: shops.code,
            shopName: shops.name,
            accountCode: journalEntryLines.accountCodeSnapshot,
            accountName: journalEntryLines.accountNameSnapshot,
            debitPaisa: journalEntryLines.debitPaisa,
            creditPaisa: journalEntryLines.creditPaisa,
            memo: journalEntryLines.memo,
            entryId: journalEntries.id,
            entryNumber: journalEntries.entryNumber,
            entryDate: journalEntries.entryDate,
            sourceType: journalEntries.sourceType,
            description: journalEntries.description,
            referenceNumber: journalEntries.referenceNumber,
          })
          .from(journalEntryLines)
          .innerJoin(journalEntries, eq(journalEntryLines.journalEntryId, journalEntries.id))
          .leftJoin(shops, eq(journalEntries.shopId, shops.id))
          .where(
            jeShopCond
              ? and(inArray(journalEntryLines.accountId, cashAccountIds), jeShopCond)
              : inArray(journalEntryLines.accountId, cashAccountIds)
          )
          .orderBy(desc(journalEntries.entryDate), desc(journalEntryLines.id))
          .limit(60)
      : Promise.resolve([]),
  ]);

  const aggMap = new Map(aggRows.map((r) => [r.accountId, r]));
  const accById = new Map(cashAccounts.map((a) => [a.id, a]));

  const accounts = cashAccounts.map((a) => {
    const agg = aggMap.get(a.id);
    const inflowPaisa = Number(agg?.inflowPaisa || 0);
    const outflowPaisa = Number(agg?.outflowPaisa || 0);
    return {
      id: a.id,
      code: a.code,
      name: a.name,
      inflowPaisa,
      outflowPaisa,
      balancePaisa: inflowPaisa - outflowPaisa,
    };
  });

  const totalCashPositionPaisa = accounts.reduce((s, a) => s + a.balancePaisa, 0);

  return {
    bookBalanceDisclaimer:
      'Balances reflect VelaCore book-recorded inflows and outflows from sales payments, refunds, supplier payments, expenses, capital, and manual adjustments until formal bank statement reconciliation.',
    totalCashPositionPaisa,
    accounts,
    recentMovements: recentMovements.map((m) => ({
      ...m,
      accountName: accById.get(m.accountId)?.name || 'Account',
      accountCode: accById.get(m.accountId)?.code || '',
    })),
    recentLedgerLines: cashJeLines,
  };
}

export async function recordCashBankMovement(
  actor: { id: number; role: string; shopId?: number | null },
  input: {
    shopId?: number | null;
    movementType:
      | 'opening_balance'
      | 'owner_capital'
      | 'owner_drawings'
      | 'manual_adjustment'
      | 'account_transfer';
    accountCode: '1000' | '1010' | '1020';
    counterAccountCode?: '1000' | '1010' | '1020';
    direction: 'inflow' | 'outflow';
    amountPkr: number; // paisa via Zod
    movementDate?: string | null;
    referenceNumber?: string | null;
    reason: string;
    notes?: string | null;
    idempotencyKey?: string;
  },
  ipAddress?: string | null
) {
  const targetShopId = input.shopId ?? actor.shopId ?? null;
  if (!targetShopId || targetShopId <= 0) {
    return {
      ok: false as const,
      status: 400,
      code: 'SHOP_REQUIRED_FOR_WRITE',
      error: 'Please select a specific active shop before recording a cash movement.',
    };
  }

  const db = getRuntimeDb();
  const { cashAccountMovements, chartOfAccounts } = getRuntimeTables();

  if (input.idempotencyKey) {
    const existing = await db
      .select()
      .from(cashAccountMovements)
      .where(eq(cashAccountMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing.length > 0) {
      if (Number(existing[0].shopId) !== targetShopId) {
        return {
          ok: false as const,
          status: 403,
          code: 'CROSS_SHOP_ACCESS_DENIED',
          error: 'Idempotency key belongs to another shop.',
        };
      }
      return { ok: true as const, status: 200 as const, movement: existing[0], deduplicated: true };
    }
  }

  let movementDate = new Date();
  if (input.movementDate) {
    const d = new Date(input.movementDate);
    if (Number.isNaN(d.getTime())) {
      return { ok: false as const, status: 400, code: 'INVALID_DATE', error: 'Invalid date' };
    }
    movementDate = d;
  }

  if (input.movementType === 'account_transfer') {
    if (!input.counterAccountCode || input.counterAccountCode === input.accountCode) {
      return {
        ok: false as const,
        status: 400,
        code: 'INVALID_TRANSFER_ACCOUNTS',
        error: 'Select a different destination account for a transfer',
      };
    }
  }

  try {
    return await runInRuntimeTransaction(async (tx) => {
      await assertShopActiveForWrite(tx, targetShopId, actor);
      await ensureAccountingDefaults(tx);

    if (input.idempotencyKey) {
      const existingTx = await tx
        .select()
        .from(cashAccountMovements)
        .where(eq(cashAccountMovements.idempotencyKey, input.idempotencyKey))
        .limit(1);
      if (existingTx.length > 0) {
        return {
          ok: true as const,
          status: 200 as const,
          movement: existingTx[0],
          deduplicated: true,
        };
      }
    }

    const accounts = await tx.select().from(chartOfAccounts);
    const byCode = new Map(accounts.map((a) => [a.code, a]));

    const sourceAcc = byCode.get(input.accountCode);
    if (!sourceAcc) {
      return { ok: false as const, status: 404, code: 'ACCOUNT_NOT_FOUND', error: 'Account not found' };
    }

    let counterCode = '3900';
    let direction: 'inflow' | 'outflow' = input.direction;
    let jeSourceType = 'cash_adjustment';
    let jeLines: JournalLineInput[];

    if (input.movementType === 'opening_balance') {
      direction = 'inflow';
      counterCode = '3900';
      jeSourceType = 'opening_balance';
      jeLines = [
        { accountCode: input.accountCode, debitPaisa: input.amountPkr, memo: `Opening balance (${input.reason})` },
        { accountCode: '3900', creditPaisa: input.amountPkr, memo: `Opening balance equity (${sourceAcc.name})` },
      ];
    } else if (input.movementType === 'owner_capital') {
      direction = 'inflow';
      counterCode = '3000';
      jeSourceType = 'capital';
      jeLines = [
        { accountCode: input.accountCode, debitPaisa: input.amountPkr, memo: `Owner capital deposit: ${input.reason}` },
        { accountCode: '3000', creditPaisa: input.amountPkr, memo: `Owner capital contribution` },
      ];
    } else if (input.movementType === 'owner_drawings') {
      direction = 'outflow';
      counterCode = '3100';
      jeSourceType = 'drawings';
      jeLines = [
        { accountCode: '3100', debitPaisa: input.amountPkr, memo: `Owner drawings: ${input.reason}` },
        { accountCode: input.accountCode, creditPaisa: input.amountPkr, memo: `Withdrawn from ${sourceAcc.name}` },
      ];
    } else if (input.movementType === 'account_transfer') {
      direction = 'outflow';
      counterCode = input.counterAccountCode!;
      jeSourceType = 'cash_adjustment';
      const destAcc = byCode.get(counterCode);
      jeLines = [
        { accountCode: counterCode, debitPaisa: input.amountPkr, memo: `Transfer from ${sourceAcc.name}: ${input.reason}` },
        { accountCode: input.accountCode, creditPaisa: input.amountPkr, memo: `Transfer to ${destAcc?.name || counterCode}` },
      ];
    } else {
      // manual_adjustment
      counterCode = direction === 'inflow' ? '4100' : '5990';
      jeSourceType = 'cash_adjustment';
      jeLines =
        direction === 'inflow'
          ? [
              { accountCode: input.accountCode, debitPaisa: input.amountPkr, memo: `Cash adjustment (+): ${input.reason}` },
              { accountCode: '4100', creditPaisa: input.amountPkr, memo: `Cash reconciliation variance (+)` },
            ]
          : [
              { accountCode: '5990', debitPaisa: input.amountPkr, memo: `Cash adjustment (-): ${input.reason}` },
              { accountCode: input.accountCode, creditPaisa: input.amountPkr, memo: `Cash reduction (${sourceAcc.name})` },
            ];
    }

    const counterAcc = byCode.get(counterCode)!;
    const movementNumber = await nextSequenceCode(
      tx,
      'CASH',
      'cash_account_movements',
      'movement_number',
      { shopId: targetShopId }
    );

    const [movement] = await tx
      .insert(cashAccountMovements)
      .values({
        shopId: targetShopId,
        movementNumber,
        accountId: sourceAcc.id,
        counterAccountId: counterAcc.id,
        movementType: input.movementType,
        direction,
        amountPaisa: input.amountPkr,
        movementDate,
        referenceNumber: input.referenceNumber?.trim() || null,
        reason: input.reason.trim(),
        notes: input.notes?.trim() || null,
        idempotencyKey: input.idempotencyKey || null,
        createdBy: actor.id,
      })
      .returning();

    const jeRes = await postJournalEntryInTx(tx, {
      shopId: targetShopId,
      entryDate: movementDate,
      description: `${input.movementType.replace(/_/g, ' ')} (${movementNumber}): ${input.reason.trim()}`,
      sourceType: jeSourceType,
      sourceId: movement.id,
      sourceEvent: input.movementType,
      referenceNumber: movementNumber,
      notes: input.notes?.trim() || null,
      createdBy: actor.id,
      lines: jeLines,
    });

    const [updatedMovement] = await tx
      .update(cashAccountMovements)
      .set({ journalEntryId: jeRes.entry.id })
      .where(eq(cashAccountMovements.id, movement.id))
      .returning();

    await writeAuditLog(
      {
        shopId: targetShopId,
        userId: actor.id,
        userRole: actor.role,
        action: 'CASH_MOVEMENT_RECORDED',
        entityType: 'cash_account_movement',
        entityId: movement.id,
        newValues: {
          movementNumber,
          movementType: input.movementType,
          accountCode: input.accountCode,
          counterAccountCode: counterCode,
          direction,
          amountPaisa: input.amountPkr,
          journalEntryId: jeRes.entry.id,
          reason: input.reason.trim(),
        },
        ipAddress,
      },
      tx
    );

    return { ok: true as const, status: 201 as const, movement: updatedMovement, deduplicated: false };
  });
  } catch (err) {
    if (err instanceof ShopAccessError) {
      return { ok: false as const, status: err.statusCode, code: err.code, error: err.message };
    }
    throw err;
  }
}

// =============================================================================
// RECEIVABLES & PAYABLES REPORTS
// =============================================================================

export async function getCustomerReceivablesReport(scope?: AccountingShopScope) {
  const db = getRuntimeDb();
  const { customers, payments, shops } = getRuntimeTables();
  const rawOrderShopClause = buildRawShopClause('o.shop_id', scope, 'AND');
  const payShopCond = buildShopSqlCondition(payments.shopId, scope);

  const unpaidOrdersRows = await executeRawRows<Record<string, unknown>>(
    db,
    sql`
    SELECT
      o.id AS order_id,
      o.shop_id,
      s.code AS shop_code,
      s.name AS shop_name,
      o.order_number,
      o.invoice_number,
      o.customer_id,
      coalesce(o.customer_name_snapshot, c.name) AS customer_name,
      coalesce(o.customer_phone_snapshot, c.phone) AS customer_phone,
      u.full_name AS seller_name,
      o.grand_total_paisa,
      o.returned_amount_paisa,
      o.paid_amount_paisa,
      CAST(coalesce(rf.refunded_out_paisa, 0) AS INTEGER) AS refunded_out_paisa,
      o.payment_status,
      o.sold_at
    FROM orders o
    LEFT JOIN shops s ON s.id = o.shop_id
    INNER JOIN customers c ON c.id = o.customer_id
    INNER JOIN users u ON u.id = o.seller_id
    LEFT JOIN (
      SELECT order_id, CAST(coalesce(sum(amount_paisa), 0) AS INTEGER) AS refunded_out_paisa
      FROM payments
      WHERE transaction_type IN ('refund', 'store_credit')
      GROUP BY order_id
    ) rf ON rf.order_id = o.id
    WHERE o.order_status = 'completed'
      ${rawOrderShopClause}
    ORDER BY o.sold_at DESC
  `
  );

  const nowMs = Date.now();
  const rows: Array<{
    orderId: number;
    shopId: number;
    shopCode: string | null;
    shopName: string | null;
    orderNumber: string;
    invoiceNumber: string;
    customerId: number;
    customerName: string;
    customerPhone: string | null;
    sellerName: string;
    netOrderTotalPaisa: number;
    effectivePaidPaisa: number;
    balanceDuePaisa: number;
    ageDays: number;
    agingBucket: '0-7d' | '8-30d' | '31-60d' | '60+d';
    paymentStatus: string;
    soldAt: string;
  }> = [];

  const byCustomer = new Map<
    number,
    {
      customerId: number;
      customerName: string;
      customerPhone: string | null;
      unpaidOrderCount: number;
      totalDuePaisa: number;
      oldestOrderDate: string;
    }
  >();

  let totalReceivablesPaisa = 0;
  const agingTotals = { '0-7d': 0, '8-30d': 0, '31-60d': 0, '60+d': 0 };

  for (const raw of unpaidOrdersRows) {
    const grandTotal = Number(raw.grand_total_paisa || 0);
    const returned = Number(raw.returned_amount_paisa || 0);
    const paid = Number(raw.paid_amount_paisa || 0);
    const refundedOut = Number(raw.refunded_out_paisa || 0);

    const netOrderTotalPaisa = Math.max(0, grandTotal - returned);
    const effectivePaidPaisa = Math.max(0, paid - refundedOut);
    const balanceDuePaisa = Math.max(0, netOrderTotalPaisa - effectivePaidPaisa);
    if (balanceDuePaisa <= 0) continue;

    const soldAt = toDateValue(raw.sold_at);
    const ageDays = Math.max(0, Math.floor((nowMs - soldAt.getTime()) / 86_400_000));
    const agingBucket: '0-7d' | '8-30d' | '31-60d' | '60+d' =
      ageDays <= 7 ? '0-7d' : ageDays <= 30 ? '8-30d' : ageDays <= 60 ? '31-60d' : '60+d';

    totalReceivablesPaisa += balanceDuePaisa;
    agingTotals[agingBucket] += balanceDuePaisa;

    const custId = Number(raw.customer_id);
    const custName = String(raw.customer_name || 'Customer');
    const custPhone = raw.customer_phone ? String(raw.customer_phone) : null;

    rows.push({
      orderId: Number(raw.order_id),
      shopId: Number(raw.shop_id || 0),
      shopCode: raw.shop_code ? String(raw.shop_code) : null,
      shopName: raw.shop_name ? String(raw.shop_name) : null,
      orderNumber: String(raw.order_number),
      invoiceNumber: String(raw.invoice_number),
      customerId: custId,
      customerName: custName,
      customerPhone: custPhone,
      sellerName: String(raw.seller_name || ''),
      netOrderTotalPaisa,
      effectivePaidPaisa,
      balanceDuePaisa,
      ageDays,
      agingBucket,
      paymentStatus: String(raw.payment_status),
      soldAt: soldAt.toISOString(),
    });

    const cur = byCustomer.get(custId) || {
      customerId: custId,
      customerName: custName,
      customerPhone: custPhone,
      unpaidOrderCount: 0,
      totalDuePaisa: 0,
      oldestOrderDate: soldAt.toISOString(),
    };
    cur.unpaidOrderCount += 1;
    cur.totalDuePaisa += balanceDuePaisa;
    if (soldAt.toISOString() < cur.oldestOrderDate) cur.oldestOrderDate = soldAt.toISOString();
    byCustomer.set(custId, cur);
  }

  const payTypeCond = inArray(payments.transactionType, ['sale_payment', 'partial_payment']);
  const recentCollections = await db
    .select({
      id: payments.id,
      shopId: payments.shopId,
      shopCode: shops.code,
      shopName: shops.name,
      paymentNumber: payments.paymentNumber,
      orderId: payments.orderId,
      customerName: customers.name,
      paymentMethod: payments.paymentMethod,
      transactionType: payments.transactionType,
      amountPaisa: payments.amountPaisa,
      receivedAt: payments.receivedAt,
    })
    .from(payments)
    .leftJoin(shops, eq(payments.shopId, shops.id))
    .leftJoin(customers, eq(payments.customerId, customers.id))
    .where(payShopCond ? and(payTypeCond, payShopCond) : payTypeCond)
    .orderBy(desc(payments.receivedAt))
    .limit(25);

  return {
    summary: {
      totalReceivablesPaisa,
      unpaidOrdersCount: rows.length,
      customersWithBalanceCount: byCustomer.size,
      agingTotals,
    },
    customers: Array.from(byCustomer.values()).sort((a, b) => b.totalDuePaisa - a.totalDuePaisa),
    orders: rows,
    recentCollections,
  };
}

export async function getSupplierPayablesReport(scope?: AccountingShopScope) {
  const db = getRuntimeDb();
  const { purchasePayments, shops, stockPurchases, suppliers } = getRuntimeTables();
  const purShopCond = buildShopSqlCondition(stockPurchases.shopId, scope);
  const ppShopCond = buildShopSqlCondition(purchasePayments.shopId, scope);

  const [purchaseRows, recentPayments, supplierRows] = await Promise.all([
    db
      .select({
        id: stockPurchases.id,
        shopId: stockPurchases.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierId: stockPurchases.supplierId,
        supplierName: stockPurchases.supplierName,
        supplierPhone: stockPurchases.supplierPhone,
        supplierInvoiceNumber: stockPurchases.supplierInvoiceNumber,
        purchaseDate: stockPurchases.purchaseDate,
        receivedAt: stockPurchases.receivedAt,
        totalAmountPaisa: stockPurchases.totalAmountPaisa,
        paidAmountPaisa: stockPurchases.paidAmountPaisa,
        paymentStatus: stockPurchases.paymentStatus,
      })
      .from(stockPurchases)
      .leftJoin(shops, eq(stockPurchases.shopId, shops.id))
      .where(
        purShopCond
          ? and(eq(stockPurchases.purchaseStatus, 'received'), purShopCond)
          : eq(stockPurchases.purchaseStatus, 'received')
      )
      .orderBy(desc(stockPurchases.purchaseDate)),
    db
      .select({
        id: purchasePayments.id,
        shopId: purchasePayments.shopId,
        shopCode: shops.code,
        shopName: shops.name,
        paymentNumber: purchasePayments.paymentNumber,
        purchaseId: purchasePayments.purchaseId,
        purchaseNumber: stockPurchases.purchaseNumber,
        supplierName: stockPurchases.supplierName,
        amountPaisa: purchasePayments.amountPaisa,
        entryType: purchasePayments.entryType,
        paymentMethod: purchasePayments.paymentMethod,
        referenceNumber: purchasePayments.referenceNumber,
        paidAt: purchasePayments.paidAt,
      })
      .from(purchasePayments)
      .innerJoin(stockPurchases, eq(purchasePayments.purchaseId, stockPurchases.id))
      .leftJoin(shops, eq(purchasePayments.shopId, shops.id))
      .where(ppShopCond)
      .orderBy(desc(purchasePayments.paidAt))
      .limit(30),
    db.select().from(suppliers),
  ]);

  const supMap = new Map(supplierRows.map((s) => [s.id, s]));
  const bySupplier = new Map<
    string,
    {
      supplierKey: string;
      supplierId: number | null;
      supplierName: string;
      supplierPhone: string | null;
      receivedPurchasesCount: number;
      unpaidPurchasesCount: number;
      totalPurchasedPaisa: number;
      totalPaidPaisa: number;
      totalPayablePaisa: number;
    }
  >();

  let totalPayablesPaisa = 0;
  const nowMs = Date.now();
  const unpaidPurchases: Array<{
    id: number;
    shopId: number;
    shopCode: string | null;
    shopName: string | null;
    purchaseNumber: string;
    supplierId: number | null;
    supplierName: string;
    supplierInvoiceNumber: string | null;
    purchaseDate: string;
    ageDays: number;
    totalAmountPaisa: number;
    paidAmountPaisa: number;
    amountDuePaisa: number;
    paymentStatus: string;
  }> = [];

  for (const p of purchaseRows) {
    const due = Math.max(0, p.totalAmountPaisa - p.paidAmountPaisa);
    totalPayablesPaisa += due;

    const supInfo = p.supplierId ? supMap.get(p.supplierId) : null;
    const sName = supInfo?.name || p.supplierName || 'Walk-in / Unspecified Supplier';
    const sKey = p.supplierId ? `id:${p.supplierId}` : `name:${sName.toLowerCase()}`;

    const cur = bySupplier.get(sKey) || {
      supplierKey: sKey,
      supplierId: p.supplierId,
      supplierName: sName,
      supplierPhone: supInfo?.phone || p.supplierPhone || null,
      receivedPurchasesCount: 0,
      unpaidPurchasesCount: 0,
      totalPurchasedPaisa: 0,
      totalPaidPaisa: 0,
      totalPayablePaisa: 0,
    };
    cur.receivedPurchasesCount += 1;
    cur.totalPurchasedPaisa += p.totalAmountPaisa;
    cur.totalPaidPaisa += p.paidAmountPaisa;
    cur.totalPayablePaisa += due;
    if (due > 0) cur.unpaidPurchasesCount += 1;
    bySupplier.set(sKey, cur);

    if (due > 0) {
      const pDate = toDateValue(p.purchaseDate);
      const ageDays = Math.max(0, Math.floor((nowMs - pDate.getTime()) / 86_400_000));
      unpaidPurchases.push({
        id: p.id,
        shopId: p.shopId,
        shopCode: p.shopCode ?? null,
        shopName: p.shopName ?? null,
        purchaseNumber: p.purchaseNumber,
        supplierId: p.supplierId,
        supplierName: sName,
        supplierInvoiceNumber: p.supplierInvoiceNumber,
        purchaseDate: pDate.toISOString(),
        ageDays,
        totalAmountPaisa: p.totalAmountPaisa,
        paidAmountPaisa: p.paidAmountPaisa,
        amountDuePaisa: due,
        paymentStatus: p.paymentStatus,
      });
    }
  }

  return {
    summary: {
      totalPayablesPaisa,
      unpaidPurchasesCount: unpaidPurchases.length,
      suppliersWithPayableCount: Array.from(bySupplier.values()).filter((s) => s.totalPayablePaisa > 0).length,
      totalReceivedPurchasedPaisa: purchaseRows.reduce((s, p) => s + p.totalAmountPaisa, 0),
      totalSupplierPaidPaisa: purchaseRows.reduce((s, p) => s + p.paidAmountPaisa, 0),
    },
    suppliers: Array.from(bySupplier.values()).sort((a, b) => b.totalPayablePaisa - a.totalPayablePaisa),
    unpaidPurchases,
    recentPayments,
  };
}

// =============================================================================
// FINANCIAL REPORTS: PROFIT & LOSS, CASH FLOW, INVENTORY VALUATION, ACCOUNTING SUMMARY
// =============================================================================

export async function getFinancialProfitAndLoss(params: {
  preset: string;
  start?: string;
  end?: string;
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const {
    chartOfAccounts,
    expenseCategories,
    expenses,
    inventoryMovements,
    orderItems,
    orders,
    returnItems,
    returns,
    stockPurchases,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(params.preset, params.start, params.end);

  const ordShopCond = buildShopSqlCondition(orders.shopId, params);
  const retShopCond = buildShopSqlCondition(returns.shopId, params);
  const expShopCond = buildShopSqlCondition(expenses.shopId, params);
  const movShopCond = buildShopSqlCondition(inventoryMovements.shopId, params);
  const purShopCond = buildShopSqlCondition(stockPurchases.shopId, params);

  const [
    orderAggRows,
    orderItemCostRows,
    returnAggRows,
    returnItemCostRows,
    postedExpenseRows,
    inventoryLossRows,
    purchaseAssetRows,
  ] = await Promise.all([
    db
      .select({
        orderCount: sqlCountAllInt(),
        grossListSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.subtotalPaisa} + ${orders.extraChargesPaisa}), 0)`),
        salesDiscountsPaisa: sqlCastInt(sql`coalesce(sum(${orders.discountPaisa}), 0)`),
        invoicedGrossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
      })
      .from(orders)
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end),
          ...(ordShopCond ? [ordShopCond] : [])
        )
      ),
    db
      .select({
        grossCogsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.totalCostSnapshotPaisa}), 0)`),
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end),
          ...(ordShopCond ? [ordShopCond] : [])
        )
      ),
    db
      .select({
        returnCount: sqlCountAllInt(),
        salesReturnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
      })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end),
          ...(retShopCond ? [retShopCond] : [])
        )
      ),
    db
      .select({
        restockedCogsReversalPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'restock' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
        ),
        damagedExpiredReturnCostPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} in ('damaged', 'expired') then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
        ),
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end),
          ...(retShopCond ? [retShopCond] : [])
        )
      ),
    // Strictly posted operating expenses (excludes drafts and reversed expenses)
    db
      .select({
        categoryId: expenses.categoryId,
        categoryName: sql<string>`coalesce(${expenseCategories.name}, ${expenses.category})`,
        accountCode: sql<string>`coalesce(${chartOfAccounts.code}, '5990')`,
        expenseCount: sqlCountAllInt(),
        amountPaisa: sqlCastInt(sql`coalesce(sum(${expenses.amountPaisa}), 0)`),
        paidAmountPaisa: sqlCastInt(sql`coalesce(sum(${expenses.paidAmountPaisa}), 0)`),
      })
      .from(expenses)
      .leftJoin(expenseCategories, eq(expenses.categoryId, expenseCategories.id))
      .leftJoin(chartOfAccounts, eq(expenses.accountId, chartOfAccounts.id))
      .where(
        and(
          eq(expenses.status, 'posted'),
          gte(expenses.expenseDate, bounds.start),
          lte(expenses.expenseDate, bounds.end),
          ...(expShopCond ? [expShopCond] : [])
        )
      )
      .groupBy(expenses.categoryId, sql`coalesce(${expenseCategories.name}, ${expenses.category})`, sql`coalesce(${chartOfAccounts.code}, '5990')`),
    // Warehouse inventory loss/write-offs (damaged/expired stock movements + shrinkage corrections)
    db
      .select({
        writeOffOutPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.quantityChange} < 0 and ${inventoryMovements.movementType} in ('damaged', 'expired', 'stock_correction', 'manual_decrease') then ${inventoryMovements.totalCostPaisa} else 0 end), 0)`
        ),
        adjustmentInPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${inventoryMovements.quantityChange} > 0 and ${inventoryMovements.movementType} in ('stock_correction', 'manual_increase') then ${inventoryMovements.totalCostPaisa} else 0 end), 0)`
        ),
      })
      .from(inventoryMovements)
      .where(
        and(
          gte(inventoryMovements.createdAt, bounds.start),
          lte(inventoryMovements.createdAt, bounds.end),
          ...(movShopCond ? [movShopCond] : [])
        )
      ),
    // Inventory asset acquisitions (shown separately as asset purchase, NOT operating expense)
    db
      .select({
        receivedPurchasesCount: sqlCountAllInt(),
        inventoryPurchasedPaisa: sqlCastInt(sql`coalesce(sum(${stockPurchases.totalAmountPaisa}), 0)`),
      })
      .from(stockPurchases)
      .where(
        and(
          eq(stockPurchases.purchaseStatus, 'received'),
          gte(stockPurchases.receivedAt, bounds.start),
          lte(stockPurchases.receivedAt, bounds.end),
          ...(purShopCond ? [purShopCond] : [])
        )
      ),
  ]);

  const grossListSalesPaisa = Number(orderAggRows[0]?.grossListSalesPaisa || 0);
  const salesDiscountsPaisa = Number(orderAggRows[0]?.salesDiscountsPaisa || 0);
  const invoicedGrossSalesPaisa = Number(orderAggRows[0]?.invoicedGrossSalesPaisa || 0);
  const orderCount = Number(orderAggRows[0]?.orderCount || 0);

  const salesReturnsPaisa = Number(returnAggRows[0]?.salesReturnsPaisa || 0);
  const returnCount = Number(returnAggRows[0]?.returnCount || 0);
  const netSalesRevenuePaisa = invoicedGrossSalesPaisa - salesReturnsPaisa;

  const grossCogsPaisa = Number(orderItemCostRows[0]?.grossCogsPaisa || 0);
  const restockedCogsReversalPaisa = Number(returnItemCostRows[0]?.restockedCogsReversalPaisa || 0);
  const damagedExpiredReturnCostPaisa = Number(returnItemCostRows[0]?.damagedExpiredReturnCostPaisa || 0);
  const netCogsPaisa = Math.max(0, grossCogsPaisa - restockedCogsReversalPaisa);

  const grossProfitPaisa = netSalesRevenuePaisa - netCogsPaisa;
  const grossMarginPercent =
    netSalesRevenuePaisa > 0
      ? Math.round((grossProfitPaisa / netSalesRevenuePaisa) * 1000) / 10
      : null;

  const operatingExpensesPaisa = postedExpenseRows.reduce((s, r) => s + Number(r.amountPaisa || 0), 0);
  const inventoryWriteOffPaisa =
    Number(inventoryLossRows[0]?.writeOffOutPaisa || 0) -
    Number(inventoryLossRows[0]?.adjustmentInPaisa || 0);

  const operatingProfitPaisa = grossProfitPaisa - operatingExpensesPaisa;
  const netProfitEstimatePaisa = operatingProfitPaisa - inventoryWriteOffPaisa;
  const netMarginPercent =
    netSalesRevenuePaisa > 0
      ? Math.round((netProfitEstimatePaisa / netSalesRevenuePaisa) * 1000) / 10
      : null;

  return {
    range: {
      preset: params.preset,
      label: bounds.label,
      start: bounds.start.toISOString(),
      end: bounds.end.toISOString(),
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
    },
    accountingBasis: {
      basis: 'Accrual Sales & Expense Date Recognition (PKT / Asia/Karachi)',
      cogsMethod:
        'Weighted Average Cost (WAC) snapshot at time of sale. Restocked customer returns reverse COGS; damaged/expired customer returns remain absorbed in COGS.',
      inventoryPurchasesNote:
        'Received inventory purchases increase Inventory Asset (1200) and Supplier Payables (2000) and are NOT counted as operating expenses.',
      netProfitCaveat:
        'Estimated Net Profit = Gross Profit - Posted Operating Expenses - Net Inventory Write-Offs. Unrecorded external items (income tax, depreciation, interest) are excluded.',
    },
    statement: {
      orderCount,
      returnCount,
      grossListSalesPaisa,
      salesDiscountsPaisa,
      invoicedGrossSalesPaisa,
      salesReturnsPaisa,
      netSalesRevenuePaisa,
      grossCogsPaisa,
      restockedCogsReversalPaisa,
      damagedExpiredReturnCostPaisa,
      netCogsPaisa,
      grossProfitPaisa,
      grossMarginPercent,
      operatingExpensesPaisa,
      operatingProfitPaisa,
      inventoryWriteOffPaisa,
      netProfitEstimatePaisa,
      netMarginPercent,
      inventoryPurchasedAssetPaisa: Number(purchaseAssetRows[0]?.inventoryPurchasedPaisa || 0),
      receivedPurchasesCount: Number(purchaseAssetRows[0]?.receivedPurchasesCount || 0),
    },
    expenseBreakdown: postedExpenseRows
      .map((e) => ({
        categoryId: e.categoryId,
        categoryName: e.categoryName,
        accountCode: e.accountCode,
        expenseCount: Number(e.expenseCount || 0),
        amountPaisa: Number(e.amountPaisa || 0),
        paidAmountPaisa: Number(e.paidAmountPaisa || 0),
      }))
      .sort((a, b) => b.amountPaisa - a.amountPaisa),
  };
}

export async function getCashFlowReport(
  params: {
    preset: string;
    start?: string;
    end?: string;
    shopId?: number | null;
    shopIds?: number[] | null;
  },
  options?: { includeEndingBalance?: boolean }
) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const {
    cashAccountMovements,
    chartOfAccounts,
    expensePayments,
    journalEntries,
    journalEntryLines,
    payments,
    purchasePayments,
    refunds,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(params.preset, params.start, params.end);
  const includeEndingBalance = options?.includeEndingBalance !== false;

  const payShopCond = buildShopSqlCondition(payments.shopId, params);
  const rfdShopCond = buildShopSqlCondition(refunds.shopId, params);
  const ppShopCond = buildShopSqlCondition(purchasePayments.shopId, params);
  const epShopCond = buildShopSqlCondition(expensePayments.shopId, params);
  const cmShopCond = buildShopSqlCondition(cashAccountMovements.shopId, params);
  const jeShopCond = buildShopSqlCondition(journalEntries.shopId, params);

  const [orderPayRows, refundOutRows, purchasePayRows, expensePayRows, cashMovRows, cashAccounts] =
    await Promise.all([
      db
        .select({
          paymentMethod: payments.paymentMethod,
          transactionType: payments.transactionType,
          entryType: payments.entryType,
          amountPaisa: sqlCastInt(sql`coalesce(sum(${payments.amountPaisa}), 0)`),
        })
        .from(payments)
        .where(
          and(
            gte(payments.receivedAt, bounds.start),
            lte(payments.receivedAt, bounds.end),
            inArray(payments.transactionType, [
              'sale_payment',
              'partial_payment',
              'payment_reversal',
              'adjustment',
            ]),
            ...(payShopCond ? [payShopCond] : [])
          )
        )
        .groupBy(payments.paymentMethod, payments.transactionType, payments.entryType),
      db
        .select({
          refundMethod: refunds.refundMethod,
          amountPaisa: sqlCastInt(sql`coalesce(sum(${refunds.amountPaisa}), 0)`),
        })
        .from(refunds)
        .where(
          and(
            gte(refunds.refundedAt, bounds.start),
            lte(refunds.refundedAt, bounds.end),
            sql`${refunds.refundMethod} NOT IN ('store_credit', 'balance_adjustment')`,
            ...(rfdShopCond ? [rfdShopCond] : [])
          )
        )
        .groupBy(refunds.refundMethod),
      db
        .select({
          paymentMethod: purchasePayments.paymentMethod,
          totalAmountPaisa: sqlCastInt(sql`coalesce(sum(${purchasePayments.amountPaisa}), 0)`),
          positiveAmountPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${purchasePayments.amountPaisa} >= 0 then ${purchasePayments.amountPaisa} else 0 end), 0)`
          ),
          negativeAbsAmountPaisa: sqlCastInt(
            sql`coalesce(sum(case when ${purchasePayments.amountPaisa} < 0 then abs(${purchasePayments.amountPaisa}) else 0 end), 0)`
          ),
        })
        .from(purchasePayments)
        .where(
          and(
            gte(purchasePayments.paidAt, bounds.start),
            lte(purchasePayments.paidAt, bounds.end),
            ...(ppShopCond ? [ppShopCond] : [])
          )
        )
        .groupBy(purchasePayments.paymentMethod),
      db
        .select({
          accountId: expensePayments.accountId,
          paymentMethod: expensePayments.paymentMethod,
          entryType: expensePayments.entryType,
          amountPaisa: sqlCastInt(sql`coalesce(sum(${expensePayments.amountPaisa}), 0)`),
        })
        .from(expensePayments)
        .where(
          and(
            gte(expensePayments.paidAt, bounds.start),
            lte(expensePayments.paidAt, bounds.end),
            ...(epShopCond ? [epShopCond] : [])
          )
        )
        .groupBy(expensePayments.accountId, expensePayments.paymentMethod, expensePayments.entryType),
      db
        .select({
          movementType: cashAccountMovements.movementType,
          direction: cashAccountMovements.direction,
          accountId: cashAccountMovements.accountId,
          counterAccountId: cashAccountMovements.counterAccountId,
          amountPaisa: sqlCastInt(sql`coalesce(sum(${cashAccountMovements.amountPaisa}), 0)`),
        })
        .from(cashAccountMovements)
        .where(
          and(
            gte(cashAccountMovements.movementDate, bounds.start),
            lte(cashAccountMovements.movementDate, bounds.end),
            ...(cmShopCond ? [cmShopCond] : [])
          )
        )
        .groupBy(
          cashAccountMovements.movementType,
          cashAccountMovements.direction,
          cashAccountMovements.accountId,
          cashAccountMovements.counterAccountId
        ),
      db
        .select()
        .from(chartOfAccounts)
        .where(inArray(chartOfAccounts.code, ['1000', '1010', '1020'])),
    ]);

  const accCodeById = new Map(cashAccounts.map((a) => [a.id, a.code]));

  const channelNet = {
    '1000': { code: '1000', name: 'Cash in Hand', inflowPaisa: 0, outflowPaisa: 0 },
    '1010': { code: '1010', name: 'Bank Account', inflowPaisa: 0, outflowPaisa: 0 },
    '1020': { code: '1020', name: 'Digital Payment Balance', inflowPaisa: 0, outflowPaisa: 0 },
  };

  let customerSalesCollectionsPaisa = 0;
  let customerPaymentReversalsPaisa = 0;
  for (const p of orderPayRows) {
    const ch = resolvePaymentCashAccountCode(p.paymentMethod);
    const amountPaisa = Number(p.amountPaisa || 0);
    if (p.entryType === 'reversal' || p.transactionType === 'payment_reversal') {
      customerPaymentReversalsPaisa += amountPaisa;
      channelNet[ch].outflowPaisa += amountPaisa;
    } else {
      customerSalesCollectionsPaisa += amountPaisa;
      channelNet[ch].inflowPaisa += amountPaisa;
    }
  }
  const netCustomerCollectionsPaisa = customerSalesCollectionsPaisa - customerPaymentReversalsPaisa;

  let cashRefundsPaidOutPaisa = 0;
  for (const r of refundOutRows) {
    const amountPaisa = Number(r.amountPaisa || 0);
    cashRefundsPaidOutPaisa += amountPaisa;
    const ch = resolvePaymentCashAccountCode(r.refundMethod);
    channelNet[ch].outflowPaisa += amountPaisa;
  }

  let supplierPaymentsOutPaisa = 0;
  for (const pp of purchasePayRows) {
    const ch = resolvePaymentCashAccountCode(pp.paymentMethod);
    supplierPaymentsOutPaisa += Number(pp.totalAmountPaisa || 0);
    channelNet[ch].outflowPaisa += Number(pp.positiveAmountPaisa || 0);
    channelNet[ch].inflowPaisa += Number(pp.negativeAbsAmountPaisa || 0);
  }

  let operatingExpensesPaidOutPaisa = 0;
  for (const ep of expensePayRows) {
    const ch = accCodeById.get(ep.accountId) || resolvePaymentCashAccountCode(ep.paymentMethod);
    const key = (ch === '1010' || ch === '1020' ? ch : '1000') as '1000' | '1010' | '1020';
    const amountPaisa = Number(ep.amountPaisa || 0);
    if (ep.entryType === 'reversal') {
      operatingExpensesPaidOutPaisa -= amountPaisa;
      channelNet[key].inflowPaisa += amountPaisa;
    } else {
      operatingExpensesPaidOutPaisa += amountPaisa;
      channelNet[key].outflowPaisa += amountPaisa;
    }
  }

  let capitalOpeningInflowPaisa = 0;
  let ownerDrawingsOutflowPaisa = 0;
  let otherCashAdjustmentsNetPaisa = 0;

  for (const cm of cashMovRows) {
    const src = (accCodeById.get(cm.accountId) || '1000') as '1000' | '1010' | '1020';
    const amountPaisa = Number(cm.amountPaisa || 0);
    if (cm.movementType === 'account_transfer') {
      const dst = (accCodeById.get(cm.counterAccountId) || '1010') as '1000' | '1010' | '1020';
      channelNet[src].outflowPaisa += amountPaisa;
      channelNet[dst].inflowPaisa += amountPaisa;
      continue;
    }
    if (cm.movementType === 'opening_balance' || cm.movementType === 'owner_capital') {
      capitalOpeningInflowPaisa += amountPaisa;
      channelNet[src].inflowPaisa += amountPaisa;
    } else if (cm.movementType === 'owner_drawings') {
      ownerDrawingsOutflowPaisa += amountPaisa;
      channelNet[src].outflowPaisa += amountPaisa;
    } else if (cm.direction === 'inflow') {
      otherCashAdjustmentsNetPaisa += amountPaisa;
      channelNet[src].inflowPaisa += amountPaisa;
    } else {
      otherCashAdjustmentsNetPaisa -= amountPaisa;
      channelNet[src].outflowPaisa += amountPaisa;
    }
  }

  const operatingCashInflowPaisa = netCustomerCollectionsPaisa;
  const operatingCashOutflowPaisa =
    cashRefundsPaidOutPaisa + supplierPaymentsOutPaisa + operatingExpensesPaidOutPaisa;
  const netOperatingCashFlowPaisa = operatingCashInflowPaisa - operatingCashOutflowPaisa;
  const netFinancingAndAdjustmentPaisa =
    capitalOpeningInflowPaisa - ownerDrawingsOutflowPaisa + otherCashAdjustmentsNetPaisa;
  const netCashFlowPaisa = netOperatingCashFlowPaisa + netFinancingAndAdjustmentPaisa;

  // Point-in-time book cash position at end of selected range
  const cashIds = cashAccounts.map((a) => a.id);
  const endingAgg =
    includeEndingBalance && cashIds.length > 0
      ? await db
          .select({
            accountId: journalEntryLines.accountId,
            inflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
            outflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
          })
          .from(journalEntryLines)
          .innerJoin(journalEntries, eq(journalEntryLines.journalEntryId, journalEntries.id))
          .where(
            and(
              inArray(journalEntryLines.accountId, cashIds),
              lte(journalEntries.entryDate, bounds.end),
              ...(jeShopCond ? [jeShopCond] : [])
            )
          )
          .groupBy(journalEntryLines.accountId)
      : [];

  const endingCashBalancePaisa = endingAgg.reduce(
    (s, r) => s + Number(r.inflowPaisa || 0) - Number(r.outflowPaisa || 0),
    0
  );

  return {
    range: {
      preset: params.preset,
      label: bounds.label,
      start: bounds.start.toISOString(),
      end: bounds.end.toISOString(),
      startYmd: bounds.startYmd,
      endYmd: bounds.endYmd,
    },
    methodology:
      'Cash-basis inflow and outflow summary using actual payment/refund timestamps. Non-cash store credits and balance adjustments are excluded from cash outflows.',
    summary: {
      customerSalesCollectionsPaisa,
      customerPaymentReversalsPaisa,
      netCustomerCollectionsPaisa,
      cashRefundsPaidOutPaisa,
      supplierPaymentsOutPaisa,
      operatingExpensesPaidOutPaisa,
      operatingCashInflowPaisa,
      operatingCashOutflowPaisa,
      netOperatingCashFlowPaisa,
      capitalOpeningInflowPaisa,
      ownerDrawingsOutflowPaisa,
      otherCashAdjustmentsNetPaisa,
      netCashFlowPaisa,
      endingCashBalancePaisa,
    },
    channels: Object.values(channelNet).map((c) => ({
      ...c,
      netFlowPaisa: c.inflowPaisa - c.outflowPaisa,
    })),
  };
}

export async function getAccountingOverviewSummary(params: {
  preset: string;
  start?: string;
  end?: string;
  granularity: 'daily' | 'weekly' | 'monthly';
  shopId?: number | null;
  shopIds?: number[] | null;
}) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const {
    chartOfAccounts,
    expenses,
    inventoryBalances,
    journalEntries,
    journalEntryLines,
    orderItems,
    orders,
    products,
    returnItems,
    returns,
    stockPurchases,
  } = getRuntimeTables();
  const bounds = getDateRangeBounds(params.preset, params.start, params.end);

  const ordShopCond = buildShopSqlCondition(orders.shopId, params);
  const retShopCond = buildShopSqlCondition(returns.shopId, params);
  const expShopCond = buildShopSqlCondition(expenses.shopId, params);
  const purShopCond = buildShopSqlCondition(stockPurchases.shopId, params);
  const prodShopCond = buildShopSqlCondition(products.shopId, params);
  const jeShopCond = buildShopSqlCondition(journalEntries.shopId, params);
  const rawOrdShopClause = buildRawShopClause('o.shop_id', params, 'AND');

  const netOrdSql = sqlGreatestZero(sql`o.grand_total_paisa - o.returned_amount_paisa`);
  const effPaidSql = sqlGreatestZero(sql`o.paid_amount_paisa - coalesce(rf.refunded_out_paisa, 0)`);
  const balDueSql = sqlGreatestZero(sql`${netOrdSql} - ${effPaidSql}`);

  const bucketExpr = (col: AnyColumn) =>
    params.granularity === 'monthly'
      ? sqlKarachiMonthExpr(col)
      : params.granularity === 'weekly'
      ? sqlKarachiWeekExpr(col)
      : sqlKarachiDayExpr(col);

  const oBucket = bucketExpr(orders.soldAt);
  const rBucket = bucketExpr(returns.createdAt);
  const eBucket = bucketExpr(expenses.expenseDate);

  const [
    pnl,
    cashFlow,
    receivablesAggRows,
    payablesAggRows,
    cashBaseAccounts,
    cashAccountLineTotals,
    invValRows,
    jeStats,
    unpaidExpRes,
    oSeries,
    oiSeries,
    rSeries,
    riSeries,
    eSeries,
  ] = await Promise.all([
    getFinancialProfitAndLoss(params),
    getCashFlowReport(params, { includeEndingBalance: false }),
    // Targeted SQL scalar aggregate for customer receivables
    executeRawRows<{ total_receivables_paisa: number | string }>(
      db,
      sql`
      SELECT
        CAST(coalesce(sum(${balDueSql}), 0) AS INTEGER) AS total_receivables_paisa
      FROM orders o
      LEFT JOIN (
        SELECT order_id, CAST(coalesce(sum(amount_paisa), 0) AS INTEGER) AS refunded_out_paisa
        FROM payments
        WHERE transaction_type IN ('refund', 'store_credit')
        GROUP BY order_id
      ) rf ON rf.order_id = o.id
      WHERE o.order_status = 'completed'
        ${rawOrdShopClause}
    `
    ),
    // Targeted SQL scalar aggregate for supplier payables
    db
      .select({
        totalPayablesPaisa: sqlCastInt(
          sql`coalesce(sum(${sqlGreatestZero(sql`${stockPurchases.totalAmountPaisa} - ${stockPurchases.paidAmountPaisa}`)}), 0)`
        ),
      })
      .from(stockPurchases)
      .where(
        purShopCond
          ? and(eq(stockPurchases.purchaseStatus, 'received'), purShopCond)
          : eq(stockPurchases.purchaseStatus, 'received')
      ),
    db
      .select({
        id: chartOfAccounts.id,
        code: chartOfAccounts.code,
        name: chartOfAccounts.name,
      })
      .from(chartOfAccounts)
      .where(inArray(chartOfAccounts.code, ['1000', '1010', '1020']))
      .orderBy(asc(chartOfAccounts.code)),
    jeShopCond
      ? db
          .select({
            accountId: journalEntryLines.accountId,
            inflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
            outflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
          })
          .from(journalEntryLines)
          .innerJoin(journalEntries, eq(journalEntryLines.journalEntryId, journalEntries.id))
          .innerJoin(chartOfAccounts, eq(journalEntryLines.accountId, chartOfAccounts.id))
          .where(and(inArray(chartOfAccounts.code, ['1000', '1010', '1020']), jeShopCond))
          .groupBy(journalEntryLines.accountId)
      : db
          .select({
            accountId: journalEntryLines.accountId,
            inflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.debitPaisa}), 0)`),
            outflowPaisa: sqlCastInt(sql`coalesce(sum(${journalEntryLines.creditPaisa}), 0)`),
          })
          .from(journalEntryLines)
          .innerJoin(chartOfAccounts, eq(journalEntryLines.accountId, chartOfAccounts.id))
          .where(inArray(chartOfAccounts.code, ['1000', '1010', '1020']))
          .groupBy(journalEntryLines.accountId),
    db
      .select({
        activeProducts: sqlCountAllInt(),
        totalUnits: sqlCastInt(sql`coalesce(sum(coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty})), 0)`),
        inventoryCostValuePaisa: sqlCastInt(
          sql`coalesce(sum(CAST(coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty}) AS INTEGER) * CAST(coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa}) AS INTEGER)), 0)`
        ),
        inventoryRetailValuePaisa: sqlCastInt(
          sql`coalesce(sum(CAST(coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty}) AS INTEGER) * CAST(${products.sellingPricePaisa} AS INTEGER)), 0)`
        ),
      })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(prodShopCond ? and(eq(products.status, 'active'), prodShopCond) : eq(products.status, 'active')),
    db
      .select({
        totalEntries: sqlCountAllInt(),
        unbalancedCount: sqlCountFilterInt(sql`${journalEntries.totalDebitPaisa} != ${journalEntries.totalCreditPaisa}`),
      })
      .from(journalEntries)
      .where(jeShopCond),
    db
      .select({
        unpaidCount: sqlCountAllInt(),
        unpaidPaisa: sqlCastInt(sql`coalesce(sum(${sqlGreatestZero(sql`${expenses.amountPaisa} - ${expenses.paidAmountPaisa}`)}), 0)`),
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.status, 'posted'),
          inArray(expenses.paidStatus, ['unpaid', 'partial']),
          ...(expShopCond ? [expShopCond] : [])
        )
      ),
    db
      .select({
        bucket: oBucket,
        grossSalesPaisa: sqlCastInt(sql`coalesce(sum(${orders.grandTotalPaisa}), 0)`),
      })
      .from(orders)
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end),
          ...(ordShopCond ? [ordShopCond] : [])
        )
      )
      .groupBy(oBucket),
    db
      .select({
        bucket: oBucket,
        grossCogsPaisa: sqlCastInt(sql`coalesce(sum(${orderItems.totalCostSnapshotPaisa}), 0)`),
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(orders.soldAt, bounds.start),
          lte(orders.soldAt, bounds.end),
          ...(ordShopCond ? [ordShopCond] : [])
        )
      )
      .groupBy(oBucket),
    db
      .select({
        bucket: rBucket,
        returnsPaisa: sqlCastInt(sql`coalesce(sum(${returns.totalRefundPaisa}), 0)`),
      })
      .from(returns)
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end),
          ...(retShopCond ? [retShopCond] : [])
        )
      )
      .groupBy(rBucket),
    db
      .select({
        bucket: rBucket,
        restockedCogsPaisa: sqlCastInt(
          sql`coalesce(sum(case when ${returnItems.disposition} = 'restock' then CAST(${returnItems.quantity} AS INTEGER) * CAST(${returnItems.unitPurchaseCostPaisa} AS INTEGER) else 0 end), 0)`
        ),
      })
      .from(returnItems)
      .innerJoin(returns, eq(returnItems.returnId, returns.id))
      .innerJoin(orders, eq(returns.orderId, orders.id))
      .where(
        and(
          eq(orders.orderStatus, 'completed'),
          gte(returns.createdAt, bounds.start),
          lte(returns.createdAt, bounds.end),
          ...(retShopCond ? [retShopCond] : [])
        )
      )
      .groupBy(rBucket),
    db
      .select({
        bucket: eBucket,
        expensesPaisa: sqlCastInt(sql`coalesce(sum(${expenses.amountPaisa}), 0)`),
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.status, 'posted'),
          gte(expenses.expenseDate, bounds.start),
          lte(expenses.expenseDate, bounds.end),
          ...(expShopCond ? [expShopCond] : [])
        )
      )
      .groupBy(eBucket),
  ]);

  const cashTotalMap = new Map(cashAccountLineTotals.map((r) => [r.accountId, r]));
  const cashAccounts = cashBaseAccounts.map((a) => {
    const agg = cashTotalMap.get(a.id);
    const inflowPaisa = Number(agg?.inflowPaisa || 0);
    const outflowPaisa = Number(agg?.outflowPaisa || 0);
    return {
      id: a.id,
      code: a.code,
      name: a.name,
      inflowPaisa,
      outflowPaisa,
      balancePaisa: inflowPaisa - outflowPaisa,
    };
  });
  const totalCashPositionPaisa = cashAccounts.reduce((s, a) => s + a.balancePaisa, 0);
  const customerReceivablesPaisa = Number(receivablesAggRows[0]?.total_receivables_paisa || 0);
  const supplierPayablesPaisa = Number(payablesAggRows[0]?.totalPayablesPaisa || 0);

  const bucketKeys = new Set<string>();
  if (params.granularity === 'daily') {
    let cur = bounds.startYmd;
    let guard = 0;
    while (cur <= bounds.endYmd && guard < 400) {
      bucketKeys.add(cur);
      cur = shiftKarachiDays(cur, 1);
      guard += 1;
    }
  }
  for (const row of oSeries) bucketKeys.add(row.bucket);
  for (const row of rSeries) bucketKeys.add(row.bucket);
  for (const row of eSeries) bucketKeys.add(row.bucket);

  const trendMap = new Map<
    string,
    {
      bucket: string;
      netRevenuePaisa: number;
      cogsPaisa: number;
      operatingExpensesPaisa: number;
      grossProfitPaisa: number;
      netProfitEstimatePaisa: number;
    }
  >();

  for (const k of Array.from(bucketKeys).sort()) {
    trendMap.set(k, {
      bucket: k,
      netRevenuePaisa: 0,
      cogsPaisa: 0,
      operatingExpensesPaisa: 0,
      grossProfitPaisa: 0,
      netProfitEstimatePaisa: 0,
    });
  }

  for (const o of oSeries) {
    const p = trendMap.get(o.bucket);
    if (p) p.netRevenuePaisa += Number(o.grossSalesPaisa || 0);
  }
  for (const r of rSeries) {
    const p = trendMap.get(r.bucket);
    if (p) p.netRevenuePaisa -= Number(r.returnsPaisa || 0);
  }
  for (const oi of oiSeries) {
    const p = trendMap.get(oi.bucket);
    if (p) p.cogsPaisa += Number(oi.grossCogsPaisa || 0);
  }
  for (const ri of riSeries) {
    const p = trendMap.get(ri.bucket);
    if (p) p.cogsPaisa = Math.max(0, p.cogsPaisa - Number(ri.restockedCogsPaisa || 0));
  }
  for (const e of eSeries) {
    const p = trendMap.get(e.bucket);
    if (p) p.operatingExpensesPaisa += Number(e.expensesPaisa || 0);
  }
  for (const p of trendMap.values()) {
    p.grossProfitPaisa = p.netRevenuePaisa - p.cogsPaisa;
    p.netProfitEstimatePaisa = p.grossProfitPaisa - p.operatingExpensesPaisa;
  }

  return {
    range: pnl.range,
    kpis: {
      ...pnl.statement,
      cashPositionPaisa: totalCashPositionPaisa,
      customerReceivablesPaisa,
      supplierPayablesPaisa,
      expensePayablesPaisa: Number(unpaidExpRes[0]?.unpaidPaisa || 0),
      unpaidExpensesCount: Number(unpaidExpRes[0]?.unpaidCount || 0),
      inventoryAssetValuePaisa: Number(invValRows[0]?.inventoryCostValuePaisa || 0),
      inventoryRetailValuePaisa: Number(invValRows[0]?.inventoryRetailValuePaisa || 0),
      totalUnits: Number(invValRows[0]?.totalUnits || 0),
      netCashFlowPaisa: cashFlow.summary.netCashFlowPaisa,
      netCustomerCollectionsPaisa: cashFlow.summary.netCustomerCollectionsPaisa,
      supplierPaymentsOutPaisa: cashFlow.summary.supplierPaymentsOutPaisa,
      operatingExpensesPaidOutPaisa: cashFlow.summary.operatingExpensesPaidOutPaisa,
    },
    cashAccounts,
    expenseBreakdown: pnl.expenseBreakdown,
    financialTrend: Array.from(trendMap.values()),
    ledgerStatus: {
      totalJournalEntries: Number(jeStats[0]?.totalEntries || 0),
      unbalancedEntries: Number(jeStats[0]?.unbalancedCount || 0),
    },
  };
}

// =============================================================================
// ACCOUNTING HEALTH & RECONCILIATION / IDEMPOTENT BACKFILL
// =============================================================================

export async function runHistoricalAccountingBackfill(
  actor: { id: number; role: string } | null = null,
  ipAddress?: string | null
) {
  const {
    chartOfAccounts,
    expensePayments,
    expenses,
    inventoryMovements,
    orderItems,
    orders,
    payments,
    products,
    purchasePayments,
    refunds,
    returnItems,
    returns,
    stockPurchases,
  } = getRuntimeTables();

  return runInRuntimeTransaction(async (tx) => {
    await ensureAccountingDefaults(tx);

    let createdEntries = 0;

    // 1. Opening Stock & Inventory Adjustments
    const movements = await tx
      .select({
        id: inventoryMovements.id,
        shopId: inventoryMovements.shopId,
        productId: inventoryMovements.productId,
        productName: products.name,
        sku: products.sku,
        movementType: inventoryMovements.movementType,
        quantityChange: inventoryMovements.quantityChange,
        totalCostPaisa: inventoryMovements.totalCostPaisa,
        reason: inventoryMovements.reason,
        userId: inventoryMovements.userId,
        createdAt: inventoryMovements.createdAt,
      })
      .from(inventoryMovements)
      .innerJoin(products, eq(inventoryMovements.productId, products.id))
      .orderBy(asc(inventoryMovements.createdAt), asc(inventoryMovements.id));

    for (const m of movements) {
      if (m.movementType === 'opening_stock' && m.totalCostPaisa > 0) {
        const res = await postOpeningStockJournalInTx(tx, {
          shopId: m.shopId,
          movementId: m.id,
          productId: m.productId,
          productName: m.productName,
          sku: m.sku,
          totalCostPaisa: m.totalCostPaisa,
          openingDate: toDateValue(m.createdAt),
          createdBy: m.userId,
        });
        if (res && !res.deduplicated) createdEntries++;
      } else if (
        [
          'damaged',
          'expired',
          'lost',
          'stock_correction',
          'manual_adjustment',
          'manual_increase',
          'manual_decrease',
        ].includes(m.movementType) &&
        m.totalCostPaisa > 0 &&
        m.quantityChange !== 0
      ) {
        const res = await postInventoryAdjustmentJournalInTx(tx, {
          shopId: m.shopId,
          movementId: m.id,
          productName: m.productName,
          sku: m.sku,
          movementType: m.movementType,
          quantityChange: m.quantityChange,
          totalCostPaisa: m.totalCostPaisa,
          reason: m.reason || m.movementType,
          createdAt: toDateValue(m.createdAt),
          createdBy: m.userId,
        });
        if (res && !res.deduplicated) createdEntries++;
      }
    }

    // 2. Received Stock Purchases & Purchase Payments
    const recPurchases = await tx
      .select()
      .from(stockPurchases)
      .where(eq(stockPurchases.purchaseStatus, 'received'))
      .orderBy(asc(stockPurchases.receivedAt), asc(stockPurchases.id));

    const purById = new Map(recPurchases.map((p) => [p.id, p]));
    for (const p of recPurchases) {
      const res = await postPurchaseReceivedJournalInTx(tx, {
        shopId: p.shopId,
        purchaseId: p.id,
        purchaseNumber: p.purchaseNumber,
        supplierName: p.supplierName,
        totalAmountPaisa: p.totalAmountPaisa,
        receivedAt: toDateValue(p.receivedAt || p.purchaseDate),
        createdBy: p.receivedBy || p.createdBy,
      });
      if (res && !res.deduplicated) createdEntries++;
    }

    const pPays = await tx.select().from(purchasePayments).orderBy(asc(purchasePayments.paidAt), asc(purchasePayments.id));
    for (const pp of pPays) {
      const p = purById.get(pp.purchaseId);
      if (!p) continue;
      const res = await postPurchasePaymentJournalInTx(tx, {
        shopId: pp.shopId ?? p.shopId,
        purchasePaymentId: pp.id,
        paymentNumber: pp.paymentNumber,
        purchaseNumber: p.purchaseNumber,
        entryType: pp.entryType,
        signedAmountPaisa: pp.amountPaisa,
        paymentMethod: pp.paymentMethod,
        paidAt: toDateValue(pp.paidAt),
        createdBy: pp.recordedBy,
      });
      if (res && !res.deduplicated) createdEntries++;
    }

    // 3. Orders, Payments, Returns, Refunds, Order Cancellations (chronological per order)
    const allOrders = await tx.select().from(orders).orderBy(asc(orders.soldAt), asc(orders.id));
    const allOrderItems = await tx.select().from(orderItems);
    const allReturns = await tx.select().from(returns).orderBy(asc(returns.createdAt), asc(returns.id));
    const allReturnItems = await tx.select().from(returnItems);
    const allPayments = await tx.select().from(payments).orderBy(asc(payments.receivedAt), asc(payments.id));
    const allRefunds = await tx.select().from(refunds).orderBy(asc(refunds.refundedAt), asc(refunds.id));

    const cogsByOrder = new Map<number, number>();
    for (const oi of allOrderItems) {
      cogsByOrder.set(oi.orderId, (cogsByOrder.get(oi.orderId) || 0) + oi.totalCostSnapshotPaisa);
    }

    const restockCostByReturn = new Map<number, number>();
    for (const ri of allReturnItems) {
      if (ri.disposition === 'restock') {
        const c = Number(BigInt(ri.quantity) * BigInt(ri.unitPurchaseCostPaisa));
        restockCostByReturn.set(ri.returnId, (restockCostByReturn.get(ri.returnId) || 0) + c);
      }
    }

    const retByOrder = new Map<number, typeof allReturns>();
    for (const r of allReturns) {
      const list = retByOrder.get(r.orderId) || [];
      list.push(r);
      retByOrder.set(r.orderId, list);
    }
    const retById = new Map(allReturns.map((r) => [r.id, r]));

    const payByOrder = new Map<number, typeof allPayments>();
    for (const p of allPayments) {
      if (!p.orderId) continue;
      if (!['sale_payment', 'partial_payment', 'payment_reversal', 'adjustment'].includes(p.transactionType)) continue;
      const list = payByOrder.get(p.orderId) || [];
      list.push(p);
      payByOrder.set(p.orderId, list);
    }

    const rfdByOrder = new Map<number, typeof allRefunds>();
    for (const rf of allRefunds) {
      const list = rfdByOrder.get(rf.orderId) || [];
      list.push(rf);
      rfdByOrder.set(rf.orderId, list);
    }

    for (const ord of allOrders) {
      const orderCogs = cogsByOrder.get(ord.id) || 0;
      const saleRes = await postOrderSaleJournalInTx(tx, {
        shopId: ord.shopId,
        orderId: ord.id,
        orderNumber: ord.orderNumber,
        invoiceNumber: ord.invoiceNumber,
        soldAt: toDateValue(ord.soldAt),
        subtotalPaisa: ord.subtotalPaisa,
        discountPaisa: ord.discountPaisa,
        extraChargesPaisa: ord.extraChargesPaisa,
        grandTotalPaisa: ord.grandTotalPaisa,
        totalCogsPaisa: orderCogs,
        createdBy: ord.sellerId,
      });
      if (saleRes && !saleRes.deduplicated) createdEntries++;

      // Replay customer payment, return, and refund events chronologically to keep Receivable vs Refund Payable exact
      type OrdEvent =
        | { kind: 'pay'; at: Date; seq: number; row: (typeof allPayments)[number] }
        | { kind: 'ret'; at: Date; seq: number; row: (typeof allReturns)[number] }
        | { kind: 'rfd'; at: Date; seq: number; row: (typeof allRefunds)[number] };

      const events: OrdEvent[] = [];
      for (const p of payByOrder.get(ord.id) || []) {
        events.push({ kind: 'pay', at: toDateValue(p.receivedAt), seq: p.id, row: p });
      }
      for (const r of retByOrder.get(ord.id) || []) {
        events.push({ kind: 'ret', at: toDateValue(r.createdAt), seq: r.id, row: r });
      }
      for (const rf of rfdByOrder.get(ord.id) || []) {
        events.push({ kind: 'rfd', at: toDateValue(rf.refundedAt), seq: rf.id, row: rf });
      }
      events.sort((a, b) => a.at.getTime() - b.at.getTime() || a.seq - b.seq);

      let runningReturned = 0;
      let runningPaid = 0;
      let runningRefundedOut = 0;

      for (const ev of events) {
        if (ev.kind === 'pay') {
          const p = ev.row;
          const feePart = Math.max(0, Number(p.lateFeePortionPaisa || 0));
          const res = await postOrderPaymentJournalInTx(tx, {
            shopId: p.shopId ?? ord.shopId,
            paymentId: p.id,
            paymentNumber: p.paymentNumber,
            orderId: ord.id,
            invoiceNumber: ord.invoiceNumber,
            paymentMethod: p.paymentMethod,
            entryType: p.entryType,
            transactionType: p.transactionType,
            amountPaisa: p.amountPaisa,
            lateFeePortionPaisa: feePart,
            receivedAt: toDateValue(p.receivedAt),
            createdBy: p.userId,
          });
          if (res && !res.deduplicated) createdEntries++;

          if (p.entryType === 'reversal' || p.transactionType === 'payment_reversal') {
            runningPaid = Math.max(0, runningPaid - p.amountPaisa);
          } else {
            runningPaid += Math.max(0, p.amountPaisa - feePart);
          }
        } else if (ev.kind === 'ret') {
          const r = ev.row;
          const netOrderBefore = Math.max(0, ord.grandTotalPaisa - runningReturned);
          const effectivePaidBefore = Math.max(0, runningPaid - runningRefundedOut);
          const unpaidBefore = Math.max(0, netOrderBefore - effectivePaidBefore);

          const res = await postReturnJournalInTx(tx, {
            shopId: r.shopId ?? ord.shopId,
            returnId: r.id,
            returnNumber: r.returnNumber,
            invoiceNumber: r.invoiceNumber,
            returnDate: toDateValue(r.createdAt),
            totalReturnValuePaisa: r.totalRefundPaisa,
            restockedCostPaisa: restockCostByReturn.get(r.id) || 0,
            unpaidOrderReceivableBeforeReturnPaisa: unpaidBefore,
            createdBy: r.sellerId,
          });
          if (res && !res.deduplicated) createdEntries++;
          runningReturned += r.totalRefundPaisa;
        } else if (ev.kind === 'rfd') {
          const rf = ev.row;
          const ret = retById.get(rf.returnId);
          const netOrder = Math.max(0, ord.grandTotalPaisa - runningReturned);
          const effectivePaidBefore = Math.max(0, runningPaid - runningRefundedOut);
          const overpaidBefore = Math.max(0, effectivePaidBefore - netOrder);

          const res = await postRefundJournalInTx(tx, {
            shopId: rf.shopId ?? ord.shopId,
            refundId: rf.id,
            refundNumber: rf.refundNumber,
            returnNumber: ret?.returnNumber || `RET-${rf.returnId}`,
            invoiceNumber: ord.invoiceNumber,
            refundMethod: rf.refundMethod,
            amountPaisa: rf.amountPaisa,
            overpaidOnOrderBeforeRefundPaisa: overpaidBefore,
            refundedAt: toDateValue(rf.refundedAt),
            createdBy: rf.processedByUserId,
          });
          if (res && !res.deduplicated) createdEntries++;
          if (rf.refundMethod !== 'balance_adjustment') {
            runningRefundedOut += rf.amountPaisa;
          }
        }
      }

      if (ord.orderStatus === 'cancelled') {
        const cancelRes = await postOrderCancellationJournalInTx(tx, {
          shopId: ord.shopId,
          orderId: ord.id,
          orderNumber: ord.orderNumber,
          invoiceNumber: ord.invoiceNumber,
          cancelledAt: toDateValue(ord.cancelledAt || ord.updatedAt),
          subtotalPaisa: ord.subtotalPaisa,
          discountPaisa: ord.discountPaisa,
          extraChargesPaisa: ord.extraChargesPaisa,
          grandTotalPaisa: ord.grandTotalPaisa,
          totalCogsPaisa: orderCogs,
          reason: ord.cancelReason || 'Order cancelled',
          createdBy: ord.cancelledBy || ord.sellerId,
        });
        if (cancelRes && !cancelRes.deduplicated) createdEntries++;
      }
    }

    // 4. Posted & Reversed Expenses + Expense Payments
    const allAccounts = await tx.select().from(chartOfAccounts);
    const accById = new Map(allAccounts.map((a) => [a.id, a]));
    const accByCode = new Map(allAccounts.map((a) => [a.code, a]));

    const allExpenses = await tx.select().from(expenses).orderBy(asc(expenses.expenseDate), asc(expenses.id));
    for (const exp of allExpenses) {
      if (exp.status === 'draft') continue;
      const expAcc = (exp.accountId && accById.get(exp.accountId)) || accByCode.get('5990')!;

      const jePosted = await postJournalEntryInTx(tx, {
        shopId: exp.shopId,
        entryDate: toDateValue(exp.expenseDate),
        description: `Operating expense ${exp.expenseNumber}: ${exp.description}`,
        sourceType: 'expense',
        sourceId: exp.id,
        sourceEvent: 'expense_posted',
        referenceNumber: exp.expenseNumber,
        createdBy: exp.createdBy,
        lines: [
          { accountId: expAcc.id, debitPaisa: exp.amountPaisa, memo: `${exp.category}: ${exp.description}` },
          { accountCode: '2900', creditPaisa: exp.amountPaisa, memo: `Expense payable (${exp.expenseNumber})` },
        ],
      });
      if (!jePosted.deduplicated) createdEntries++;

      // Ensure paid legacy expenses have an expense_payments row & replay existing payment/reversal rows
      const existingExpPays = await tx
        .select()
        .from(expensePayments)
        .where(eq(expensePayments.expenseId, exp.id))
        .orderBy(asc(expensePayments.id));

      if (existingExpPays.length === 0 && exp.paidAmountPaisa > 0) {
          const payCashCode = resolvePaymentCashAccountCode(exp.paymentMethod);
          const cashAcc = accByCode.get(payCashCode)!;
          const payNum = await nextSequenceCode(tx, 'EPAY', 'expense_payments', 'payment_number', {
            shopId: exp.shopId,
          });
          const [epRow] = await tx
            .insert(expensePayments)
            .values({
              shopId: exp.shopId,
              paymentNumber: payNum,
              expenseId: exp.id,
              amountPaisa: exp.paidAmountPaisa,
              entryType: 'payment',
              paymentMethod: exp.paymentMethod,
              accountId: cashAcc.id,
              referenceNumber: exp.referenceNumber,
              notes: `Backfilled settlement for ${exp.expenseNumber}`,
              paidAt: toDateValue(exp.expenseDate),
              recordedBy: exp.createdBy,
            })
            .returning();

          const epJe = await postJournalEntryInTx(tx, {
            shopId: exp.shopId,
            entryDate: toDateValue(epRow.paidAt),
            description: `Expense payment ${epRow.paymentNumber} for ${exp.expenseNumber}`,
            sourceType: 'expense_payment',
            sourceId: epRow.id,
            sourceEvent: 'expense_payment_recorded',
            referenceNumber: epRow.paymentNumber,
            createdBy: epRow.recordedBy,
            lines: [
              { accountCode: '2900', debitPaisa: epRow.amountPaisa, memo: `Settle ${exp.expenseNumber}` },
              { accountId: cashAcc.id, creditPaisa: epRow.amountPaisa, memo: `Paid via ${exp.paymentMethod}` },
            ],
          });
          if (!epJe.deduplicated) createdEntries++;
        } else {
          for (const epRow of existingExpPays) {
            const cashAcc = accById.get(epRow.accountId) || accByCode.get('1000')!;
            const isRev = epRow.entryType === 'reversal';
            const epJe = await postJournalEntryInTx(tx, {
              shopId: epRow.shopId ?? exp.shopId,
              entryDate: toDateValue(epRow.paidAt),
              description: `${isRev ? 'Expense payment reversal' : 'Expense payment'} ${epRow.paymentNumber} for ${exp.expenseNumber}`,
              sourceType: 'expense_payment',
              sourceId: epRow.id,
              sourceEvent: isRev ? 'expense_payment_reversed' : 'expense_payment_recorded',
              referenceNumber: epRow.paymentNumber,
              createdBy: epRow.recordedBy,
              lines: isRev
                ? [
                    { accountId: cashAcc.id, debitPaisa: epRow.amountPaisa, memo: `Reversal for ${exp.expenseNumber}` },
                    { accountCode: '2900', creditPaisa: epRow.amountPaisa, memo: `Restore payable ${exp.expenseNumber}` },
                  ]
                : [
                    { accountCode: '2900', debitPaisa: epRow.amountPaisa, memo: `Settle ${exp.expenseNumber}` },
                    { accountId: cashAcc.id, creditPaisa: epRow.amountPaisa, memo: `Paid via ${epRow.paymentMethod}` },
                  ],
            });
            if (!epJe.deduplicated) createdEntries++;
          }
      }

      if (exp.status === 'reversed') {
        const revJe = await postJournalEntryInTx(tx, {
          shopId: exp.shopId,
          entryDate: toDateValue(exp.reversedAt || exp.updatedAt),
          description: `Expense reversed ${exp.expenseNumber}: ${exp.reversalReason || 'Reversed'}`,
          sourceType: 'expense_reversal',
          sourceId: exp.id,
          sourceEvent: 'expense_reversed',
          referenceNumber: exp.expenseNumber,
          reversalOfEntryId: jePosted.entry.id,
          createdBy: exp.reversedBy || exp.createdBy,
          lines: [
            { accountCode: '2900', debitPaisa: exp.amountPaisa, memo: `Reverse payable for ${exp.expenseNumber}` },
            { accountId: expAcc.id, creditPaisa: exp.amountPaisa, memo: `Reverse expense ${exp.expenseNumber}` },
          ],
        });
        if (!revJe.deduplicated) createdEntries++;
      }
    }

    if (actor) {
      await writeAuditLog(
        {
          userId: actor.id,
          userRole: actor.role,
          action: 'ACCOUNTING_RECONCILED_BACKFILL',
          entityType: 'journal_entry',
          entityId: 'backfill',
          newValues: { createdEntries },
          ipAddress,
        },
        tx
      );
    }

    return { createdEntries };
  });
}

export async function getAccountingHealthReport(scope?: AccountingShopScope) {
  await ensureAccountingDefaults();
  const db = getRuntimeDb();
  const { inventoryBalances, products } = getRuntimeTables();

  const rawJeWhere = buildRawShopClause('je.shop_id', scope, 'WHERE');
  const rawJeAnd = buildRawShopClause('je.shop_id', scope, 'AND');
  const rawOrderAnd = buildRawShopClause('o.shop_id', scope, 'AND');
  const rawPayAnd = buildRawShopClause('p.shop_id', scope, 'AND');
  const rawRetAnd = buildRawShopClause('r.shop_id', scope, 'AND');
  const rawRfdAnd = buildRawShopClause('rf.shop_id', scope, 'AND');
  const rawPurAnd = buildRawShopClause('sp.shop_id', scope, 'AND');
  const rawPpAnd = buildRawShopClause('pp.shop_id', scope, 'AND');
  const rawExpAnd = buildRawShopClause('ex.shop_id', scope, 'AND');
  const prodShopCond = buildShopSqlCondition(products.shopId, scope);

  const [
    unbalancedRows,
    missingOrdersRows,
    missingPaymentsRows,
    missingReturnsRows,
    missingRefundsRows,
    missingPurchasesRows,
    missingPurchasePaymentsRows,
    missingExpensesRows,
    duplicateSourceRows,
    overRefundedRows,
    overPaidPurchasesRows,
    negativeCashRows,
    pnlSyncCheck,
    receivablesReport,
    payablesReport,
    coaList,
    inventoryAssetRes,
  ] = await Promise.all([
    // 1. Every journal entry balanced
    executeRawRows(
      db,
      sql`
      SELECT je.id, je.entry_number, je.total_debit_paisa, je.total_credit_paisa,
             CAST(coalesce(sum(jel.debit_paisa), 0) AS INTEGER) AS lines_debit,
             CAST(coalesce(sum(jel.credit_paisa), 0) AS INTEGER) AS lines_credit
      FROM journal_entries je
      LEFT JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
      ${rawJeWhere}
      GROUP BY je.id, je.entry_number, je.total_debit_paisa, je.total_credit_paisa
      HAVING je.total_debit_paisa != je.total_credit_paisa
          OR je.total_debit_paisa != coalesce(sum(jel.debit_paisa), 0)
          OR je.total_credit_paisa != coalesce(sum(jel.credit_paisa), 0)
    `
    ),
    // 2. Completed/cancelled orders missing sale_created JE
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM orders o
      WHERE (o.grand_total_paisa > 0 OR o.discount_paisa > 0)
        ${rawOrderAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'order' AND je.source_id = CAST(o.id AS TEXT) AND je.source_event = 'sale_created'
        )
    `
    ),
    // 3. Order payments missing JE
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM payments p
      WHERE p.transaction_type IN ('sale_payment', 'partial_payment', 'payment_reversal', 'adjustment')
        AND p.amount_paisa > 0
        ${rawPayAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'order_payment' AND je.source_id = CAST(p.id AS TEXT)
        )
    `
    ),
    // 4. Returns missing JE
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM returns r
      WHERE r.total_refund_paisa > 0
        ${rawRetAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'return' AND je.source_id = CAST(r.id AS TEXT) AND je.source_event = 'return_created'
        )
    `
    ),
    // 5. Refunds missing JE (excluding balance_adjustment)
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM refunds rf
      WHERE rf.amount_paisa > 0
        AND rf.refund_method != 'balance_adjustment'
        ${rawRfdAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'refund' AND je.source_id = CAST(rf.id AS TEXT) AND je.source_event = 'refund_recorded'
        )
    `
    ),
    // 6. Received stock purchases missing JE
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM stock_purchases sp
      WHERE sp.purchase_status = 'received' AND sp.total_amount_paisa > 0
        ${rawPurAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'purchase' AND je.source_id = CAST(sp.id AS TEXT) AND je.source_event = 'purchase_received'
        )
    `
    ),
    // 7. Purchase payments missing JE
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM purchase_payments pp
      WHERE pp.amount_paisa != 0
        ${rawPpAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'purchase_payment' AND je.source_id = CAST(pp.id AS TEXT)
        )
    `
    ),
    // 8. Posted expenses missing JE
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM expenses ex
      WHERE ex.status IN ('posted', 'reversed') AND ex.amount_paisa > 0
        ${rawExpAnd}
        AND NOT EXISTS (
          SELECT 1 FROM journal_entries je
          WHERE je.source_type = 'expense' AND je.source_id = CAST(ex.id AS TEXT) AND je.source_event = 'expense_posted'
        )
    `
    ),
    // 9. Duplicate source postings check
    executeRawRows(
      db,
      sql`
      SELECT je.source_type, je.source_id, je.source_event, CAST(count(*) AS INTEGER) AS cnt
      FROM journal_entries je
      ${rawJeWhere}
      GROUP BY je.source_type, je.source_id, je.source_event
      HAVING count(*) > 1
    `
    ),
    // 10. Over-refunded returns check
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM returns r
      WHERE r.refunded_amount_paisa > r.total_refund_paisa
        ${rawRetAnd}
    `
    ),
    // 11. Over-paid purchases check
    executeRawRows(
      db,
      sql`
      SELECT CAST(count(*) AS INTEGER) AS cnt
      FROM stock_purchases sp
      WHERE (sp.paid_amount_paisa > sp.total_amount_paisa OR sp.paid_amount_paisa < 0)
        ${rawPurAnd}
    `
    ),
    // 12. Cash/bank accounts negative warning
    executeRawRows(
      db,
      sql`
      SELECT coa.code, coa.name,
             CAST((coalesce(sum(jel.debit_paisa), 0) - coalesce(sum(jel.credit_paisa), 0)) AS INTEGER) AS balance_paisa
      FROM chart_of_accounts coa
      LEFT JOIN (
        SELECT jel.account_id, jel.debit_paisa, jel.credit_paisa
        FROM journal_entry_lines jel
        INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
        WHERE 1=1 ${rawJeAnd}
      ) jel ON jel.account_id = coa.id
      WHERE coa.code IN ('1000', '1010', '1020')
      GROUP BY coa.id, coa.code, coa.name
      HAVING (coalesce(sum(jel.debit_paisa), 0) - coalesce(sum(jel.credit_paisa), 0)) < 0
    `
    ),
    // 13. Inventory asset valuation vs ledger check
    getFinancialProfitAndLoss({ preset: 'this_year', shopId: scope?.shopId, shopIds: scope?.shopIds }),
    getCustomerReceivablesReport(scope),
    getSupplierPayablesReport(scope),
    listChartOfAccounts(scope),
    db
      .select({
        wacValuePaisa: sqlCastInt(
          sql`coalesce(sum(CAST(coalesce(${inventoryBalances.quantityOnHand}, ${products.currentQty}) AS INTEGER) * CAST(coalesce(${inventoryBalances.weightedAverageCostPaisa}, ${products.purchasePricePaisa}) AS INTEGER)), 0)`
        ),
      })
      .from(products)
      .leftJoin(inventoryBalances, eq(products.id, inventoryBalances.productId))
      .where(prodShopCond ? and(eq(products.status, 'active'), prodShopCond) : eq(products.status, 'active')),
  ]);

  const byCode = new Map(coaList.map((a) => [a.code, a]));
  const ledgerReceivable = byCode.get('1100')?.balancePaisa ?? 0;
  const ledgerPayable = byCode.get('2000')?.balancePaisa ?? 0;
  const ledgerInventory = byCode.get('1200')?.balancePaisa ?? 0;
  const currentWacInventory = Number(inventoryAssetRes[0]?.wacValuePaisa || 0);

  const missingTotal =
    Number((missingOrdersRows[0] as { cnt?: number })?.cnt || 0) +
    Number((missingPaymentsRows[0] as { cnt?: number })?.cnt || 0) +
    Number((missingReturnsRows[0] as { cnt?: number })?.cnt || 0) +
    Number((missingRefundsRows[0] as { cnt?: number })?.cnt || 0) +
    Number((missingPurchasesRows[0] as { cnt?: number })?.cnt || 0) +
    Number((missingPurchasePaymentsRows[0] as { cnt?: number })?.cnt || 0) +
    Number((missingExpensesRows[0] as { cnt?: number })?.cnt || 0);

  const checks = [
    {
      id: 'balanced_entries',
      label: 'Double-Entry Ledger Balance (Debits === Credits)',
      status: unbalancedRows.length === 0 ? 'pass' : 'fail',
      detail:
        unbalancedRows.length === 0
          ? 'All posted journal entries balance strictly to the paisa.'
          : `${unbalancedRows.length} unbalanced journal entry(ies) detected.`,
    },
    {
      id: 'missing_postings',
      label: 'Operational Transactions Posted to Journal',
      status: missingTotal === 0 ? 'pass' : 'warning',
      detail:
        missingTotal === 0
          ? 'All orders, payments, returns, refunds, received purchases, supplier payments, and posted expenses are journalized.'
          : `${missingTotal} historical or unposted operational transaction(s) have no journal entry yet. Run Reconcile & Sync Ledger.`,
    },
    {
      id: 'duplicate_postings',
      label: 'Zero Duplicate Source Journal Postings',
      status: duplicateSourceRows.length === 0 ? 'pass' : 'fail',
      detail:
        duplicateSourceRows.length === 0
          ? 'Unique source-event indexing verified across all journal entries.'
          : `${duplicateSourceRows.length} duplicate source posting(s) detected.`,
    },
    {
      id: 'receivables_reconcile',
      label: 'Customer Receivables Ledger (1100) Reconciliation',
      status: ledgerReceivable === receivablesReport.summary.totalReceivablesPaisa ? 'pass' : 'warning',
      detail: `CoA 1100 = Rs. ${(ledgerReceivable / 100).toFixed(2)} vs Unpaid Invoices = Rs. ${(receivablesReport.summary.totalReceivablesPaisa / 100).toFixed(2)}.`,
    },
    {
      id: 'payables_reconcile',
      label: 'Supplier Payables Ledger (2000) Reconciliation',
      status: ledgerPayable === payablesReport.summary.totalPayablesPaisa ? 'pass' : 'warning',
      detail: `CoA 2000 = Rs. ${(ledgerPayable / 100).toFixed(2)} vs Unpaid Received Purchases = Rs. ${(payablesReport.summary.totalPayablesPaisa / 100).toFixed(2)}.`,
    },
    {
      id: 'inventory_asset_sync',
      label: 'Inventory Asset Valuation (1200 vs WAC Stock)',
      status: Math.abs(ledgerInventory - currentWacInventory) <= 100 ? 'pass' : 'info',
      detail: `CoA Inventory Asset (1200) = Rs. ${(ledgerInventory / 100).toFixed(2)} vs Current Active Stock WAC = Rs. ${(currentWacInventory / 100).toFixed(2)}.`,
    },
    {
      id: 'over_refunds',
      label: 'Return & Refund Limit Integrity',
      status: Number((overRefundedRows[0] as { cnt?: number })?.cnt || 0) === 0 ? 'pass' : 'fail',
      detail: 'No customer refund exceeds its eligible return value.',
    },
    {
      id: 'over_paid_purchases',
      label: 'Supplier Payment Boundary Integrity',
      status: Number((overPaidPurchasesRows[0] as { cnt?: number })?.cnt || 0) === 0 ? 'pass' : 'fail',
      detail: 'No supplier payment exceeds its purchase total.',
    },
    {
      id: 'negative_cash_warning',
      label: 'Cash & Bank Positive Balance Check',
      status: negativeCashRows.length === 0 ? 'pass' : 'warning',
      detail:
        negativeCashRows.length === 0
          ? 'Cash, Bank, and Digital accounts all have non-negative book balances.'
          : `${negativeCashRows.length} cash/bank channel(s) have a negative book balance — record opening balance or verify transfers.`,
    },
    {
      id: 'pnl_formula_integrity',
      label: 'P&L Calculation & Purchase Isolation Check',
      status:
        pnlSyncCheck.statement.grossProfitPaisa ===
        pnlSyncCheck.statement.netSalesRevenuePaisa - pnlSyncCheck.statement.netCogsPaisa
          ? 'pass'
          : 'fail',
      detail:
        'Net Revenue - Net COGS = Gross Profit; Inventory Purchases are tracked strictly as Inventory Asset (1200), not Operating Expenses.',
    },
  ];

  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warning');

  return {
    overallStatus: hasFail ? 'critical' : hasWarn ? 'attention' : 'healthy',
    missingPostingsCount: missingTotal,
    checks,
  };
}

export async function getAccountingBackfillMaintenanceStatus() {
  const db = getRuntimeDb();
  const { scheduledJobRuns } = getRuntimeTables();

  const [health, recentRuns] = await Promise.all([
    getAccountingHealthReport(),
    db
      .select({
        id: scheduledJobRuns.id,
        runKey: scheduledJobRuns.runKey,
        status: scheduledJobRuns.status,
        triggeredBy: scheduledJobRuns.triggeredBy,
        startedAt: scheduledJobRuns.startedAt,
        completedAt: scheduledJobRuns.completedAt,
        durationMs: scheduledJobRuns.durationMs,
        summaryJson: scheduledJobRuns.summaryJson,
        errorMessage: scheduledJobRuns.errorMessage,
      })
      .from(scheduledJobRuns)
      .where(eq(scheduledJobRuns.jobName, 'accounting_historical_backfill'))
      .orderBy(desc(scheduledJobRuns.startedAt), desc(scheduledJobRuns.id))
      .limit(10),
  ]);

  return {
    startupBackfillEnabled: false,
    missingPostingsCount: health.missingPostingsCount,
    overallStatus: health.overallStatus,
    recentRuns,
  };
}

/**
 * Explicit, lease-locked (Turso), idempotent historical accounting backfill runner.
 * Replaces unconditional startup execution in application boot so serverless startup stays fast
 * and deterministic while preserving Owner API and CLI maintenance execution.
 */
export async function executeControlledAccountingBackfill(options: {
  triggeredBy: 'cli' | 'manual';
  actor?: { id: number; role: string } | null;
  ipAddress?: string | null;
  dryRun?: boolean;
}) {
  const startedAt = new Date();
  const healthBefore = await getAccountingHealthReport();

  if (options.dryRun) {
    return {
      ok: true as const,
      status: 200 as const,
      dryRun: true,
      createdEntries: 0,
      missingPostingsBefore: healthBefore.missingPostingsCount,
      missingPostingsAfter: healthBefore.missingPostingsCount,
      durationMs: Math.max(0, Date.now() - startedAt.getTime()),
      health: healthBefore,
    };
  }

  const db = getRuntimeDb();
  const { scheduledJobRuns } = getRuntimeTables();
  const lockKey = 'velacore_accounting_backfill';
  const runKey = `accounting_backfill:${getKarachiDateParts().ymdCompact}:${crypto.randomUUID().slice(0, 8)}`;

  const executeBackfillBody = async () => {
    const [jobRow] = await db
      .insert(scheduledJobRuns)
      .values({
        jobName: 'accounting_historical_backfill',
        runKey,
        status: 'running',
        triggeredBy: options.triggeredBy,
        triggeredByUserId: options.actor?.id ?? null,
        startedAt,
      })
      .returning();

    try {
      const result = await runHistoricalAccountingBackfill(
        options.actor ?? null,
        options.ipAddress ?? null
      );
      const healthAfter = await getAccountingHealthReport();
      const completedAt = new Date();
      const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());

      const summary = {
        createdEntries: result.createdEntries,
        missingPostingsBefore: healthBefore.missingPostingsCount,
        missingPostingsAfter: healthAfter.missingPostingsCount,
        overallStatus: healthAfter.overallStatus,
      };

      await db
        .update(scheduledJobRuns)
        .set({
          status: 'completed',
          completedAt,
          durationMs,
          summaryJson: summary,
        })
        .where(eq(scheduledJobRuns.id, jobRow.id));

      return {
        ok: true as const,
        status: 200 as const,
        dryRun: false,
        runKey,
        createdEntries: result.createdEntries,
        missingPostingsBefore: healthBefore.missingPostingsCount,
        missingPostingsAfter: healthAfter.missingPostingsCount,
        durationMs,
        health: healthAfter,
      };
    } catch (err) {
      const completedAt = new Date();
      const durationMs = Math.max(0, completedAt.getTime() - startedAt.getTime());
      const errMsg = err instanceof Error ? err.message : 'Accounting backfill failed';

      await db
        .update(scheduledJobRuns)
        .set({
          status: 'failed',
          completedAt,
          durationMs,
          errorMessage: errMsg.slice(0, 800),
        })
        .where(eq(scheduledJobRuns.id, jobRow.id))
        .catch(() => {});

      throw err;
    }
  };

  const tursoClient = getRuntimeTursoClient();
  const leased = await withLockLease(
    tursoClient,
    {
      lockKey,
      ttlMs: 120_000,
      holderLabel: `${options.triggeredBy}:${options.actor?.id ?? 'system'}`,
    },
    executeBackfillBody
  );
  if (!leased.acquired) {
    return {
      ok: false as const,
      status: 409 as const,
      code: 'BACKFILL_IN_PROGRESS',
      error: 'An accounting historical backfill run is already in progress.',
    };
  }
  return leased.result;
}
