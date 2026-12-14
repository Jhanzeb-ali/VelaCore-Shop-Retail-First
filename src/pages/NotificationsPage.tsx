import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Info,
  Search,
  ShieldAlert,
  Sliders,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi } from '../lib/format.ts';
import { SkeletonBlock } from '../components/Loaders.tsx';
import {
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_TYPE_LABELS,
  NOTIFICATION_TYPES,
  SELLER_PERMITTED_NOTIFICATION_TYPES,
  type NotificationType,
} from '../shared/catalog.ts';
import type { NotificationRecord } from '../components/NotificationBell.tsx';

interface NotificationsPageProps {
  onNavigate: (path: string) => void;
}

interface PaginationMeta {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const SEVERITY_BADGE: Record<string, string> = {
  critical: 'border-rose-200 bg-rose-50 text-rose-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  info: 'border-blue-200 bg-blue-50 text-blue-700',
};

function SeverityGlyph({ severity }: { severity: string }) {
  if (severity === 'critical') return <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0" />;
  if (severity === 'warning') return <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />;
  if (severity === 'success') return <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />;
  return <Info className="h-4 w-4 text-blue-600 shrink-0" />;
}

export const NotificationsPage: React.FC<NotificationsPageProps> = ({ onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';

  const permittedTypes: readonly NotificationType[] = isOwner
    ? NOTIFICATION_TYPES
    : SELLER_PERMITTED_NOTIFICATION_TYPES;

  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [readFilter, setReadFilter] = useState<'all' | 'unread' | 'read'>('all');
  const [severityFilter, setSeverityFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pagination, setPagination] = useState<PaginationMeta>({
    total: 0,
    page: 1,
    pageSize: 20,
    totalPages: 1,
  });

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        type: typeFilter,
        isRead: readFilter,
        severity: severityFilter,
        page: String(page),
        pageSize: '20',
      });
      if (appliedSearch.trim()) {
        qs.set('q', appliedSearch.trim());
      }
      const res = await apiFetch<{
        notifications: NotificationRecord[];
        unreadCount: number;
        pagination: PaginationMeta;
      }>(`/api/notifications?${qs.toString()}`);

      setRows(res.notifications || []);
      setUnreadCount(Number(res.unreadCount || 0));
      setPagination(res.pagination || { total: 0, page: 1, pageSize: 20, totalPages: 1 });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load notifications');
    } finally {
      setLoading(false);
    }
  }, [typeFilter, readFilter, severityFilter, appliedSearch, page]);

  useEffect(() => {
    void fetchNotifications();
  }, [fetchNotifications]);

  const handleToggleRead = async (notif: NotificationRecord, nextRead: boolean) => {
    setError(null);
    try {
      const res = await apiFetch<{ notification: NotificationRecord; unreadCount: number }>(
        `/api/notifications/${notif.id}/read`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isRead: nextRead }),
        }
      );
      setRows((prev) => prev.map((r) => (r.id === notif.id ? res.notification : r)));
      setUnreadCount(Number(res.unreadCount || 0));
      window.dispatchEvent(new Event('velacore:notifications-updated'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update read status');
    }
  };

  const handleMarkAllRead = async () => {
    setBusyAction(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiFetch<{ updatedCount: number }>('/api/notifications/mark-all-read', {
        method: 'POST',
      });
      setFeedback(
        res.updatedCount > 0
          ? `Marked ${res.updatedCount} notification(s) as read.`
          : 'All notifications were already read.'
      );
      await fetchNotifications();
      window.dispatchEvent(new Event('velacore:notifications-updated'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to mark all as read');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCleanupExpired = async () => {
    setBusyAction(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await apiFetch<{ deletedCount: number }>('/api/notifications/cleanup', {
        method: 'POST',
        body: JSON.stringify({
          mode: 'expired',
          scope: isOwner ? 'global' : 'mine',
        }),
      });
      setFeedback(`Removed ${res.deletedCount} expired notification(s).`);
      await fetchNotifications();
      window.dispatchEvent(new Event('velacore:notifications-updated'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Cleanup failed');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenEntity = async (notif: NotificationRecord) => {
    if (!notif.isRead) {
      await handleToggleRead(notif, true);
    }
    if (notif.actionUrl && (!notif.actionUrl.startsWith('/owner') || isOwner)) {
      onNavigate(notif.actionUrl);
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  };

  return (
    <div className="space-y-5">
      {/* Header Summary & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Notification Center
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            <span className="font-semibold text-slate-800">{unreadCount}</span> unread ·{' '}
            <span className="font-semibold text-slate-800">{pagination.total}</span> matching alert(s)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busyAction || unreadCount === 0}
            onClick={handleMarkAllRead}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <CheckCheck className="h-3.5 w-3.5 text-blue-700" />
            Mark All Read
          </button>
          <button
            type="button"
            disabled={busyAction}
            onClick={handleCleanupExpired}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Trash2 className="h-3.5 w-3.5 text-slate-500" />
            Clean Expired
          </button>
          <button
            type="button"
            onClick={() =>
              onNavigate(isOwner ? '/owner/automation' : '/seller/settings/notifications')
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Sliders className="h-3.5 w-3.5" />
            {isOwner ? 'Rules & Automation' : 'My Preferences'}
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {feedback}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {/* Filter Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Category</label>
            <select
              value={typeFilter}
              onChange={(e) => {
                setTypeFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="all">All Categories</option>
              {permittedTypes.map((t) => (
                <option key={t} value={t}>
                  {NOTIFICATION_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Read Status</label>
            <select
              value={readFilter}
              onChange={(e) => {
                setReadFilter(e.target.value as 'all' | 'unread' | 'read');
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="all">All Statuses</option>
              <option value="unread">Unread Only</option>
              <option value="read">Read Only</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Severity</label>
            <select
              value={severityFilter}
              onChange={(e) => {
                setSeverityFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
            >
              <option value="all">All Severities</option>
              {NOTIFICATION_SEVERITIES.map((sev) => (
                <option key={sev} value={sev}>
                  {sev.charAt(0).toUpperCase() + sev.slice(1)}
                </option>
              ))}
            </select>
          </div>

          <form onSubmit={handleSearchSubmit}>
            <label className="block text-[11px] font-medium text-slate-500 mb-1">Search</label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Title, message, ID..."
                  className="w-full rounded-lg border border-slate-300 pl-8 pr-2.5 py-2 text-xs text-slate-800"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Go
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Notification List */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        {loading ? (
          <div className="divide-y divide-slate-100">
            {Array.from({ length: 5 }).map((_, idx) => (
              <div key={idx} className="p-4 flex items-start justify-between gap-4">
                <div className="space-y-2 flex-1">
                  <SkeletonBlock className="h-4 w-48" />
                  <SkeletonBlock className="h-3 w-full max-w-md" />
                </div>
                <SkeletonBlock className="h-3 w-24 shrink-0" />
              </div>
            ))}
          </div>
        ) : rows.length === 0 ? (
          <div className="p-12 text-center">
            <Bell className="h-8 w-8 text-slate-300 mx-auto mb-2.5" />
            <div className="text-sm font-medium text-slate-800">No matching notifications</div>
            <p className="text-xs text-slate-500 mt-1">
              Try adjusting your filters or check again after shop activity occurs.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {rows.map((notif) => {
              const sevClass = SEVERITY_BADGE[notif.severity] || SEVERITY_BADGE.info;
              const typeLabel =
                NOTIFICATION_TYPE_LABELS[notif.notificationType as NotificationType] ||
                notif.notificationType;
              const hasSafeAction =
                Boolean(notif.actionUrl) &&
                notif.actionUrl!.startsWith('/') &&
                (!notif.actionUrl!.startsWith('/owner') || isOwner);

              return (
                <div
                  key={notif.id}
                  className={`p-4 sm:p-5 transition-colors ${
                    notif.isRead ? 'bg-white' : 'bg-blue-50/35'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className={`mt-0.5 rounded-lg border p-2 ${sevClass}`}>
                        <SeverityGlyph severity={notif.severity} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-semibold text-slate-900">{notif.title}</h3>
                          {!notif.isRead && (
                            <span className="inline-block rounded bg-blue-700 px-1.5 py-0.5 text-[10px] font-medium text-white">
                              Unread
                            </span>
                          )}
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${sevClass}`}
                          >
                            {notif.severity.toUpperCase()}
                          </span>
                          <span className="inline-block rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                            {typeLabel}
                          </span>
                        </div>

                        <p className="mt-1.5 text-xs text-slate-700 leading-relaxed whitespace-pre-line">
                          {notif.message}
                        </p>

                        <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-slate-500 tabular-nums">
                          <span>Created: {formatDateTimeKarachi(notif.createdAt)}</span>
                          {notif.readAt && <span>Read: {formatDateTimeKarachi(notif.readAt)}</span>}
                          {notif.relatedEntityType && notif.relatedEntityId && (
                            <span className="font-mono text-slate-500">
                              Ref: {notif.relatedEntityType} #{notif.relatedEntityId}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 sm:ml-4">
                      {hasSafeAction && (
                        <button
                          type="button"
                          onClick={() => void handleOpenEntity(notif)}
                          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                        >
                          Open
                          <ArrowUpRight className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleToggleRead(notif, !notif.isRead)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Check className="h-3.5 w-3.5 text-slate-500" />
                        {notif.isRead ? 'Mark Unread' : 'Mark Read'}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
