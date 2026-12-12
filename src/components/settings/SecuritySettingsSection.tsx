import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../../lib/api.ts';
import { formatDateTimeKarachi } from '../../lib/format.ts';
import type { SecurityOverviewResponse } from './types.ts';

interface SecuritySettingsSectionProps {
  sessionTimeoutMinutes: string;
  setSessionTimeoutMinutes: (v: string) => void;
  maxLoginAttempts: string;
  setMaxLoginAttempts: (v: string) => void;
  savingPolicy: boolean;
  onSavePolicy: (e: React.FormEvent) => void;
  onNavigate: (path: string) => void;
}

export const SecuritySettingsSection: React.FC<SecuritySettingsSectionProps> = ({
  sessionTimeoutMinutes,
  setSessionTimeoutMinutes,
  maxLoginAttempts,
  setMaxLoginAttempts,
  savingPolicy,
  onSavePolicy,
  onNavigate,
}) => {
  const [data, setData] = useState<SecurityOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<number | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);

  const loadSecurity = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<SecurityOverviewResponse>('/api/owner/security');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load security overview');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSecurity();
  }, [loadSecurity]);

  const handleRevokeSession = async (sessionId: number, isCurrent: boolean) => {
    if (isCurrent) {
      setError('Use Sign Out in the sidebar to end your own active session.');
      return;
    }
    setBusySessionId(sessionId);
    setError(null);
    setActionMsg(null);
    try {
      await apiFetch('/api/owner/security/revoke-session', {
        method: 'POST',
        body: JSON.stringify({ sessionId }),
      });
      setActionMsg(`Session #${sessionId} revoked immediately.`);
      await loadSecurity();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to revoke session');
    } finally {
      setBusySessionId(null);
    }
  };

  const handleLogoutAllOthers = async () => {
    setRevokingAll(true);
    setError(null);
    setActionMsg(null);
    try {
      const res = await apiFetch<{ revokedCount: number }>('/api/owner/security/logout-all', {
        method: 'POST',
      });
      setActionMsg(
        res.revokedCount > 0
          ? `Revoked ${res.revokedCount} other active session(s) across Owner and Seller devices.`
          : 'No other active sessions were open.'
      );
      await loadSecurity();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to log out other sessions');
    } finally {
      setRevokingAll(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {actionMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{actionMsg}</span>
        </div>
      )}

      {/* Session & Lockout Policy Form */}
      <form
        onSubmit={onSavePolicy}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Authentication &amp; Session Policy
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Applies to newly issued HttpOnly sessions and password login lockout enforcement.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigate('/owner/account/password')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Change My Password
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/owner/sellers')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Manage Sellers &amp; Resets
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Session Timeout (minutes)
            </label>
            <input
              type="number"
              min={30}
              max={1440}
              required
              value={sessionTimeoutMinutes}
              onChange={(e) => setSessionTimeoutMinutes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Allowed range: 30 to 1,440 minutes (24 hours). Default: 720 min (12 hours).
            </p>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Max Failed Login Attempts Before Lockout
            </label>
            <input
              type="number"
              min={3}
              max={10}
              required
              value={maxLoginAttempts}
              onChange={(e) => setMaxLoginAttempts(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Allowed range: 3 to 10 attempts before 15-minute account cooldown activates.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs">
          <div className="flex items-center gap-2 text-slate-700">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>HttpOnly + SameSite=None + Secure Cookies</span>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>Argon2id + SHA-256 Token Storage</span>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>Origin / CSRF Enforcement Enabled</span>
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={savingPolicy}
            className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            {savingPolicy ? 'Saving Policy...' : 'Save Security Policy'}
          </button>
        </div>
      </form>

      {/* Active Sessions */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Active Staff Sessions ({data?.summary.activeSessionsCount ?? 0})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Inspect live devices and revoke any compromised or idle session instantly.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={loadSecurity}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleLogoutAllOthers}
              disabled={revokingAll || loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" />
              {revokingAll ? 'Revoking...' : 'Log Out All Other Sessions'}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">User &amp; Role</th>
                <th className="py-2 pr-3 font-medium">IP / Client</th>
                <th className="py-2 pr-3 font-medium">Last Activity</th>
                <th className="py-2 pr-3 font-medium">Expires</th>
                <th className="py-2 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    Loading active sessions...
                  </td>
                </tr>
              ) : (data?.sessions || []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    No active database sessions found.
                  </td>
                </tr>
              ) : (
                data!.sessions.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-slate-900">
                        {s.fullName}{' '}
                        {s.isCurrent && (
                          <span className="ml-1.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                            Current
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        @{s.username} · {s.role}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-mono text-slate-700">{s.ipAddress || 'Unknown IP'}</div>
                      <div className="text-[11px] text-slate-400 truncate max-w-[220px]">
                        {s.userAgent || 'API / Browser Client'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-slate-600 tabular-nums">
                      {formatDateTimeKarachi(s.lastActivityAt)}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-600 tabular-nums">
                      {formatDateTimeKarachi(s.expiresAt)}
                    </td>
                    <td className="py-2.5 text-right">
                      {s.isCurrent ? (
                        <span className="text-[11px] text-slate-400">Active tab</span>
                      ) : (
                        <button
                          type="button"
                          disabled={busySessionId === s.id}
                          onClick={() => handleRevokeSession(s.id, s.isCurrent)}
                          className="inline-flex items-center gap-1 rounded border border-rose-200 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                          {busySessionId === s.id ? 'Revoking...' : 'Revoke'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Staff Login Status & Recent Security Audit Events */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Staff Account Lockout &amp; Last Login Activity
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-2 font-medium">Staff</th>
                  <th className="py-2 pr-2 font-medium">Status</th>
                  <th className="py-2 font-medium">Last Login</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.userAccounts || []).map((u) => {
                  const locked = u.lockedUntil && new Date(u.lockedUntil) > new Date();
                  return (
                    <tr key={u.id}>
                      <td className="py-2 pr-2">
                        <div className="font-medium text-slate-900">{u.fullName}</div>
                        <div className="text-[11px] text-slate-500">
                          @{u.username} · {u.role}
                        </div>
                      </td>
                      <td className="py-2 pr-2">
                        {!u.isActive ? (
                          <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                            Deactivated
                          </span>
                        ) : locked ? (
                          <span className="inline-flex items-center gap-1 rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                            <ShieldAlert className="h-3 w-3" /> Locked
                          </span>
                        ) : u.mustChangePassword ? (
                          <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                            Password Reset Pending
                          </span>
                        ) : (
                          <span className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                            Active ({u.failedLoginAttempts} fails)
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-slate-600 tabular-nums">
                        {u.lastLoginAt ? formatDateTimeKarachi(u.lastLoginAt) : 'Never'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Recent Security &amp; Configuration Events
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('/owner/activity-logs')}
              className="text-xs font-medium text-blue-700 hover:underline"
            >
              Full Audit Trail
            </button>
          </div>
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {(data?.recentSecurityLogs || []).map((log) => (
              <div
                key={log.id}
                className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono font-medium text-slate-900 truncate">{log.action}</div>
                  <div className="text-[11px] text-slate-500">
                    {log.userName || 'System'} · {log.ipAddress || 'local'}
                  </div>
                </div>
                <div className="text-[11px] text-slate-400 whitespace-nowrap tabular-nums">
                  {formatDateTimeKarachi(log.createdAt)}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
