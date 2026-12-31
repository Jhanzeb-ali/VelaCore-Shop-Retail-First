import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  CheckCircle2,
  Info,
  ShieldAlert,
  Sliders,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi } from '../lib/format.ts';
import {
  NOTIFICATION_TYPE_LABELS,
  type NotificationSeverity,
  type NotificationType,
} from '../shared/catalog.ts';
import { InlineLoader } from './Loaders.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';

export interface NotificationRecord {
  id: number;
  recipientUserId: number;
  title: string;
  message: string;
  notificationType: NotificationType | string;
  severity: NotificationSeverity | string;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  actionUrl: string | null;
  metadataJson: Record<string, unknown> | null;
  isRead: boolean;
  readAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

interface NotificationBellProps {
  isOwner: boolean;
  currentPath: string;
  onNavigate: (path: string) => void;
}

const SEVERITY_ACCENT: Record<string, string> = {
  critical: 'text-rose-600 bg-rose-50 border-rose-200',
  warning: 'text-amber-600 bg-amber-50 border-amber-200',
  success: 'text-emerald-600 bg-emerald-50 border-emerald-200',
  info: 'text-blue-600 bg-blue-50 border-blue-200',
};

function SeverityIcon({ severity }: { severity: string }) {
  if (severity === 'critical') return <ShieldAlert className="h-4 w-4 text-rose-600 shrink-0" />;
  if (severity === 'warning') return <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />;
  if (severity === 'success') return <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />;
  return <Info className="h-4 w-4 text-blue-600 shrink-0" />;
}

export const NotificationBell: React.FC<NotificationBellProps> = ({
  isOwner,
  currentPath,
  onNavigate,
}) => {
  const { scopeVersion } = useShopScope();
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const loadUnreadCount = useCallback(async () => {
    try {
      const res = await apiFetch<{ unreadCount: number }>('/api/notifications/unread-count');
      setUnreadCount(Number(res.unreadCount || 0));
    } catch {
      // Non-fatal background check
    }
  }, []);

  const loadPreview = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await apiFetch<{
        notifications: NotificationRecord[];
        unreadCount: number;
      }>('/api/notifications?page=1&pageSize=8');
      setItems(res.notifications || []);
      setUnreadCount(Number(res.unreadCount || 0));
    } catch {
      // Keep existing state on transient errors
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadUnreadCount();
    if (open) {
      void loadPreview();
    }
  }, [currentPath, scopeVersion, loadUnreadCount, loadPreview, open]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadUnreadCount();
      }
    }, 45_000);

    const onFocus = () => void loadUnreadCount();
    const onExternalUpdate = () => {
      void loadUnreadCount();
      if (open) {
        void loadPreview();
      }
    };

    window.addEventListener('focus', onFocus);
    window.addEventListener('velacore:notifications-updated', onExternalUpdate);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('velacore:notifications-updated', onExternalUpdate);
    };
  }, [loadUnreadCount, loadPreview, open]);

  useEffect(() => {
    if (!open) return;
    void loadPreview();

    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open, loadPreview]);

  const handleMarkSingleRead = async (
    e: React.MouseEvent,
    notif: NotificationRecord
  ) => {
    e.stopPropagation();
    if (notif.isRead) return;
    try {
      const res = await apiFetch<{ unreadCount: number }>(`/api/notifications/${notif.id}/read`, {
        method: 'PATCH',
        body: JSON.stringify({ isRead: true }),
      });
      setItems((prev) =>
        prev.map((item) =>
          item.id === notif.id ? { ...item, isRead: true, readAt: new Date().toISOString() } : item
        )
      );
      setUnreadCount(Number(res.unreadCount || 0));
      window.dispatchEvent(new Event('velacore:notifications-updated'));
    } catch {
      // Ignore transient error
    }
  };

  const handleRowClick = async (notif: NotificationRecord) => {
    if (!notif.isRead) {
      try {
        const res = await apiFetch<{ unreadCount: number }>(`/api/notifications/${notif.id}/read`, {
          method: 'PATCH',
          body: JSON.stringify({ isRead: true }),
        });
        setUnreadCount(Number(res.unreadCount || 0));
        window.dispatchEvent(new Event('velacore:notifications-updated'));
      } catch {
        // Proceed with navigation even if mark read fails
      }
    }
    setOpen(false);
    const defaultListPath = isOwner ? '/owner/notifications' : '/seller/notifications';
    const targetUrl =
      notif.actionUrl && notif.actionUrl.startsWith('/') && (!notif.actionUrl.startsWith('/owner') || isOwner)
        ? notif.actionUrl
        : defaultListPath;
    onNavigate(targetUrl);
  };

  const handleMarkAllRead = async () => {
    setMarkingAll(true);
    try {
      await apiFetch('/api/notifications/mark-all-read', { method: 'POST' });
      setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
      window.dispatchEvent(new Event('velacore:notifications-updated'));
    } catch {
      // Ignore transient error
    } finally {
      setMarkingAll(false);
    }
  };

  const notificationsPath = isOwner ? '/owner/notifications' : '/seller/notifications';
  const settingsPath = isOwner ? '/owner/automation' : '/seller/settings/notifications';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Open notifications"
        aria-expanded={open}
        className="relative inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-2 text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-md bg-rose-600 text-white text-[10px] font-semibold font-mono tabular-nums flex items-center justify-center leading-none border border-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setOpen(false)}
            className="sm:hidden fixed inset-0 bg-slate-900/25 z-40"
          />
          <div
            role="dialog"
            aria-label="Notifications"
            className="fixed inset-x-3 top-14 z-50 sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-2 w-auto sm:w-[390px] sm:max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden flex flex-col max-h-[calc(100dvh-6.25rem)] sm:max-h-[min(520px,calc(100vh-5.5rem))]"
          >
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 bg-slate-50">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">Notifications</div>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {unreadCount > 0 ? `${unreadCount} unread alert${unreadCount === 1 ? '' : 's'}` : 'All caught up'}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {unreadCount > 0 && (
                  <button
                    type="button"
                    disabled={markingAll}
                    onClick={handleMarkAllRead}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
                  >
                    <CheckCheck className="h-3.5 w-3.5 text-blue-700" />
                    {markingAll ? 'Marking...' : 'Mark all read'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close notifications"
                  className="sm:hidden inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-slate-100">
              {loadingList && items.length === 0 ? (
                <InlineLoader label="Loading notifications..." size="sm" className="w-full py-8" />
              ) : items.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <Bell className="h-6 w-6 text-slate-300 mx-auto mb-2" />
                  <div className="text-xs font-medium text-slate-700">No notifications yet</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    Shop alerts and operational updates appear here.
                  </div>
                </div>
              ) : (
                items.map((notif) => {
                  const badgeClass = SEVERITY_ACCENT[notif.severity] || SEVERITY_ACCENT.info;
                  const typeLabel =
                    NOTIFICATION_TYPE_LABELS[notif.notificationType as NotificationType] ||
                    notif.notificationType;

                  return (
                    <div
                      key={notif.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleRowClick(notif)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void handleRowClick(notif);
                        }
                      }}
                      className={`w-full text-left px-3.5 sm:px-4 py-3 transition-colors cursor-pointer ${
                        notif.isRead ? 'bg-white hover:bg-slate-50' : 'bg-blue-50/40 hover:bg-blue-50/70'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <div className={`mt-0.5 rounded-md border p-1.5 shrink-0 ${badgeClass}`}>
                          <SeverityIcon severity={notif.severity} />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-start justify-between gap-2">
                            <div className="text-xs font-semibold text-slate-900 leading-snug break-words min-w-0">
                              {notif.title}
                            </div>
                            {!notif.isRead && (
                              <button
                                type="button"
                                onClick={(e) => void handleMarkSingleRead(e, notif)}
                                title="Mark as read"
                                className="shrink-0 inline-flex items-center gap-0.5 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-100"
                              >
                                <Check className="h-3 w-3" />
                                Read
                              </button>
                            )}
                          </div>
                          <p className="mt-1 text-[11px] text-slate-600 line-clamp-2 leading-relaxed break-words">
                            {notif.message}
                          </p>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
                            <span className="font-medium text-slate-500 truncate min-w-0">
                              {typeLabel}
                            </span>
                            <span className="tabular-nums shrink-0">
                              {formatDateTimeKarachi(notif.createdAt)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-200 bg-slate-50 text-xs">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onNavigate(notificationsPath);
                }}
                className="font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
              >
                View All Notifications
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onNavigate(settingsPath);
                }}
                className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                <Sliders className="h-3.5 w-3.5" />
                {isOwner ? 'Automation' : 'Preferences'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
