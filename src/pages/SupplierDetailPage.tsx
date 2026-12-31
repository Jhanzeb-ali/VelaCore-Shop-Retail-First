import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  Building2,
  Mail,
  MapPin,
  MessageSquarePlus,
  Pencil,
  Phone,
  Power,
  RotateCcw,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import { DetailPageSkeleton } from '../components/Loaders.tsx';

interface SupplierPurchaseItem {
  id: number;
  purchaseId: number;
  productId: number;
  productNameSnapshot: string;
  skuSnapshot: string;
  unitSnapshot: string;
  quantity: number;
  purchasePricePaisa: number;
  discountAmountPaisa: number;
  lineTotalPaisa: number;
}

interface SupplierPurchaseRow {
  id: number;
  purchaseNumber: string;
  supplierInvoiceNumber: string | null;
  purchaseDate: string;
  receivedAt: string | null;
  subtotalPaisa: number;
  discountAmountPaisa: number;
  additionalExpensesPaisa: number;
  totalAmountPaisa: number;
  paidAmountPaisa: number;
  remainingBalancePaisa: number;
  paymentStatus: string;
  purchaseStatus: string;
  notes: string | null;
  items: SupplierPurchaseItem[];
}

interface SupplierPaymentRow {
  id: number;
  paymentNumber: string;
  purchaseId: number;
  purchaseNumber: string;
  amountPaisa: number;
  entryType: string;
  paymentMethod: string;
  referenceNumber: string | null;
  notes: string | null;
  paidAt: string;
  recordedByName: string | null;
}

interface SupplierNoteRow {
  id: number;
  noteType: string;
  note: string;
  authorName: string | null;
  createdAt: string;
}

interface SupplierDetailResponse {
  supplier: {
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
    createdAt: string;
  };
  summary: {
    totalPurchaseOrders: number;
    totalReceivedOrders: number;
    draftOrders: number;
    totalUnitsPurchased: number;
    totalPurchasedPaisa: number;
    totalPaidPaisa: number;
    outstandingPayablePaisa: number;
    lastPurchaseDate: string | null;
    lastPaymentDate: string | null;
  };
  purchases: SupplierPurchaseRow[];
  payments: SupplierPaymentRow[];
  notes: SupplierNoteRow[];
}

const SUPPLIER_NOTE_LABELS: Record<string, string> = {
  communication: 'Communication Record',
  availability: 'Product Availability',
  price_negotiation: 'Price / Rate Negotiation',
  delivery_commitment: 'Delivery Commitment',
  payment_arrangement: 'Payment Arrangement',
  quality_issue: 'Quality / Damage Issue',
  general: 'General Vendor Note',
};

export const SupplierDetailPage: React.FC<{
  supplierId: number;
  onNavigate: (path: string) => void;
}> = ({ supplierId, onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { shopHeaders } = useTargetWriteShop();

  const [data, setData] = useState<SupplierDetailResponse | null>(null);
  const [activeTab, setActiveTab] = useState<'purchases' | 'payments' | 'notes'>('purchases');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Edit Modal
  const [editOpen, setEditOpen] = useState(false);
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formContactPerson, setFormContactPerson] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formAltPhone, setFormAltPhone] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formCity, setFormCity] = useState('');
  const [formTax, setFormTax] = useState('');
  const [formAddress, setFormAddress] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Add Note Form
  const [noteType, setNoteType] = useState<string>('communication');
  const [noteText, setNoteText] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Status Action
  const [togglingStatus, setTogglingStatus] = useState(false);

  const loadSupplier = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<SupplierDetailResponse>(`/api/suppliers/${supplierId}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load supplier profile');
    } finally {
      setLoading(false);
    }
  }, [supplierId]);

  useEffect(() => {
    loadSupplier();
  }, [loadSupplier]);

  const openEditModal = () => {
    if (!data) return;
    const s = data.supplier;
    setFormCode(s.supplierCode || '');
    setFormName(s.name);
    setFormContactPerson(s.contactPerson || '');
    setFormPhone(s.phone || '');
    setFormAltPhone(s.alternatePhone || '');
    setFormEmail(s.email || '');
    setFormCity(s.city || '');
    setFormTax(s.taxRegistrationNumber || '');
    setFormAddress(s.address || '');
    setFormNotes(s.notes || '');
    setEditOpen(true);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingEdit) return;
    setSavingEdit(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch(`/api/suppliers/${supplierId}`, {
        method: 'PATCH',
        headers: shopHeaders,
        body: JSON.stringify({
          ...(formCode.trim() ? { supplierCode: formCode.trim().toUpperCase() } : {}),
          name: formName.trim(),
          contactPerson: formContactPerson.trim() || null,
          phone: formPhone.trim() || null,
          alternatePhone: formAltPhone.trim() || null,
          email: formEmail.trim() || null,
          city: formCity.trim() || null,
          taxRegistrationNumber: formTax.trim() || null,
          address: formAddress.trim() || null,
          notes: formNotes.trim() || null,
        }),
      });
      setEditOpen(false);
      setToast('Supplier details updated.');
      await loadSupplier();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update supplier');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleStatusAction = async (action: 'activate' | 'deactivate' | 'archive' | 'restore') => {
    if (togglingStatus) return;
    setTogglingStatus(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch(`/api/suppliers/${supplierId}/${action}`, {
        method: 'POST',
        headers: shopHeaders,
      });
      setToast(`Supplier status updated (${action}).`);
      await loadSupplier();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update supplier status');
    } finally {
      setTogglingStatus(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingNote || !noteText.trim()) return;
    setSavingNote(true);
    setError(null);
    setToast(null);
    try {
      await apiFetch(`/api/suppliers/${supplierId}/notes`, {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({
          noteType,
          note: noteText.trim(),
        }),
      });
      setNoteText('');
      setToast('Supplier note added.');
      await loadSupplier();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save supplier note');
    } finally {
      setSavingNote(false);
    }
  };

  if (loading && !data) {
    return <DetailPageSkeleton />;
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-3">
        <div className="text-sm text-rose-700">{error || 'Supplier not found'}</div>
        <button
          type="button"
          onClick={() => onNavigate(`${base}/suppliers`)}
          className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          Back to Suppliers
        </button>
      </div>
    );
  }

  const { supplier, summary, purchases, payments, notes } = data;

  return (
    <div className="space-y-5">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/suppliers`)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Suppliers
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`${base}/purchases/new`)}
            className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
          >
            + New Stock Purchase
          </button>
          <button
            type="button"
            onClick={openEditModal}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit Supplier
          </button>
          {supplier.status === 'active' ? (
            <>
              <button
                type="button"
                disabled={togglingStatus}
                onClick={() => handleStatusAction('deactivate')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-60"
              >
                <Power className="h-3.5 w-3.5" />
                Deactivate
              </button>
              <button
                type="button"
                disabled={togglingStatus}
                onClick={() => handleStatusAction('archive')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                <Archive className="h-3.5 w-3.5" />
                Archive
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={togglingStatus}
              onClick={() =>
                handleStatusAction(supplier.status === 'archived' ? 'restore' : 'activate')
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {supplier.status === 'archived' ? 'Restore Supplier' : 'Activate Supplier'}
            </button>
          )}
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

      {/* Supplier Profile Header Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded px-2 py-0.5">
                {supplier.supplierCode || `SUP-${supplier.id}`}
              </span>
              <h1 className="font-display text-xl font-bold text-slate-900">{supplier.name}</h1>
              <span
                className={`text-xs font-medium capitalize px-2 py-0.5 rounded border ${
                  supplier.status === 'active'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                    : supplier.status === 'inactive'
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : 'bg-slate-100 text-slate-600 border-slate-200'
                }`}
              >
                {supplier.status}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-slate-600">
              {supplier.contactPerson && (
                <span className="inline-flex items-center gap-1.5">
                  <Building2 className="h-3.5 w-3.5 text-slate-400" />
                  Contact: <strong className="text-slate-800">{supplier.contactPerson}</strong>
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 font-mono">
                <Phone className="h-3.5 w-3.5 text-slate-400" />
                {supplier.phone || 'No primary phone'}
                {supplier.alternatePhone ? ` · Alt: ${supplier.alternatePhone}` : ''}
              </span>
              {supplier.email && (
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5 text-slate-400" />
                  {supplier.email}
                </span>
              )}
              {(supplier.city || supplier.address) && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {[supplier.address, supplier.city].filter(Boolean).join(', ')}
                </span>
              )}
              {supplier.taxRegistrationNumber && (
                <span className="font-mono text-slate-500">
                  NTN / Tax: {supplier.taxRegistrationNumber}
                </span>
              )}
            </div>
          </div>

          <div className="text-right text-xs text-slate-500">
            <div>Added {formatDateKarachi(supplier.createdAt)}</div>
            <div className="mt-0.5">
              Last Purchase: <strong className="text-slate-700">{formatDateKarachi(summary.lastPurchaseDate)}</strong>
            </div>
            <div className="mt-0.5">
              Last Payment: <strong className="text-slate-700">{formatDateKarachi(summary.lastPaymentDate)}</strong>
            </div>
          </div>
        </div>

        {supplier.notes && (
          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3.5 py-2.5 text-xs text-slate-600">
            <span className="font-semibold text-slate-700">Profile Notes: </span>
            {supplier.notes}
          </div>
        )}
      </div>

      {/* Summary Metric Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Purchase Orders</div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {summary.totalPurchaseOrders}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">
            {summary.totalReceivedOrders} received · {summary.draftOrders} draft
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Units Purchased</div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {summary.totalUnitsPurchased.toLocaleString('en-PK')}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Across received orders</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Purchased</div>
          <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
            {formatPKR(summary.totalPurchasedPaisa)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Received value</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Total Paid</div>
          <div className="mt-1 font-mono text-base font-bold text-emerald-700 tabular-nums">
            {formatPKR(summary.totalPaidPaisa)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">{payments.length} payment(s)</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Outstanding Payable</div>
          <div
            className={`mt-1 font-mono text-base font-bold tabular-nums ${
              summary.outstandingPayablePaisa > 0 ? 'text-amber-700' : 'text-slate-700'
            }`}
          >
            {formatPKR(summary.outstandingPayablePaisa)}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">CoA 2000 verified</div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs text-slate-500">Vendor Notes</div>
          <div className="mt-1 font-mono text-lg font-bold text-slate-900 tabular-nums">
            {notes.length}
          </div>
          <div className="mt-1 text-[11px] text-slate-400">Communication records</div>
        </div>
      </div>

      {/* Tabs Container */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50/70 px-4 py-2.5 flex flex-wrap items-center gap-2">
          {(
            [
              { id: 'purchases', label: `Purchase History (${purchases.length})` },
              { id: 'payments', label: `Payment History (${payments.length})` },
              { id: 'notes', label: `Communication Notes (${notes.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
                activeTab === t.id
                  ? 'bg-white text-slate-900 shadow-xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {/* Purchases Tab */}
        {activeTab === 'purchases' && (
          <div className="divide-y divide-slate-100">
            {purchases.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No stock purchases recorded for this supplier yet.
              </div>
            ) : (
              purchases.map((p) => (
                <div key={p.id} className="p-4 sm:p-5 space-y-3 hover:bg-slate-50/50">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onNavigate(`${base}/purchases/${p.id}`)}
                        className="font-mono text-sm font-semibold text-blue-700 hover:underline"
                      >
                        {p.purchaseNumber}
                      </button>
                      {p.supplierInvoiceNumber && (
                        <span className="text-xs font-mono text-slate-500">
                          Supplier Ref: {p.supplierInvoiceNumber}
                        </span>
                      )}
                      <span
                        className={`text-[11px] font-medium capitalize px-2 py-0.5 rounded border ${
                          p.purchaseStatus === 'received'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : p.purchaseStatus === 'draft'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
                      >
                        {p.purchaseStatus}
                      </span>
                      <span className="text-xs text-slate-400">
                        · {formatDateKarachi(p.purchaseDate)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums">
                      <span>
                        Total: <strong className="text-slate-900">{formatPKR(p.totalAmountPaisa)}</strong>
                      </span>
                      <span className="text-emerald-700">
                        Paid: {formatPKR(p.paidAmountPaisa)}
                      </span>
                      {p.remainingBalancePaisa > 0 && (
                        <span className="text-amber-700 font-semibold">
                          Due: {formatPKR(p.remainingBalancePaisa)}
                        </span>
                      )}
                    </div>
                  </div>

                  {p.items.length > 0 && (
                    <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="text-slate-500 border-b border-slate-200/70">
                          <tr>
                            <th className="px-3 py-2">Product</th>
                            <th className="px-3 py-2 text-right">Qty</th>
                            <th className="px-3 py-2 text-right">Unit Cost</th>
                            <th className="px-3 py-2 text-right">Line Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200/50">
                          {p.items.map((it) => (
                            <tr key={it.id}>
                              <td className="px-3 py-1.5">
                                <span className="font-medium text-slate-800">
                                  {it.productNameSnapshot}
                                </span>
                                <span className="ml-2 font-mono text-[11px] text-slate-400">
                                  {it.skuSnapshot}
                                </span>
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                {it.quantity} {it.unitSnapshot}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                {formatPKR(it.purchasePricePaisa)}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono font-medium tabular-nums">
                                {formatPKR(it.lineTotalPaisa)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* Payments Tab */}
        {activeTab === 'payments' && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Payment #</th>
                  <th className="px-4 py-3">Purchase #</th>
                  <th className="px-4 py-3">Entry Type</th>
                  <th className="px-4 py-3">Method &amp; Ref</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                  <th className="px-4 py-3">Recorded By</th>
                  <th className="px-5 py-3">Date &amp; Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {payments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-500">
                      No payments recorded for this supplier yet.
                    </td>
                  </tr>
                ) : (
                  payments.map((pay) => (
                    <tr key={pay.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-800">
                        {pay.paymentNumber}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => onNavigate(`${base}/purchases/${pay.purchaseId}`)}
                          className="font-mono text-xs text-blue-700 hover:underline"
                        >
                          {pay.purchaseNumber}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-xs capitalize text-slate-700">
                        {pay.entryType}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        <span className="capitalize">{pay.paymentMethod.replace('_', ' ')}</span>
                        {pay.referenceNumber ? (
                          <span className="ml-1.5 font-mono text-slate-400">
                            ({pay.referenceNumber})
                          </span>
                        ) : null}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                          pay.entryType === 'reversal' ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        {pay.entryType === 'reversal' ? '-' : ''}
                        {formatPKR(pay.amountPaisa)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {pay.recordedByName || 'Owner'}
                      </td>
                      <td className="px-5 py-3 text-xs text-slate-500 whitespace-nowrap">
                        {formatDateTimeKarachi(pay.paidAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Notes Tab */}
        {activeTab === 'notes' && (
          <div className="p-5 space-y-5">
            <form
              onSubmit={handleAddNote}
              className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <MessageSquarePlus className="h-4 w-4 text-blue-700" />
                  Add Supplier Communication / Interaction Note
                </div>
                <select
                  aria-label="Supplier note category"
                  value={noteType}
                  onChange={(e) => setNoteType(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700"
                >
                  {Object.entries(SUPPLIER_NOTE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>
              <textarea
                rows={2}
                required
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="Record price quotes, stock availability, delivery commitments, or payment discussions..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingNote || !noteText.trim()}
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  {savingNote ? 'Saving Note...' : 'Add Note'}
                </button>
              </div>
            </form>

            {notes.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-500">
                No communication notes recorded for this supplier yet.
              </div>
            ) : (
              <div className="space-y-3">
                {notes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-lg border border-slate-200 bg-white p-4 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800">
                        {SUPPLIER_NOTE_LABELS[n.noteType] || n.noteType}
                      </span>
                      <span className="text-slate-400">
                        {n.authorName || 'Owner'} · {formatDateTimeKarachi(n.createdAt)}
                      </span>
                    </div>
                    <p className="text-sm text-slate-700 whitespace-pre-wrap">{n.note}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Edit Supplier Modal */}
      {editOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Edit Supplier Profile
              </h3>
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Code</label>
                <input
                  type="text"
                  value={formCode}
                  onChange={(e) => setFormCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Name *</label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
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
                  value={formContactPerson}
                  onChange={(e) => setFormContactPerson(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">NTN / Tax #</label>
                <input
                  type="text"
                  value={formTax}
                  onChange={(e) => setFormTax(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Alternate Phone
                </label>
                <input
                  type="text"
                  value={formAltPhone}
                  onChange={(e) => setFormAltPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={formEmail}
                  onChange={(e) => setFormEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={formCity}
                  onChange={(e) => setFormCity(e.target.value)}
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
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <textarea
                rows={2}
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
