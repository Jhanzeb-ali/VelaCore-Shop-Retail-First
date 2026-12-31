import React, { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Plus, Save, ShoppingBag, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { formatDateKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import { SettingsPanelSkeleton } from '../components/Loaders.tsx';
import {
  PURCHASE_PAYMENT_METHODS,
  PURCHASE_PAYMENT_METHOD_LABELS,
  addQty,
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  parsePkrToPaisaStrict,
  parseQuantityStrict,
  subQty,
  type PurchasePaymentMethod,
} from '../shared/catalog.ts';

interface ProductOption {
  id: number;
  name: string;
  sku: string;
  unit: string;
  purchasePricePaisa: number;
  currentQty: number;
  batchTrackingEnabled?: boolean;
  expiryTrackingEnabled?: boolean;
}

interface SupplierOption {
  id: number;
  name: string;
  phone: string | null;
}

interface PurchaseBatchDraft {
  batchNumber: string;
  manufacturingDate: string;
  expiryDate: string;
  quantity: string;
}

interface PurchaseLineDraft {
  productId: number;
  quantity: string;
  purchasePricePkr: string;
  discountAmountPkr: string;
  batches: PurchaseBatchDraft[];
}

export const PurchaseFormPage: React.FC<{
  onNavigate: (path: string) => void;
  purchaseId?: number;
  initialSupplierId?: number;
  initialItemsParam?: string;
}> = ({ onNavigate, purchaseId, initialSupplierId, initialItemsParam }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, effectiveShopId, shopHeaders, needsSelection } =
    useTargetWriteShop();
  const isEditing = Boolean(purchaseId);

  const [products, setProducts] = useState<ProductOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [lockedMessage, setLockedMessage] = useState<string | null>(null);

  // Header fields
  const [supplierMode, setSupplierMode] = useState<'none' | 'directory' | 'manual'>('directory');
  const [supplierId, setSupplierId] = useState<string>('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');

  // Charges & optional immediate payment (create+receive only)
  const [discountAmountPkr, setDiscountAmountPkr] = useState('0');
  const [additionalExpensesPkr, setAdditionalExpensesPkr] = useState('0');
  const [paidAmountPkr, setPaidAmountPkr] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PurchasePaymentMethod>('cash');
  const [paymentReference, setPaymentReference] = useState('');

  // Line items
  const [productFilter, setProductFilter] = useState('');
  const [lines, setLines] = useState<PurchaseLineDraft[]>([]);

  const [confirmReceiveOpen, setConfirmReceiveOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadFormData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [prodRes, supRes, detailRes] = await Promise.all([
        apiFetch<{ products: ProductOption[] }>('/api/products?status=active&pageSize=200', {
          headers: shopHeaders,
        }),
        apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=active', {
          headers: shopHeaders,
        }),
        purchaseId
          ? apiFetch<{
              purchase: {
                id: number;
                purchaseNumber: string;
                supplierId: number | null;
                supplierName: string | null;
                supplierPhone: string | null;
                supplierInvoiceNumber: string | null;
                purchaseDate: string;
                discountAmountPaisa: number;
                additionalExpensesPaisa: number;
                purchaseStatus: string;
                notes: string | null;
              };
              items: Array<{
                productId: number;
                quantity: number;
                purchasePricePaisa: number;
                discountAmountPaisa: number;
                batches?: Array<{
                  batchNumber: string;
                  manufacturingDate: string | null;
                  expiryDate: string | null;
                  quantity: number;
                }>;
              }>;
            }>(`/api/purchases/${purchaseId}`)
          : Promise.resolve(null),
      ]);

      setProducts(prodRes.products);
      setSuppliers(supRes.suppliers);

      if (detailRes) {
        const p = detailRes.purchase;
        if (p.purchaseStatus !== 'draft') {
          setLockedMessage(
            `Purchase ${p.purchaseNumber} is ${p.purchaseStatus} and cannot be edited directly.`
          );
          return;
        }
        if (p.supplierId) {
          setSupplierMode('directory');
          setSupplierId(String(p.supplierId));
        } else if (p.supplierName) {
          setSupplierMode('manual');
          setSupplierName(p.supplierName);
          setSupplierPhone(p.supplierPhone || '');
        } else {
          setSupplierMode('none');
        }
        setSupplierInvoiceNumber(p.supplierInvoiceNumber || '');
        setPurchaseDate(p.purchaseDate ? new Date(p.purchaseDate).toISOString().slice(0, 10) : '');
        setDiscountAmountPkr((p.discountAmountPaisa / 100).toFixed(2));
        setAdditionalExpensesPkr((p.additionalExpensesPaisa / 100).toFixed(2));
        setNotes(p.notes || '');
        setLines(
          detailRes.items.map((item) => ({
            productId: item.productId,
            quantity: String(item.quantity),
            purchasePricePkr: (item.purchasePricePaisa / 100).toFixed(2),
            discountAmountPkr: (item.discountAmountPaisa / 100).toFixed(2),
            batches: (item.batches || []).map((b) => ({
              batchNumber: b.batchNumber,
              manufacturingDate: b.manufacturingDate || '',
              expiryDate: b.expiryDate || '',
              quantity: String(b.quantity),
            })),
          }))
        );
      } else {
        if (initialSupplierId && supRes.suppliers.some((s) => s.id === initialSupplierId)) {
          setSupplierMode('directory');
          setSupplierId(String(initialSupplierId));
        } else if (supRes.suppliers.length === 0) {
          setSupplierMode('manual');
        }

        const prefilledLines: PurchaseLineDraft[] = [];
        if (initialItemsParam) {
          for (const part of initialItemsParam.split(',')) {
            const [pidStr, qtyStr] = part.split(':');
            const pid = Number(pidStr);
            let qty = 1;
            try {
              qty = parseQuantityStrict(qtyStr || '1', { allowZero: false });
            } catch {
              qty = 1;
            }
            const prod = prodRes.products.find((p) => p.id === pid);
            if (prod) {
              prefilledLines.push({
                productId: prod.id,
                quantity: formatQty(qty),
                purchasePricePkr: (prod.purchasePricePaisa / 100).toFixed(2),
                discountAmountPkr: '0',
                batches: [],
              });
            }
          }
        }

        if (prefilledLines.length > 0) {
          setLines(prefilledLines);
        } else if (prodRes.products.length > 0) {
          const first = prodRes.products[0];
          setLines([
            {
              productId: first.id,
              quantity: '1',
              purchasePricePkr: (first.purchasePricePaisa / 100).toFixed(2),
              discountAmountPkr: '0',
              batches: [],
            },
          ]);
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load purchase form data');
    } finally {
      setLoading(false);
    }
  }, [purchaseId, initialSupplierId, initialItemsParam, effectiveShopId]);

  useEffect(() => {
    loadFormData();
  }, [loadFormData]);

  const addLine = () => {
    if (products.length === 0) return;
    const p = products[0];
    setLines((prev) => [
      ...prev,
      {
        productId: p.id,
        quantity: '1',
        purchasePricePkr: (p.purchasePricePaisa / 100).toFixed(2),
        discountAmountPkr: '0',
        batches: [],
      },
    ]);
  };

  const addLineBatch = (lineIdx: number) => {
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== lineIdx) return line;
        const allocated = line.batches.reduce((s, b) => {
          try {
            return addQty(s, parseQuantityStrict(b.quantity || '0', { allowZero: true }));
          } catch {
            return s;
          }
        }, 0);
        let lineQty = 1;
        try {
          lineQty = parseQuantityStrict(line.quantity || '1', { allowZero: false });
        } catch {
          lineQty = 1;
        }
        const diff = subQty(lineQty, allocated);
        const remaining = compareQty(diff, 0) > 0 ? diff : 1;
        return {
          ...line,
          batches: [
            ...line.batches,
            {
              batchNumber: `B-${Date.now().toString(36).toUpperCase().slice(-5)}`,
              manufacturingDate: '',
              expiryDate: '',
              quantity: formatQty(remaining),
            },
          ],
        };
      })
    );
  };

  const updateLineBatch = (
    lineIdx: number,
    batchIdx: number,
    field: keyof PurchaseBatchDraft,
    value: string
  ) => {
    setLines((prev) =>
      prev.map((line, i) =>
        i !== lineIdx
          ? line
          : {
              ...line,
              batches: line.batches.map((b, bi) => (bi === batchIdx ? { ...b, [field]: value } : b)),
            }
      )
    );
  };

  const removeLineBatch = (lineIdx: number, batchIdx: number) => {
    setLines((prev) =>
      prev.map((line, i) =>
        i !== lineIdx
          ? line
          : { ...line, batches: line.batches.filter((_, bi) => bi !== batchIdx) }
      )
    );
  };

  const filteredProducts = products.filter((p) => {
    if (!productFilter.trim()) return true;
    const q = productFilter.trim().toLowerCase();
    return p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q);
  });

  // Safe integer paisa calculations for live preview
  const computeLinePaisa = (line: PurchaseLineDraft) => {
    let qty = 0;
    try {
      qty = parseQuantityStrict(line.quantity || '0', { allowZero: false });
    } catch {
      return { valid: false, lineTotalPaisa: 0 };
    }
    try {
      const unitPaisa = parsePkrToPaisaStrict(line.purchasePricePkr || '0');
      const discPaisa = parsePkrToPaisaStrict(line.discountAmountPkr || '0');
      const gross = calcAmountPaisaForQty(unitPaisa, qty);
      return {
        valid: discPaisa <= gross,
        lineTotalPaisa: Math.max(0, gross - discPaisa),
      };
    } catch {
      return { valid: false, lineTotalPaisa: 0 };
    }
  };

  let subtotalPaisa = 0;
  for (const line of lines) {
    subtotalPaisa += computeLinePaisa(line).lineTotalPaisa;
  }

  let purchaseDiscountPaisa = 0;
  let additionalChargesPaisa = 0;
  try {
    purchaseDiscountPaisa = parsePkrToPaisaStrict(discountAmountPkr || '0');
  } catch {
    purchaseDiscountPaisa = 0;
  }
  try {
    additionalChargesPaisa = parsePkrToPaisaStrict(additionalExpensesPkr || '0');
  } catch {
    additionalChargesPaisa = 0;
  }

  const grandTotalPaisa = Math.max(
    0,
    subtotalPaisa - purchaseDiscountPaisa + additionalChargesPaisa
  );

  const validateAndBuildPayload = (receiveImmediately: boolean) => {
    if (lines.length === 0) {
      throw new Error('Add at least one product line item.');
    }

    const preparedItems = lines.map((line, idx) => {
      let qty: number;
      try {
        qty = parseQuantityStrict(line.quantity, {
          allowZero: false,
          label: `Row ${idx + 1} quantity`,
        });
      } catch (err) {
        throw new Error(err instanceof Error ? err.message : `Row ${idx + 1}: Invalid quantity.`);
      }
      const unitPaisa = parsePkrToPaisaStrict(line.purchasePricePkr || '0');
      const discPaisa = parsePkrToPaisaStrict(line.discountAmountPkr || '0');
      if (discPaisa > calcAmountPaisaForQty(unitPaisa, qty)) {
        throw new Error(`Row ${idx + 1}: Item discount cannot exceed line subtotal.`);
      }

      const prod = products.find((p) => p.id === line.productId);
      let preparedBatches:
        | Array<{
            batchNumber: string;
            manufacturingDate: string | null;
            expiryDate: string | null;
            quantity: number;
          }>
        | undefined;

      if (line.batches.length > 0) {
        let sum = 0;
        preparedBatches = line.batches.map((b, bi) => {
          if (!b.batchNumber.trim()) {
            throw new Error(`Row ${idx + 1}, Batch ${bi + 1}: Batch number is required.`);
          }
          let bQty: number;
          try {
            bQty = parseQuantityStrict(b.quantity, {
              allowZero: false,
              label: `Row ${idx + 1}, Batch ${bi + 1} quantity`,
            });
          } catch (err) {
            throw new Error(
              err instanceof Error ? err.message : `Row ${idx + 1}, Batch ${bi + 1}: Invalid quantity.`
            );
          }
          if (receiveImmediately && prod?.expiryTrackingEnabled && !b.expiryDate) {
            throw new Error(
              `Row ${idx + 1}, Batch ${b.batchNumber}: Expiry date is required for "${prod.name}".`
            );
          }
          sum = addQty(sum, bQty);
          return {
            batchNumber: b.batchNumber.trim(),
            manufacturingDate: b.manufacturingDate || null,
            expiryDate: b.expiryDate || null,
            quantity: bQty,
          };
        });
        if (compareQty(sum, qty) !== 0) {
          throw new Error(
            `Row ${idx + 1}: Batch allocation quantities (${formatQty(sum)}) must equal item quantity (${formatQty(qty)}).`
          );
        }
      } else if (receiveImmediately && prod?.expiryTrackingEnabled) {
        throw new Error(
          `Row ${idx + 1}: "${prod.name}" requires batch & expiry date allocation before receiving.`
        );
      }

      return {
        productId: line.productId,
        quantity: qty,
        purchasePricePkr: line.purchasePricePkr.trim() || '0',
        discountAmountPkr: line.discountAmountPkr.trim() || '0',
        ...(preparedBatches ? { batches: preparedBatches } : {}),
      };
    });

    const headerDisc = parsePkrToPaisaStrict(discountAmountPkr || '0');
    const headerCharges = parsePkrToPaisaStrict(additionalExpensesPkr || '0');
    if (headerDisc > subtotalPaisa) {
      throw new Error('Purchase discount cannot exceed items subtotal.');
    }

    const expectedGrandTotal = subtotalPaisa - headerDisc + headerCharges;
    let paidPkrToSend: string | undefined;
    if (receiveImmediately && paidAmountPkr.trim() !== '') {
      const paidPaisa = parsePkrToPaisaStrict(paidAmountPkr.trim());
      if (paidPaisa > expectedGrandTotal) {
        throw new Error('Initial payment cannot exceed Grand Total.');
      }
      paidPkrToSend = paidAmountPkr.trim();
    }

    if (supplierMode === 'directory' && !supplierId) {
      throw new Error('Select a supplier from the list or choose "No Supplier / Walk-in".');
    }
    if (supplierMode === 'manual' && !supplierName.trim()) {
      throw new Error('Enter a supplier name or select "No Supplier".');
    }

    return {
      supplierId: supplierMode === 'directory' && supplierId ? Number(supplierId) : null,
      supplierName: supplierMode === 'manual' ? supplierName.trim() : null,
      supplierPhone: supplierMode === 'manual' ? supplierPhone.trim() || null : null,
      supplierInvoiceNumber: supplierInvoiceNumber.trim() || null,
      purchaseDate: purchaseDate || null,
      discountAmountPkr: discountAmountPkr.trim() || '0',
      additionalExpensesPkr: additionalExpensesPkr.trim() || '0',
      notes: notes.trim() || null,
      items: preparedItems,
      ...(receiveImmediately
        ? {
            receiveImmediately: true,
            paidAmountPkr: paidPkrToSend,
            paymentMethod,
            paymentReference: paymentReference.trim() || null,
          }
        : {
            receiveImmediately: false,
          }),
    };
  };

  const handleSubmit = async (receiveImmediately: boolean) => {
    if (submitting) return;
    if (!isEditing && needsSelection) {
      setError('Please select a target branch before saving this purchase.');
      setConfirmReceiveOpen(false);
      return;
    }
    setError(null);
    let payload: Record<string, unknown>;
    try {
      payload = validateAndBuildPayload(receiveImmediately);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Please check purchase inputs');
      setConfirmReceiveOpen(false);
      return;
    }

    setSubmitting(true);
    try {
      if (isEditing && purchaseId) {
        await apiFetch(`/api/purchases/${purchaseId}`, {
          method: 'PATCH',
          headers: shopHeaders,
          body: JSON.stringify(payload),
        });
        onNavigate(`${base}/purchases/${purchaseId}`);
      } else {
        const res = await apiFetch<{ purchase: { id: number } }>('/api/purchases', {
          method: 'POST',
          headers: shopHeaders,
          body: JSON.stringify({
            ...payload,
            idempotencyKey: makeIdempotencyKey('pur'),
          }),
        });
        onNavigate(`${base}/purchases/${res.purchase.id}`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to save purchase');
      setConfirmReceiveOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return <SettingsPanelSkeleton />;
  }

  if (lockedMessage) {
    return (
      <div className="max-w-xl space-y-4">
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
          {lockedMessage}
        </div>
        <button
          type="button"
          onClick={() => onNavigate(`${base}/purchases/${purchaseId}`)}
          className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
        >
          View Purchase Record
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() =>
            onNavigate(isEditing && purchaseId ? `${base}/purchases/${purchaseId}` : `${base}/purchases`)
          }
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          {isEditing ? 'Back to Purchase Detail' : 'Back to Purchases'}
        </button>

        <button
          type="button"
          onClick={() => onNavigate(`${base}/suppliers`)}
          className="text-xs font-medium text-blue-700 hover:underline"
        >
          Manage Suppliers Directory
        </button>
      </div>

      {!isEditing && (
        <TargetShopBanner
          label="Purchase Branch"
          overrideShopId={overrideShopId}
          setOverrideShopId={setOverrideShopId}
        />
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900">
            {isEditing ? 'Edit Draft Stock Purchase' : 'Create Stock Purchase'}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Draft purchases do not affect stock levels or Weighted Average Cost until received.
          </p>
        </div>

        {/* Supplier & Invoice Header */}
        <div className="space-y-4 border-b border-slate-100 pb-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-600 mr-1">Supplier Source:</span>
            {(
              [
                { id: 'directory', label: 'Saved Supplier' },
                { id: 'manual', label: 'One-Time Supplier Name' },
                { id: 'none', label: 'No Supplier (Optional)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSupplierMode(opt.id)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  supplierMode === opt.id
                    ? 'border-blue-600 bg-blue-50 text-blue-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {supplierMode === 'directory' && (
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Select Supplier
                </label>
                <select
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                >
                  <option value="">-- Choose active supplier --</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {s.phone ? ` (${s.phone})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {supplierMode === 'manual' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Supplier Name
                  </label>
                  <input
                    type="text"
                    value={supplierName}
                    onChange={(e) => setSupplierName(e.target.value)}
                    placeholder="e.g. Al-Noor Distributors"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Supplier Phone (Optional)
                  </label>
                  <input
                    type="text"
                    value={supplierPhone}
                    onChange={(e) => setSupplierPhone(e.target.value)}
                    placeholder="0300-0000000"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Supplier Invoice # (Optional)
              </label>
              <input
                type="text"
                value={supplierInvoiceNumber}
                onChange={(e) => setSupplierInvoiceNumber(e.target.value)}
                placeholder="e.g. SUP-INV-442"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Purchase Date
              </label>
              <input
                type="date"
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>

        {/* Line Items */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900">
                Purchase Line Items
              </h3>
              <p className="text-xs text-slate-500">
                Product snapshots and agreed unit costs are frozen when received.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={productFilter}
                onChange={(e) => setProductFilter(e.target.value)}
                placeholder="Filter product dropdown..."
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={addLine}
                disabled={products.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Item Row
              </button>
            </div>
          </div>

          {products.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              No active products exist yet. Add products before creating a stock purchase.
            </div>
          ) : (
            <div className="space-y-2">
              <div className="hidden sm:grid sm:grid-cols-12 gap-2 px-1 text-[11px] font-medium text-slate-500">
                <div className="sm:col-span-5">Product</div>
                <div className="sm:col-span-2">Quantity</div>
                <div className="sm:col-span-2">Unit Cost (PKR)</div>
                <div className="sm:col-span-2">Item Discount</div>
                <div className="sm:col-span-1 text-right">Total</div>
              </div>

              {lines.map((line, idx) => {
                const { valid, lineTotalPaisa } = computeLinePaisa(line);
                const selectedProd = products.find((p) => p.id === line.productId);
                const selectList =
                  selectedProd && !filteredProducts.some((fp) => fp.id === selectedProd.id)
                    ? [selectedProd, ...filteredProducts]
                    : filteredProducts;

                return (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-200 bg-slate-50/50 p-2.5 space-y-2.5"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <select
                        value={line.productId}
                        onChange={(e) => {
                          const pid = Number(e.target.value);
                          const prod = products.find((p) => p.id === pid);
                          setLines((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    productId: pid,
                                    purchasePricePkr: prod
                                      ? (prod.purchasePricePaisa / 100).toFixed(2)
                                      : item.purchasePricePkr,
                                  }
                                : item
                            )
                          );
                        }}
                        className="sm:col-span-5 rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs sm:text-sm"
                      >
                        {selectList.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.sku}) — Stock: {formatQty(p.currentQty)}
                          </option>
                        ))}
                      </select>

                      <input
                        type="number"
                        min={0.001}
                        max={1000000}
                        step="any"
                        value={line.quantity}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, quantity: e.target.value } : item
                            )
                          )
                        }
                        placeholder="Qty"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-sm"
                      />

                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={line.purchasePricePkr}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, purchasePricePkr: e.target.value } : item
                            )
                          )
                        }
                        placeholder="Unit Cost"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-sm"
                      />

                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={line.discountAmountPkr}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, discountAmountPkr: e.target.value } : item
                            )
                          )
                        }
                        placeholder="Discount"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-sm"
                      />

                      <div className="sm:col-span-1 flex items-center justify-between sm:justify-end gap-2">
                        <span
                          className={`font-mono text-xs font-semibold tabular-nums ${
                            valid ? 'text-slate-900' : 'text-rose-600'
                          }`}
                        >
                          {formatPKR(lineTotalPaisa)}
                        </span>
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-rose-600 p-1"
                            title="Remove line"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Batch & Expiry Allocation Row */}
                    <div className="border-t border-slate-200/70 pt-2 pl-1 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-2 text-slate-600">
                          <span className="font-medium">Batch / Expiry Allocations</span>
                          {selectedProd?.expiryTrackingEnabled && (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                              Expiry Required on Receipt
                            </span>
                          )}
                          {line.batches.length === 0 && !selectedProd?.expiryTrackingEnabled && (
                            <span className="text-slate-400">
                              Auto-assigned on receipt unless split/specified
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => addLineBatch(idx)}
                          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Plus className="h-3 w-3" />
                          Add Batch
                        </button>
                      </div>

                      {line.batches.map((b, bi) => (
                        <div
                          key={bi}
                          className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-center bg-white rounded-md border border-slate-200 p-1.5"
                        >
                          <input
                            type="text"
                            value={b.batchNumber}
                            onChange={(e) => updateLineBatch(idx, bi, 'batchNumber', e.target.value)}
                            placeholder="Batch #"
                            className="sm:col-span-4 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                          />
                          <input
                            type="date"
                            title="Manufacturing Date"
                            value={b.manufacturingDate}
                            onChange={(e) =>
                              updateLineBatch(idx, bi, 'manufacturingDate', e.target.value)
                            }
                            className="sm:col-span-3 rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                          <input
                            type="date"
                            title="Expiry Date"
                            value={b.expiryDate}
                            onChange={(e) => updateLineBatch(idx, bi, 'expiryDate', e.target.value)}
                            className="sm:col-span-3 rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                          <div className="sm:col-span-2 flex items-center gap-1">
                            <input
                              type="number"
                              min={0.001}
                              max={1000000}
                              step="any"
                              value={b.quantity}
                              onChange={(e) => updateLineBatch(idx, bi, 'quantity', e.target.value)}
                              placeholder="Qty"
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => removeLineBatch(idx, bi)}
                              className="text-slate-400 hover:text-rose-600 p-1"
                              title="Remove batch"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Totals & Payment Options */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 border-t border-slate-100 pt-5">
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Purchase Discount (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={discountAmountPkr}
                  onChange={(e) => setDiscountAmountPkr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Freight / Additional Charges (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={additionalExpensesPkr}
                  onChange={(e) => setAdditionalExpensesPkr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>

            {!isEditing && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-3">
                <div className="text-xs font-semibold text-slate-700">
                  Optional Payment (If Receiving Immediately)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Paid Now (PKR)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={paidAmountPkr}
                      onChange={(e) => setPaidAmountPkr(e.target.value)}
                      placeholder="0.00 (Unpaid)"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Payment Method
                    </label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value as PurchasePaymentMethod)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      {PURCHASE_PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>
                          {PURCHASE_PAYMENT_METHOD_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Reference #
                    </label>
                    <input
                      type="text"
                      value={paymentReference}
                      onChange={(e) => setPaymentReference(e.target.value)}
                      placeholder="Receipt / Txn #"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Purchase Notes (Optional)
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Delivery terms, batch details, or supplier remarks"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-2 text-sm">
              <div className="flex justify-between text-slate-600">
                <span>Items Subtotal</span>
                <span className="font-mono tabular-nums">{formatPKR(subtotalPaisa)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Purchase Discount</span>
                <span className="font-mono tabular-nums text-emerald-700">
                  -{formatPKR(purchaseDiscountPaisa)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Additional Charges</span>
                <span className="font-mono tabular-nums">
                  +{formatPKR(additionalChargesPaisa)}
                </span>
              </div>
              <div className="border-t border-slate-200 pt-2.5 flex justify-between items-baseline">
                <span className="font-display font-semibold text-slate-900">Grand Total</span>
                <span className="font-mono text-xl font-bold tabular-nums text-blue-700">
                  {formatPKR(grandTotalPaisa)}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={submitting || products.length === 0}
                onClick={() => handleSubmit(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {isEditing ? 'Save Draft Changes' : 'Save as Draft'}
              </button>

              {!isEditing && (
                <button
                  type="button"
                  disabled={submitting || products.length === 0}
                  onClick={() => {
                    setError(null);
                    try {
                      validateAndBuildPayload(true);
                      setConfirmReceiveOpen(true);
                    } catch (err: unknown) {
                      setError(err instanceof Error ? err.message : 'Please check purchase inputs');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  <ShoppingBag className="h-3.5 w-3.5" />
                  Receive Stock Now
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Receive Confirmation Modal */}
      {confirmReceiveOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-lg">
            <div className="flex items-center gap-2 text-blue-700">
              <CheckCircle2 className="h-5 w-5" />
              <h3 className="font-display text-base font-semibold text-slate-900">
                Confirm Purchase & Receive Stock?
              </h3>
            </div>
            <p className="text-sm text-slate-600">
              Receiving this purchase immediately increases product quantities, updates Weighted
              Average Cost, and records immutable purchase movements in the inventory ledger.
            </p>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1 font-mono">
              <div>Line Items: {lines.length}</div>
              <div>
                Total Units:{' '}
                {formatQty(
                  lines.reduce((s, l) => {
                    try {
                      return addQty(s, parseQuantityStrict(l.quantity || '0', { allowZero: true }));
                    } catch {
                      return s;
                    }
                  }, 0)
                )}
              </div>
              <div className="font-semibold text-slate-900">
                Grand Total: {formatPKR(grandTotalPaisa)}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmReceiveOpen(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSubmit(true)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {submitting ? 'Receiving...' : 'Confirm & Receive Stock'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
