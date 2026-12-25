export type UdharChargeFrequency = 'weekly' | 'monthly';

const KARACHI_OFFSET_MS = 5 * 60 * 60 * 1000;

export function extractCnicDigits(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\D/g, '');
}

export function isValidCustomerCnic(value: string | null | undefined): boolean {
  if (!value || !value.trim()) return true;
  const trimmed = value.trim();
  if (!/^\d{5}-?\d{7}-?\d{1}$/.test(trimmed)) {
    return false;
  }
  return extractCnicDigits(trimmed).length === 13;
}

export function normalizeCustomerCnic(value: string | null | undefined): string | null {
  if (!value || !value.trim()) return null;
  if (!isValidCustomerCnic(value)) return null;
  const digits = extractCnicDigits(value);
  return digits.length === 13 ? digits : null;
}

export function formatCustomerCnic(value: string | null | undefined): string | null {
  const digits = normalizeCustomerCnic(value);
  if (!digits) return null;
  return `${digits.slice(0, 5)}-${digits.slice(5, 12)}-${digits.slice(12, 13)}`;
}

export function toKarachiYmd(input: Date | string | number = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  const ms = Number.isNaN(date.getTime()) ? Date.now() : date.getTime();
  return new Date(ms + KARACHI_OFFSET_MS).toISOString().slice(0, 10);
}

export function shiftKarachiYmd(ymd: string, deltaDays: number): string {
  const baseMs = Date.parse(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(baseMs)) return ymd;
  return new Date(baseMs + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function diffKarachiYmdDays(fromYmd: string, toYmd: string): number {
  const fromMs = Date.parse(`${fromYmd}T00:00:00.000Z`);
  const toMs = Date.parse(`${toYmd}T00:00:00.000Z`);
  if (Number.isNaN(fromMs) || Number.isNaN(toMs)) return 0;
  return Math.round((toMs - fromMs) / 86_400_000);
}

export interface UdharPolicyConfig {
  enabled?: boolean;
  graceDays?: number;
  frequency?: string | null;
  rateBps?: number;
}

export interface UdharChargeCalculation {
  isUdhar: boolean;
  netOrderPaisa: number;
  principalRemainingPaisa: number;
  policyEnabled: boolean;
  graceDays: number;
  chargeFrequency: UdharChargeFrequency;
  cycleDays: 7 | 30;
  chargeRateBps: number;
  chargePercent: number;
  soldYmd: string;
  dueDateYmd: string;
  asOfYmd: string;
  daysElapsed: number;
  graceRemainingDays: number;
  overdueDays: number;
  overduePeriods: number;
  isOverdue: boolean;
  calculatedGrossFeePaisa: number;
  udharFeePaidPaisa: number;
  udharFeeWaivedPaisa: number;
  outstandingLateFeePaisa: number;
  totalPayableWithFeePaisa: number;
}

export function computeUdharLateCharge(params: {
  grandTotalPaisa: number;
  returnedAmountPaisa?: number | null;
  paidAmountPaisa?: number | null;
  orderStatus?: string | null;
  soldAt: Date | string | number;
  udharFeePaidPaisa?: number | null;
  udharFeeWaivedPaisa?: number | null;
  policy?: UdharPolicyConfig | null;
  asOfDate?: Date | string | number;
}): UdharChargeCalculation {
  const isCancelled = params.orderStatus === 'cancelled';
  const netOrderPaisa = isCancelled
    ? 0
    : Math.max(0, Number(params.grandTotalPaisa || 0) - Number(params.returnedAmountPaisa || 0));
  const paidAmountPaisa = Math.max(0, Number(params.paidAmountPaisa || 0));
  const principalRemainingPaisa = isCancelled ? 0 : Math.max(0, netOrderPaisa - paidAmountPaisa);

  const policyEnabled = params.policy?.enabled ?? true;
  const graceDaysRaw = Number(params.policy?.graceDays ?? 15);
  const graceDays = Number.isFinite(graceDaysRaw) && graceDaysRaw >= 0 ? Math.floor(graceDaysRaw) : 15;
  const chargeFrequency: UdharChargeFrequency =
    params.policy?.frequency === 'monthly' ? 'monthly' : 'weekly';
  const cycleDays: 7 | 30 = chargeFrequency === 'monthly' ? 30 : 7;
  const rateBpsRaw = Number(params.policy?.rateBps ?? 500);
  const chargeRateBps =
    Number.isFinite(rateBpsRaw) && rateBpsRaw >= 0 ? Math.min(10000, Math.round(rateBpsRaw)) : 500;
  const chargePercent = Number((chargeRateBps / 100).toFixed(2));

  const soldYmd = toKarachiYmd(params.soldAt);
  const dueDateYmd = shiftKarachiYmd(soldYmd, graceDays);
  const asOfYmd = toKarachiYmd(params.asOfDate ?? new Date());
  const daysElapsed = Math.max(0, diffKarachiYmdDays(soldYmd, asOfYmd));
  const graceRemainingDays = Math.max(0, graceDays - daysElapsed);
  const overdueDays = Math.max(0, daysElapsed - graceDays);
  const overduePeriods = overdueDays > 0 ? Math.ceil(overdueDays / cycleDays) : 0;

  const isUdhar = !isCancelled && principalRemainingPaisa > 0;
  const isOverdue = isUdhar && overdueDays > 0;

  const calculatedGrossFeePaisa =
    isOverdue && policyEnabled && chargeRateBps > 0 && overduePeriods > 0
      ? Math.round((principalRemainingPaisa * chargeRateBps * overduePeriods) / 10000)
      : 0;

  const udharFeePaidPaisa = Math.max(0, Number(params.udharFeePaidPaisa || 0));
  const udharFeeWaivedPaisa = Math.max(0, Number(params.udharFeeWaivedPaisa || 0));
  const outstandingLateFeePaisa = isCancelled
    ? 0
    : Math.max(0, calculatedGrossFeePaisa - udharFeePaidPaisa - udharFeeWaivedPaisa);
  const totalPayableWithFeePaisa = isCancelled
    ? 0
    : principalRemainingPaisa + outstandingLateFeePaisa;

  return {
    isUdhar,
    netOrderPaisa,
    principalRemainingPaisa,
    policyEnabled,
    graceDays,
    chargeFrequency,
    cycleDays,
    chargeRateBps,
    chargePercent,
    soldYmd,
    dueDateYmd,
    asOfYmd,
    daysElapsed,
    graceRemainingDays,
    overdueDays,
    overduePeriods,
    isOverdue,
    calculatedGrossFeePaisa,
    udharFeePaidPaisa,
    udharFeeWaivedPaisa,
    outstandingLateFeePaisa,
    totalPayableWithFeePaisa,
  };
}
