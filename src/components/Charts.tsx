import React, { useState } from 'react';
import { formatPKR } from '../lib/format.ts';

function getTooltipPositionClass(idx: number, total: number): string {
  if (total <= 2) return idx === 0 ? 'left-0' : 'right-0';
  if (idx <= 1) return 'left-0';
  if (idx >= total - 2) return 'right-0';
  return 'left-1/2 -translate-x-1/2';
}

interface DailyPoint {
  date: string;
  grossPaisa: number;
  returnsPaisa: number;
  netPaisa: number;
}

export const SalesVsReturnsChart: React.FC<{ data: DailyPoint[] }> = ({ data }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div className="py-12 text-center text-sm text-slate-500">
        No daily sales data available yet.
      </div>
    );
  }

  const maxVal = Math.max(
    10000,
    ...data.map((d) => Math.max(d.grossPaisa, d.returnsPaisa))
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>Last 14 Days (Asia/Karachi)</span>
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-600 inline-block" />
            Gross Sales
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-500 inline-block" />
            Returns
          </span>
        </div>
      </div>

      <div className="relative h-52 flex items-end gap-1.5 sm:gap-2 pt-6 pb-6 border-b border-slate-200">
        {data.map((point, idx) => {
          const grossH = Math.max(2, Math.round((point.grossPaisa / maxVal) * 100));
          const retH = point.returnsPaisa > 0 ? Math.max(2, Math.round((point.returnsPaisa / maxVal) * 100)) : 0;
          const shortLabel = point.date.slice(5);

          return (
            <div
              key={point.date}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              onClick={() => setHoveredIdx((prev) => (prev === idx ? null : idx))}
              className="relative flex-1 h-full flex items-end justify-center gap-0.5 group cursor-pointer"
            >
              <div
                style={{ height: `${grossH}%` }}
                className="w-2.5 sm:w-3.5 rounded-t bg-blue-600 group-hover:bg-blue-700 transition-colors"
              />
              {retH > 0 && (
                <div
                  style={{ height: `${retH}%` }}
                  className="w-2 sm:w-3 rounded-t bg-rose-500 group-hover:bg-rose-600 transition-colors"
                />
              )}
              <span className="absolute -bottom-5 text-[10px] font-mono text-slate-400 tabular-nums">
                {idx % 2 === 0 ? shortLabel : ''}
              </span>

              {hoveredIdx === idx && (
                <div
                  className={`absolute -top-2 ${getTooltipPositionClass(
                    idx,
                    data.length
                  )} -translate-y-full z-20 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-md pointer-events-none`}
                >
                  <div className="font-medium text-slate-900">{point.date}</div>
                  <div className="font-mono text-blue-700 tabular-nums">
                    Gross: {formatPKR(point.grossPaisa)}
                  </div>
                  <div className="font-mono text-rose-600 tabular-nums">
                    Returns: {formatPKR(point.returnsPaisa)}
                  </div>
                  <div className="font-mono font-medium text-slate-900 tabular-nums">
                    Net: {formatPKR(point.netPaisa)}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface HorizontalBarItem {
  label: string;
  sublabel?: string;
  valuePaisa: number;
}

export const HorizontalBreakdownChart: React.FC<{
  items: HorizontalBarItem[];
  emptyText?: string;
  barColorClass?: string;
}> = ({ items, emptyText = 'No records in this period.', barColorClass = 'bg-blue-600' }) => {
  if (items.length === 0) {
    return <div className="py-8 text-center text-sm text-slate-500">{emptyText}</div>;
  }

  const maxVal = Math.max(1, ...items.map((i) => i.valuePaisa));

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const pct = Math.max(2, Math.round((item.valuePaisa / maxVal) * 100));
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-800 truncate pr-2">
                {item.label}
                {item.sublabel ? (
                  <span className="text-slate-400 font-normal"> · {item.sublabel}</span>
                ) : null}
              </span>
              <span className="font-mono font-medium text-slate-900 tabular-nums shrink-0">
                {formatPKR(item.valuePaisa)}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
              <div style={{ width: `${pct}%` }} className={`h-full rounded-full ${barColorClass}`} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

// =============================================================================
// PHASE 8 INTERACTIVE CHART COMPONENTS
// =============================================================================

export interface TrendBucketPoint {
  bucket: string;
  grossSalesPaisa: number;
  returnsPaisa: number;
  netSalesPaisa: number;
  orderCount: number;
  returnCount?: number;
}

function formatShortBucketLabel(bucket: string, granularity: string): string {
  if (granularity === 'monthly') return bucket; // YYYY-MM
  return bucket.slice(5); // MM-DD
}

export const SalesTrendChart: React.FC<{
  series: TrendBucketPoint[];
  granularity: 'daily' | 'weekly' | 'monthly';
  emptyText?: string;
}> = ({ series, granularity, emptyText = 'No sales or return transactions in this period.' }) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const hasActivity = series.some((s) => s.grossSalesPaisa > 0 || s.returnsPaisa > 0 || s.orderCount > 0);
  if (series.length === 0 || !hasActivity) {
    return (
      <div className="py-12 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
        {emptyText}
      </div>
    );
  }

  const maxVal = Math.max(
    1000,
    ...series.map((d) => Math.max(d.grossSalesPaisa, d.returnsPaisa, Math.max(0, d.netSalesPaisa)))
  );
  const labelStride = series.length > 20 ? Math.ceil(series.length / 10) : series.length > 10 ? 2 : 1;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>All amounts in PKR · PKT calendar ({granularity})</span>
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-600 inline-block" />
            Gross Sales
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600 inline-block" />
            Net Sales
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-rose-500 inline-block" />
            Returns
          </span>
        </div>
      </div>

      <div className="relative h-56 flex items-end gap-1 pt-8 pb-7 border-b border-slate-200">
        {series.map((point, idx) => {
          const grossPct = point.grossSalesPaisa > 0 ? Math.max(3, Math.round((point.grossSalesPaisa / maxVal) * 100)) : 0;
          const netPct = point.netSalesPaisa > 0 ? Math.max(3, Math.round((point.netSalesPaisa / maxVal) * 100)) : 0;
          const retPct = point.returnsPaisa > 0 ? Math.max(3, Math.round((point.returnsPaisa / maxVal) * 100)) : 0;
          const isFocused = activeIdx === idx;
          const showLabel = idx % labelStride === 0 || idx === series.length - 1;

          return (
            <button
              key={point.bucket}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseLeave={() => setActiveIdx(null)}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx(null)}
              onClick={() => setActiveIdx((prev) => (prev === idx ? null : idx))}
              aria-label={`${point.bucket}: Gross ${formatPKR(point.grossSalesPaisa)}, Returns ${formatPKR(point.returnsPaisa)}, Net ${formatPKR(point.netSalesPaisa)}`}
              className="relative flex-1 min-w-[6px] h-full flex items-end justify-center gap-0.5 rounded-t hover:bg-slate-50/80 focus:outline-none focus:bg-slate-50"
            >
              {grossPct > 0 && (
                <span
                  style={{ height: `${grossPct}%` }}
                  className="w-1.5 sm:w-2.5 rounded-t bg-blue-600 transition-all"
                />
              )}
              {netPct > 0 && (
                <span
                  style={{ height: `${netPct}%` }}
                  className="w-1.5 sm:w-2.5 rounded-t bg-emerald-600 transition-all"
                />
              )}
              {retPct > 0 && (
                <span
                  style={{ height: `${retPct}%` }}
                  className="w-1.5 sm:w-2 rounded-t bg-rose-500 transition-all"
                />
              )}
              {grossPct === 0 && retPct === 0 && (
                <span className="h-[2px] w-full bg-slate-200 rounded" />
              )}

              {showLabel && (
                <span className="absolute -bottom-5 text-[10px] font-mono text-slate-400 tabular-nums whitespace-nowrap">
                  {formatShortBucketLabel(point.bucket, granularity)}
                </span>
              )}

              {isFocused && (
                <div
                  className={`absolute top-0 ${getTooltipPositionClass(
                    idx,
                    series.length
                  )} -translate-y-full z-30 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs shadow-md pointer-events-none`}
                >
                  <div className="font-mono font-semibold text-slate-900">
                    {granularity === 'weekly' ? `Week of ${point.bucket}` : point.bucket}
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums">
                    <div className="text-blue-700">Gross: {formatPKR(point.grossSalesPaisa)}</div>
                    <div className="text-rose-600">Returns: {formatPKR(point.returnsPaisa)}</div>
                    <div className="font-semibold text-emerald-700">
                      Net: {formatPKR(point.netSalesPaisa)}
                    </div>
                    <div className="text-slate-500">Orders: {point.orderCount}</div>
                  </div>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export const OrderVolumeChart: React.FC<{
  series: TrendBucketPoint[];
  granularity: 'daily' | 'weekly' | 'monthly';
  emptyText?: string;
}> = ({ series, granularity, emptyText = 'No completed orders in this period.' }) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const totalOrders = series.reduce((s, p) => s + p.orderCount, 0);

  if (series.length === 0 || totalOrders === 0) {
    return (
      <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
        {emptyText}
      </div>
    );
  }

  const maxCount = Math.max(1, ...series.map((s) => s.orderCount));
  const labelStride = series.length > 16 ? Math.ceil(series.length / 8) : series.length > 8 ? 2 : 1;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>Total Orders: <strong className="font-mono text-slate-800">{totalOrders}</strong></span>
        <span className="font-mono capitalize">{granularity} buckets</span>
      </div>
      <div className="relative h-44 flex items-end gap-1 pt-6 pb-6 border-b border-slate-200">
        {series.map((point, idx) => {
          const pct = point.orderCount > 0 ? Math.max(6, Math.round((point.orderCount / maxCount) * 100)) : 0;
          const showLabel = idx % labelStride === 0 || idx === series.length - 1;
          return (
            <button
              key={point.bucket}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseLeave={() => setActiveIdx(null)}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx(null)}
              onClick={() => setActiveIdx((prev) => (prev === idx ? null : idx))}
              aria-label={`${point.bucket}: ${point.orderCount} order(s)`}
              className="relative flex-1 min-w-[5px] h-full flex items-end justify-center focus:outline-none"
            >
              {pct > 0 ? (
                <span
                  style={{ height: `${pct}%` }}
                  className={`w-full max-w-[18px] rounded-t transition-colors ${
                    activeIdx === idx ? 'bg-slate-900' : 'bg-slate-600'
                  }`}
                />
              ) : (
                <span className="h-[2px] w-full bg-slate-100" />
              )}
              {showLabel && (
                <span className="absolute -bottom-5 text-[10px] font-mono text-slate-400 tabular-nums whitespace-nowrap">
                  {formatShortBucketLabel(point.bucket, granularity)}
                </span>
              )}
              {activeIdx === idx && (
                <div
                  className={`absolute top-0 ${getTooltipPositionClass(
                    idx,
                    series.length
                  )} -translate-y-full z-20 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-md pointer-events-none`}
                >
                  <div className="font-mono font-medium text-slate-900">{point.bucket}</div>
                  <div className="font-mono text-slate-700">{point.orderCount} order(s)</div>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

export interface PaymentMethodMetric {
  method: string;
  netCollectedPaisa: number;
  refundedPaisa?: number;
  transactionCount: number;
  sharePercent: number;
}

const PAYMENT_BAR_COLORS = ['bg-blue-700', 'bg-emerald-600', 'bg-slate-700', 'bg-amber-600', 'bg-indigo-600'];

export const PaymentMethodsChart: React.FC<{
  methods: PaymentMethodMetric[];
  emptyText?: string;
}> = ({ methods, emptyText = 'No payment collections recorded in this period.' }) => {
  if (methods.length === 0 || methods.every((m) => m.netCollectedPaisa === 0 && (m.refundedPaisa || 0) === 0)) {
    return (
      <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
        {emptyText}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Stacked distribution bar */}
      <div className="h-3 w-full rounded-full bg-slate-100 overflow-hidden flex">
        {methods.map((m, idx) =>
          m.sharePercent > 0 ? (
            <div
              key={m.method}
              style={{ width: `${m.sharePercent}%` }}
              className={`${PAYMENT_BAR_COLORS[idx % PAYMENT_BAR_COLORS.length]} h-full`}
              title={`${m.method}: ${m.sharePercent}%`}
            />
          ) : null
        )}
      </div>

      <div className="space-y-3">
        {methods.map((m, idx) => (
          <div key={m.method} className="flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`h-2.5 w-2.5 rounded-sm shrink-0 ${
                  PAYMENT_BAR_COLORS[idx % PAYMENT_BAR_COLORS.length]
                }`}
              />
              <div className="min-w-0">
                <div className="font-medium text-slate-900 truncate">{m.method}</div>
                <div className="text-slate-500">
                  {m.transactionCount} tx · {m.sharePercent}% share
                  {m.refundedPaisa && m.refundedPaisa > 0 ? ` · Refunds ${formatPKR(m.refundedPaisa)}` : ''}
                </div>
              </div>
            </div>
            <div className="font-mono font-semibold text-slate-900 tabular-nums shrink-0">
              {formatPKR(m.netCollectedPaisa)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export interface MetricBarItem {
  label: string;
  sublabel?: string;
  value: number;
}

export const HorizontalMetricChart: React.FC<{
  items: MetricBarItem[];
  valueFormat?: 'currency' | 'units';
  unitSuffix?: string;
  barColorClass?: string;
  emptyText?: string;
}> = ({
  items,
  valueFormat = 'currency',
  unitSuffix = 'units',
  barColorClass = 'bg-blue-600',
  emptyText = 'No records in this period.',
}) => {
  if (items.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
        {emptyText}
      </div>
    );
  }

  const maxVal = Math.max(1, ...items.map((i) => Math.max(0, i.value)));

  return (
    <div className="space-y-3">
      {items.map((item) => {
        const safeVal = Math.max(0, item.value);
        const pct = safeVal > 0 ? Math.max(3, Math.round((safeVal / maxVal) * 100)) : 0;
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-800 truncate">
                {item.label}
                {item.sublabel ? (
                  <span className="text-slate-400 font-normal"> · {item.sublabel}</span>
                ) : null}
              </span>
              <span className="font-mono font-medium text-slate-900 tabular-nums shrink-0">
                {valueFormat === 'currency'
                  ? formatPKR(item.value)
                  : `${item.value.toLocaleString('en-PK')} ${unitSuffix}`}
              </span>
            </div>
            <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
              <div style={{ width: `${pct}%` }} className={`h-full rounded-full ${barColorClass}`} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

export const StockMovementTrendChart: React.FC<{
  data: Array<{ date: string; inboundUnits: number; outboundUnits: number }>;
}> = ({ data }) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
        No stock movement entries recorded during this date range.
      </div>
    );
  }

  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.inboundUnits, d.outboundUnits)));
  const stride = data.length > 16 ? Math.ceil(data.length / 8) : 1;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>Daily Stock Units Flow (PKT)</span>
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600 inline-block" />
            Inbound (+units)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-600 inline-block" />
            Outbound (-units)
          </span>
        </div>
      </div>

      <div className="relative h-48 flex items-end gap-1.5 pt-6 pb-6 border-b border-slate-200">
        {data.map((point, idx) => {
          const inPct = point.inboundUnits > 0 ? Math.max(4, Math.round((point.inboundUnits / maxVal) * 100)) : 0;
          const outPct = point.outboundUnits > 0 ? Math.max(4, Math.round((point.outboundUnits / maxVal) * 100)) : 0;
          const showLabel = idx % stride === 0 || idx === data.length - 1;
          return (
            <button
              key={point.date}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseLeave={() => setActiveIdx(null)}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx(null)}
              onClick={() => setActiveIdx((prev) => (prev === idx ? null : idx))}
              className="relative flex-1 min-w-[8px] h-full flex items-end justify-center gap-0.5 focus:outline-none"
            >
              {inPct > 0 && (
                <span style={{ height: `${inPct}%` }} className="w-2 sm:w-3 rounded-t bg-emerald-600" />
              )}
              {outPct > 0 && (
                <span style={{ height: `${outPct}%` }} className="w-2 sm:w-3 rounded-t bg-amber-600" />
              )}
              {showLabel && (
                <span className="absolute -bottom-5 text-[10px] font-mono text-slate-400 tabular-nums">
                  {point.date.slice(5)}
                </span>
              )}
              {activeIdx === idx && (
                <div
                  className={`absolute top-0 ${getTooltipPositionClass(
                    idx,
                    data.length
                  )} -translate-y-full z-20 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-md pointer-events-none text-left`}
                >
                  <div className="font-mono font-semibold text-slate-900">{point.date}</div>
                  <div className="font-mono text-emerald-700">+{point.inboundUnits} inbound</div>
                  <div className="font-mono text-amber-700">-{point.outboundUnits} outbound</div>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

// =============================================================================
// PHASE 9 FINANCIAL TREND CHART
// =============================================================================

export interface FinancialTrendPoint {
  bucket: string;
  netRevenuePaisa: number;
  cogsPaisa: number;
  operatingExpensesPaisa: number;
  grossProfitPaisa: number;
  netProfitEstimatePaisa: number;
}

export const FinancialTrendChart: React.FC<{
  series: FinancialTrendPoint[];
  granularity: 'daily' | 'weekly' | 'monthly';
  emptyText?: string;
}> = ({ series, granularity, emptyText = 'No financial activity recorded in this period.' }) => {
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const hasActivity = series.some(
    (s) =>
      s.netRevenuePaisa !== 0 ||
      s.cogsPaisa !== 0 ||
      s.operatingExpensesPaisa !== 0 ||
      s.netProfitEstimatePaisa !== 0
  );

  if (series.length === 0 || !hasActivity) {
    return (
      <div className="py-12 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
        {emptyText}
      </div>
    );
  }

  const maxAbs = Math.max(
    1000,
    ...series.map((d) =>
      Math.max(
        Math.abs(d.netRevenuePaisa),
        Math.abs(d.cogsPaisa),
        Math.abs(d.operatingExpensesPaisa),
        Math.abs(d.netProfitEstimatePaisa)
      )
    )
  );
  const labelStride = series.length > 20 ? Math.ceil(series.length / 10) : series.length > 10 ? 2 : 1;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
        <span>Revenue, COGS, Expenses &amp; Est. Net Profit (PKR · {granularity})</span>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-blue-600 inline-block" />
            Net Revenue
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-slate-500 inline-block" />
            Net COGS
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-500 inline-block" />
            Expenses
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-600 inline-block" />
            Est. Net Profit
          </span>
        </div>
      </div>

      <div className="relative h-56 flex items-end gap-1 pt-8 pb-7 border-b border-slate-200">
        {series.map((point, idx) => {
          const revPct =
            point.netRevenuePaisa > 0
              ? Math.max(3, Math.round((point.netRevenuePaisa / maxAbs) * 100))
              : 0;
          const cogsPct =
            point.cogsPaisa > 0 ? Math.max(3, Math.round((point.cogsPaisa / maxAbs) * 100)) : 0;
          const expPct =
            point.operatingExpensesPaisa > 0
              ? Math.max(3, Math.round((point.operatingExpensesPaisa / maxAbs) * 100))
              : 0;
          const netAbsPct =
            point.netProfitEstimatePaisa !== 0
              ? Math.max(3, Math.round((Math.abs(point.netProfitEstimatePaisa) / maxAbs) * 100))
              : 0;
          const isLoss = point.netProfitEstimatePaisa < 0;
          const isFocused = activeIdx === idx;
          const showLabel = idx % labelStride === 0 || idx === series.length - 1;

          return (
            <button
              key={point.bucket}
              type="button"
              onMouseEnter={() => setActiveIdx(idx)}
              onMouseLeave={() => setActiveIdx(null)}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx(null)}
              onClick={() => setActiveIdx((prev) => (prev === idx ? null : idx))}
              aria-label={`${point.bucket}: Revenue ${formatPKR(point.netRevenuePaisa)}, COGS ${formatPKR(point.cogsPaisa)}, Expenses ${formatPKR(point.operatingExpensesPaisa)}, Est. Net ${formatPKR(point.netProfitEstimatePaisa)}`}
              className="relative flex-1 min-w-[8px] h-full flex items-end justify-center gap-0.5 rounded-t hover:bg-slate-50/80 focus:outline-none focus:bg-slate-50"
            >
              {revPct > 0 && (
                <span style={{ height: `${revPct}%` }} className="w-1.5 sm:w-2 rounded-t bg-blue-600" />
              )}
              {cogsPct > 0 && (
                <span style={{ height: `${cogsPct}%` }} className="w-1.5 sm:w-2 rounded-t bg-slate-500" />
              )}
              {expPct > 0 && (
                <span style={{ height: `${expPct}%` }} className="w-1.5 sm:w-2 rounded-t bg-amber-500" />
              )}
              {netAbsPct > 0 && (
                <span
                  style={{ height: `${netAbsPct}%` }}
                  className={`w-1.5 sm:w-2 rounded-t ${isLoss ? 'bg-rose-600' : 'bg-emerald-600'}`}
                />
              )}
              {revPct === 0 && cogsPct === 0 && expPct === 0 && netAbsPct === 0 && (
                <span className="h-[2px] w-full bg-slate-200 rounded" />
              )}

              {showLabel && (
                <span className="absolute -bottom-5 text-[10px] font-mono text-slate-400 tabular-nums whitespace-nowrap">
                  {formatShortBucketLabel(point.bucket, granularity)}
                </span>
              )}

              {isFocused && (
                <div
                  className={`absolute top-0 ${getTooltipPositionClass(
                    idx,
                    series.length
                  )} -translate-y-full z-30 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-xs shadow-md pointer-events-none`}
                >
                  <div className="font-mono font-semibold text-slate-900">
                    {granularity === 'weekly' ? `Week of ${point.bucket}` : point.bucket}
                  </div>
                  <div className="mt-1 space-y-0.5 font-mono tabular-nums">
                    <div className="text-blue-700">Net Revenue: {formatPKR(point.netRevenuePaisa)}</div>
                    <div className="text-slate-600">Net COGS: {formatPKR(point.cogsPaisa)}</div>
                    <div className="text-amber-700">Expenses: {formatPKR(point.operatingExpensesPaisa)}</div>
                    <div
                      className={`font-semibold ${
                        isLoss ? 'text-rose-700' : 'text-emerald-700'
                      }`}
                    >
                      Est. Net: {formatPKR(point.netProfitEstimatePaisa)}
                    </div>
                  </div>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};

