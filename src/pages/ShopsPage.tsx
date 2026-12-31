import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Edit3,
  Eye,
  EyeOff,
  MapPin,
  PauseCircle,
  Plus,
  Search,
  Store,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { useShopScope, type ShopSummaryItem } from '../context/ShopScopeContext.tsx';
import { OwnerPasswordConfirmModal } from '../components/OwnerPasswordConfirmModal.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface ShopDetailResponse {
  id: number;
  code: string;
  name: string;
  status: 'active' | 'inactive' | 'archived';
  isPrimary: boolean;
  city: string | null;
  area: string | null;
  address: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  settings: {
    invoicePrefix?: string;
    returnWindowDays?: number;
    thermalPaperWidth?: string;
    defaultInvoiceLayout?: string;
    currency?: string;
    timezone?: string;
  } | null;
  assignedShopkeepers: Array<{
    id: number;
    username: string;
    fullName: string;
    phone: string | null;
    isActive: boolean;
    lastLoginAt: string | null;
  }>;
  counts: {
    products: number;
    customers: number;
    purchases: number;
    expenses: number;
    shopkeepers: number;
  };
}

type StatusFilter = 'all' | 'active' | 'inactive' | 'archived';

type PendingSensitiveShopAction =
  | { kind: 'deactivate'; shop: ShopSummaryItem }
  | { kind: 'archive'; shop: ShopSummaryItem }
  | { kind: 'delete'; shop: ShopSummaryItem };

export const ShopsPage: React.FC<{ onNavigate?: (path: string) => void }> = ({ onNavigate }) => {
  const { shops, loadingShops, refreshShops, setSelectedShopId, selectedShopId } = useShopScope();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create shop modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [city, setCity] = useState('');
  const [area, setArea] = useState('');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [includeInitialShopkeeper, setIncludeInitialShopkeeper] = useState(false);
  const [skFullName, setSkFullName] = useState('');
  const [skUsername, setSkUsername] = useState('');
  const [skEmail, setSkEmail] = useState('');
  const [skPhone, setSkPhone] = useState('');
  const [skPassword, setSkPassword] = useState('');
  const [showSkPw, setShowSkPw] = useState(false);

  // Edit shop modal state
  const [editTarget, setEditTarget] = useState<ShopSummaryItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editArea, setEditArea] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Password re-auth modal target
  const [pendingSensitive, setPendingSensitive] = useState<PendingSensitiveShopAction | null>(null);

  // Branch details modal state
  const [detailShopSummary, setDetailShopSummary] = useState<ShopSummaryItem | null>(null);
  const [detailData, setDetailData] = useState<ShopDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const openDetailModal = async (shop: ShopSummaryItem) => {
    setDetailShopSummary(shop);
    setDetailData(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const res = await apiFetch<{ shop?: ShopDetailResponse; data?: { shop: ShopDetailResponse } }>(
        `/api/owner/shops/${shop.id}`
      );
      setDetailData(res.shop ?? res.data?.shop ?? null);
    } catch (err: unknown) {
      setDetailError(err instanceof Error ? err.message : 'Failed to load branch details');
    } finally {
      setDetailLoading(false);
    }
  };

  const resetCreateForm = () => {
    setName('');
    setCode('');
    setCity('');
    setArea('');
    setAddress('');
    setPhone('');
    setEmail('');
    setNotes('');
    setIncludeInitialShopkeeper(false);
    setSkFullName('');
    setSkUsername('');
    setSkEmail('');
    setSkPhone('');
    setSkPassword('');
    setShowSkPw(false);
  };

  const openEditModal = (shop: ShopSummaryItem) => {
    setEditTarget(shop);
    setEditName(shop.name);
    setEditCity(shop.city || '');
    setEditArea(shop.area || '');
    setEditAddress(shop.address || '');
    setEditPhone(shop.phone || '');
    setEditEmail(shop.email || '');
    setEditNotes(shop.notes || '');
  };

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      await apiFetch('/api/owner/shops', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          code: code.trim() || null,
          city: city.trim() || null,
          area: area.trim() || null,
          address: address.trim(),
          phone: phone.trim() || null,
          email: email.trim() || null,
          notes: notes.trim() || null,
          initialShopkeeper: includeInitialShopkeeper
            ? {
                fullName: skFullName.trim(),
                username: skUsername.trim(),
                email: skEmail.trim() || null,
                phone: skPhone.trim() || null,
                password: skPassword,
              }
            : null,
        }),
      });
      await refreshShops();
      setNotice(
        includeInitialShopkeeper
          ? `Branch "${name.trim()}" and its Shopkeeper account were created.`
          : `Branch "${name.trim()}" created successfully.`
      );
      resetCreateForm();
      setCreateOpen(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create branch');
    } finally {
      setCreating(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setError(null);
    setNotice(null);
    setSavingEdit(true);
    try {
      await apiFetch(`/api/owner/shops/${editTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          city: editCity.trim() || null,
          area: editArea.trim() || null,
          address: editAddress.trim(),
          phone: editPhone.trim() || null,
          email: editEmail.trim() || '',
          notes: editNotes.trim() || null,
        }),
      });
      await refreshShops();
      setNotice(`Branch "${editName.trim()}" updated.`);
      setEditTarget(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update branch');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleActivateShop = async (shop: ShopSummaryItem) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/owner/shops/${shop.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'active' }),
      });
      await refreshShops();
      setNotice(`${shop.code} · ${shop.name} reactivated.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to activate branch');
    }
  };

  const executeSensitiveAction = async (confirmationToken: string) => {
    if (!pendingSensitive) return;
    setError(null);
    setNotice(null);
    const { kind, shop } = pendingSensitive;

    if (kind === 'delete') {
      await apiFetch(`/api/owner/shops/${shop.id}`, {
        method: 'DELETE',
        headers: { 'X-Owner-Action-Token': confirmationToken },
      });
      if (selectedShopId === shop.id) {
        setSelectedShopId('all');
      }
      await refreshShops();
      setNotice(`Branch ${shop.code} · ${shop.name} deleted.`);
      return;
    }

    const nextStatus = kind === 'archive' ? 'archived' : 'inactive';
    await apiFetch(`/api/owner/shops/${shop.id}`, {
      method: 'PATCH',
      headers: { 'X-Owner-Action-Token': confirmationToken },
      body: JSON.stringify({ status: nextStatus }),
    });
    await refreshShops();
    setNotice(
      kind === 'archive'
        ? `Branch ${shop.code} · ${shop.name} archived and branch shopkeeper sessions revoked.`
        : `Branch ${shop.code} · ${shop.name} deactivated and branch shopkeeper sessions revoked.`
    );
  };

  const filteredShops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return shops.filter((s) => {
      if (statusFilter !== 'all' && s.status !== statusFilter) return false;
      if (q) {
        const hay = `${s.code} ${s.name} ${s.city || ''} ${s.area || ''} ${s.address || ''} ${s.phone || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [shops, statusFilter, search]);

  const metrics = useMemo(() => {
    const activeCount = shops.filter((s) => s.status === 'active').length;
    const totalShopkeepers = shops.reduce((acc, s) => acc + (s.activeSellerCount || 0), 0);
    const combinedNetSales = shops.reduce((acc, s) => acc + (s.netSalesPaisa || 0), 0);
    return {
      total: shops.length,
      active: activeCount,
      shopkeepers: totalShopkeepers,
      netSales: combinedNetSales,
    };
  }, [shops]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">
            Shops & Branch Directory
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Create branches, edit location details, assign shopkeepers, or focus any branch workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            resetCreateForm();
            setCreateOpen(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          New Shop Branch
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700"
        >
          {error}
        </div>
      )}

      {notice && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800">
          {notice}
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Total Branches</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {metrics.total}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            All registered locations
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Active Branches</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-700">
            {metrics.active}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Accepting POS & inventory writes
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Active Shopkeepers</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-900">
            {metrics.shopkeepers}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Assigned branch operators
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium text-slate-500">Combined Net Sales</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-blue-700">
            {formatPKR(metrics.netSales)}
          </div>
          <div className="mt-0.5 text-[11px] text-slate-500">
            Across all registered shops
          </div>
        </div>
      </div>

      {/* Directory Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            {(['all', 'active', 'inactive', 'archived'] as StatusFilter[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setStatusFilter(tab)}
                className={`rounded-md px-3 py-1 text-xs font-medium capitalize transition-colors ${
                  statusFilter === tab
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search code, branch, city..."
              className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Branch</th>
                <th className="px-4 py-3">Location</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Shopkeepers</th>
                <th className="px-4 py-3 text-right">Products</th>
                <th className="px-4 py-3 text-right">Orders</th>
                <th className="px-4 py-3 text-right">Net Sales</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loadingShops && shops.length === 0 ? (
                <TableRowsSkeleton columns={8} rows={4} />
              ) : filteredShops.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-10 text-center text-xs text-slate-500">
                    No shops match the selected filter.
                  </td>
                </tr>
              ) : (
                filteredShops.map((shop) => {
                  const isFocused = selectedShopId === shop.id;
                  return (
                    <tr key={shop.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-blue-700">
                            {shop.code}
                          </span>
                          <span className="font-medium text-slate-900">{shop.name}</span>
                          {shop.isPrimary && (
                            <span className="text-[11px] font-medium text-slate-500">
                              (Primary)
                            </span>
                          )}
                        </div>
                        {shop.phone && (
                          <div className="text-xs text-slate-500 font-mono mt-0.5">
                            {shop.phone}
                            {shop.email ? ` · ${shop.email}` : ''}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600 max-w-[220px]">
                        <div className="flex items-center gap-1 font-medium text-slate-800">
                          <MapPin className="h-3 w-3 text-slate-400 shrink-0" />
                          <span className="truncate">
                            {[shop.area, shop.city].filter(Boolean).join(', ') || '—'}
                          </span>
                        </div>
                        <div className="truncate text-[11px] text-slate-500 mt-0.5">
                          {shop.address}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-xs">
                        <span
                          className={`font-medium capitalize ${
                            shop.status === 'active'
                              ? 'text-emerald-700'
                              : shop.status === 'inactive'
                                ? 'text-amber-700'
                                : 'text-slate-500'
                          }`}
                        >
                          {shop.status}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-xs text-slate-700">
                        {shop.activeSellerCount ?? 0} / {shop.sellerCount ?? 0}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-xs text-slate-700">
                        {shop.activeProductCount ?? 0}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-xs text-slate-700">
                        {shop.orderCount ?? 0}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono tabular-nums text-xs font-semibold text-slate-900">
                        {formatPKR(shop.netSalesPaisa ?? 0)}
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedShopId(shop.id);
                              onNavigate?.('/owner/dashboard');
                            }}
                            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium transition-colors ${
                              isFocused
                                ? 'border-blue-600 bg-blue-50 text-blue-700'
                                : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                            }`}
                          >
                            <ArrowUpRight className="h-3 w-3" />
                            {isFocused ? 'Focused' : 'Open'}
                          </button>
                          <button
                            type="button"
                            onClick={() => openDetailModal(shop)}
                            aria-label={`Details ${shop.name}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                          >
                            <Eye className="h-3 w-3" />
                            Details
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(shop)}
                            aria-label={`Edit ${shop.name}`}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                          >
                            <Edit3 className="h-3 w-3" />
                            Edit
                          </button>
                          {shop.status !== 'active' ? (
                            <button
                              type="button"
                              onClick={() => handleActivateShop(shop)}
                              className="inline-flex items-center gap-1 rounded border border-emerald-200 px-2 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-50"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              Activate
                            </button>
                          ) : (
                            !shop.isPrimary && (
                              <button
                                type="button"
                                onClick={() => setPendingSensitive({ kind: 'deactivate', shop })}
                                className="inline-flex items-center gap-1 rounded border border-amber-200 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-50"
                              >
                                <PauseCircle className="h-3 w-3" />
                                Deactivate
                              </button>
                            )
                          )}
                          {shop.status !== 'archived' && !shop.isPrimary && (
                            <button
                              type="button"
                              onClick={() => setPendingSensitive({ kind: 'archive', shop })}
                              aria-label={`Archive ${shop.name}`}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100"
                            >
                              <Archive className="h-3 w-3" />
                            </button>
                          )}
                          {!shop.isPrimary && (shop.orderCount ?? 0) === 0 && (
                            <button
                              type="button"
                              onClick={() => setPendingSensitive({ kind: 'delete', shop })}
                              aria-label={`Delete ${shop.name}`}
                              className="inline-flex items-center gap-1 rounded border border-rose-200 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Shop Modal */}
      {createOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Create New Shop Branch"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4"
        >
          <form
            onSubmit={handleCreateShop}
            className="w-full max-w-xl max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-xl space-y-4"
          >
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-blue-200 bg-blue-50 text-blue-700">
                  <Store className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="font-display text-base font-semibold text-slate-900">
                    Create New Shop Branch
                  </h3>
                  <p className="text-xs text-slate-500">
                    Automatically initializes isolated inventory, defaults, and branch numbering.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Branch Name <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Hyderabad Latifabad Branch"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Code (auto if blank)
                </label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="SHP002"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Hyderabad"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Area / Locality
                </label>
                <input
                  type="text"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                  placeholder="e.g. Unit 7 Latifabad"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Street Address <span className="text-rose-600">*</span>
              </label>
              <input
                type="text"
                required
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Shop #12, Auto Bhan Road, Hyderabad"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+92 300 0000000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Branch Contact Email (Receipts only — NOT login)
                </label>
                <input
                  type="email"
                  autoComplete="off"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="hyd@velacore.pk"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional branch notes"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="border-t border-slate-200 pt-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeInitialShopkeeper}
                  onChange={(e) => setIncludeInitialShopkeeper(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <Users className="h-3.5 w-3.5 text-slate-500" />
                Also create an initial Shopkeeper login for this branch
              </label>

              {includeInitialShopkeeper && (
                <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                  <p className="text-[11px] text-slate-600">
                    Only this <strong>Username</strong> or <strong>Shopkeeper Login Email</strong> below can sign in to this branch (never the Branch Contact Email above).
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Shopkeeper Full Name <span className="text-rose-600">*</span>
                      </label>
                      <input
                        type="text"
                        required={includeInitialShopkeeper}
                        autoComplete="off"
                        value={skFullName}
                        onChange={(e) => setSkFullName(e.target.value)}
                        placeholder="e.g. Kamran Ali"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Login Username <span className="text-rose-600">*</span>
                      </label>
                      <input
                        type="text"
                        required={includeInitialShopkeeper}
                        autoComplete="off"
                        value={skUsername}
                        onChange={(e) => setSkUsername(e.target.value)}
                        placeholder="kamran_hyd"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Shopkeeper Login Email (unique, optional)
                      </label>
                      <input
                        type="email"
                        autoComplete="off"
                        value={skEmail}
                        onChange={(e) => setSkEmail(e.target.value)}
                        placeholder="kamran@velacore.pk"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Phone (optional)
                      </label>
                      <input
                        type="text"
                        autoComplete="off"
                        value={skPhone}
                        onChange={(e) => setSkPhone(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Initial Temporary Password <span className="text-rose-600">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type={showSkPw ? 'text' : 'password'}
                        required={includeInitialShopkeeper}
                        autoComplete="new-password"
                        minLength={8}
                        value={skPassword}
                        onChange={(e) => setSkPassword(e.target.value)}
                        placeholder="Min 8 chars, upper, lower & digit/symbol"
                        className="w-full rounded-lg border border-slate-300 bg-white pl-3 pr-10 py-1.5 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSkPw((v) => !v)}
                        className="absolute right-2.5 top-1.5 text-slate-400 hover:text-slate-600 p-0.5"
                      >
                        {showSkPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {creating ? 'Creating Branch...' : 'Create Branch'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Shop Modal */}
      {editTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Edit ${editTarget.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4"
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-xl space-y-4"
          >
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2">
                <Building2 className="h-4 w-4 text-blue-700" />
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Edit Branch — {editTarget.code}
                </h3>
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
              <label className="block text-xs font-medium text-slate-700 mb-1">Branch Name</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={editCity}
                  onChange={(e) => setEditCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Area</label>
                <input
                  type="text"
                  value={editArea}
                  onChange={(e) => setEditArea(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
              <input
                type="text"
                required
                value={editAddress}
                onChange={(e) => setEditAddress(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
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

      {/* Branch Details Modal */}
      {detailShopSummary && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Branch Details — ${detailShopSummary.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4"
        >
          <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-blue-200 bg-blue-50 text-blue-700 shrink-0">
                  <Store className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-blue-700">
                      {detailShopSummary.code}
                    </span>
                    <h3 className="font-display text-base font-semibold text-slate-900">
                      {detailData?.name ?? detailShopSummary.name}
                    </h3>
                    {detailShopSummary.isPrimary && (
                      <span className="text-[11px] font-medium text-slate-500">(Primary)</span>
                    )}
                    <span
                      className={`text-xs font-semibold capitalize ${
                        detailShopSummary.status === 'active'
                          ? 'text-emerald-700'
                          : detailShopSummary.status === 'inactive'
                            ? 'text-amber-700'
                            : 'text-slate-500'
                      }`}
                    >
                      · {detailShopSummary.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {[detailData?.area ?? detailShopSummary.area, detailData?.city ?? detailShopSummary.city]
                      .filter(Boolean)
                      .join(', ') || 'Branch location details'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close branch details"
                onClick={() => {
                  setDetailShopSummary(null);
                  setDetailData(null);
                  setDetailError(null);
                }}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs text-rose-700">
                {detailError}
              </div>
            )}

            {detailLoading ? (
              <div className="py-8 text-center text-xs text-slate-500">
                Loading branch details, staff, and configuration...
              </div>
            ) : detailData ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 text-xs">
                  <div>
                    <div className="text-slate-500">Street Address</div>
                    <div className="font-medium text-slate-900 mt-0.5">{detailData.address}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Contact</div>
                    <div className="font-mono text-slate-900 mt-0.5">
                      {detailData.phone || '—'}
                      {detailData.email ? ` · ${detailData.email}` : ''}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Invoice Prefix &amp; Layout</div>
                    <div className="font-mono text-slate-900 mt-0.5">
                      {detailData.settings?.invoicePrefix || 'INV'} ·{' '}
                      {detailData.settings?.thermalPaperWidth || '80mm'} ·{' '}
                      <span className="capitalize">{detailData.settings?.defaultInvoiceLayout || 'classic'}</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Return Window &amp; Locale</div>
                    <div className="font-mono text-slate-900 mt-0.5">
                      {detailData.settings?.returnWindowDays ?? 7} days · {detailData.settings?.currency || 'PKR'} (
                      {detailData.settings?.timezone || 'Asia/Karachi'})
                    </div>
                  </div>
                  {detailData.notes && (
                    <div className="sm:col-span-2">
                      <div className="text-slate-500">Branch Notes</div>
                      <div className="text-slate-800 mt-0.5">{detailData.notes}</div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <div className="text-slate-500">Products</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                      {detailData.counts.products}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <div className="text-slate-500">Customers</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                      {detailData.counts.customers}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <div className="text-slate-500">Purchases</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                      {detailData.counts.purchases}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <div className="text-slate-500">Expenses</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-slate-900">
                      {detailData.counts.expenses}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-2.5">
                    <div className="text-slate-500">Period Net Sales</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-blue-700">
                      {formatPKR(detailShopSummary.netSalesPaisa ?? 0)}
                    </div>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 overflow-hidden">
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-800">
                      Assigned Shopkeepers ({detailData.assignedShopkeepers.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedShopId(detailData.id);
                        setDetailShopSummary(null);
                        onNavigate?.('/owner/sellers');
                      }}
                      className="text-xs font-medium text-blue-700 hover:underline"
                    >
                      Manage Shopkeepers
                    </button>
                  </div>
                  {detailData.assignedShopkeepers.length === 0 ? (
                    <div className="px-3.5 py-4 text-xs text-slate-500 text-center">
                      No shopkeepers assigned to this branch yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs">
                      {detailData.assignedShopkeepers.map((sk) => (
                        <div key={sk.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-medium text-slate-900">{sk.fullName}</span>
                            <span className="font-mono text-slate-500 ml-1.5">@{sk.username}</span>
                            {sk.phone && (
                              <span className="font-mono text-slate-500 ml-2">· {sk.phone}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className={sk.isActive ? 'text-emerald-700 font-medium' : 'text-rose-700 font-medium'}>
                              {sk.isActive ? 'Active' : 'Deactivated'}
                            </span>
                            {sk.lastLoginAt && (
                              <span className="text-[11px] font-mono text-slate-400 hidden sm:inline">
                                Last: {formatDateTimeKarachi(sk.lastLoginAt)}
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedShopId(detailData.id);
                        setDetailShopSummary(null);
                        onNavigate?.('/owner/dashboard');
                      }}
                      className="rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
                    >
                      Open Branch Dashboard
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedShopId(detailData.id);
                        setDetailShopSummary(null);
                        onNavigate?.('/owner/activity-logs');
                      }}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Branch Activity Logs
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedShopId(detailData.id);
                        setDetailShopSummary(null);
                        onNavigate?.('/owner/reports');
                      }}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Branch Reports
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailShopSummary;
                      setDetailShopSummary(null);
                      openEditModal(target);
                    }}
                    className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Edit Profile
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Owner Re-Auth Confirmation Modal */}
      <OwnerPasswordConfirmModal
        open={Boolean(pendingSensitive)}
        title={
          pendingSensitive?.kind === 'delete'
            ? `Delete Branch ${pendingSensitive.shop.code}?`
            : pendingSensitive?.kind === 'archive'
              ? `Archive Branch ${pendingSensitive.shop.code}?`
              : `Deactivate Branch ${pendingSensitive?.shop.code || ''}?`
        }
        description={
          pendingSensitive?.kind === 'delete'
            ? `Permanently delete unused branch "${pendingSensitive.shop.name}". Shops with existing business history cannot be deleted.`
            : pendingSensitive?.kind === 'archive'
              ? `Archiving "${pendingSensitive.shop.name}" locks all writes and immediately revokes active sessions for shopkeepers assigned to this branch.`
              : `Deactivating "${pendingSensitive?.shop.name || ''}" pauses operations and immediately revokes active sessions for shopkeepers assigned to this branch.`
        }
        actionLabel={
          pendingSensitive?.kind === 'delete'
            ? 'Delete Branch'
            : pendingSensitive?.kind === 'archive'
              ? 'Archive Branch'
              : 'Deactivate Branch'
        }
        actionType={
          pendingSensitive?.kind === 'delete'
            ? 'delete'
            : pendingSensitive?.kind === 'archive'
              ? 'archive'
              : 'shop_manage'
        }
        entityType="shop"
        entityId={pendingSensitive?.shop.id ?? null}
        shopId={pendingSensitive?.shop.id ?? null}
        onClose={() => setPendingSensitive(null)}
        onConfirm={executeSensitiveAction}
      />
    </div>
  );
};
