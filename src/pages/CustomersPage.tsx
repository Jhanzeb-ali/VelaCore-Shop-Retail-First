import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Download,
  GitMerge,
  Loader2,
  Pencil,
  Plus,
  Power,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { formatDateKarachi, formatPKR } from '../lib/format.ts';
import { formatCustomerCnic, normalizeCustomerCnic } from '../shared/udhar.ts';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface CustomerRow {
  id: number;
  customerCode: string | null;
  name: string;
  phone: string | null;
  alternatePhone: string | null;
  cnic?: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  status: 'active' | 'inactive';
  isWalkIn: boolean;
  storeCreditPaisa: number;
  mergedIntoCustomerId: number | null;
  orderCount: number;
  totalPurchasesPaisa: number;
  totalReturnsPaisa: number;
  netPurchasesPaisa: number;
  totalPaidPaisa: number;
  outstandingBalancePaisa: number;
  lateFeeDuePaisa?: number;
  overdueOrderCount?: number;
  totalDueWithLateFeePaisa?: number;
  lastPurchaseDate: string | null;
  hasDuplicatePhone?: boolean;
}

interface CustomersResponse {
  customers: CustomerRow[];
  cities: string[];
  summary: {
    totalMatching: number;
    activeCount: number;
    inactiveCount: number;
    withBalanceCount: number;
    totalReceivablesPaisa: number;
    totalLateFeesDuePaisa?: number;
    totalNetPurchasesPaisa: number;
  };
  pagination: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
}

export const CustomersPage: React.FC<{ onNavigate: (path: string) => void }> = ({
  onNavigate,
}) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection } = useTargetWriteShop();
  const { isNavigating, pendingPath } = useNavigationStatus();
  const [exportingCsv, setExportingCsv] = useState(false);

  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [allMergeCandidates, setAllMergeCandidates] = useState<CustomerRow[]>([]);
  const [cities, setCities] = useState<string[]>([]);
  const [summary, setSummary] = useState<CustomersResponse['summary'] | null>(null);
  const [pagination, setPagination] = useState({ total: 0, page: 1, pageSize: 25, totalPages: 1 });

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [cityFilter, setCityFilter] = useState('');
  const [balanceFilter, setBalanceFilter] = useState<'all' | 'has_balance' | 'clear'>('all');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Add / Edit Customer Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CustomerRow | null>(null);
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formAltPhone, setFormAltPhone] = useState('');
  const [formCnic, setFormCnic] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formCity, setFormCity] = useState('');
  const [formAddress, setFormAddress] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [savingForm, setSavingForm] = useState(false);

  // Status Confirmation Modal
  const [statusTarget, setStatusTarget] = useState<{
    customer: CustomerRow;
    nextStatus: 'active' | 'inactive';
  } | null>(null);
  const [togglingStatus, setTogglingStatus] = useState(false);

  // Merge Customers Modal
  const [mergeOpen, setMergeOpen] = useState(false);
  const [sourceCustomerId, setSourceCustomerId] = useState<string>('');
  const [targetCustomerId, setTargetCustomerId] = useState<string>('');
  const [mergeReason, setMergeReason] = useState('');
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [merging, setMerging] = useState(false);

  const buildFilterQueryString = useCallback(
    (overridePage?: number, overrideSize?: number) => {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('q', search.trim());
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (cityFilter) qs.set('city', cityFilter);
      if (balanceFilter !== 'all') qs.set('balanceStatus', balanceFilter);
      qs.set('page', String(overridePage ?? page));
      qs.set('pageSize', String(overrideSize ?? 25));
      return qs.toString();
    },
    [search, statusFilter, cityFilter, balanceFilter, page]
  );

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<CustomersResponse>(
        `/api/customers?${buildFilterQueryString()}`
      );
      setCustomers(res.customers);
      setCities(res.cities || []);
      setSummary(res.summary);
      setPagination(res.pagination);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load customers');
    } finally {
      setLoading(false);
    }
  }, [buildFilterQueryString]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadCustomers();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadCustomers]);

  const openCreateModal = () => {
    setEditing(null);
    setFormCode('');
    setFormName('');
    setFormPhone('');
    setFormAltPhone('');
    setFormCnic('');
    setFormEmail('');
    setFormCity('');
    setFormAddress('');
    setFormNotes('');
    setError(null);
    setModalOpen(true);
  };

  const openEditModal = (c: CustomerRow) => {
    setEditing(c);
    setFormCode(c.customerCode || '');
    setFormName(c.name);
    setFormPhone(c.phone || '');
    setFormAltPhone(c.alternatePhone || '');
    setFormCnic(c.cnic || '');
    setFormEmail(c.email || '');
    setFormCity(c.city || '');
    setFormAddress(c.address || '');
    setFormNotes(c.notes || '');
    setError(null);
    setModalOpen(true);
  };

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingForm) return;
    if (!editing && needsSelection) {
      setError('Please select a target branch before adding a customer.');
      return;
    }
    if (formCnic.trim() && !normalizeCustomerCnic(formCnic)) {
      setError('Enter a valid 13-digit CNIC number (e.g. 42101-1234567-1), or leave CNIC blank.');
      return;
    }
    setSavingForm(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        phone: formPhone.trim() || null,
        alternatePhone: formAltPhone.trim() || null,
        cnic: formCnic.trim() ? formatCustomerCnic(formCnic) || formCnic.trim() : null,
        email: formEmail.trim() || null,
        city: formCity.trim() || null,
        address: formAddress.trim() || null,
        notes: formNotes.trim() || null,
      };
      if (!editing || !editing.isWalkIn) {
        payload.name = formName.trim();
        if (formCode.trim()) payload.customerCode = formCode.trim().toUpperCase();
      }

      if (editing) {
        await apiFetch(`/api/customers/${editing.id}`, {
          method: 'PATCH',
          headers: shopHeaders,
          body: JSON.stringify(payload),
        });
        setToast(`Updated customer "${editing.isWalkIn ? editing.name : formName.trim()}".`);
      } else {
        await apiFetch('/api/customers', {
          method: 'POST',
          headers: shopHeaders,
          body: JSON.stringify(payload),
        });
        setToast(`Added customer "${formName.trim()}".`);
      }
      setModalOpen(false);
      await loadCustomers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save customer');
    } finally {
      setSavingForm(false);
    }
  };

  const handleConfirmStatusChange = async () => {
    if (!statusTarget || togglingStatus) return;
    setTogglingStatus(true);
    setError(null);
    try {
      const endpoint =
        statusTarget.nextStatus === 'inactive'
          ? `/api/customers/${statusTarget.customer.id}/deactivate`
          : `/api/customers/${statusTarget.customer.id}/activate`;
      await apiFetch(endpoint, { method: 'POST' });
      setToast(
        `${statusTarget.customer.name} marked ${statusTarget.nextStatus}. Historical orders remain preserved.`
      );
      setStatusTarget(null);
      await loadCustomers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update customer status');
      setStatusTarget(null);
    } finally {
      setTogglingStatus(false);
    }
  };

  const openMergeModal = async () => {
    setError(null);
    setSourceCustomerId('');
    setTargetCustomerId('');
    setMergeReason('');
    setConfirmMerge(false);
    setMergeOpen(true);
    try {
      const res = await apiFetch<CustomersResponse>('/api/customers?page=1&pageSize=200');
      setAllMergeCandidates(
        res.customers.filter((c) => !c.isWalkIn && !c.mergedIntoCustomerId)
      );
    } catch {
      setAllMergeCandidates(customers.filter((c) => !c.isWalkIn && !c.mergedIntoCustomerId));
    }
  };

  const handleMergeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sourceCustomerId || !targetCustomerId || !confirmMerge || merging) return;
    setMerging(true);
    setError(null);
    try {
      const res = await apiFetch<{
        transferredCounts: { orders: number; returns: number; payments: number };
        targetCustomer: CustomerRow;
      }>('/api/customers/merge', {
        method: 'POST',
        body: JSON.stringify({
          sourceCustomerId: Number(sourceCustomerId),
          targetCustomerId: Number(targetCustomerId),
          confirmMerge: true,
          reason: mergeReason.trim() || null,
        }),
      });
      setToast(
        `Merged duplicate into ${res.targetCustomer.name} (${res.transferredCounts.orders} orders, ${res.transferredCounts.returns} returns, ${res.transferredCounts.payments} payments transferred).`
      );
      setMergeOpen(false);
      await loadCustomers();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Customer merge failed');
    } finally {
      setMerging(false);
    }
  };

  const exportUrl = (type: string) => {
    const qs = new URLSearchParams();
    if (search.trim()) qs.set('q', search.trim());
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    if (cityFilter) qs.set('city', cityFilter);
    if (balanceFilter !== 'all') qs.set('balanceStatus', balanceFilter);
    return `/api/exports/${type}?${qs.toString()}`;
  };

  return (
    <div className="space-y-5">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            {(['all', 'active', 'inactive'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => {
                  setStatusFilter(st);
                  setPage(1);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors ${
                  statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {isOwner && (
            <button
              type="button"
              disabled={isNavigating}
              onClick={() => onNavigate('/owner/customers/reports')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {isPathPending('/owner/customers/reports', pendingPath, isNavigating) ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
              ) : (
                <BarChart3 className="h-3.5 w-3.5 text-blue-700" />
              )}
              {isPathPending('/owner/customers/reports', pendingPath, isNavigating)
                ? 'Opening...'
                : 'Customer Insights & Reports'}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isOwner && (
            <>
              <button
                type="button"
                disabled={exportingCsv}
                onClick={async () => {
                  setExportingCsv(true);
                  setError(null);
                  try {
                    await apiDownload(exportUrl('customers'), 'velacore-customers.csv');
                  } catch (err: unknown) {
                    setError(err instanceof Error ? err.message : 'Failed to export customers CSV');
                  } finally {
                    setExportingCsv(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                {exportingCsv ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                    Exporting...
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={openMergeModal}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <GitMerge className="h-3.5 w-3.5 text-slate-600" />
                Merge Duplicates
              </button>
            </>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Plus className="h-3.5 w-3.5" />
            Add Customer
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Matching Customers</div>
            <div className="mt-1 font-display text-xl font-bold text-slate-900 font-mono tabular-nums">
              {summary.totalMatching}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 font-mono">
              {summary.activeCount} active · {summary.inactiveCount} inactive
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Net Sales Volume</div>
            <div className="mt-1 font-display text-xl font-bold text-slate-900 font-mono tabular-nums">
              {formatPKR(summary.totalNetPurchasesPaisa)}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">Across filtered records</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Accounts with Balance</div>
            <div className="mt-1 font-display text-xl font-bold text-amber-700 font-mono tabular-nums">
              {summary.withBalanceCount}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">Customer receivables open</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs font-medium text-slate-500">Total Outstanding Due</div>
            <div className="mt-1 font-display text-xl font-bold text-amber-700 font-mono tabular-nums">
              {formatPKR(summary.totalReceivablesPaisa)}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {(summary.totalLateFeesDuePaisa ?? 0) > 0
                ? `+ ${formatPKR(summary.totalLateFeesDuePaisa || 0)} accrued late fees`
                : 'Reconciled with CoA 1100'}
            </div>
          </div>
        </div>
      )}

      {/* Search & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by name, phone, CNIC, customer code (CUS-...), email, or city..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 py-2 text-sm focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </div>

        <select
          value={cityFilter}
          onChange={(e) => {
            setCityFilter(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="">All Cities</option>
          {cities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={balanceFilter}
          onChange={(e) => {
            setBalanceFilter(e.target.value as 'all' | 'has_balance' | 'clear');
            setPage(1);
          }}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="all">All Balances</option>
          <option value="has_balance">With Outstanding Due</option>
          <option value="clear">Zero Balance</option>
        </select>
      </div>

      {toast && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center justify-between">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)} className="text-emerald-700">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-700">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Customers Directory Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Phone &amp; City</th>
                <th className="px-3 py-3 text-right">Orders</th>
                <th className="px-3 py-3 text-right">Net Purchases</th>
                <th className="px-3 py-3 text-right">Returns</th>
                <th className="px-3 py-3 text-right">Outstanding Due</th>
                <th className="px-3 py-3 text-right">Last Purchase</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={10} rows={6} />
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-5 py-10 text-center text-slate-500">
                    No customers match your current filters.
                  </td>
                </tr>
              ) : (
                customers.map((c) => (
                  <tr
                    key={c.id}
                    onClick={() => onNavigate(`${base}/customers/${c.id}`)}
                    className="hover:bg-slate-50 cursor-pointer"
                  >
                    <td className="px-4 py-3 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {c.customerCode || `#${c.id}`}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900 flex items-center gap-1.5">
                        <span>{c.name}</span>
                        {c.mergedIntoCustomerId && (
                          <span className="text-[11px] font-mono text-slate-400">(Merged)</span>
                        )}
                      </div>
                      {c.email && (
                        <div className="text-xs text-slate-400 truncate max-w-[190px]">
                          {c.email}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      <div className="font-mono flex items-center gap-1">
                        <span>{c.phone || (c.isWalkIn ? 'Counter Walk-in' : '—')}</span>
                        {c.hasDuplicatePhone && (
                          <span title="Duplicate normalized phone detected">
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                          </span>
                        )}
                      </div>
                      {c.cnic && (
                        <div className="font-mono text-[11px] text-slate-500">CNIC: {c.cnic}</div>
                      )}
                      {(c.city || c.alternatePhone) && (
                        <div className="text-slate-400">
                          {[c.city, c.alternatePhone].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">{c.orderCount}</td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatPKR(c.netPurchasesPaisa)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-rose-700">
                      {c.totalReturnsPaisa > 0 ? formatPKR(c.totalReturnsPaisa) : '—'}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      <div
                        className={
                          c.outstandingBalancePaisa > 0
                            ? 'text-amber-700 font-semibold'
                            : 'text-slate-500'
                        }
                      >
                        {formatPKR(c.outstandingBalancePaisa)}
                      </div>
                      {(c.lateFeeDuePaisa ?? 0) > 0 && (
                        <div className="text-[11px] font-semibold text-rose-700">
                          +{formatPKR(c.lateFeeDuePaisa || 0)} late fee
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-right text-xs font-mono text-slate-500 whitespace-nowrap">
                      {formatDateKarachi(c.lastPurchaseDate)}
                    </td>
                    <td className="px-3 py-3 text-xs capitalize">
                      <span
                        className={
                          c.status === 'active'
                            ? 'text-emerald-700 font-medium'
                            : 'text-slate-400 font-medium'
                        }
                      >
                        {c.status}
                      </span>
                    </td>
                    <td
                      className="px-4 py-3 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(c)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <Pencil className="h-3 w-3" />
                          Edit
                        </button>
                        {isOwner && !c.isWalkIn && !c.mergedIntoCustomerId && (
                          <button
                            type="button"
                            onClick={() =>
                              setStatusTarget({
                                customer: c,
                                nextStatus: c.status === 'active' ? 'inactive' : 'active',
                              })
                            }
                            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium ${
                              c.status === 'active'
                                ? 'border-slate-200 text-slate-600 hover:bg-slate-100'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            }`}
                          >
                            {c.status === 'active' ? (
                              <>
                                <Power className="h-3 w-3" />
                                Deactivate
                              </>
                            ) : (
                              <>
                                <UserCheck className="h-3 w-3" />
                                Activate
                              </>
                            )}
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
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} customers)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pagination.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40 hover:bg-slate-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="rounded-md border border-slate-200 px-3 py-1 disabled:opacity-40 hover:bg-slate-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Customer Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleSaveCustomer}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {editing ? `Edit Customer (${editing.customerCode || `#${editing.id}`})` : 'Add Customer Profile'}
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
                label="Customer Branch"
                overrideShopId={overrideShopId}
                setOverrideShopId={setOverrideShopId}
              />
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editing?.isWalkIn)}
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Customer Code {editing ? '' : '(auto if blank)'}
                </label>
                <input
                  type="text"
                  disabled={Boolean(editing?.isWalkIn)}
                  value={formCode}
                  onChange={(e) => setFormCode(e.target.value)}
                  placeholder="CUS-000010"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase disabled:bg-slate-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Primary Phone (Optional for Cash)
                </label>
                <input
                  type="text"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  placeholder="0300-1234567"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  13-Digit CNIC (Required for Udhar)
                </label>
                <input
                  type="text"
                  disabled={Boolean(editing?.isWalkIn)}
                  value={formCnic}
                  onChange={(e) => setFormCnic(e.target.value)}
                  placeholder="42101-1234567-1"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Alternate / WhatsApp Phone
              </label>
              <input
                type="text"
                value={formAltPhone}
                onChange={(e) => setFormAltPhone(e.target.value)}
                placeholder="0321-7654321"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                  placeholder="customer@example.com"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={formCity}
                  onChange={(e) => setFormCity(e.target.value)}
                  placeholder="Karachi, Lahore..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
              <input
                type="text"
                value={formAddress}
                onChange={(e) => setFormAddress(e.target.value)}
                placeholder="House / Street / Area"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">General Notes</label>
              <textarea
                rows={2}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="Preferences, shade notes, delivery instructions..."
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
                disabled={savingForm}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {savingForm ? 'Saving...' : editing ? 'Save Changes' : 'Create Customer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Activate / Deactivate Confirmation Modal */}
      {statusTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl">
            <h3 className="font-display text-base font-semibold text-slate-900">
              {statusTarget.nextStatus === 'inactive'
                ? 'Deactivate Customer?'
                : 'Reactivate Customer?'}
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              {statusTarget.nextStatus === 'inactive'
                ? `Deactivating ${statusTarget.customer.name} hides them from new POS checkout selection while preserving all ${statusTarget.customer.orderCount} historical orders, invoices, returns, and ledger balances.`
                : `Reactivating ${statusTarget.customer.name} makes them available for selection in POS checkout again.`}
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
                onClick={handleConfirmStatusChange}
                className={`rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60 ${
                  statusTarget.nextStatus === 'inactive'
                    ? 'bg-slate-900 hover:bg-slate-800'
                    : 'bg-emerald-700 hover:bg-emerald-800'
                }`}
              >
                {togglingStatus
                  ? 'Updating...'
                  : statusTarget.nextStatus === 'inactive'
                  ? 'Confirm Deactivate'
                  : 'Confirm Activate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Duplicate Customer Merge Modal (Owner Only) */}
      {mergeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleMergeSubmit}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2">
                <GitMerge className="h-4 w-4 text-blue-700" />
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Merge Duplicate Customer Records
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setMergeOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 leading-relaxed">
              Merging reassigns every historical order, invoice, return, refund, payment, interaction
              note, and store credit from the <strong>Duplicate Source</strong> onto the{' '}
              <strong>Master Target</strong> customer. The duplicate profile is permanently marked
              inactive and linked for full auditability.
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                1. Duplicate Source Customer (will be retired)
              </label>
              <select
                required
                value={sourceCustomerId}
                onChange={(e) => setSourceCustomerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select duplicate customer...</option>
                {allMergeCandidates
                  .filter((c) => String(c.id) !== targetCustomerId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customerCode || `#${c.id}`} · {c.name}
                      {c.phone ? ` (${c.phone})` : ''} — {c.orderCount} order(s), Due{' '}
                      {formatPKR(c.outstandingBalancePaisa)}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                2. Master Target Customer (will be kept)
              </label>
              <select
                required
                value={targetCustomerId}
                onChange={(e) => setTargetCustomerId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select target customer to keep...</option>
                {allMergeCandidates
                  .filter((c) => c.status === 'active' && String(c.id) !== sourceCustomerId)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.customerCode || `#${c.id}`} · {c.name}
                      {c.phone ? ` (${c.phone})` : ''} — {c.orderCount} order(s), Due{' '}
                      {formatPKR(c.outstandingBalancePaisa)}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Merge Reason (audit trail)
              </label>
              <input
                type="text"
                value={mergeReason}
                onChange={(e) => setMergeReason(e.target.value)}
                placeholder="e.g. Same walk-in customer registered twice with +92 and 03xx"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={confirmMerge}
                onChange={(e) => setConfirmMerge(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700"
              />
              <span>
                I confirm that all orders, invoices, returns, refunds, payments, notes, and store
                credits from the source customer should be permanently consolidated into the target
                customer.
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={merging}
                onClick={() => setMergeOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={merging || !confirmMerge || !sourceCustomerId || !targetCustomerId}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {merging ? 'Merging Records...' : 'Confirm & Merge'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
