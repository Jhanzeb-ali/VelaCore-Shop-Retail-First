import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  BarChart3,
  Download,
  Edit2,
  Plus,
  Power,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { formatDateKarachi, formatPKR } from '../lib/format.ts';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface SupplierRow {
  id: number;
  supplierCode: string | null;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  alternatePhone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  taxRegistrationNumber: string | null;
  notes: string | null;
  status: 'active' | 'inactive' | 'archived';
  purchaseCount: number;
  receivedCount: number;
  draftCount: number;
  totalPurchasedPaisa: number;
  totalPaidPaisa: number;
  outstandingBalancePaisa: number;
  lastPurchaseDate: string | null;
  hasDuplicatePhone?: boolean;
}

interface SuppliersResponse {
  suppliers: SupplierRow[];
  cities: string[];
  summary: {
    totalMatching: number;
    activeCount: number;
    inactiveCount: number;
    withBalanceCount: number;
    totalPurchasedPaisa: number;
    totalPaidPaisa: number;
    totalPayablePaisa: number;
  };
  pagination: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

export const SuppliersPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection } = useTargetWriteShop();

  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [summary, setSummary] = useState<SuppliersResponse['summary'] | null>(null);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 25, totalPages: 1 });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'archived' | 'all'>('all');
  const [cityFilter, setCityFilter] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'has_balance' | 'clear'>('all');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierRow | null>(null);
  const [formCode, setFormCode] = useState('');
  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [alternatePhone, setAlternatePhone] = useState('');
  const [email, setEmail] = useState('');
  const [city, setCity] = useState('');
  const [taxRegistrationNumber, setTaxRegistrationNumber] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Status Confirmation modal
  const [statusTarget, setStatusTarget] = useState<{
    supplier: SupplierRow;
    action: 'activate' | 'deactivate' | 'archive' | 'restore';
  } | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  const buildFilterQs = useCallback(
    (overridePage?: number, overrideSize?: number) => {
      const qs = new URLSearchParams({ status: statusFilter });
      if (search.trim()) qs.set('q', search.trim());
      if (cityFilter) qs.set('city', cityFilter);
      if (balanceFilter !== 'all') qs.set('balanceStatus', balanceFilter);
      qs.set('page', String(overridePage ?? page));
      qs.set('pageSize', String(overrideSize ?? 25));
      return qs.toString();
    },
    [search, statusFilter, cityFilter, balanceFilter, page]
  );

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<SuppliersResponse>(`/api/suppliers?${buildFilterQs()}`);
      setSuppliers(res.suppliers);
      setCities(res.cities || []);
      setSummary(res.summary || null);
      setPagination(res.pagination || { total: res.suppliers.length, page: 1, pageSize: 25, totalPages: 1 });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load suppliers');
    } finally {
      setLoading(false);
    }
  }, [buildFilterQs]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadSuppliers();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadSuppliers]);

  const openCreateModal = () => {
    setEditing(null);
    setFormCode('');
    setName('');
    setContactPerson('');
    setPhone('');
    setAlternatePhone('');
    setEmail('');
    setCity('');
    setTaxRegistrationNumber('');
    setAddress('');
    setNotes('');
    setModalOpen(true);
    setError(null);
  };

  const openEditModal = (s: SupplierRow) => {
    setEditing(s);
    setFormCode(s.supplierCode || '');
    setName(s.name);
    setContactPerson(s.contactPerson || '');
    setPhone(s.phone || '');
    setAlternatePhone(s.alternatePhone || '');
    setEmail(s.email || '');
    setCity(s.city || '');
    setTaxRegistrationNumber(s.taxRegistrationNumber || '');
    setAddress(s.address || '');
    setNotes(s.notes || '');
    setModalOpen(true);
    setError(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (!editing && needsSelection) {
      setError('Please select a target branch before creating a supplier.');
      return;
    }
    setSubmitting(true);
    setError(null);
    setToast(null);
    try {
      const payload = {
        ...(formCode.trim() ? { supplierCode: formCode.trim().toUpperCase() } : {}),
        name: name.trim(),
        contactPerson: contactPerson.trim() || null,
        phone: phone.trim() || null,
        alternatePhone: alternatePhone.trim() || null,
        email: email.trim() || null,
        city: city.trim() || null,
        taxRegistrationNumber: taxRegistrationNumber.trim() || null,
        address: address.trim() || null,
        notes: notes.trim() || null,
      };
      if (editing) {
        await apiFetch(`/api/suppliers/${editing.id}`, {
          method: 'PATCH',
          headers: shopHeaders,
          body: JSON.stringify(payload),
        });
        setToast(`Updated supplier "${name.trim()}".`);
      } else {
        await apiFetch('/api/suppliers', {
          method: 'POST',
          headers: shopHeaders,
          body: JSON.stringify(payload),
        });
        setToast(`Created supplier "${name.trim()}".`);
      }
      setModalOpen(false);
      await loadSuppliers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save supplier');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusConfirm = async () => {
    if (!statusTarget || togglingStatus) return;
    setTogglingStatus(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch(`/api/suppliers/${statusTarget.supplier.id}/${statusTarget.action}`, {
        method: 'POST',
        headers: shopHeaders,
      });
      setToast(
        `Supplier "${statusTarget.supplier.name}" status updated (${statusTarget.action}).`
      );
      setStatusTarget(null);
      await loadSuppliers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update supplier status');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleExportCsv = async (type: 'suppliers' | 'supplier_balances') => {
    setError(null);
    try {
      const qs = new URLSearchParams({ status: statusFilter });
      if (search.trim()) qs.set('q', search.trim());
      if (cityFilter) qs.set('city', cityFilter);
      if (balanceFilter !== 'all') qs.set('balanceStatus', balanceFilter);
      await apiDownload(`/api/exports/${type}?${qs.toString()}`, `velacore-${type}.csv`);
      setToast(`Downloaded ${type.replace('_', ' ')} CSV.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to export supplier CSV');
    }
  };

  return (
    <div className="space-y-4">
      {/* Header Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-lg font-bold text-slate-900">
            Suppliers &amp; Vendor CRM
          </h1>
          <p className="text-xs text-slate-500">
            Manage cosmetic distributors, payable balances, purchase history, and vendor notes
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOwner && (
            <>
              <button
                type="button"
                onClick={() => handleExportCsv('suppliers')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/owner/suppliers/reports')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <BarChart3 className="h-3.5 w-3.5" />
                Supplier Reports
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => onNavigate(`${base}/purchases`)}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Stock Purchases
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Supplier
          </button>
        </div>
      </div>

      {/* Summary KPIs */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Matching Suppliers</div>
            <div className="mt-1 font-mono text-xl font-bold text-slate-900 tabular-nums">
              {summary.totalMatching}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {summary.activeCount} active · {summary.inactiveCount} inactive/archived
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Total Purchased</div>
            <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
              {formatPKR(summary.totalPurchasedPaisa)}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">Received orders</div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Total Paid</div>
            <div className="mt-1 font-mono text-lg font-bold text-emerald-700 tabular-nums">
              {formatPKR(summary.totalPaidPaisa)}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">Settled to vendors</div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Outstanding Payable</div>
            <div className="mt-1 font-mono text-lg font-bold text-amber-700 tabular-nums">
              {formatPKR(summary.totalPayablePaisa)}
            </div>
            <div className="mt-1 text-[11px] text-slate-400">
              {summary.withBalanceCount} supplier(s) due
            </div>
          </div>

          {isOwner && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between">
              <div className="text-xs text-slate-500">Payables Export</div>
              <button
                type="button"
                onClick={() => handleExportCsv('supplier_balances')}
                className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                <Download className="h-3.5 w-3.5" />
                Balances CSV
              </button>
            </div>
          )}
        </div>
      )}

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-center">
        <div className="relative lg:col-span-5">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by supplier name, code, contact person, phone, NTN..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="lg:col-span-3 flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(['all', 'active', 'inactive', 'archived'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => {
                setStatusFilter(st);
                setPage(1);
              }}
              className={`flex-1 px-2 py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {st}
            </button>
          ))}
        </div>

        <div className="lg:col-span-2">
          <select
            aria-label="Filter by city"
            value={cityFilter}
            onChange={(e) => {
              setCityFilter(e.target.value);
              setPage(1);
            }}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="">All Cities</option>
            {cities.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="lg:col-span-2">
          <select
            aria-label="Filter by payable balance"
            value={balanceFilter}
            onChange={(e) => {
              setBalanceFilter(e.target.value as 'all' | 'has_balance' | 'clear');
              setPage(1);
            }}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            <option value="all">All Balances</option>
            <option value="has_balance">With Payable Due</option>
            <option value="clear">Balance Clear</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {toast && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {toast}
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Code</th>
                <th className="px-4 py-3">Supplier &amp; Contact Person</th>
                <th className="px-4 py-3">Phone &amp; City</th>
                <th className="px-4 py-3 text-right">Purchases</th>
                <th className="px-4 py-3 text-right">Total Purchased</th>
                <th className="px-4 py-3 text-right">Total Paid</th>
                <th className="px-4 py-3 text-right">Outstanding Payable</th>
                <th className="px-4 py-3">Last Purchase</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={10} rows={6} />
              ) : suppliers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-5 py-8 text-center text-slate-500">
                    No suppliers match your filter.
                  </td>
                </tr>
              ) : (
                suppliers.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => onNavigate(`${base}/suppliers/${s.id}`)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-700 whitespace-nowrap">
                      {s.supplierCode || `#${s.id}`}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{s.name}</div>
                      <div className="text-xs text-slate-400">
                        {s.contactPerson ? `Attn: ${s.contactPerson}` : s.email || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div className="font-mono">{s.phone || '—'}</div>
                      <div className="text-slate-400">{s.city || '—'}</div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {s.receivedCount}
                      {s.draftCount > 0 ? (
                        <span className="text-xs text-slate-400"> (+{s.draftCount} draft)</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {formatPKR(s.totalPurchasedPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-emerald-700 tabular-nums">
                      {formatPKR(s.totalPaidPaisa)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      <span
                        className={
                          s.outstandingBalancePaisa > 0
                            ? 'text-amber-700 font-semibold'
                            : 'text-slate-600'
                        }
                      >
                        {formatPKR(s.outstandingBalancePaisa)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                      {formatDateKarachi(s.lastPurchaseDate)}
                    </td>
                    <td className="px-4 py-3 text-xs capitalize whitespace-nowrap">
                      <span
                        className={
                          s.status === 'active'
                            ? 'text-emerald-700 font-medium'
                            : s.status === 'inactive'
                            ? 'text-amber-700 font-medium'
                            : 'text-slate-400'
                        }
                      >
                        {s.status}
                      </span>
                    </td>
                    <td
                      className="px-5 py-3 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(s)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <Edit2 className="h-3 w-3" />
                          Edit
                        </button>
                        {s.status === 'active' ? (
                          <>
                            <button
                              type="button"
                              onClick={() => setStatusTarget({ supplier: s, action: 'deactivate' })}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100"
                            >
                              <Power className="h-3 w-3" />
                              Deactivate
                            </button>
                            <button
                              type="button"
                              onClick={() => setStatusTarget({ supplier: s, action: 'archive' })}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                            >
                              <Archive className="h-3 w-3" />
                              Archive
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              setStatusTarget({
                                supplier: s,
                                action: s.status === 'archived' ? 'restore' : 'activate',
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                          >
                            <RotateCcw className="h-3 w-3" />
                            {s.status === 'archived' ? 'Restore' : 'Activate'}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="border-t border-slate-200 px-5 py-3 flex items-center justify-between text-xs text-slate-600">
            <span className="font-mono tabular-nums">
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium hover:bg-slate-50 disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Supplier Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {editing ? `Edit Supplier (${editing.supplierCode || `#${editing.id}`})` : 'Add New Supplier'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!editing && (
              <TargetShopBanner
                compact
                label="Supplier Branch"
                overrideShopId={overrideShopId}
                setOverrideShopId={setOverrideShopId}
              />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Supplier Code
                </label>
                <input
                  type="text"
                  value={formCode}
                  onChange={(e) => setFormCode(e.target.value)}
                  placeholder="Auto (SUP-...)"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Supplier / Company Name *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Al-Noor Cosmetics Distributors"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Contact Person
                </label>
                <input
                  type="text"
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="Sales representative name"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  NTN / Tax Registration #
                </label>
                <input
                  type="text"
                  value={taxRegistrationNumber}
                  onChange={(e) => setTaxRegistrationNumber(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="0300-0000000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Alternate Phone
                </label>
                <input
                  type="text"
                  value={alternatePhone}
                  onChange={(e) => setAlternatePhone(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="orders@supplier.pk"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="e.g. Karachi"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Warehouse / market address"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Payment terms, delivery schedule, bank details..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {submitting ? 'Saving...' : editing ? 'Save Changes' : 'Create Supplier'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Status Confirmation Modal */}
      {statusTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg">
            <h3 className="font-display text-base font-semibold text-slate-900 capitalize">
              {statusTarget.action} Supplier?
            </h3>
            <p className="text-sm text-slate-600">
              {statusTarget.action === 'archive' || statusTarget.action === 'deactivate' ? (
                <>
                  Setting <strong>{statusTarget.supplier.name}</strong> to{' '}
                  {statusTarget.action === 'archive' ? 'archived' : 'inactive'} prevents creating new
                  stock purchases with this supplier while preserving all{' '}
                  {statusTarget.supplier.purchaseCount} historical purchase order(s) and payable
                  ledger entries.
                </>
              ) : (
                <>
                  Re-activating <strong>{statusTarget.supplier.name}</strong> makes them available
                  for new stock purchase orders again.
                </>
              )}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={togglingStatus}
                onClick={() => setStatusTarget(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={togglingStatus}
                onClick={handleStatusConfirm}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 capitalize"
              >
                {togglingStatus ? 'Updating...' : `Confirm ${statusTarget.action}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
