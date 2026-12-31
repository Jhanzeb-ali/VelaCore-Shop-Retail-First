import React, { useEffect, useState } from 'react';
import {
  Archive,
  Edit3,
  Eye,
  EyeOff,
  KeyRound,
  Search,
  Store,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { OwnerPasswordConfirmModal } from '../components/OwnerPasswordConfirmModal.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface ShopkeeperRow {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  role: string;
  assignedShopId: number | null;
  assignedShopCode: string | null;
  assignedShopName: string | null;
  assignedShopStatus: string | null;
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

interface ShopkeeperDetail extends ShopkeeperRow {
  passwordUpdatedAt: string | null;
  activeSessionCount: number;
}

type PendingSensitiveShopkeeperAction =
  | { kind: 'deactivate'; shopkeeper: ShopkeeperRow }
  | { kind: 'archive'; shopkeeper: ShopkeeperRow }
  | { kind: 'reset_password'; shopkeeper: ShopkeeperRow; newPassword: string };

export const SellersPage: React.FC = () => {
  const { activeShops, shops, selectedShopId } = useShopScope();

  const [shopkeepers, setShopkeepers] = useState<ShopkeeperRow[]>([]);
  const [search, setSearch] = useState('');
  const [shopFilter, setShopFilter] = useState<string>(
    typeof selectedShopId === 'number' ? String(selectedShopId) : 'all'
  );

  // Create form state
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [assignedShopId, setAssignedShopId] = useState<string>('');
  const [password, setPassword] = useState('');
  const [showCreatePw, setShowCreatePw] = useState(false);

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Password reset draft modal
  const [resetTarget, setResetTarget] = useState<ShopkeeperRow | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [showResetPw, setShowResetPw] = useState(false);

  // Edit shopkeeper modal
  const [editTarget, setEditTarget] = useState<ShopkeeperRow | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAssignedShopId, setEditAssignedShopId] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Detail modal
  const [detailTarget, setDetailTarget] = useState<ShopkeeperDetail | null>(null);

  // Owner password confirmation modal
  const [pendingSensitive, setPendingSensitive] =
    useState<PendingSensitiveShopkeeperAction | null>(null);

  useEffect(() => {
    if (!assignedShopId) {
      if (typeof selectedShopId === 'number' && activeShops.some((s) => s.id === selectedShopId)) {
        setAssignedShopId(String(selectedShopId));
      } else if (activeShops.length > 0) {
        setAssignedShopId(String(activeShops[0].id));
      }
    }
  }, [activeShops, selectedShopId, assignedShopId]);

  const load = async (query = search, branch = shopFilter) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set('q', query.trim());
      if (branch && branch !== 'all') params.set('shopId', branch);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiFetch<{ sellers: ShopkeeperRow[] }>(`/api/owner/sellers${qs}`);
      setShopkeepers(res.sellers);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load shopkeeper accounts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(search, shopFilter);
  }, [shopFilter]);

  const handleCreateShopkeeper = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const parsedShopId = Number(assignedShopId);
    if (!parsedShopId || parsedShopId <= 0) {
      setError('Select an active shop branch to assign to this Shopkeeper.');
      return;
    }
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
          assignedShopId: parsedShopId,
        }),
      });
      setFullName('');
      setUsername('');
      setEmail('');
      setPhone('');
      setPassword('');
      setNotice(
        'Shopkeeper account created. They will be prompted to set a personal password on first sign-in.'
      );
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create shopkeeper account');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReactivate = async (sk: ShopkeeperRow) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/owner/sellers/${sk.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: true }),
      });
      setNotice(`@${sk.username} reactivated.`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to activate shopkeeper');
    }
  };

  const handleResetSubmitStep1 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    if (newPassword.length < 8) {
      setError('Temporary password must be at least 8 characters.');
      return;
    }
    const target = resetTarget;
    const pw = newPassword;
    setResetTarget(null);
    setNewPassword('');
    setPendingSensitive({ kind: 'reset_password', shopkeeper: target, newPassword: pw });
  };

  const openEditModal = (sk: ShopkeeperRow) => {
    setEditTarget(sk);
    setEditFullName(sk.fullName);
    setEditPhone(sk.phone || '');
    setEditAssignedShopId(
      sk.assignedShopId ? String(sk.assignedShopId) : activeShops[0] ? String(activeShops[0].id) : ''
    );
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setError(null);
    setNotice(null);
    setSavingEdit(true);
    try {
      await apiFetch(`/api/owner/sellers/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: editFullName.trim(),
          phone: editPhone.trim() || null,
          assignedShopId: Number(editAssignedShopId) || undefined,
        }),
      });
      setEditTarget(null);
      setNotice(`Shopkeeper @${editTarget.username} updated.`);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update shopkeeper');
    } finally {
      setSavingEdit(false);
    }
  };

  const executeSensitiveAction = async (confirmationToken: string) => {
    if (!pendingSensitive) return;
    setError(null);
    setNotice(null);
    const { kind, shopkeeper } = pendingSensitive;

    if (kind === 'reset_password') {
      await apiFetch(`/api/owner/sellers/${shopkeeper.id}/reset-password`, {
        method: 'POST',
        headers: { 'X-Owner-Action-Token': confirmationToken },
        body: JSON.stringify({ newPassword: pendingSensitive.newPassword }),
      });
      setNotice(
        `Temporary password updated for @${shopkeeper.username}. All active sessions were revoked.`
      );
      await load();
      return;
    }

    if (kind === 'archive') {
      await apiFetch(`/api/owner/sellers/${shopkeeper.id}`, {
        method: 'PATCH',
        headers: { 'X-Owner-Action-Token': confirmationToken },
        body: JSON.stringify({ isArchived: true }),
      });
      setNotice(`@${shopkeeper.username} archived and sessions revoked.`);
      await load();
      return;
    }

    await apiFetch(`/api/owner/sellers/${shopkeeper.id}`, {
      method: 'PATCH',
      headers: { 'X-Owner-Action-Token': confirmationToken },
      body: JSON.stringify({ isActive: false }),
    });
    setNotice(`@${shopkeeper.username} deactivated and active sessions revoked.`);
    await load();
  };

  const openDetail = async (id: number) => {
    try {
      const res = await apiFetch<{ seller: ShopkeeperDetail }>(`/api/owner/sellers/${id}`);
      setDetailTarget(res.seller);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load shopkeeper details');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <form
        onSubmit={handleCreateShopkeeper}
        autoComplete="off"
        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            Create Shopkeeper Account
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Assign a branch and temporary password. The shopkeeper must set a personal password on
            first sign-in.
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
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Assigned Shop Branch <span className="text-rose-600">*</span>
          </label>
          <select
            required
            value={assignedShopId}
            onChange={(e) => setAssignedShopId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="">Select active branch...</option>
            {activeShops.map((shop) => (
              <option key={shop.id} value={String(shop.id)}>
                {shop.code} · {shop.name}
                {shop.city ? ` (${shop.city})` : ''}
              </option>
            ))}
          </select>
        </div>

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
              autoComplete="new-password"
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
          disabled={submitting || activeShops.length === 0}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
        >
          <UserPlus className="h-4 w-4" />
          {submitting ? 'Creating...' : 'Create Shopkeeper Account'}
        </button>
      </form>

      <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-display text-sm font-semibold text-slate-900">
            Staff & Shopkeeper Accounts ({shopkeepers.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <select
              aria-label="Filter by branch"
              value={shopFilter}
              onChange={(e) => setShopFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Branches</option>
              {shops.map((shop) => (
                <option key={shop.id} value={String(shop.id)}>
                  {shop.code} · {shop.name}
                </option>
              ))}
            </select>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void load(search, shopFilter);
              }}
              className="relative flex-1 sm:w-52"
            >
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search shopkeepers..."
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
              />
            </form>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Account</th>
                <th className="px-4 py-3">Branch</th>
                <th className="px-4 py-3">Role & Status</th>
                <th className="px-4 py-3 text-right">Orders</th>
                <th className="px-4 py-3 text-right">Gross Sales</th>
                <th className="px-4 py-3 text-right">Returns</th>
                <th className="px-5 py-3 text-right">Manage</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={7} rows={4} />
              ) : shopkeepers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-8 text-center text-slate-500 text-xs">
                    No matching accounts found.
                  </td>
                </tr>
              ) : (
                shopkeepers.map((s) => (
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
                      {s.role === 'owner' ? (
                        <span className="text-slate-500">All Branches</span>
                      ) : s.assignedShopName ? (
                        <div>
                          <div className="font-mono font-medium text-slate-800">
                            {s.assignedShopCode}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-[140px]">
                            {s.assignedShopName}
                          </div>
                        </div>
                      ) : (
                        <span className="text-amber-700">Unassigned</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium text-slate-800">
                        {s.role === 'owner' ? 'Owner' : 'Shopkeeper'}
                      </div>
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
                    <td className="px-5 py-3 text-right space-x-1.5 whitespace-nowrap">
                      {s.role !== 'owner' && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditModal(s)}
                            aria-label={`Edit ${s.fullName}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                          >
                            <Edit3 className="h-3 w-3" />
                            Edit
                          </button>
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
                          {s.isActive ? (
                            <button
                              type="button"
                              onClick={() =>
                                setPendingSensitive({ kind: 'deactivate', shopkeeper: s })
                              }
                              className="text-xs font-medium text-amber-700 hover:underline"
                            >
                              Deactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleReactivate(s)}
                              className="text-xs font-medium text-emerald-700 hover:underline"
                            >
                              Activate
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setPendingSensitive({ kind: 'archive', shopkeeper: s })}
                            aria-label={`Archive ${s.fullName}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-500 hover:bg-slate-100"
                          >
                            <Archive className="h-3 w-3" />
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

      {/* Edit Shopkeeper Modal */}
      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Edit Shopkeeper — @{editTarget.username}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Update profile details or reassign to another active branch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={editFullName}
                onChange={(e) => setEditFullName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
              <input
                type="text"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Assigned Branch
              </label>
              <select
                required
                value={editAssignedShopId}
                onChange={(e) => setEditAssignedShopId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {activeShops.map((shop) => (
                  <option key={shop.id} value={String(shop.id)}>
                    {shop.code} · {shop.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Password Reset Entry Modal (triggers OwnerPasswordConfirmModal) */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleResetSubmitStep1}
            className="w-full max-w-sm max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg"
          >
            <h3 className="font-display text-base font-semibold text-slate-900">
              Reset Temporary Password — {resetTarget.fullName}
            </h3>
            <p className="text-xs text-slate-500">
              This revokes all active sessions for @{resetTarget.username} and requires a password
              change on their next sign-in.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                New Temporary Password
              </label>
              <div className="relative">
                <input
                  type={showResetPw ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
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
                Continue to Owner Auth
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Detail Modal */}
      {detailTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg">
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
                    @{detailTarget.username} · {detailTarget.role === 'owner' ? 'Owner' : 'Shopkeeper'}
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
                <div className="text-slate-400">Assigned Branch</div>
                <div className="font-medium text-slate-800 inline-flex items-center gap-1">
                  <Store className="h-3 w-3 text-slate-400" />
                  {detailTarget.role === 'owner'
                    ? 'All Branches'
                    : detailTarget.assignedShopName
                      ? `${detailTarget.assignedShopCode} · ${detailTarget.assignedShopName}`
                      : 'Unassigned'}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Status</div>
                <div className="font-medium text-slate-800">
                  {detailTarget.isActive ? 'Active' : 'Deactivated'} ({detailTarget.activeSessionCount}{' '}
                  sessions)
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

      {/* Owner Password Re-Auth Confirmation Modal */}
      <OwnerPasswordConfirmModal
        open={Boolean(pendingSensitive)}
        title={
          pendingSensitive?.kind === 'reset_password'
            ? `Reset Password for @${pendingSensitive.shopkeeper.username}`
            : pendingSensitive?.kind === 'archive'
              ? `Archive Shopkeeper @${pendingSensitive.shopkeeper.username}?`
              : `Deactivate Shopkeeper @${pendingSensitive?.shopkeeper.username || ''}?`
        }
        description={
          pendingSensitive?.kind === 'reset_password'
            ? 'Enter your Owner password to apply the new temporary password and revoke all active sessions for this Shopkeeper.'
            : pendingSensitive?.kind === 'archive'
              ? 'Archiving permanently disables sign-in and revokes all active sessions for this Shopkeeper.'
              : 'Deactivating prevents sign-in and immediately revokes all active sessions for this Shopkeeper.'
        }
        actionLabel={
          pendingSensitive?.kind === 'reset_password'
            ? 'Confirm Password Reset'
            : pendingSensitive?.kind === 'archive'
              ? 'Archive Shopkeeper'
              : 'Deactivate Shopkeeper'
        }
        actionType={pendingSensitive?.kind === 'archive' ? 'archive' : 'user_manage'}
        entityType="user"
        entityId={pendingSensitive?.shopkeeper.id ?? null}
        shopId={pendingSensitive?.shopkeeper.assignedShopId ?? null}
        onClose={() => setPendingSensitive(null)}
        onConfirm={executeSensitiveAction}
      />
    </div>
  );
};
