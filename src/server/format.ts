import { and, eq, sql } from 'drizzle-orm';
import {
  executeRawRows,
  getRawTursoTx,
  getRuntimeDb,
  getRuntimeTables,
  getRuntimeTursoClient,
  type RuntimeDb,
} from '../db/runtime.ts';
import { TursoConfigError } from '../db/turso.ts';
import {
  nextTursoDocumentCode,
  nextTursoEntityCode,
  normalizeShopTagForCode,
} from './lib/turso/sequences.ts';

export const KARACHI_TZ = 'Asia/Karachi';

export function getKarachiDateParts(date: Date = new Date()): {
  year: string;
  month: string;
  day: string;
  ymdCompact: string;
  ymdDashed: string;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: KARACHI_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value || '2026';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return {
    year,
    month,
    day,
    ymdCompact: `${year}${month}${day}`,
    ymdDashed: `${year}-${month}-${day}`,
  };
}

export function getKarachiDayBounds(ymdDashed: string): { start: Date; end: Date } {
  // Pakistan Standard Time is UTC+05:00 (no DST)
  const start = new Date(`${ymdDashed}T00:00:00.000+05:00`);
  const end = new Date(`${ymdDashed}T23:59:59.999+05:00`);
  return { start, end };
}

export function shiftKarachiDays(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T12:00:00.000+05:00`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return getKarachiDateParts(d).ymdDashed;
}

export function isValidYmd(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00.000+05:00`);
  return !Number.isNaN(d.getTime()) && getKarachiDateParts(d).ymdDashed === value;
}

export function todayKarachiYmd(now: Date = new Date()): string {
  return getKarachiDateParts(now).ymdDashed;
}

export function diffKarachiDays(fromYmd: string, toYmd: string): number {
  const fromNoon = new Date(`${fromYmd}T12:00:00.000+05:00`).getTime();
  const toNoon = new Date(`${toYmd}T12:00:00.000+05:00`).getTime();
  return Math.round((toNoon - fromNoon) / 86_400_000);
}

export function isBatchExpiredYmd(expiryDate: string | null | undefined, todayYmd: string = todayKarachiYmd()): boolean {
  if (!expiryDate) return false;
  return expiryDate < todayYmd;
}

export interface DateRangeBounds {
  start: Date;
  end: Date;
  startYmd: string;
  endYmd: string;
  label: string;
}

export function getDateRangeBounds(
  preset: string,
  customStart?: string,
  customEnd?: string
): DateRangeBounds {
  const now = new Date();
  const today = getKarachiDateParts(now);

  if (preset === 'today') {
    return {
      ...getKarachiDayBounds(today.ymdDashed),
      startYmd: today.ymdDashed,
      endYmd: today.ymdDashed,
      label: 'Today',
    };
  }
  if (preset === 'yesterday') {
    const y = shiftKarachiDays(today.ymdDashed, -1);
    return {
      ...getKarachiDayBounds(y),
      startYmd: y,
      endYmd: y,
      label: 'Yesterday',
    };
  }
  if (preset === 'last7days') {
    const startDay = shiftKarachiDays(today.ymdDashed, -6);
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(today.ymdDashed).end,
      startYmd: startDay,
      endYmd: today.ymdDashed,
      label: 'Last 7 Days',
    };
  }
  if (preset === 'last30days') {
    const startDay = shiftKarachiDays(today.ymdDashed, -29);
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(today.ymdDashed).end,
      startYmd: startDay,
      endYmd: today.ymdDashed,
      label: 'Last 30 Days',
    };
  }
  if (preset === 'this_week' || preset === 'current_week') {
    const d = new Date(`${today.ymdDashed}T12:00:00.000+05:00`);
    const dayOfWeek = d.getUTCDay(); // 0=Sun..6=Sat, Monday start
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const startDay = shiftKarachiDays(today.ymdDashed, diffToMon);
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(today.ymdDashed).end,
      startYmd: startDay,
      endYmd: today.ymdDashed,
      label: 'This Week',
    };
  }
  if (preset === 'previous_week') {
    const d = new Date(`${today.ymdDashed}T12:00:00.000+05:00`);
    const dayOfWeek = d.getUTCDay();
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const thisMon = shiftKarachiDays(today.ymdDashed, diffToMon);
    const prevMon = shiftKarachiDays(thisMon, -7);
    const prevSun = shiftKarachiDays(thisMon, -1);
    return {
      start: getKarachiDayBounds(prevMon).start,
      end: getKarachiDayBounds(prevSun).end,
      startYmd: prevMon,
      endYmd: prevSun,
      label: 'Previous Week',
    };
  }
  if (preset === 'this_month' || preset === 'current_month') {
    const startDay = `${today.year}-${today.month}-01`;
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(today.ymdDashed).end,
      startYmd: startDay,
      endYmd: today.ymdDashed,
      label: 'This Month',
    };
  }
  if (preset === 'previous_month') {
    const yr = Number(today.year);
    const mo = Number(today.month);
    const prevYr = mo === 1 ? yr - 1 : yr;
    const prevMo = mo === 1 ? 12 : mo - 1;
    const prevMoStr = String(prevMo).padStart(2, '0');
    const lastDayNum = new Date(Date.UTC(prevYr, prevMo, 0)).getUTCDate();
    const startDay = `${prevYr}-${prevMoStr}-01`;
    const endDay = `${prevYr}-${prevMoStr}-${String(lastDayNum).padStart(2, '0')}`;
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(endDay).end,
      startYmd: startDay,
      endYmd: endDay,
      label: 'Previous Month',
    };
  }
  if (preset === 'this_year' || preset === 'current_year') {
    const startDay = `${today.year}-01-01`;
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(today.ymdDashed).end,
      startYmd: startDay,
      endYmd: today.ymdDashed,
      label: 'This Year',
    };
  }
  if (preset === 'previous_year') {
    const prevYr = Number(today.year) - 1;
    const startDay = `${prevYr}-01-01`;
    const endDay = `${prevYr}-12-31`;
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(endDay).end,
      startYmd: startDay,
      endYmd: endDay,
      label: 'Previous Year',
    };
  }
  if (preset === 'custom' && isValidYmd(customStart) && isValidYmd(customEnd)) {
    const [startDay, endDay] =
      customStart <= customEnd ? [customStart, customEnd] : [customEnd, customStart];
    return {
      start: getKarachiDayBounds(startDay).start,
      end: getKarachiDayBounds(endDay).end,
      startYmd: startDay,
      endYmd: endDay,
      label: `${startDay} to ${endDay}`,
    };
  }

  // Default: last 30 days
  const startDay = shiftKarachiDays(today.ymdDashed, -29);
  return {
    start: getKarachiDayBounds(startDay).start,
    end: getKarachiDayBounds(today.ymdDashed).end,
    startYmd: startDay,
    endYmd: today.ymdDashed,
    label: 'Last 30 Days',
  };
}

export function validateDateRangeSpan(
  bounds: DateRangeBounds,
  maxDays = 730
): { ok: true; days: number } | { ok: false; error: string } {
  const days = diffKarachiDays(bounds.startYmd, bounds.endYmd) + 1;
  if (days < 1) {
    return { ok: false, error: 'Start date must be on or before end date.' };
  }
  if (days > maxDays) {
    return {
      ok: false,
      error: `Selected date range (${days} days) exceeds the maximum allowed window of ${maxDays} days.`,
    };
  }
  return { ok: true, days };
}

export function formatDateTimeKarachiAscii(dateInput: Date | string | null | undefined): string {
  if (!dateInput) return '-';
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('en-PK', {
    timeZone: KARACHI_TZ,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

export function getPreviousEquivalentBounds(bounds: DateRangeBounds): DateRangeBounds {
  const startNoon = new Date(`${bounds.startYmd}T12:00:00.000+05:00`);
  const endNoon = new Date(`${bounds.endYmd}T12:00:00.000+05:00`);
  const daySpan = Math.max(
    1,
    Math.round((endNoon.getTime() - startNoon.getTime()) / 86_400_000) + 1
  );
  const prevEndYmd = shiftKarachiDays(bounds.startYmd, -1);
  const prevStartYmd = shiftKarachiDays(bounds.startYmd, -daySpan);
  return {
    start: getKarachiDayBounds(prevStartYmd).start,
    end: getKarachiDayBounds(prevEndYmd).end,
    startYmd: prevStartYmd,
    endYmd: prevEndYmd,
    label: `Previous ${daySpan} day${daySpan === 1 ? '' : 's'}`,
  };
}

export interface PeriodComparison {
  previousValue: number;
  delta: number;
  percentChange: number | null;
  trend: 'up' | 'down' | 'flat' | 'unavailable';
}

export function computePeriodComparison(currentValue: number, previousValue: number): PeriodComparison {
  if (previousValue <= 0) {
    return {
      previousValue,
      delta: currentValue - previousValue,
      percentChange: null,
      trend: 'unavailable',
    };
  }
  const delta = currentValue - previousValue;
  const percentChange = Math.round((delta / previousValue) * 1000) / 10;
  return {
    previousValue,
    delta,
    percentChange,
    trend: delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat',
  };
}

export function pkrToPaisa(pkrAmount: number): number {
  return Math.round(pkrAmount * 100);
}

export function paisaToPkr(paisa: number): number {
  return paisa / 100;
}

const SAFE_SQL_IDENTIFIER = /^[a-z_][a-z0-9_]{0,63}$/;
const SAFE_SEQUENCE_PREFIX = /^[A-Z0-9_]{1,20}$/;

export async function nextSequenceCode(
  tx: Pick<RuntimeDb, 'run' | 'select'>,
  prefix: string,
  tableName: string,
  columnName: string,
  options?: { shopId?: number | null; shopCode?: string | null }
): Promise<string> {
  if (!SAFE_SEQUENCE_PREFIX.test(prefix)) {
    throw new Error(`Invalid sequence prefix: ${prefix}`);
  }
  if (!SAFE_SQL_IDENTIFIER.test(tableName) || !SAFE_SQL_IDENTIFIER.test(columnName)) {
    throw new Error(`Invalid identifier for sequence lookup: ${tableName}.${columnName}`);
  }
  const { ymdCompact } = getKarachiDateParts();
  const { shops } = getRuntimeTables();

  let resolvedShopCode = options?.shopCode ?? null;
  if (!resolvedShopCode && options?.shopId && options.shopId > 0) {
    const [shopRow] = await tx
      .select({ code: shops.code })
      .from(shops)
      .where(eq(shops.id, options.shopId))
      .limit(1);
    resolvedShopCode = shopRow?.code ?? `SHP${String(options.shopId).padStart(3, '0')}`;
  }

  const shopTag = normalizeShopTagForCode(resolvedShopCode);
  const fullPrefix = shopTag ? `${prefix}-${shopTag}-${ymdCompact}-` : `${prefix}-${ymdCompact}-`;

  const tursoClient = getRuntimeTursoClient();
  const rawTx = getRawTursoTx();
  const existingRows = await executeRawRows<{ code?: string }>(
    tx,
    sql`SELECT ${sql.raw(columnName)} AS code FROM ${sql.raw(tableName)} WHERE ${sql.raw(columnName)} LIKE ${`${fullPrefix}%`} ORDER BY id DESC LIMIT 1`
  );
  let initialMinSeed = 0;
  if (existingRows.length > 0 && existingRows[0].code) {
    const parts = String(existingRows[0].code).split('-');
    const lastSeq = parseInt(parts[parts.length - 1] || '0', 10);
    if (!Number.isNaN(lastSeq) && lastSeq > 0) {
      initialMinSeed = lastSeq;
    }
  }
  return nextTursoDocumentCode(tursoClient, prefix, {
    ymdCompact,
    shopId: options?.shopId,
    shopCode: resolvedShopCode,
    initialMinSeed,
    existingTx: rawTx,
  });
}

export async function nextEntityCode(
  tx: Pick<RuntimeDb, 'select' | 'run'>,
  prefix: 'CUS' | 'SUP',
  tableName: 'customers' | 'suppliers',
  columnName: 'customer_code' | 'supplier_code',
  shopId?: number | null
): Promise<string> {
  if (!SAFE_SEQUENCE_PREFIX.test(prefix)) {
    throw new Error(`Invalid entity prefix: ${prefix}`);
  }
  const { customers, suppliers } = getRuntimeTables();
  const tursoClient = getRuntimeTursoClient();
  const rawTx = getRawTursoTx();
  const globPattern = `${prefix}-[0-9]*`;
  const hasShop = Boolean(shopId && shopId > 0);

  let codeValue: string | null = null;
  let shopCount = 0;

  if (tableName === 'customers' && columnName === 'customer_code') {
    const codeCond = hasShop
      ? and(eq(customers.shopId, shopId!), sql`${customers.customerCode} GLOB ${globPattern}`)
      : sql`${customers.customerCode} GLOB ${globPattern}`;
    const [topCodeRow] = await tx
      .select({ code: customers.customerCode })
      .from(customers)
      .where(codeCond)
      .orderBy(sql`CAST(SUBSTR(${customers.customerCode}, ${prefix.length + 2}) AS INTEGER) DESC`)
      .limit(1);
    codeValue = topCodeRow?.code ?? null;

    const countCond = hasShop ? eq(customers.shopId, shopId!) : sql`1=1`;
    const [countRow] = await tx
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(customers)
      .where(countCond);
    shopCount = Number(countRow?.cnt || 0);
  } else {
    const codeCond = hasShop
      ? and(eq(suppliers.shopId, shopId!), sql`${suppliers.supplierCode} GLOB ${globPattern}`)
      : sql`${suppliers.supplierCode} GLOB ${globPattern}`;
    const [topCodeRow] = await tx
      .select({ code: suppliers.supplierCode })
      .from(suppliers)
      .where(codeCond)
      .orderBy(sql`CAST(SUBSTR(${suppliers.supplierCode}, ${prefix.length + 2}) AS INTEGER) DESC`)
      .limit(1);
    codeValue = topCodeRow?.code ?? null;

    const countCond = hasShop ? eq(suppliers.shopId, shopId!) : sql`1=1`;
    const [countRow] = await tx
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(suppliers)
      .where(countCond);
    shopCount = Number(countRow?.cnt || 0);
  }

  let seed = 0;
  if (codeValue) {
    const numPart = parseInt(String(codeValue).replace(`${prefix}-`, ''), 10);
    if (!Number.isNaN(numPart) && numPart >= 1) {
      seed = numPart;
    }
  }
  if (shopCount > seed) {
    seed = shopCount;
  }
  return nextTursoEntityCode(tursoClient, prefix, {
    shopId,
    initialMinSeed: seed,
    existingTx: rawTx,
  });
}

export async function ensurePlatformDefaults(
  executor?: Pick<RuntimeDb, 'select' | 'insert' | 'update'>
): Promise<void> {
  const db = executor ?? getRuntimeDb();
  const { platformSettings } = getRuntimeTables();
  const existingPlatform = await db
    .select({ id: platformSettings.id })
    .from(platformSettings)
    .limit(1);
  if (existingPlatform.length === 0) {
    await db
      .insert(platformSettings)
      .values({
        id: 1,
        appName: 'VelaCore',
        currency: 'PKR',
        timezone: 'Asia/Karachi',
        currencyDisplayFormat: 'Rs.',
        dateFormat: 'DD MMM YYYY',
        themePreference: 'light',
        defaultDashboardPreset: 'today',
        sessionTimeoutMinutes: 720,
        maxLoginAttempts: 5,
        autoBackupEnabled: false,
        autoBackupFrequency: 'daily',
        backupRetentionDays: 30,
        udharLateChargeEnabled: true,
        udharGraceDays: 15,
        udharChargeFrequency: 'weekly',
        udharChargeRateBps: 500,
      })
      .onConflictDoNothing();
  }
}

export async function ensureShopDefaults(
  shopId = 1,
  executor?: Pick<RuntimeDb, 'select' | 'insert' | 'update'>
): Promise<void> {
  try {
    const db = executor ?? getRuntimeDb();
    const { customers, shopSettings, shops } = getRuntimeTables();

    if (shopId === 1) {
      const existingShop = await db.select().from(shops).where(eq(shops.id, 1)).limit(1);
      if (existingShop.length === 0) {
        await db
          .insert(shops)
          .values({
            id: 1,
            code: 'SHP-001',
            name: 'VelaCore Retail Store',
            normalizedName: 'velacore retail store',
            city: 'Karachi',
            area: 'Main Boulevard',
            address: 'Main Boulevard, Karachi, Pakistan',
            phone: '+92 300 0000000',
            status: 'active',
            isPrimary: true,
            notes: 'Primary default shop',
          })
          .onConflictDoNothing();
      }
    }

    await ensurePlatformDefaults(db);

    const [shopRow] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
    if (!shopRow) {
      return;
    }

    const existingSettings = await db
      .select()
      .from(shopSettings)
      .where(eq(shopSettings.shopId, shopId))
      .limit(1);
    if (existingSettings.length === 0) {
      await db
        .insert(shopSettings)
        .values({
          shopId,
          appName: 'VelaCore',
          shopName: shopRow.name || 'VelaCore Retail Store',
          contactNumber: shopRow.phone || '+92 300 0000000',
          shopEmail: shopRow.email || null,
          shopAddress: shopRow.address || 'Main Boulevard, Karachi, Pakistan',
          currency: 'PKR',
          timezone: 'Asia/Karachi',
          invoiceFooter: 'Thank you for shopping with VelaCore!',
          returnPolicy: 'Valid returns accepted within 7 days with original invoice.',
          thermalPaperWidth: '80mm',
          defaultLowStockLevel: 5,
          paymentMethods: ['Cash', 'Bank Transfer', 'Digital Payment'],
        })
        .onConflictDoNothing();
    }

    const walkIn = await db
      .select()
      .from(customers)
      .where(and(eq(customers.shopId, shopId), eq(customers.isWalkIn, true)))
      .limit(1);
    if (walkIn.length === 0) {
      await db
        .insert(customers)
        .values({
          shopId,
          customerCode: 'CUS-WALKIN',
          name: 'Walk-in Customer',
          phone: null,
          notes: 'Default counter walk-in customer',
          status: 'active',
          isWalkIn: true,
        })
        .onConflictDoNothing();
    } else if (!walkIn[0].customerCode) {
      await db
        .update(customers)
        .set({ customerCode: 'CUS-WALKIN', status: 'active' })
        .where(eq(customers.id, walkIn[0].id));
    }
  } catch (error) {
    if (error instanceof TursoConfigError) {
      throw error;
    }
    console.error('Failed ensuring shop defaults:', error);
  }
}
