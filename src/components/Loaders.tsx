import React from 'react';
import { Loader2 } from 'lucide-react';

/**
 * Slim compositor-only progress bar displayed along the top of the main content viewport
 * during Next.js route transitions while the sidebar & header remain stationary.
 */
export const RouteProgressBar: React.FC<{ active: boolean }> = ({ active }) => {
  if (!active) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading section"
      aria-valuetext="Loading"
      className="no-print pointer-events-none sticky top-0 left-0 right-0 z-40 h-0.5 w-full overflow-hidden bg-blue-100/80 dark:bg-slate-800"
    >
      <div className="h-full w-1/3 rounded-r-full bg-blue-700 dark:bg-blue-500 velacore-route-progress" />
    </div>
  );
};

/**
 * Compact inline spinner for buttons, modals, dropdowns, and small async drawers
 * where a full skeleton would feel heavy or jarring.
 */
export const InlineLoader: React.FC<{
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
}> = ({ label = 'Loading...', size = 'md', className = '' }) => {
  const iconCls = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';
  const textCls = size === 'sm' ? 'text-xs' : 'text-sm';
  return (
    <div
      role="status"
      aria-live="polite"
      className={`inline-flex items-center justify-center gap-2 text-slate-500 ${textCls} ${className}`}
    >
      <Loader2 className={`${iconCls} animate-spin text-blue-700 shrink-0`} />
      {label ? <span>{label}</span> : null}
    </div>
  );
};

/**
 * Reusable single skeleton bar matching neutral SaaS surfaces.
 */
export const SkeletonBlock: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div
    aria-hidden="true"
    className={`animate-pulse rounded-md bg-slate-200/75 dark:bg-slate-800 ${className}`}
  />
);

/**
 * KPI card grid skeleton matching VelaCore 4-column metric strips.
 */
export const KpiGridSkeleton: React.FC<{ count?: number; columnsClass?: string }> = ({
  count = 4,
  columnsClass = 'grid-cols-2 lg:grid-cols-4',
}) => (
  <div className={`grid ${columnsClass} gap-4`} aria-hidden="true">
    {Array.from({ length: count }).map((_, i) => (
      <div
        key={i}
        className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <SkeletonBlock className="h-3 w-24" />
          <SkeletonBlock className="h-4 w-4 rounded" />
        </div>
        <SkeletonBlock className="h-6 w-28" />
        <SkeletonBlock className="h-3 w-20" />
      </div>
    ))}
  </div>
);

/**
 * Table body skeleton rows rendered inside an existing <tbody> so table headers
 * stay crisp and column alignment never jumps when data resolves.
 */
export const TableRowsSkeleton: React.FC<{
  columns: number;
  rows?: number;
}> = ({ columns, rows = 6 }) => (
  <>
    {Array.from({ length: rows }).map((_, rowIdx) => (
      <tr key={rowIdx} aria-hidden="true" className="h-11">
        {Array.from({ length: columns }).map((__, colIdx) => {
          const widthCls =
            colIdx === 0
              ? 'w-28'
              : colIdx === columns - 1
              ? 'w-16 ml-auto'
              : colIdx % 2 === 0
              ? 'w-24'
              : 'w-20';
          return (
            <td key={colIdx} className="px-4 py-3">
              <SkeletonBlock className={`h-3.5 ${widthCls}`} />
            </td>
          );
        })}
      </tr>
    ))}
  </>
);

/**
 * Mobile stacked card skeleton for responsive card lists alongside desktop tables.
 */
export const MobileCardsSkeleton: React.FC<{ count?: number }> = ({ count = 4 }) => (
  <div className="space-y-3" aria-hidden="true">
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <SkeletonBlock className="h-10 w-10 rounded-lg shrink-0" />
            <div className="space-y-1.5">
              <SkeletonBlock className="h-4 w-36" />
              <SkeletonBlock className="h-3 w-20" />
            </div>
          </div>
          <SkeletonBlock className="h-4 w-16" />
        </div>
        <div className="flex items-center justify-between pt-2 border-t border-slate-100">
          <SkeletonBlock className="h-3 w-24" />
          <SkeletonBlock className="h-6 w-16 rounded-lg" />
        </div>
      </div>
    ))}
  </div>
);

/**
 * Full table + toolbar skeleton when an entire section mounts into a loading state.
 */
export const TableSectionSkeleton: React.FC<{
  rows?: number;
  columns?: number;
  showKpis?: boolean;
}> = ({ rows = 6, columns = 5, showKpis = false }) => (
  <div className="space-y-5" role="status" aria-label="Loading data">
    {showKpis ? <KpiGridSkeleton count={4} /> : null}
    <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <SkeletonBlock className="h-9 w-56 rounded-lg" />
        <SkeletonBlock className="h-9 w-28 rounded-lg" />
      </div>
      <SkeletonBlock className="h-9 w-32 rounded-lg" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 flex items-center justify-between gap-4">
        {Array.from({ length: columns }).map((_, idx) => (
          <SkeletonBlock key={idx} className="h-3 w-20" />
        ))}
      </div>
      <div className="divide-y divide-slate-100">
        {Array.from({ length: rows }).map((_, rIdx) => (
          <div key={rIdx} className="px-5 py-3.5 flex items-center justify-between gap-4">
            {Array.from({ length: columns }).map((__, cIdx) => (
              <SkeletonBlock
                key={cIdx}
                className={`h-3.5 ${cIdx === 0 ? 'w-32' : cIdx === columns - 1 ? 'w-16' : 'w-20'}`}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  </div>
);

/**
 * Dashboard & analytics skeleton matching filter toolbar, KPI grid, and chart + activity split.
 */
export const DashboardSkeleton: React.FC<{ kpiCount?: number }> = ({ kpiCount = 8 }) => (
  <div className="space-y-6" role="status" aria-label="Loading dashboard">
    <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <SkeletonBlock className="h-8 w-20 rounded-lg" />
        <SkeletonBlock className="h-8 w-24 rounded-lg" />
        <SkeletonBlock className="h-8 w-24 rounded-lg" />
        <SkeletonBlock className="h-8 w-28 rounded-lg" />
      </div>
      <div className="flex items-center gap-2">
        <SkeletonBlock className="h-8 w-28 rounded-lg" />
        <SkeletonBlock className="h-8 w-24 rounded-lg" />
      </div>
    </div>

    <KpiGridSkeleton count={kpiCount} columnsClass="grid-cols-2 md:grid-cols-4" />

    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="space-y-1.5">
            <SkeletonBlock className="h-4 w-40" />
            <SkeletonBlock className="h-3 w-56" />
          </div>
          <SkeletonBlock className="h-7 w-28 rounded-lg" />
        </div>
        <SkeletonBlock className="h-60 w-full rounded-lg" />
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5">
        <SkeletonBlock className="h-4 w-36" />
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0">
            <div className="space-y-1.5">
              <SkeletonBlock className="h-3.5 w-32" />
              <SkeletonBlock className="h-2.5 w-20" />
            </div>
            <SkeletonBlock className="h-4 w-16" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

/**
 * Detail & record profile skeleton (Orders, Invoices, Purchases, Customers, Suppliers, Products, Returns).
 */
export const DetailPageSkeleton: React.FC = () => (
  <div className="space-y-6" role="status" aria-label="Loading details">
    <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
      <div className="space-y-2">
        <SkeletonBlock className="h-3 w-24" />
        <SkeletonBlock className="h-6 w-56" />
        <SkeletonBlock className="h-3.5 w-72" />
      </div>
      <div className="flex items-center gap-2.5">
        <SkeletonBlock className="h-9 w-24 rounded-lg" />
        <SkeletonBlock className="h-9 w-28 rounded-lg" />
      </div>
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <SkeletonBlock className="h-4 w-36" />
        <div className="divide-y divide-slate-100">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div key={idx} className="py-3 flex items-center justify-between gap-4">
              <div className="space-y-1.5">
                <SkeletonBlock className="h-3.5 w-44" />
                <SkeletonBlock className="h-3 w-24" />
              </div>
              <SkeletonBlock className="h-4 w-20" />
            </div>
          ))}
        </div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <SkeletonBlock className="h-4 w-32" />
        {Array.from({ length: 5 }).map((_, idx) => (
          <div key={idx} className="flex items-center justify-between py-1.5">
            <SkeletonBlock className="h-3 w-24" />
            <SkeletonBlock className="h-3.5 w-20" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

/**
 * Settings / Form hub skeleton matching tabbed configuration workspaces.
 */
export const SettingsPanelSkeleton: React.FC = () => (
  <div className="space-y-6" role="status" aria-label="Loading settings">
    <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-wrap items-center justify-between gap-4">
      <div className="space-y-2">
        <SkeletonBlock className="h-5 w-64" />
        <SkeletonBlock className="h-3 w-80" />
      </div>
      <SkeletonBlock className="h-9 w-28 rounded-lg" />
    </div>
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
      <div className="flex flex-wrap gap-2 pb-3 border-b border-slate-100">
        {Array.from({ length: 5 }).map((_, i) => (
          <SkeletonBlock key={i} className="h-8 w-28 rounded-lg" />
        ))}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <SkeletonBlock className="h-3 w-28" />
            <SkeletonBlock className="h-10 w-full rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

/**
 * Content-area skeleton rendered by Next.js `loading.tsx` inside `<main>` while
 * the persistent Sidebar and Header stay mounted.
 */
export const WorkspaceContentSkeleton: React.FC = () => (
  <div className="space-y-6" role="status" aria-label="Loading section">
    <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <SkeletonBlock className="h-8 w-44 rounded-lg" />
        <SkeletonBlock className="h-8 w-28 rounded-lg" />
      </div>
      <SkeletonBlock className="h-8 w-24 rounded-lg" />
    </div>
    <KpiGridSkeleton count={4} />
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
      <SkeletonBlock className="h-4 w-40" />
      <div className="divide-y divide-slate-100">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="py-3 flex items-center justify-between gap-4">
            <SkeletonBlock className="h-3.5 w-48" />
            <SkeletonBlock className="h-3.5 w-24" />
            <SkeletonBlock className="h-3.5 w-20" />
          </div>
        ))}
      </div>
    </div>
  </div>
);
