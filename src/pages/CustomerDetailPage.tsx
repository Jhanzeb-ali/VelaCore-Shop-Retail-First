import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Lock,
  Mail,
  MapPin,
  MessageSquarePlus,
  Pencil,
  Phone,
  Power,
  UserCheck,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import {
  formatCustomerCnic,
  normalizeCustomerCnic,
  type UdharChargeCalculation,
} from '../shared/udhar.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { DetailPageSkeleton } from '../components/Loaders.tsx';
import { formatQty } from '../shared/catalog.ts';

interface CustomerOrderItem {
  id: number;
  productId: number;
  productNameSnapshot: string;
  skuSnapshot: string;
  unitSnapshot: string;
  quantity: number;
  returnedQty: number;
  unitSellingPricePaisa: number;
  netLineTotalPaisa: number;
}

interface CustomerNoteRow {
  id: number;
  noteType: string;
  note: string;
  isPrivate: boolean;
  relatedProductId: number | null;
  relatedProductName: string | null;
  relatedProductSku: string | null;
  authorName: string | null;
  authorRole: string | null;
  createdAt: string;
}

interface CustomerProfileData {
  customer: {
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
    mergedIntoCustomer: { id: number; customerCode: string | null; name: string } | null;
    createdAt: string;
  };
  statsScope: 'store_wide' | 'seller_own';
  summary: {
    orderCount: number;
    grossPurchasesPaisa: number;
    discountsReceivedPaisa: number;
    totalReturnsPaisa: number;
    netPurchasesPaisa: number;
    totalPaymentsMadePaisa: number;
    refundedOutPaisa: number;
    outstandingBalancePaisa: number;
    overdueOrderCount?: number;
    totalLateFeesDuePaisa?: number;
    totalLateFeesPaidPaisa?: number;
    totalLateFeesWaivedPaisa?: number;
    totalPayableWithLateFeePaisa?: number;
    averageOrderValuePaisa: number;
    lastPurchaseDate: string | null;
    lastPaymentDate: string | null;
  };
  orders: Array<{
    id: number;
    invoiceId: number | null;
    orderNumber: string;
    invoiceNumber: string;
    sellerName: string | null;
    grandTotalPaisa: number;
    discountPaisa: number;
    returnedAmountPaisa: number;
    netAmountPaisa: number;
    effectivePaidPaisa: number;
    remainingBalancePaisa: number;
    paymentStatus: string;
    returnStatus: string;
    orderStatus: string;
    soldAt: string;
    createdAt: string;
    udhar?: UdharChargeCalculation;
    items: CustomerOrderItem[];
  }>;
  returns: Array<{
    id: number;
    returnNumber: string;
    invoiceNumber: string;
    sellerName: string | null;
    reason: string;
    reasonNote: string | null;
    refundMethod: string;
    refundStatus: string;
    totalRefundPaisa: number;
    refundedAmountPaisa: number;
    createdAt: string;
    items: Array<{
      id: number;
      productNameSnapshot: string;
      quantity: number;
      refundAmountPaisa: number;
      disposition: string;
    }>;
  }>;
  payments: Array<{
    id: number;
    paymentNumber: string;
    orderId: number | null;
    orderNumber: string | null;
    invoiceNumber: string | null;
    paymentMethod: string;
    transactionType: string;
    entryType: string;
    amountPaisa: number;
    lateFeePortionPaisa?: number;
    referenceNumber: string | null;
    userName: string | null;
    notes: string | null;
    receivedAt: string;
  }>;
  notes: CustomerNoteRow[];
}

interface ProductOption {
  id: number;
  name: string;
  sku: string;
}

const NOTE_TYPE_LABELS: Record<string, string> = {
  follow_up: 'Follow-up Reminder',
  product_preference: 'Product / Shade Preference',
  out_of_stock_request: 'Out-of-Stock Request',
  new_product_inquiry: 'New Product Inquiry',
  complaint: 'Complaint / Issue',
  general: 'General Note',
  private_owner: 'Private Owner Note',
};

export const CustomerDetailPage: React.FC<{
  customerId: number;
  onNavigate: (path: string) => void;
}> = ({ customerId, onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';

  const [data, setData] = useState<CustomerProfileData | null>(null);
  const [productsList, setProductsList] = useState<ProductOption[]>([]);
  const [activeTab, setActiveTab] = useState<'orders' | 'returns' | 'payments' | 'notes'>('orders');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Edit profile modal
  const [editing, setEditing] = useState(false);
  const [editCode, setEditCode] = useState('');
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAltPhone, setEditAltPhone] = useState('');
  const [editCnic, setEditCnic] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [saving, setSaving] = useState(false);

  // Add CRM Note form
  const [noteType, setNoteType] = useState<string>('follow_up');
  const [noteText, setNoteText] = useState('');
  const [relatedProductId, setRelatedProductId] = useState<string>('');
  const [isPrivateNote, setIsPrivateNote] = useState(false);
  const [addingNote, setAddingNote] = useState(false);

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [res, prodRes] = await Promise.all([
        apiFetch<CustomerProfileData>(`/api/customers/${customerId}`),
        apiFetch<{ products: ProductOption[] }>('/api/pos/products'),
      ]);
      setData(res);
      setProductsList(prodRes.products || []);
      setEditCode(res.customer.customerCode || '');
      setEditName(res.customer.name);
      setEditPhone(res.customer.phone || '');
      setEditAltPhone(res.customer.alternatePhone || '');
      setEditCnic(res.customer.cnic || '');
      setEditEmail(res.customer.email || '');
      setEditCity(res.customer.city || '');
      setEditAddress(res.customer.address || '');
      setEditNotes(res.customer.notes || '');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load customer profile');
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!data || saving) return;
    if (editCnic.trim() && !normalizeCustomerCnic(editCnic)) {
      setError('Enter a valid 13-digit CNIC number (e.g. 42101-1234567-1), or leave blank.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        phone: editPhone.trim() || null,
        alternatePhone: editAltPhone.trim() || null,
        cnic: editCnic.trim() ? formatCustomerCnic(editCnic) || editCnic.trim() : null,
        email: editEmail.trim() || null,
        city: editCity.trim() || null,
        address: editAddress.trim() || null,
        notes: editNotes.trim() || null,
      };
      if (!data.customer.isWalkIn) {
        payload.name = editName.trim();
        if (isOwner && editCode.trim()) {
          payload.customerCode = editCode.trim().toUpperCase();
        }
      }
      await apiFetch(`/api/customers/${customerId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setEditing(false);
      setToast('Customer profile updated.');
      await loadProfile();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update customer');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async () => {
    if (!data || !isOwner) return;
    setError(null);
    try {
      const next = data.customer.status === 'active' ? 'deactivate' : 'activate';
      await apiFetch(`/api/customers/${customerId}/${next}`, { method: 'POST' });
      setToast(`Customer marked ${next === 'deactivate' ? 'inactive' : 'active'}.`);
      await loadProfile();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noteText.trim() || addingNote) return;
    setAddingNote(true);
    setError(null);
    try {
      await apiFetch(`/api/customers/${customerId}/notes`, {
        method: 'POST',
        body: JSON.stringify({
          noteType,
          note: noteText.trim(),
          relatedProductId: relatedProductId ? Number(relatedProductId) : null,
          isPrivate: isOwner ? isPrivateNote || noteType === 'private_owner' : false,
        }),
      });
      setNoteText('');
      setRelatedProductId('');
      setIsPrivateNote(false);
      setToast('Customer note recorded.');
      await loadProfile();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save customer note');
    } finally {
      setAddingNote(false);
    }
  };

  if (loading) {
    return <DetailPageSkeleton />;
  }

  if (!data) {
    return (
      <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
        {error || 'Customer not found'}
      </div>
    );
  }

  const c = data.customer;
  const s = data.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => onNavigate(`${base}/customers`)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Customers
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {isOwner && !c.isWalkIn && !c.mergedIntoCustomerId && (
            <button
              type="button"
              onClick={handleToggleStatus}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium ${
                c.status === 'active'
                  ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
              }`}
            >
              {c.status === 'active' ? (
                <>
                  <Power className="h-3.5 w-3.5" />
                  Deactivate Account
                </>
              ) : (
                <>
                  <UserCheck className="h-3.5 w-3.5" />
                  Reactivate Account
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setError(null);
              setEditing(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
          >
            <Pencil className="h-3.5 w-3.5" />
            Edit Profile
          </button>
        </div>
      </div>

      {c.mergedIntoCustomer && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 flex flex-wrap items-center justify-between gap-2">
          <span>
            This duplicate profile was merged into{' '}
            <strong>
              {c.mergedIntoCustomer.name} ({c.mergedIntoCustomer.customerCode})
            </strong>
            . All orders, invoices, returns, payments, and notes now live on the master profile.
          </span>
          <button
            type="button"
            onClick={() => onNavigate(`${base}/customers/${c.mergedIntoCustomer!.id}`)}
            className="rounded-md bg-amber-900 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800"
          >
            Open Master Profile
          </button>
        </div>
      )}

      {toast && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center justify-between">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      {/* CRM Profile Header Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-mono text-xs font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded">
                {c.customerCode || `CUS-${String(c.id).padStart(6, '0')}`}
              </span>
              <h2 className="font-display text-lg font-bold text-slate-900">{c.name}</h2>
              <span
                className={`text-xs font-medium capitalize ${
                  c.status === 'active' ? 'text-emerald-700' : 'text-slate-400'
                }`}
              >
                · {c.status}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-mono">
                <Phone className="h-3.5 w-3.5 text-slate-400" />
                {c.phone || 'No primary phone'}
                {c.alternatePhone ? ` / Alt: ${c.alternatePhone}` : ''}
              </span>
              {c.cnic && (
                <span className="inline-flex items-center gap-1.5 font-mono text-slate-700 bg-slate-100 px-2 py-0.5 rounded">
                  CNIC: {c.cnic}
                </span>
              )}
              {c.email && (
                <span className="inline-flex items-center gap-1.5">
                  <Mail className="h-3.5 w-3.5 text-slate-400" />
                  {c.email}
                </span>
              )}
              {(c.city || c.address) && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-slate-400" />
                  {[c.address, c.city].filter(Boolean).join(', ')}
                </span>
              )}
            </div>
            {c.notes && <div className="text-xs text-slate-500 pt-1">Profile Note: {c.notes}</div>}
          </div>

          <div className="text-right text-xs text-slate-500 space-y-1">
            <div>
              Store Credit:{' '}
              <span className="font-mono font-semibold text-slate-900">
                {formatPKR(c.storeCreditPaisa)}
              </span>
            </div>
            <div>
              Last Purchase:{' '}
              <span className="font-mono text-slate-700">
                {formatDateKarachi(s.lastPurchaseDate)}
              </span>
            </div>
            <div>
              Last Payment:{' '}
              <span className="font-mono text-slate-700">
                {formatDateKarachi(s.lastPaymentDate)}
              </span>
            </div>
          </div>
        </div>

        {/* 9-Metric Purchase Summary */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-4">
          <div>
            <div className="text-[11px] text-slate-500">Orders</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
              {s.orderCount}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Gross Purchases</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
              {formatPKR(s.grossPurchasesPaisa)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Discounts Given</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-700">
              {formatPKR(s.discountsReceivedPaisa)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Total Returns</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-rose-700">
              {formatPKR(s.totalReturnsPaisa)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Net Purchases</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-blue-700">
              {formatPKR(s.netPurchasesPaisa)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Net Payments Made</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-emerald-700">
              {formatPKR(s.totalPaymentsMadePaisa)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Outstanding Due</div>
            <div
              className={`font-mono text-sm font-semibold tabular-nums ${
                s.outstandingBalancePaisa > 0 ? 'text-amber-700' : 'text-slate-700'
              }`}
            >
              {formatPKR(s.outstandingBalancePaisa)}
            </div>
            {(s.totalLateFeesDuePaisa ?? 0) > 0 && (
              <div className="text-[10px] font-mono font-semibold text-rose-700">
                +{formatPKR(s.totalLateFeesDuePaisa || 0)} late fee
              </div>
            )}
          </div>
          <div>
            <div className="text-[11px] text-slate-500">Avg. Order Value</div>
            <div className="font-mono text-sm font-semibold tabular-nums text-slate-900">
              {formatPKR(s.averageOrderValuePaisa)}
            </div>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {(
          [
            { id: 'orders', label: `Purchase History (${data.orders.length})` },
            { id: 'returns', label: `Return History (${data.returns.length})` },
            { id: 'payments', label: `Payments & Refunds (${data.payments.length})` },
            { id: 'notes', label: `CRM Notes & Preferences (${data.notes.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
              activeTab === tab.id
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Purchase History */}
      {activeTab === 'orders' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          {data.orders.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No purchase orders yet.</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.orders.map((o) => (
                <div key={o.id} className="p-4 sm:p-5 space-y-2 hover:bg-slate-50/60">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-blue-700">
                          {o.invoiceNumber}
                        </span>
                        <span className="font-mono text-xs text-slate-500">({o.orderNumber})</span>
                        {o.orderStatus === 'cancelled' && (
                          <span className="text-xs font-semibold text-rose-700">CANCELLED</span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        {formatDateTimeKarachi(o.soldAt || o.createdAt)}
                        {o.sellerName ? ` · Shopkeeper: ${o.sellerName}` : ''} · Payment:{' '}
                        <span className="capitalize">{o.paymentStatus}</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right font-mono text-xs space-y-0.5 tabular-nums">
                        <div className="text-sm font-semibold text-slate-900">
                          Net: {formatPKR(o.netAmountPaisa)}
                        </div>
                        <div className="text-slate-500">
                          Paid: {formatPKR(o.effectivePaidPaisa)}
                          {o.remainingBalancePaisa > 0 && (
                            <span className="text-amber-700 font-semibold">
                              {' '}
                              · Due: {formatPKR(o.remainingBalancePaisa)}
                            </span>
                          )}
                        </div>
                        {o.udhar?.isUdhar && (
                          <div
                            className={`text-[11px] font-semibold ${
                              o.udhar.isOverdue ? 'text-rose-700' : 'text-slate-600'
                            }`}
                          >
                            {o.udhar.isOverdue
                              ? `Overdue ${o.udhar.overdueDays}d · Late Fee: ${formatPKR(
                                  o.udhar.outstandingLateFeePaisa
                                )}`
                              : `Grace: ${o.udhar.graceRemainingDays}d left (Due ${o.udhar.dueDateYmd})`}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onNavigate(`${base}/orders/${o.id}`)}
                          className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          Order
                        </button>
                        {o.invoiceId && (
                          <button
                            type="button"
                            onClick={() => onNavigate(`${base}/invoices/${o.invoiceId}`)}
                            className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                          >
                            Invoice
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {o.items.length > 0 && (
                    <div className="pl-2 border-l-2 border-slate-200 text-xs text-slate-600 space-y-0.5">
                      {o.items.map((item) => (
                        <div key={item.id} className="flex justify-between gap-4">
                          <span>
                            {item.productNameSnapshot}{' '}
                            <span className="font-mono text-slate-400">({item.skuSnapshot})</span> ×{' '}
                            <span className="font-mono">
                              {formatQty(item.quantity)} {item.unitSnapshot}
                            </span>
                            {item.returnedQty > 0 && (
                              <span className="text-rose-700">
                                {' '}
                                ({formatQty(item.returnedQty)} returned)
                              </span>
                            )}
                          </span>
                          <span className="font-mono tabular-nums">
                            {formatPKR(item.netLineTotalPaisa)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Return History */}
      {activeTab === 'returns' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          {data.returns.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">No returns recorded yet.</div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.returns.map((r) => (
                <div
                  key={r.id}
                  onClick={() => onNavigate(`${base}/returns/${r.id}`)}
                  className="p-4 sm:p-5 space-y-2 hover:bg-slate-50 cursor-pointer"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-mono text-sm font-semibold text-rose-700">
                        {r.returnNumber} · Invoice {r.invoiceNumber}
                      </div>
                      <div className="text-xs text-slate-500">
                        {formatDateTimeKarachi(r.createdAt)} · Reason:{' '}
                        <span className="capitalize">{r.reason.replace(/_/g, ' ')}</span>
                        {r.reasonNote ? ` (${r.reasonNote})` : ''}
                      </div>
                    </div>
                    <div className="text-right font-mono tabular-nums">
                      <div className="text-sm font-semibold text-rose-700">
                        Value: {formatPKR(r.totalRefundPaisa)}
                      </div>
                      <div className="text-xs text-slate-500">
                        Refunded: {formatPKR(r.refundedAmountPaisa)} ·{' '}
                        <span className="capitalize">{r.refundStatus}</span> ({r.refundMethod})
                      </div>
                    </div>
                  </div>
                  {r.items.length > 0 && (
                    <div className="text-xs text-slate-600 pl-2 border-l-2 border-rose-200">
                      {r.items.map((ri) => (
                        <div key={ri.id} className="flex justify-between">
                          <span>
                            {ri.productNameSnapshot} × {formatQty(ri.quantity)} ({ri.disposition})
                          </span>
                          <span className="font-mono tabular-nums">
                            {formatPKR(ri.refundAmountPaisa)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Payment & Refund Ledger */}
      {activeTab === 'payments' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-4 py-3">Payment #</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Invoice / Ref</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Method</th>
                <th className="px-4 py-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.payments.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-slate-500">
                    No payment transactions yet.
                  </td>
                </tr>
              ) : (
                data.payments.map((p) => {
                  const isOut =
                    p.transactionType === 'refund' ||
                    p.transactionType === 'store_credit' ||
                    p.entryType === 'reversal';
                  return (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-xs font-medium text-slate-900">
                        {p.paymentNumber}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-slate-500">
                        {formatDateTimeKarachi(p.receivedAt)}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span className="font-mono text-blue-700">
                          {p.invoiceNumber || p.orderNumber || '—'}
                        </span>
                        {p.referenceNumber && (
                          <span className="text-slate-400"> · Ref: {p.referenceNumber}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs capitalize">
                        {p.transactionType.replace(/_/g, ' ')}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{p.paymentMethod}</td>
                      <td
                        className={`px-4 py-3 text-right font-mono font-semibold tabular-nums ${
                          isOut ? 'text-rose-700' : 'text-emerald-700'
                        }`}
                      >
                        <div>
                          {isOut ? '-' : '+'}
                          {formatPKR(p.amountPaisa)}
                        </div>
                        {(p.lateFeePortionPaisa ?? 0) > 0 && (
                          <div className="text-[10px] font-normal text-amber-700">
                            Incl. {formatPKR(p.lateFeePortionPaisa || 0)} late fee
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* CRM Notes & Activity */}
      {activeTab === 'notes' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
          <form
            onSubmit={handleAddNote}
            className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
          >
            <div className="flex items-center gap-2">
              <MessageSquarePlus className="h-4 w-4 text-blue-700" />
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Add Customer Note
              </h3>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Note Category</label>
              <select
                value={noteType}
                onChange={(e) => {
                  setNoteType(e.target.value);
                  if (e.target.value === 'private_owner') setIsPrivateNote(true);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                {Object.entries(NOTE_TYPE_LABELS)
                  .filter(([k]) => isOwner || k !== 'private_owner')
                  .map(([val, label]) => (
                    <option key={val} value={val}>
                      {label}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Linked Product (optional)
              </label>
              <select
                value={relatedProductId}
                onChange={(e) => setRelatedProductId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">None</option>
                {productsList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sku})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Note Details *</label>
              <textarea
                required
                rows={3}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder="e.g. Prefers matte shade #04, requested restock alert for Vitamin C serum..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            {isOwner && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPrivateNote || noteType === 'private_owner'}
                  onChange={(e) => setIsPrivateNote(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                />
                <span>Private Owner-only note (hidden from Shopkeepers)</span>
              </label>
            )}

            <button
              type="submit"
              disabled={addingNote}
              className="w-full rounded-lg bg-blue-700 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {addingNote ? 'Saving Note...' : 'Append Note'}
            </button>
          </form>

          <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 font-display text-sm font-semibold text-slate-900">
              Interaction &amp; Preference Log ({data.notes.length})
            </div>
            {data.notes.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No interaction notes recorded yet. Notes are append-only for full history tracking.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {data.notes.map((n) => (
                  <div key={n.id} className="p-4 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-medium text-slate-800">
                        <span>{NOTE_TYPE_LABELS[n.noteType] || n.noteType}</span>
                        {n.isPrivate && (
                          <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                            <Lock className="h-3 w-3" />
                            Private Owner
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-slate-400">
                        {formatDateTimeKarachi(n.createdAt)} · {n.authorName || 'Staff'}
                      </span>
                    </div>
                    <p className="text-sm text-slate-700 whitespace-pre-line">{n.note}</p>
                    {n.relatedProductName && (
                      <div className="text-xs text-blue-700 font-mono">
                        Linked Product: {n.relatedProductName} ({n.relatedProductSku})
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Edit Customer Profile
              </h3>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  disabled={c.isWalkIn}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:bg-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Customer Code
                </label>
                <input
                  type="text"
                  disabled={c.isWalkIn || !isOwner}
                  value={editCode}
                  onChange={(e) => setEditCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono uppercase disabled:bg-slate-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Primary Phone
                </label>
                <input
                  type="text"
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  13-Digit CNIC (Req. for Udhar)
                </label>
                <input
                  type="text"
                  disabled={c.isWalkIn}
                  value={editCnic}
                  onChange={(e) => setEditCnic(e.target.value)}
                  placeholder="42101-1234567-1"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono disabled:bg-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Alternate Phone
              </label>
              <input
                type="text"
                value={editAltPhone}
                onChange={(e) => setEditAltPhone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={editCity}
                  onChange={(e) => setEditCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
              <input
                type="text"
                value={editAddress}
                onChange={(e) => setEditAddress(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">General Notes</label>
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
              >
                {saving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
