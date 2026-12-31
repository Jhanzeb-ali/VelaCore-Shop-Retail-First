import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileText,
  FolderPlus,
  Loader2,
  Paperclip,
  Plus,
  RotateCcw,
  Search,
  Send,
  Wallet,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../lib/api.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { OwnerPasswordConfirmModal } from '../components/OwnerPasswordConfirmModal.tsx';
import { DatePresetSelector, type AnalyticsPreset } from '../components/AnalyticsControls.tsx';
import { InlineLoader, TableRowsSkeleton } from '../components/Loaders.tsx';

interface ExpenseCategory {
  id: number;
  name: string;
  normalizedName: string;
  accountId: number;
  accountCode: string;
  accountName: string;
  description: string | null;
  isDefault: boolean;
  status: 'active' | 'archived';
  expenseCount: number;
  postedTotalPaisa: number;
}

interface CoaAccount {
  id: number;
  code: string;
  name: string;
  accountType: string;
  isActive: boolean;
}

interface ExpenseRow {
  id: number;
  expenseNumber: string;
  categoryId: number | null;
  category: string;
  categoryName: string;
  accountId: number | null;
  accountCode: string | null;
  accountName: string | null;
  description: string;
  amountPaisa: number;
  expenseDate: string;
  paymentMethod: string;
  status: 'draft' | 'posted' | 'reversed';
  paidStatus: 'unpaid' | 'partial' | 'paid';
  paidAmountPaisa: number;
  remainingPayablePaisa: number;
  referenceNumber: string | null;
  attachmentUrl: string | null;
  attachmentStorageKey: string | null;
  attachmentName: string | null;
  notes: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdByName: string | null;
}

interface ExpenseListResponse {
  expenses: ExpenseRow[];
  summary: {
    postedCount: number;
    postedTotalPaisa: number;
    postedPaidPaisa: number;
    postedUnpaidPaisa: number;
    draftCount: number;
    draftTotalPaisa: number;
    reversedCount: number;
    reversedTotalPaisa: number;
  };
  categoryBreakdown: Array<{
    categoryId: number | null;
    categoryName: string;
    accountCode: string;
    count: number;
    totalPaisa: number;
  }>;
  pagination: { total: number; page: number; pageSize: number; totalPages: number };
}

interface ExpenseDetailResponse {
  expense: ExpenseRow & { reversedByName: string | null };
  payments: Array<{
    id: number;
    paymentNumber: string;
    amountPaisa: number;
    entryType: string;
    paymentMethod: string;
    accountCode: string;
    accountName: string;
    referenceNumber: string | null;
    notes: string | null;
    paidAt: string;
    recordedByName: string | null;
  }>;
  journalEntries: Array<{
    id: number;
    entryNumber: string;
    entryDate: string;
    sourceEvent: string;
    description: string;
    totalDebitPaisa: number;
    totalCreditPaisa: number;
    lines: Array<{
      id: number;
      accountCodeSnapshot: string;
      accountNameSnapshot: string;
      debitPaisa: number;
      creditPaisa: number;
      memo: string | null;
    }>;
  }>;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

function toKarachiTodayYmd() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export const ExpensesPage: React.FC = () => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection } = useTargetWriteShop();

  const [data, setData] = useState<ExpenseListResponse | null>(null);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [expenseAccounts, setExpenseAccounts] = useState<CoaAccount[]>([]);

  // Filters
  const [searchQ, setSearchQ] = useState('');
  const [filterCategoryId, setFilterCategoryId] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'draft' | 'posted' | 'reversed'>('all');
  const [filterPaidStatus, setFilterPaidStatus] = useState<'all' | 'unpaid' | 'partial' | 'paid'>('all');
  const [filterPreset, setFilterPreset] = useState<AnalyticsPreset>('this_month');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [page, setPage] = useState(1);

  // Create / Edit Draft Form
  const [editingDraftId, setEditingDraftId] = useState<number | null>(null);
  const [categoryId, setCategoryId] = useState<string>('');
  const [description, setDescription] = useState('');
  const [amountPkr, setAmountPkr] = useState('');
  const [expenseDate, setExpenseDate] = useState(() => toKarachiTodayYmd());
  const [mode, setMode] = useState<'posted' | 'draft'>('posted');
  const [settlementChoice, setSettlementChoice] = useState<'full' | 'partial' | 'unpaid'>('full');
  const [partialPaidPkr, setPartialPaidPkr] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('Cash');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [attachment, setAttachment] = useState<{
    url: string;
    storageKey: string;
    name: string;
  } | null>(null);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);

  // Modals / Drawers
  const [detail, setDetail] = useState<ExpenseDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [payModalExpense, setPayModalExpense] = useState<ExpenseRow | null>(null);
  const [payAmountPkr, setPayAmountPkr] = useState('');
  const [payMethod, setPayMethod] = useState('Cash');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');

  const [reverseModalExpense, setReverseModalExpense] = useState<ExpenseRow | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [confirmReverseAuthExpense, setConfirmReverseAuthExpense] = useState<ExpenseRow | null>(null);

  const [categoriesModalOpen, setCategoriesModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatAccountId, setNewCatAccountId] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [downloadingType, setDownloadingType] = useState<'csv' | 'pdf' | 'attachment' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadMetadata = useCallback(async () => {
    const [catRes, coaRes] = await Promise.all([
      apiFetch<{ categories: ExpenseCategory[] }>('/api/expense-categories?includeArchived=true'),
      isOwner
        ? apiFetch<{ accounts: CoaAccount[] }>('/api/accounting/accounts')
        : Promise.resolve({ accounts: [] as CoaAccount[] }),
    ]);
    setCategories(catRes.categories);
    const activeExpCats = catRes.categories.filter((c) => c.status === 'active');
    if (activeExpCats.length > 0) {
      setCategoryId((prev) => prev || String(activeExpCats[0].id));
    }
    const activeExpCoa = coaRes.accounts.filter((a) => a.accountType === 'expense' && a.isActive);
    setExpenseAccounts(activeExpCoa);
    if (activeExpCoa.length > 0) {
      setNewCatAccountId((prev) => prev || String(activeExpCoa[0].id));
    }
  }, [isOwner]);

  const loadExpenses = useCallback(async () => {
    if (filterPreset === 'custom' && (!customStart || !customEnd)) return;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('preset', filterPreset);
      if (filterPreset === 'custom' && customStart && customEnd) {
        params.set('start', customStart);
        params.set('end', customEnd);
      }
      if (searchQ.trim()) params.set('q', searchQ.trim());
      if (filterCategoryId) params.set('categoryId', filterCategoryId);
      params.set('status', filterStatus);
      params.set('paidStatus', filterPaidStatus);
      params.set('page', String(page));
      params.set('pageSize', '40');

      const res = await apiFetch<ExpenseListResponse>(`/api/expenses?${params.toString()}`);
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load expenses');
    } finally {
      setLoading(false);
    }
  }, [filterPreset, customStart, customEnd, searchQ, filterCategoryId, filterStatus, filterPaidStatus, page]);

  useEffect(() => {
    void loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    void loadExpenses();
  }, [loadExpenses]);

  const activeCategories = categories.filter((c) => c.status === 'active');

  const resetForm = () => {
    setEditingDraftId(null);
    if (activeCategories.length > 0) setCategoryId(String(activeCategories[0].id));
    setDescription('');
    setAmountPkr('');
    setExpenseDate(toKarachiTodayYmd());
    setMode('posted');
    setSettlementChoice('full');
    setPartialPaidPkr('');
    setPaymentMethod('Cash');
    setReferenceNumber('');
    setNotes('');
    setAttachment(null);
  };

  const handleAttachmentSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    if (file.size > 2 * 1024 * 1024) {
      setError('Receipt attachment must be 2 MB or smaller.');
      return;
    }
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (!allowed.includes(file.type)) {
      setError('Supported attachments: JPEG, PNG, WebP, or PDF.');
      return;
    }
      if (needsSelection) {
        setError('Select a branch above before uploading an attachment.');
        e.target.value = '';
        return;
      }
      setUploadingAttachment(true);
    try {
      const dataBase64 = await readFileAsBase64(file);
      const res = await apiFetch<{
        attachment: { url: string; storageKey: string };
      }>('/api/expenses/attachments', {
        method: 'POST',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({
          fileName: file.name,
          mimeType: file.type,
          dataBase64,
        }),
      });
      setAttachment({
        url: res.attachment.url,
        storageKey: res.attachment.storageKey,
        name: file.name,
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Attachment upload failed');
    } finally {
      setUploadingAttachment(false);
      e.target.value = '';
    }
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDraftId && needsSelection) {
      setError('Select an active shop branch before recording an expense.');
      return;
    }
    setError(null);
    setBanner(null);
    setSubmitting(true);

    try {
      const numericAmt = Number(amountPkr);
      if (!Number.isFinite(numericAmt) || numericAmt <= 0) {
        setError('Enter a valid expense amount greater than 0 PKR.');
        setSubmitting(false);
        return;
      }

      if (editingDraftId !== null) {
        await apiFetch(`/api/expenses/${editingDraftId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            categoryId: Number(categoryId),
            description,
            amountPkr: numericAmt,
            expenseDate: expenseDate || undefined,
            paymentMethod,
            referenceNumber: referenceNumber.trim() || null,
            notes: notes.trim() || null,
            attachmentUrl: attachment?.url || null,
            attachmentStorageKey: attachment?.storageKey || null,
            attachmentName: attachment?.name || null,
          }),
        });
        setBanner('Draft expense updated.');
      } else {
        const paidAmountPkr =
          mode === 'draft'
            ? 0
            : settlementChoice === 'full'
            ? numericAmt
            : settlementChoice === 'unpaid'
            ? 0
            : Number(partialPaidPkr || 0);

        await apiFetch('/api/expenses', {
          method: 'POST',
          ...(shopHeaders ? { headers: shopHeaders } : {}),
          body: JSON.stringify({
            categoryId: Number(categoryId),
            description,
            amountPkr: numericAmt,
            expenseDate: expenseDate || undefined,
            paymentMethod,
            status: mode,
            paidAmountPkr,
            referenceNumber: referenceNumber.trim() || null,
            notes: notes.trim() || null,
            attachmentUrl: attachment?.url || null,
            attachmentStorageKey: attachment?.storageKey || null,
            attachmentName: attachment?.name || null,
            idempotencyKey: makeIdempotencyKey('exp'),
          }),
        });
        setBanner(mode === 'draft' ? 'Expense saved as draft (not posted to P&L).' : 'Expense posted to ledger.');
      }

      resetForm();
      await Promise.all([loadExpenses(), loadMetadata()]);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save expense');
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = async (id: number) => {
    setDetailLoading(true);
    try {
      const res = await apiFetch<ExpenseDetailResponse>(`/api/expenses/${id}`);
      setDetail(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load expense detail');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleEditDraft = (row: ExpenseRow) => {
    setEditingDraftId(row.id);
    if (row.categoryId) setCategoryId(String(row.categoryId));
    setDescription(row.description);
    setAmountPkr((row.amountPaisa / 100).toFixed(2));
    setExpenseDate(row.expenseDate.slice(0, 10));
    setMode('draft');
    setPaymentMethod(row.paymentMethod);
    setReferenceNumber(row.referenceNumber || '');
    setNotes(row.notes || '');
    setAttachment(
      row.attachmentUrl && row.attachmentStorageKey
        ? { url: row.attachmentUrl, storageKey: row.attachmentStorageKey, name: row.attachmentName || 'Receipt' }
        : null
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePostDraft = async (row: ExpenseRow) => {
    setError(null);
    setBanner(null);
    try {
      await apiFetch(`/api/expenses/${row.id}/post`, {
        method: 'POST',
        body: JSON.stringify({
          paidAmountPkr: row.amountPaisa / 100,
          paymentMethod: row.paymentMethod,
          idempotencyKey: makeIdempotencyKey('epost'),
        }),
      });
      setBanner(`Posted ${row.expenseNumber} to ledger and paid in full.`);
      await loadExpenses();
      if (detail?.expense.id === row.id) await openDetail(row.id);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to post draft expense');
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payModalExpense) return;
    setError(null);
    setSubmitting(true);
    try {
      await apiFetch(`/api/expenses/${payModalExpense.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountPkr: Number(payAmountPkr),
          paymentMethod: payMethod,
          referenceNumber: payRef.trim() || null,
          notes: payNotes.trim() || null,
          idempotencyKey: makeIdempotencyKey('epay'),
        }),
      });
      setBanner(`Payment recorded for ${payModalExpense.expenseNumber}.`);
      const targetId = payModalExpense.id;
      setPayModalExpense(null);
      setPayAmountPkr('');
      setPayRef('');
      setPayNotes('');
      await loadExpenses();
      if (detail?.expense.id === targetId) await openDetail(targetId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to record payment');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReverseExpense = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseModalExpense) return;
    if (reverseReason.trim().length < 3) {
      setError('Enter a reversal reason (at least 3 characters).');
      return;
    }
    const target = reverseModalExpense;
    setReverseModalExpense(null);
    setConfirmReverseAuthExpense(target);
  };

  const executeAuthorizedReverseExpense = async (confirmationToken: string) => {
    if (!confirmReverseAuthExpense) return;
    setError(null);
    const targetId = confirmReverseAuthExpense.id;
    const targetNum = confirmReverseAuthExpense.expenseNumber;
    await apiFetch(`/api/expenses/${targetId}/reverse`, {
      method: 'POST',
      headers: { 'X-Owner-Action-Token': confirmationToken },
      body: JSON.stringify({ reason: reverseReason.trim() }),
    });
    setBanner(`Expense ${targetNum} reversed with offsetting ledger entries.`);
    setConfirmReverseAuthExpense(null);
    setReverseReason('');
    await Promise.all([loadExpenses(), loadMetadata()]);
    if (detail?.expense.id === targetId) await openDetail(targetId);
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsSelection) {
      setError('Select an active shop branch before creating an expense category.');
      return;
    }
    setError(null);
    try {
      await apiFetch('/api/expense-categories', {
        method: 'POST',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({
          name: newCatName.trim(),
          accountId: Number(newCatAccountId),
          description: newCatDesc.trim() || null,
        }),
      });
      setNewCatName('');
      setNewCatDesc('');
      setBanner('Expense category created.');
      await loadMetadata();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create category');
    }
  };

  const handleToggleCategory = async (cat: ExpenseCategory) => {
    setError(null);
    try {
      await apiFetch(`/api/expense-categories/${cat.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: cat.status === 'active' ? 'archived' : 'active' }),
      });
      await loadMetadata();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update category');
    }
  };

  const exportUrlQuery = () => {
    const params = new URLSearchParams();
    params.set('preset', filterPreset);
    if (filterPreset === 'custom' && customStart && customEnd) {
      params.set('start', customStart);
      params.set('end', customEnd);
    }
    if (filterCategoryId) params.set('categoryId', filterCategoryId);
    params.set('status', filterStatus);
    params.set('paidStatus', filterPaidStatus);
    if (searchQ.trim()) params.set('q', searchQ.trim());
    return params.toString();
  };

  const summary = data?.summary;

  return (
    <div className="space-y-6">
      {/* Header Actions & KPIs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs text-slate-500">
            Operating expenses are posted to Double-Entry Chart of Accounts. Stock purchases are tracked separately under Inventory Assets (1200).
          </p>
        </div>
        {isOwner && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCategoriesModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              Manage Categories
            </button>
            <button
              type="button"
              disabled={downloadingType !== null}
              onClick={async () => {
                setDownloadingType('csv');
                try {
                  await apiDownload(`/api/accounting/export/expenses?${exportUrlQuery()}`, `velacore-expenses-${filterPreset}.csv`);
                } finally {
                  setDownloadingType(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {downloadingType === 'csv' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {downloadingType === 'csv' ? 'Exporting...' : 'Export CSV'}
            </button>
            <button
              type="button"
              disabled={downloadingType !== null}
              onClick={async () => {
                setDownloadingType('pdf');
                try {
                  await apiDownload(`/api/accounting/reports/expenses/pdf?${exportUrlQuery()}`, `velacore-expenses-${filterPreset}.pdf`);
                } finally {
                  setDownloadingType(null);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {downloadingType === 'pdf' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileText className="h-3.5 w-3.5" />
              )}
              {downloadingType === 'pdf' ? 'Generating PDF...' : 'PDF Report'}
            </button>
          </div>
        )}
      </div>

      {banner && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {banner}
          </span>
          <button type="button" onClick={() => setBanner(null)} className="text-emerald-700 hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
          {error}
        </div>
      )}

      {/* KPI Summary Strip */}
      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Posted Expenses</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-900 tabular-nums">
              {formatPKR(summary.postedTotalPaisa)}
            </div>
            <div className="text-[11px] text-slate-400">{summary.postedCount} posted entry(ies)</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Paid Out</div>
            <div className="mt-1 font-mono text-lg font-semibold text-emerald-700 tabular-nums">
              {formatPKR(summary.postedPaidPaisa)}
            </div>
            <div className="text-[11px] text-slate-400">Cash/Bank settled</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Unpaid Payables</div>
            <div
              className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                summary.postedUnpaidPaisa > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {formatPKR(summary.postedUnpaidPaisa)}
            </div>
            <div className="text-[11px] text-slate-400">Balance due (Accrued)</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Draft Expenses</div>
            <div className="mt-1 font-mono text-lg font-semibold text-slate-700 tabular-nums">
              {formatPKR(summary.draftTotalPaisa)}
            </div>
            <div className="text-[11px] text-slate-400">{summary.draftCount} draft(s) · Excluded from P&amp;L</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Reversed Entries</div>
            <div className="mt-1 font-mono text-lg font-semibold text-rose-700 tabular-nums">
              {formatPKR(summary.reversedTotalPaisa)}
            </div>
            <div className="text-[11px] text-slate-400">{summary.reversedCount} reversed</div>
          </div>
        </div>
      )}

      {/* Main Split: Create/Edit Form + Expense Ledger */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-start">
        <form
          onSubmit={handleSaveExpense}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900">
                {editingDraftId ? 'Edit Draft Expense' : 'Record Operating Expense'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Save as Draft to review later, or Post immediately to the ledger.
              </p>
            </div>
            {editingDraftId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Cancel Edit
              </button>
            )}
          </div>

          {!editingDraftId && (
            <TargetShopBanner
              label="Expense Branch"
              compact
              overrideShopId={overrideShopId}
              setOverrideShopId={setOverrideShopId}
            />
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              required
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.accountCode} · {c.accountName})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
            <input
              type="text"
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Monthly shop electricity bill"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (PKR)</label>
              <input
                type="number"
                required
                min={1}
                step="0.01"
                value={amountPkr}
                onChange={(e) => setAmountPkr(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Expense Date</label>
              <input
                type="date"
                value={expenseDate}
                onChange={(e) => setExpenseDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
          </div>

          {!editingDraftId && (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Entry Status</label>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setMode('posted')}
                    className={`rounded-lg border px-3 py-1.5 font-medium ${
                      mode === 'posted'
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    Post Now
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('draft')}
                    className={`rounded-lg border px-3 py-1.5 font-medium ${
                      mode === 'draft'
                        ? 'border-slate-800 bg-slate-800 text-white'
                        : 'border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    Save as Draft
                  </button>
                </div>
              </div>

              {mode === 'posted' && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Payment Settlement
                    </label>
                    <select
                      value={settlementChoice}
                      onChange={(e) =>
                        setSettlementChoice(e.target.value as 'full' | 'partial' | 'unpaid')
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="full">Paid in Full Now</option>
                      <option value="partial">Partial Payment Now</option>
                      <option value="unpaid">Unpaid (Expense Payable 2900)</option>
                    </select>
                  </div>

                  {settlementChoice === 'partial' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Amount Paid Now (PKR)
                      </label>
                      <input
                        type="number"
                        min={1}
                        step="0.01"
                        required
                        value={partialPaidPkr}
                        onChange={(e) => setPartialPaidPkr(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Digital Payment">Digital Payment</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference #</label>
              <input
                type="text"
                value={referenceNumber}
                onChange={(e) => setReferenceNumber(e.target.value)}
                placeholder="Bill / Slip #"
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
              placeholder="Optional memo"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Receipt / Bill Attachment (JPEG, PNG, WebP, PDF &le; 2MB)
            </label>
            <div className="flex items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
                <Paperclip className="h-3.5 w-3.5" />
                {uploadingAttachment ? 'Uploading...' : attachment ? 'Replace File' : 'Upload Receipt'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={handleAttachmentSelect}
                  disabled={uploadingAttachment}
                  className="hidden"
                />
              </label>
              {attachment && (
                <div className="flex items-center gap-1.5 text-xs text-emerald-700 truncate">
                  <span className="truncate max-w-[140px]">{attachment.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachment(null)}
                    className="text-slate-400 hover:text-rose-600"
                    aria-label="Remove attachment"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || uploadingAttachment || (!editingDraftId && needsSelection)}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {!editingDraftId && needsSelection
              ? 'Select Branch Above'
              : submitting
              ? 'Saving...'
              : editingDraftId
              ? 'Update Draft Expense'
              : mode === 'draft'
              ? 'Save Draft Expense'
              : 'Post Expense'}
          </button>
        </form>

        {/* Right 2 Columns: Filter Bar & Ledger Table */}
        <div className="xl:col-span-2 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <DatePresetSelector
                preset={filterPreset}
                start={customStart}
                end={customEnd}
                onPresetChange={(p) => {
                  setFilterPreset(p);
                  setPage(1);
                }}
                onStartChange={setCustomStart}
                onEndChange={setCustomEnd}
                onRefresh={() => void loadExpenses()}
                loading={loading}
              />
              <button
                type="button"
                onClick={() => {
                  setFilterPreset('this_year');
                  setFilterStatus('all');
                  setFilterPaidStatus('all');
                  setFilterCategoryId('');
                  setSearchQ('');
                  setPage(1);
                }}
                className="text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Reset Filters
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100">
              <div className="relative">
                <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
                <input
                  type="text"
                  value={searchQ}
                  onChange={(e) => {
                    setSearchQ(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search #, description, ref..."
                  className="w-full rounded-lg border border-slate-200 pl-8 pr-2.5 py-1.5 text-xs"
                />
              </div>
              <select
                value={filterCategoryId}
                onChange={(e) => {
                  setFilterCategoryId(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="">All Categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <select
                value={filterStatus}
                onChange={(e) => {
                  setFilterStatus(e.target.value as typeof filterStatus);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Statuses</option>
                <option value="posted">Posted</option>
                <option value="draft">Draft</option>
                <option value="reversed">Reversed</option>
              </select>
              <select
                value={filterPaidStatus}
                onChange={(e) => {
                  setFilterPaidStatus(e.target.value as typeof filterPaidStatus);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="all">All Payment States</option>
                <option value="paid">Paid</option>
                <option value="partial">Partially Paid</option>
                <option value="unpaid">Unpaid Payable</option>
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">
                Operating Expense Ledger ({data?.pagination.total || 0})
              </h2>
              <span className="text-xs text-slate-500">
                Page {data?.pagination.page || 1} of {data?.pagination.totalPages || 1}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3">Expense # / Date</th>
                    <th className="px-3 py-3">Category</th>
                    <th className="px-3 py-3">Description</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3 text-right">Amount</th>
                    <th className="px-3 py-3 text-right">Balance Due</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loading ? (
                    <TableRowsSkeleton columns={7} rows={6} />
                  ) : !data || data.expenses.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-5 py-10 text-center text-slate-500">
                        No matching expenses found.
                      </td>
                    </tr>
                  ) : (
                    data.expenses.map((row) => (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <div className="font-mono text-xs font-semibold text-slate-900">
                            {row.expenseNumber}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {formatDateKarachi(row.expenseDate)}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="text-xs font-medium text-slate-800">{row.categoryName}</div>
                          <div className="text-[11px] font-mono text-slate-400">
                            {row.accountCode || '5990'}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <div className="text-slate-800 max-w-[220px] truncate">{row.description}</div>
                          <div className="text-[11px] text-slate-400 flex items-center gap-2">
                            <span>{row.paymentMethod}</span>
                            {row.attachmentUrl && (
                              <span className="inline-flex items-center gap-0.5 text-blue-600">
                                <Paperclip className="h-3 w-3" />
                                Receipt
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-xs">
                          <div className="flex flex-col gap-1">
                            <span
                              className={`inline-flex w-fit rounded px-1.5 py-0.5 font-medium capitalize ${
                                row.status === 'posted'
                                  ? 'bg-blue-50 text-blue-700'
                                  : row.status === 'draft'
                                  ? 'bg-slate-100 text-slate-700'
                                  : 'bg-rose-50 text-rose-700'
                              }`}
                            >
                              {row.status}
                            </span>
                            {row.status === 'posted' && (
                              <span
                                className={`inline-flex w-fit rounded px-1.5 py-0.5 text-[11px] font-medium capitalize ${
                                  row.paidStatus === 'paid'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : row.paidStatus === 'partial'
                                    ? 'bg-amber-50 text-amber-700'
                                    : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {row.paidStatus}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatPKR(row.amountPaisa)}
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-xs">
                          {row.remainingPayablePaisa > 0 ? (
                            <span className="font-semibold text-amber-700">
                              {formatPKR(row.remainingPayablePaisa)}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => void openDetail(row.id)}
                              className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                              title="View details, receipt & journal entries"
                            >
                              <Eye className="h-3.5 w-3.5" />
                            </button>
                            {row.status === 'draft' && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleEditDraft(row)}
                                  className="rounded border border-slate-200 px-2 py-1 text-xs text-slate-700 hover:bg-slate-100"
                                  title="Edit draft"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handlePostDraft(row)}
                                  className="rounded bg-blue-700 px-2 py-1 text-xs font-medium text-white hover:bg-blue-800"
                                  title="Post draft to ledger"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                            {row.status === 'posted' && row.remainingPayablePaisa > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPayModalExpense(row);
                                  setPayAmountPkr((row.remainingPayablePaisa / 100).toFixed(2));
                                  setPayMethod(row.paymentMethod || 'Cash');
                                }}
                                className="rounded bg-emerald-700 px-2 py-1 text-xs font-medium text-white hover:bg-emerald-800"
                                title="Record payment"
                              >
                                <Wallet className="h-3.5 w-3.5" />
                              </button>
                            )}
                            {isOwner && row.status === 'posted' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseModalExpense(row);
                                  setReverseReason('');
                                }}
                                className="rounded border border-rose-200 px-2 py-1 text-xs text-rose-700 hover:bg-rose-50"
                                title="Reverse expense"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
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

            {data && data.pagination.totalPages > 1 && (
              <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between text-xs">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slate-200 px-3 py-1 disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="font-mono text-slate-600">
                  Page {data.pagination.page} / {data.pagination.totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= data.pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-slate-200 px-3 py-1 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Expense Detail & Linked Journals Modal */}
      {(detail || detailLoading) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-5">
            {detailLoading || !detail ? (
              <InlineLoader label="Loading expense details..." className="py-12 w-full" />
            ) : (
              <>
                <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
                  <div>
                    <div className="font-mono text-xs text-slate-500">{detail.expense.expenseNumber}</div>
                    <h3 className="font-display text-lg font-semibold text-slate-900">
                      {detail.expense.description}
                    </h3>
                    <div className="text-xs text-slate-500 mt-1">
                      {detail.expense.categoryName} ({detail.expense.accountCode}) ·{' '}
                      {formatDateKarachi(detail.expense.expenseDate)} · Status:{' '}
                      <strong className="capitalize">{detail.expense.status}</strong> ({detail.expense.paidStatus})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDetail(null)}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="text-slate-500">Expense Amount</div>
                    <div className="mt-1 font-mono text-base font-semibold text-slate-900">
                      {formatPKR(detail.expense.amountPaisa)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="text-slate-500">Paid Out</div>
                    <div className="mt-1 font-mono text-base font-semibold text-emerald-700">
                      {formatPKR(detail.expense.paidAmountPaisa)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 p-3">
                    <div className="text-slate-500">Remaining Payable</div>
                    <div className="mt-1 font-mono text-base font-semibold text-amber-700">
                      {formatPKR(detail.expense.remainingPayablePaisa)}
                    </div>
                  </div>
                </div>

                {detail.expense.reversalReason && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    <strong>Reversed:</strong> {detail.expense.reversalReason}
                    {detail.expense.reversedByName ? ` (by ${detail.expense.reversedByName})` : ''}
                  </div>
                )}

                {detail.expense.attachmentUrl && (
                  <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800">
                        Receipt Attachment: {detail.expense.attachmentName || 'Document'}
                      </span>
                      <button
                        type="button"
                        disabled={downloadingType !== null}
                        onClick={async () => {
                          setDownloadingType('attachment');
                          try {
                            await apiDownload(
                              detail.expense.attachmentUrl!,
                              detail.expense.attachmentName || `${detail.expense.expenseNumber}-receipt`
                            );
                          } finally {
                            setDownloadingType(null);
                          }
                        }}
                        className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium disabled:opacity-60"
                      >
                        {downloadingType === 'attachment' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        {downloadingType === 'attachment' ? 'Downloading...' : 'Download File'}
                      </button>
                    </div>
                    {!detail.expense.attachmentUrl.toLowerCase().endsWith('.pdf') && (
                      <img
                        src={detail.expense.attachmentUrl}
                        alt={detail.expense.attachmentName || 'Expense Receipt'}
                        className="max-h-56 rounded border border-slate-200 object-contain"
                      />
                    )}
                  </div>
                )}

                <div>
                  <h4 className="font-display text-xs font-semibold text-slate-800 mb-2">
                    Payment History ({detail.payments.length})
                  </h4>
                  {detail.payments.length === 0 ? (
                    <div className="text-xs text-slate-500">No payments recorded yet.</div>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                      {detail.payments.map((p) => (
                        <div key={p.id} className="px-3 py-2 flex items-center justify-between">
                          <div>
                            <span className="font-mono font-semibold">{p.paymentNumber}</span> ·{' '}
                            <span className="capitalize">{p.entryType}</span> · {p.paymentMethod} ({p.accountCode})
                            <div className="text-[11px] text-slate-400">
                              {formatDateTimeKarachi(p.paidAt)}
                              {p.referenceNumber ? ` · Ref: ${p.referenceNumber}` : ''}
                            </div>
                          </div>
                          <span
                            className={`font-mono font-semibold ${
                              p.entryType === 'reversal' ? 'text-rose-700' : 'text-emerald-700'
                            }`}
                          >
                            {p.entryType === 'reversal' ? '-' : ''}
                            {formatPKR(p.amountPaisa)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <h4 className="font-display text-xs font-semibold text-slate-800 mb-2">
                    Linked Double-Entry Journal Entries ({detail.journalEntries.length})
                  </h4>
                  {detail.journalEntries.length === 0 ? (
                    <div className="text-xs text-slate-500">Draft expenses have no ledger postings yet.</div>
                  ) : (
                    <div className="space-y-3">
                      {detail.journalEntries.map((je) => (
                        <div key={je.id} className="rounded-lg border border-slate-200 overflow-hidden text-xs">
                          <div className="bg-slate-50 px-3 py-2 flex items-center justify-between border-b border-slate-200">
                            <span className="font-mono font-semibold text-slate-800">
                              {je.entryNumber} ({je.sourceEvent})
                            </span>
                            <span className="text-slate-500">{formatDateTimeKarachi(je.entryDate)}</span>
                          </div>
                          <table className="w-full">
                            <tbody>
                              {je.lines.map((l) => (
                                <tr key={l.id} className="border-t border-slate-100">
                                  <td className="px-3 py-1.5 font-mono text-slate-700">
                                    {l.accountCodeSnapshot} {l.accountNameSnapshot}
                                  </td>
                                  <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-900">
                                    {l.debitPaisa > 0 ? `Dr ${formatPKR(l.debitPaisa)}` : ''}
                                  </td>
                                  <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-900">
                                    {l.creditPaisa > 0 ? `Cr ${formatPKR(l.creditPaisa)}` : ''}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Record Follow-up Expense Payment Modal */}
      {payModalExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Settle Expense {payModalExpense.expenseNumber}
              </h3>
              <button type="button" onClick={() => setPayModalExpense(null)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <div className="text-xs text-slate-600">
              Remaining payable: <strong className="font-mono">{formatPKR(payModalExpense.remainingPayablePaisa)}</strong>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (PKR)</label>
              <input
                type="number"
                required
                min={0.01}
                max={payModalExpense.remainingPayablePaisa / 100}
                step="0.01"
                value={payAmountPkr}
                onChange={(e) => setPayAmountPkr(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Digital Payment">Digital Payment</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference #</label>
              <input
                type="text"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayModalExpense(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                {submitting ? 'Recording...' : 'Record Payment'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Mandatory Reason Reversal Modal */}
      {reverseModalExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4">
          <form
            onSubmit={handleReverseExpense}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-rose-800">
                Reverse Expense {reverseModalExpense.expenseNumber}
              </h3>
              <button type="button" onClick={() => setReverseModalExpense(null)}>
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>
            <p className="text-xs text-slate-600">
              Financial entries cannot be deleted. Reversing creates offsetting journal entries for{' '}
              <strong className="font-mono">{formatPKR(reverseModalExpense.amountPaisa)}</strong> and restores paid cash/bank balances.
            </p>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Mandatory Reversal Reason
              </label>
              <textarea
                required
                minLength={3}
                rows={3}
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="Explain why this posted expense is being reversed..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReverseModalExpense(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-rose-700 px-4 py-2 text-xs font-medium text-white hover:bg-rose-800"
              >
                Continue to Password Verification
              </button>
            </div>
          </form>
        </div>
      )}

      <OwnerPasswordConfirmModal
        open={Boolean(confirmReverseAuthExpense)}
        title={`Authorize Expense Reversal ${confirmReverseAuthExpense?.expenseNumber || ''}`}
        description="Reversing a posted operating expense creates offsetting double-entry journal lines and restores cash/bank balances."
        actionLabel="Reverse Expense"
        danger
        actionType="void"
        entityType="expense"
        entityId={confirmReverseAuthExpense?.id ?? null}
        onConfirm={executeAuthorizedReverseExpense}
        onClose={() => setConfirmReverseAuthExpense(null)}
      />

      {/* Expense Categories Manager Modal */}
      {categoriesModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Expense Categories &amp; Account Mapping
                </h3>
                <p className="text-xs text-slate-500">
                  Each category maps directly to a 5xxx Expense account in Chart of Accounts.
                </p>
              </div>
              <button type="button" onClick={() => setCategoriesModalOpen(false)}>
                <X className="h-5 w-5 text-slate-500" />
              </button>
            </div>

            <form onSubmit={handleCreateCategory} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input
                type="text"
                required
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                placeholder="Category name"
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              />
              <select
                value={newCatAccountId}
                onChange={(e) => setNewCatAccountId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
              >
                {expenseAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.code} · {acc.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800"
              >
                Add Category
              </button>
              <input
                type="text"
                value={newCatDesc}
                onChange={(e) => setNewCatDesc(e.target.value)}
                placeholder="Optional description"
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs sm:col-span-4"
              />
            </form>

            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
              {categories.map((cat) => (
                <div key={cat.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-slate-900">
                      {cat.name}{' '}
                      <span className="font-mono text-slate-500">
                        ({cat.accountCode} {cat.accountName})
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {cat.expenseCount} expense(s) · Posted total {formatPKR(cat.postedTotalPaisa)}
                    </div>
                  </div>
                  {cat.normalizedName === 'other' ? (
                    <span className="text-[11px] text-slate-400">Default Fallback</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleToggleCategory(cat)}
                      className={`rounded border px-2.5 py-1 font-medium ${
                        cat.status === 'active'
                          ? 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                      }`}
                    >
                      {cat.status === 'active' ? 'Archive' : 'Reactivate'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
