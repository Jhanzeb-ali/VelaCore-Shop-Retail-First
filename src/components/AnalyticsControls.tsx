import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle, RefreshCw } from 'lucide-react';
import { formatPKR } from '../lib/format.ts';

export type AnalyticsPreset =
  | 'today'
  | 'yesterday'
  | 'last7days'
  | 'last30days'
  | 'this_week'
  | 'previous_week'
  | 'this_month'
  | 'previous_month'
  | 'this_year'
  | 'previous_year'
  | 'custom';

export const DATE_PRESET_OPTIONS: Array<{ value: AnalyticsPreset; label: string }> = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'last7days', label: 'Last 7 Days' },
  { value: 'last30days', label: 'Last 30 Days' },
  { value: 'this_week', label: 'This Week' },
  { value: 'previous_week', label: 'Previous Week' },
  { value: 'this_month', label: 'This Month' },
  { value: 'previous_month', label: 'Previous Month' },
  { value: 'this_year', label: 'This Year' },
  { value: 'previous_year', label: 'Previous Year' },
  { value: 'custom', label: 'Custom Range' },
];

export interface PeriodComparisonData {
  previousValue: number;
  delta: number;
  percentChange: number | null;
  trend: 'up' | 'down' | 'flat' | 'unavailable';
}

export const PeriodComparisonNote: React.FC<{
  comparison?: PeriodComparisonData;
  formatType?: 'currency' | 'integer';
  invertColors?: boolean;
}> = ({ comparison, formatType = 'currency', invertColors = false }) => {
  if (!comparison) return null;

  if (comparison.trend === 'unavailable' || comparison.percentChange === null) {
    return (
      <div className="mt-1 text-[11px] text-slate-400 font-mono tabular-nums">
        No prior baseline ({formatType === 'currency' ? formatPKR(comparison.previousValue) : comparison.previousValue})
      </div>
    );
  }

  const isPositive = comparison.delta > 0;
  const isNegative = comparison.delta < 0;
  let toneClass = 'text-slate-500';
  if (isPositive) toneClass = invertColors ? 'text-rose-700' : 'text-emerald-700';
  if (isNegative) toneClass = invertColors ? 'text-emerald-700' : 'text-rose-700';

  const sign = comparison.percentChange > 0 ? '+' : '';
  const prevFormatted =
    formatType === 'currency'
      ? formatPKR(comparison.previousValue)
      : comparison.previousValue.toLocaleString('en-PK');

  return (
    <div className={`mt-1 text-[11px] font-mono tabular-nums ${toneClass}`}>
      {sign}
      {comparison.percentChange}% vs prior ({prevFormatted})
    </div>
  );
};

export const MetricHelpIcon: React.FC<{ text: string }> = ({ text }) => {
  const [open, setOpen] = useState(false);
  const [align, setAlign] = useState<'center' | 'left' | 'right'>('center');
  const wrapRef = useRef<HTMLSpanElement | null>(null);

  const updateAlign = () => {
    const el = wrapRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const halfWidth = 120;
    if (rect.left < halfWidth) {
      setAlign('left');
    } else if (window.innerWidth - rect.right < halfWidth) {
      setAlign('right');
    } else {
      setAlign('center');
    }
  };

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onEsc);
    };
  }, [open]);

  const alignClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  return (
    <span
      ref={wrapRef}
      onMouseEnter={updateAlign}
      className="relative group inline-flex items-center ml-1 align-middle"
    >
      <button
        type="button"
        aria-label={text}
        aria-expanded={open}
        onFocus={updateAlign}
        onClick={(e) => {
          e.stopPropagation();
          updateAlign();
          setOpen((prev) => !prev);
        }}
        className="text-slate-400 hover:text-slate-600 focus:outline-none focus:text-blue-700"
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>
      <span
        className={`pointer-events-none ${
          open ? 'visible' : 'invisible group-hover:visible group-focus-within:visible'
        } absolute bottom-full ${alignClass} mb-1.5 z-40 w-56 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-[11px] font-normal leading-snug text-slate-700 shadow-md text-left`}
      >
        {text}
      </span>
    </span>
  );
};

export const DatePresetSelector: React.FC<{
  preset: AnalyticsPreset;
  start: string;
  end: string;
  onPresetChange: (p: AnalyticsPreset) => void;
  onStartChange: (val: string) => void;
  onEndChange: (val: string) => void;
  onRefresh?: () => void;
  loading?: boolean;
}> = ({
  preset,
  start,
  end,
  onPresetChange,
  onStartChange,
  onEndChange,
  onRefresh,
  loading,
}) => {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label="Date range preset"
        value={preset}
        onChange={(e) => onPresetChange(e.target.value as AnalyticsPreset)}
        className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none"
      >
        {DATE_PRESET_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>

      {preset === 'custom' && (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="date"
            aria-label="Custom start date"
            value={start}
            onChange={(e) => onStartChange(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-blue-600 focus:outline-none"
          />
          <span className="text-xs text-slate-400">to</span>
          <input
            type="date"
            aria-label="Custom end date"
            value={end}
            onChange={(e) => onEndChange(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-800 focus:border-blue-600 focus:outline-none"
          />
        </div>
      )}

      {onRefresh && (
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      )}
    </div>
  );
};
