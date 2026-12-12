import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, KeyRound, Search, UserCheck, UserPlus, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';

interface SellerRow {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: string;
  status: string;
  isActive: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  orderCount: number;
  returnCount: number;
  flaggedReturnsCount: number;
  grossSalesPaisa: number;
  returnsPaisa: number;
  netSalesPaisa: number;
}

interface SellerDetail extends SellerRow {
  passwordUpdatedAt: string | null;
  activeSessionCount: number;
}

export const SellersPage: React.FC = () => {
  const [sellers, setSellers] = useState<SellerRow[]>([]);
  const [search, setSearch] = useState('');
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showCreatePw, setShowCreatePw] = useState(false);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Password reset modal
  const [resetTarget, setResetTarget] = useState<SellerRow | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);

  // Seller detail modal
  const [detailTarget, setDetailTarget] = useState<SellerDetail | null>(null);

  const load = async (query = search) => {
    setLoading(true);
    try {
      const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
      const res = await apiFetch<{ sellers: SellerRow[] }>(`/api/owner/sellers${qs}`);
      setSellers(res.sellers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load sellers');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load('');
  }, []);

  const handleCreateSeller = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/owner/sellers', {
        method: 'POST',
        body: JSON.stringify({
          fullName,
          username,
          email: email || null,
          phone: phone || null,
          password,
        }),
      });
      setFullName('');
      setUsername('');
      setEmail('');
      setPhone('');
      setPassword('');
      setNotice('Seller account created. They will be prompted to change their temporary password on first login.');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create seller account');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleActive = async (seller: SellerRow) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/owner/sellers/${seller.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !seller.isActive }),
      });
      setNotice(
        seller.isActive
          ? `@${seller.username} deactivated and active sessions revoked.`
          : `@${seller.username} reactivated.`
      );
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update seller status');
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/owner/sellers/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
      setNotice(
        `Temporary password updated for @${resetTarget.username}. Existing sessions were revoked.`
      );
      setResetTarget(null);
      setNewPassword('');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Password reset failed');
    }
  };

  const openDetail = async (id: number) => {
    try {
      const res = await apiFetch<{ seller: SellerDetail }>(`/api/owner/sellers/${id}`);
      setDetailTarget(res.seller);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load seller details');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <form
        onSubmit={handleCreateSeller}
        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Create Seller Account
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Assign a temporary password. The seller must set a personal password upon first sign-in.
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {notice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {notice}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
          <input
            type="text"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="e.g. Bilal Ahmed"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Username</label>
          <input
            type="text"
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="bilal_pos"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Email (optional)
          </label>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Temporary Password
          </label>
          <div className="relative">
            <input
              type={showCreatePw ? 'text' : 'password'}
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 8 chars, upper, lower & digit/symbol"
              className="w-full rounded-lg border border-slate-300 pl-3 pr-10 py-2 text-sm"
            />
            <button
              type="button"
              onClick={() => setShowCreatePw((v) => !v)}
              aria-label={showCreatePw ? 'Hide temporary password' : 'Show temporary password'}
              className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 p-0.5"
            >
              {showCreatePw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
        >
          <UserPlus className="h-4 w-4" />
          {submitting ? 'Creating...' : 'Create Seller Account'}
        </button>
      </form>

      <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Shop Accounts ({sellers.length})
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              load(search);
            }}
            className="relative w-full sm:w-64"
          >
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search sellers..."
              className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
            />
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Account</th>
                <th className="px-4 py-3">Role & Status</th>
                <th className="px-4 py-3 text-right">Orders</th>
                <th className="px-4 py-3 text-right">Gross Sales</th>
                <th className="px-4 py-3 text-right">Returns</th>
                <th className="px-5 py-3 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-400">
                    Loading accounts...
                  </td>
                </tr>
              ) : sellers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500 text-xs">
                    No matching accounts found.
                  </td>
                </tr>
              ) : (
                sellers.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <button
                        type="button"
                        onClick={() => openDetail(s.id)}
                        className="font-medium text-blue-700 hover:underline text-left"
                      >
                        {s.fullName}
                      </button>
                      <div className="text-xs font-mono text-slate-500">
                        @{s.username} · Created {formatDateKarachi(s.createdAt)}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Last login: {s.lastLoginAt ? formatDateTimeKarachi(s.lastLoginAt) : 'Never'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="capitalize font-medium text-slate-800">{s.role}</div>
                      <div className={s.isActive ? 'text-emerald-700' : 'text-rose-700'}>
                        {s.isActive ? 'Active' : 'Deactivated'}
                      </div>
                      {s.mustChangePassword && (
                        <div className="text-amber-700 font-medium">Temp PW pending</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{s.orderCount}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {formatPKR(s.grossSalesPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-rose-700">
                      {formatPKR(s.returnsPaisa)} ({s.returnCount})
                    </td>
                    <td className="px-5 py-3 text-right space-x-2 whitespace-nowrap">
                      {s.role !== 'owner' && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setResetTarget(s);
                              setNewPassword('');
                            }}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                          >
                            <KeyRound className="h-3 w-3" />
                            Reset PW
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleActive(s)}
                            className="text-xs font-medium text-blue-700 hover:underline"
                          >
                            {s.isActive ? 'Deactivate' : 'Activate'}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-lg"
          >
            <h3 className="font-display text-base font-semibold text-slate-900">
              Reset Temporary Password — {resetTarget.fullName}
            </h3>
            <p className="text-xs text-slate-500">
              This revokes all active sessions for @{resetTarget.username} and requires a password
              change on their next login.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                New Temporary Password
              </label>
              <div className="relative">
                <input
                  type={showResetPw ? 'text' : 'password'}
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 pl-3 pr-10 py-2 text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowResetPw((v) => !v)}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 p-0.5"
                >
                  {showResetPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white"
              >
                Update & Revoke Sessions
              </button>
            </div>
          </form>
        </div>
      )}

      {detailTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 space-y-4 shadow-lg">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700">
                  <UserCheck className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    {detailTarget.fullName}
                  </h3>
                  <div className="text-xs font-mono text-slate-500">
                    @{detailTarget.username} · {detailTarget.role}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs border-y border-slate-100 py-3">
              <div>
                <div className="text-slate-400">Status</div>
                <div className="font-medium text-slate-800">
                  {detailTarget.isActive ? 'Active' : 'Deactivated'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Active Sessions</div>
                <div className="font-mono font-medium text-slate-800">
                  {detailTarget.activeSessionCount}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Created</div>
                <div className="font-mono text-slate-700">
                  {formatDateTimeKarachi(detailTarget.createdAt)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Last Login</div>
                <div className="font-mono text-slate-700">
                  {detailTarget.lastLoginAt ? formatDateTimeKarachi(detailTarget.lastLoginAt) : 'Never'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Email</div>
                <div className="text-slate-700">{detailTarget.email || '—'}</div>
              </div>
              <div>
                <div className="text-slate-400">Phone</div>
                <div className="text-slate-700">{detailTarget.phone || '—'}</div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center bg-slate-50 rounded-lg p-3 text-xs">
              <div>
                <div className="text-slate-500">Orders</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {detailTarget.orderCount}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Gross Sales</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5">
                  {formatPKR(detailTarget.grossSalesPaisa)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Net Sales</div>
                <div className="font-mono font-semibold text-blue-700 mt-0.5">
                  {formatPKR(detailTarget.netSalesPaisa)}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
