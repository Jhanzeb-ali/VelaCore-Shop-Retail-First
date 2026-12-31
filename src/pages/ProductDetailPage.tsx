import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  CheckCircle2,
  History,
  Loader2,
  Lock,
  Package,
  PackagePlus,
  RotateCcw,
  ScanBarcode,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { apiFetch } from '../lib/api.ts';
import { normalizeScannedCode } from '../lib/barcode.ts';
import { formatDateKarachi, formatDateTimeKarachi, formatPKR } from '../lib/format.ts';
import {
  PRODUCT_UNIT_GROUPS,
  calcAmountPaisaForQty,
  compareQty,
  formatProductUnitLabel,
  formatQty,
  parsePkrToPaisaStrict,
  parseQuantityStrict,
} from '../shared/catalog.ts';
import { DetailPageSkeleton } from '../components/Loaders.tsx';
import {
  ProductImagePicker,
  type SelectedImagePayload,
} from '../components/ProductImagePicker.tsx';
import { ShopBadge } from '../components/ShopBadge.tsx';
import { AddStockModal, type AddStockTarget } from '../components/AddStockModal.tsx';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal.tsx';

interface ProductDetailData {
  product: {
    id: number;
    shopId?: number | null;
    shopCode?: string | null;
    shopName?: string | null;
    sku: string;
    barcode: string | null;
    name: string;
    categoryId: number | null;
    categoryName: string | null;
    categoryStatus?: string | null;
    brand: string | null;
    imageUrl: string | null;
    imageStorageKey: string | null;
    description: string | null;
    unit: string;
    purchasePricePaisa?: number;
    weightedAverageCostPaisa?: number;
    inventoryValuationPaisa?: number;
    openingStockInitialized?: boolean;
    sellingPricePaisa: number;
    currentQty: number;
    onHandQty?: number;
    saleableQty?: number;
    expiredOnHandQty?: number;
    quarantinedQty?: number;
    activeBatchCount?: number;
    nearestExpiryDate?: string | null;
    minStockLevel: number;
    targetStockLevel?: number;
    batchTrackingEnabled?: boolean;
    expiryTrackingEnabled?: boolean;
    defaultExpiryAlertDays?: number;
    preferredSupplierId?: number | null;
    preferredSupplierName?: string | null;
    status: string;
    createdAt: string;
    updatedAt: string;
  };
  priceHistory: Array<{
    id: number;
    priceType: string;
    previousPricePaisa: number;
    newPricePaisa: number;
    reason: string | null;
    changedByName: string | null;
    createdAt: string;
  }>;
  stockHistory: Array<{
    id: number;
    batchId?: number | null;
    batchNumberSnapshot?: string | null;
    movementType: string;
    quantityChange: number;
    previousQty: number;
    newQty: number;
    reason: string;
    userName: string | null;
    createdAt: string;
  }>;
  batches?: Array<{
    id: number;
    batchNumber: string;
    purchaseId: number | null;
    purchaseNumber: string | null;
    supplierName: string | null;
    manufacturingDate: string | null;
    expiryDate: string | null;
    receivedDate: string;
    initialQuantity: number;
    remainingQuantity: number;
    unitCostSnapshotPaisa: number;
    remainingCostValuePaisa: number;
    status: string;
    effectiveStatus: string;
    daysUntilExpiry: number | null;
    isLegacy: boolean;
  }>;
  editHistory?: Array<{
    id: number;
    action: string;
    actorName: string;
    actorRole: string;
    createdAt: string;
    summary: string | null;
    changes: Array<{
      field: string;
      label: string;
      before: string;
      after: string;
    }>;
  }>;
}

interface CategoryOption {
  id: number;
  name: string;
  status: string;
}

interface SupplierOption {
  id: number;
  name: string;
  status: string;
}

export const ProductDetailPage: React.FC<{
  productId: number;
  onNavigate: (path: string) => void;
}> = ({ productId, onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const backPath = isOwner ? '/owner/products' : '/seller/products';

  const [data, setData] = useState<ProductDetailData | null>(null);
  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [slowLoad, setSlowLoad] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [addStockTarget, setAddStockTarget] = useState<AddStockTarget | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);

  // Editable form state (Shopkeepers only submit safe operational fields)
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  const [preferredSupplierId, setPreferredSupplierId] = useState('');
  const [brand, setBrand] = useState('');
  const [unit, setUnit] = useState('Piece');
  const [description, setDescription] = useState('');
  const [purchasePricePkr, setPurchasePricePkr] = useState('');
  const [sellingPricePkr, setSellingPricePkr] = useState('');
  const [minStockLevel, setMinStockLevel] = useState('5');
  const [targetStockLevel, setTargetStockLevel] = useState('0');
  const [batchTrackingEnabled, setBatchTrackingEnabled] = useState(true);
  const [expiryTrackingEnabled, setExpiryTrackingEnabled] = useState(false);
  const [defaultExpiryAlertDays, setDefaultExpiryAlertDays] = useState('30');
  const [priceChangeReason, setPriceChangeReason] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageStorageKey, setImageStorageKey] = useState('');
  const [localImagePreview, setLocalImagePreview] = useState('');
  const [imageError, setImageError] = useState<string | null>(null);
  const [pendingImagePayload, setPendingImagePayload] = useState<SelectedImagePayload | null>(null);

  const loadProduct = useCallback(async () => {
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
    }
    const controller = new AbortController();
    loadAbortRef.current = controller;

    setLoading(true);
    setSlowLoad(false);
    setError(null);
    const slowTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        setSlowLoad(true);
      }
    }, 1500);

    try {
      const detailPromise = apiFetch<ProductDetailData>(`/api/products/${productId}`, {
        signal: controller.signal,
      });
      const catsPromise = apiFetch<{ categories: CategoryOption[] }>(
        isOwner ? '/api/categories?status=all' : '/api/categories?status=active',
        { signal: controller.signal }
      );
      const supsPromise = isOwner
        ? apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=all', {
            signal: controller.signal,
          })
        : Promise.resolve(null);

      // Render product edit form immediately as soon as product detail resolves.
      const detail = await detailPromise;
      if (controller.signal.aborted) return;

      setData(detail);
      const p = detail.product;
      setName(p.name);
      setSku(p.sku);
      setBarcode(p.barcode || '');
      setCategoryId(p.categoryId ? String(p.categoryId) : '');
      setPreferredSupplierId(p.preferredSupplierId ? String(p.preferredSupplierId) : '');
      setBrand(p.brand || '');
      setUnit(p.unit);
      setDescription(p.description || '');
      setPurchasePricePkr(((p.purchasePricePaisa ?? 0) / 100).toFixed(2));
      setSellingPricePkr((p.sellingPricePaisa / 100).toFixed(2));
      setMinStockLevel(String(p.minStockLevel));
      setTargetStockLevel(String(p.targetStockLevel ?? 0));
      setBatchTrackingEnabled(p.batchTrackingEnabled ?? true);
      setExpiryTrackingEnabled(Boolean(p.expiryTrackingEnabled));
      setDefaultExpiryAlertDays(String(p.defaultExpiryAlertDays ?? 30));
      setImageUrl(p.imageUrl || '');
      setImageStorageKey(p.imageStorageKey || '');
      setLocalImagePreview('');
      setImageError(null);
      setPendingImagePayload(null);
      setLoading(false);

      // Finish populating dropdown options without blocking the edit screen.
      const [catsRes, supsRes] = await Promise.allSettled([catsPromise, supsPromise]);
      if (controller.signal.aborted) return;
      if (catsRes.status === 'fulfilled' && catsRes.value) {
        setCategories(catsRes.value.categories);
      }
      if (supsRes.status === 'fulfilled' && supsRes.value) {
        setSuppliers(supsRes.value.suppliers);
      }
    } catch (err: unknown) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : 'Failed to load product');
      setLoading(false);
    } finally {
      window.clearTimeout(slowTimer);
    }
  }, [isOwner, productId]);

  const handleCancelLoad = () => {
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
      loadAbortRef.current = null;
    }
    onNavigate(backPath);
  };

  useEffect(() => {
    void loadProduct();
    return () => {
      loadAbortRef.current?.abort();
    };
  }, [loadProduct]);

  const uploadSelectedImage = async (payload: SelectedImagePayload) => {
    setUploading(true);
    setImageError(null);
    setError(null);
    setSavedMsg(null);
    try {
      const res = await apiFetch<{ url: string; storageKey: string }>(
        '/api/products/upload-image',
        {
          method: 'POST',
          body: JSON.stringify({
            fileName: payload.fileName,
            mimeType: payload.mimeType,
            dataBase64: payload.dataBase64,
          }),
        }
      );
      setImageUrl(res.url);
      setImageStorageKey(res.storageKey);
      setPendingImagePayload(null);
      setSavedMsg('New image uploaded. Click "Save Product Changes" to apply it.');
    } catch (err: unknown) {
      setPendingImagePayload(payload);
      setImageError(err instanceof Error ? err.message : 'Image upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleSelectImage = async (payload: SelectedImagePayload, previewDataUrl: string) => {
    setLocalImagePreview(previewDataUrl);
    await uploadSelectedImage(payload);
  };

  const handleRetryImageUpload = async () => {
    if (!pendingImagePayload) return;
    await uploadSelectedImage(pendingImagePayload);
  };

  const handleRemoveImage = async () => {
    if (!data) return;
    setError(null);
    setImageError(null);
    setSavedMsg(null);
    try {
      if (imageStorageKey === data.product.imageStorageKey && data.product.imageStorageKey) {
        await apiFetch(`/api/products/${productId}/image`, { method: 'DELETE' });
        setSavedMsg('Product image removed.');
        await loadProduct();
      } else {
        if (imageStorageKey) {
          await apiFetch(`/api/products/images/${encodeURIComponent(imageStorageKey)}`, {
            method: 'DELETE',
          });
        }
        setImageUrl('');
        setImageStorageKey('');
        setLocalImagePreview('');
        setPendingImagePayload(null);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to remove product image');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || uploading) return;
    setError(null);
    setSavedMsg(null);

    if (!name.trim()) {
      setError('Product name is required.');
      return;
    }

    if (isOwner) {
      if (!sku.trim()) {
        setError('SKU is required.');
        return;
      }
      try {
        parsePkrToPaisaStrict(purchasePricePkr || '0');
        parsePkrToPaisaStrict(sellingPricePkr || '0');
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Invalid PKR price');
        return;
      }
    }

    let parsedMinStock: number;
    let parsedTargetStock: number;
    try {
      parsedMinStock = parseQuantityStrict(minStockLevel.trim() === '' ? '0' : minStockLevel, {
        allowZero: true,
        max: 1_000_000,
        label: 'Minimum stock threshold',
      });
      parsedTargetStock = parseQuantityStrict(
        targetStockLevel.trim() === '' ? '0' : targetStockLevel,
        {
          allowZero: true,
          max: 1_000_000,
          label: 'Target stock level',
        }
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Invalid stock threshold quantity');
      return;
    }

    setSaving(true);
    try {
      const payload = isOwner
        ? {
            name: name.trim(),
            sku: sku.trim(),
            barcode: barcode.trim() || null,
            categoryId: categoryId ? Number(categoryId) : null,
            brand: brand.trim() || null,
            unit,
            description: description.trim() || null,
            purchasePricePkr: purchasePricePkr.trim() || '0',
            sellingPricePkr: sellingPricePkr.trim() || '0',
            minStockLevel: parsedMinStock,
            targetStockLevel: parsedTargetStock,
            batchTrackingEnabled,
            expiryTrackingEnabled,
            defaultExpiryAlertDays: Math.min(365, Math.max(1, parseInt(defaultExpiryAlertDays || '30', 10) || 30)),
            preferredSupplierId: preferredSupplierId ? Number(preferredSupplierId) : null,
            priceChangeReason: priceChangeReason.trim() || undefined,
            imageUrl: imageUrl || null,
            imageStorageKey: imageStorageKey || null,
          }
        : {
            // Shopkeeper safe operational fields — never send prices, SKU, supplier, or tracking flags
            name: name.trim(),
            barcode: barcode.trim() || null,
            categoryId: categoryId ? Number(categoryId) : null,
            brand: brand.trim() || null,
            unit,
            description: description.trim() || null,
            minStockLevel: parsedMinStock,
            targetStockLevel: parsedTargetStock,
            defaultExpiryAlertDays: Math.min(365, Math.max(1, parseInt(defaultExpiryAlertDays || '30', 10) || 30)),
            imageUrl: imageUrl || null,
            imageStorageKey: imageStorageKey || null,
          };

      await apiFetch(`/api/products/${productId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setPriceChangeReason('');
      setSavedMsg(
        isOwner
          ? 'Product updated. Historical invoices retain original transaction prices.'
          : 'Product details updated and logged for the Owner.'
      );
      await loadProduct();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const handleArchiveOrRestore = async (target: 'archive' | 'restore') => {
    if (archiving || saving || uploading) return;
    setError(null);
    setSavedMsg(null);
    setArchiving(true);
    try {
      await apiFetch(`/api/products/${productId}/${target}`, { method: 'POST' });
      setConfirmArchive(false);
      setSavedMsg(
        target === 'archive'
          ? 'Product archived. It is hidden from active Shopkeeper/POS views.'
          : 'Product restored to active catalog.'
      );
      await loadProduct();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update product status');
    } finally {
      setArchiving(false);
    }
  };

  const isBusy = saving || uploading || archiving;

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3">
          <div className="flex items-center gap-2.5 text-sm font-medium text-blue-900">
            <Loader2 className="h-4 w-4 animate-spin text-blue-700 shrink-0" />
            <span>
              {slowLoad
                ? 'Still loading product editor… You can cancel and return to Products anytime.'
                : 'Opening product editor…'}
            </span>
          </div>
          <button
            type="button"
            onClick={handleCancelLoad}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-medium text-blue-800 hover:bg-blue-100"
          >
            <X className="h-3.5 w-3.5" />
            Cancel &amp; Go Back
          </button>
        </div>
        <div aria-busy="true" className="pointer-events-none opacity-75">
          <DetailPageSkeleton />
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => onNavigate(backPath)}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Products
        </button>
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-sm text-rose-700">
          {error || 'Product not found'}
        </div>
      </div>
    );
  }

  const p = data.product;

  // Shopkeeper Safe Edit View (name, brand, category, unit, barcode, description, image, and + Add Stock only)
  // Prices, SKU, archive, delete, cost, and price history are strictly Owner-only.
  if (!isOwner) {
    return (
      <div className="max-w-3xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => onNavigate(backPath)}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Products
          </button>

          {p.status === 'active' && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                setAddStockTarget({
                  id: p.id,
                  name: p.name,
                  sku: p.sku,
                  unit: p.unit,
                  currentQty: p.onHandQty ?? p.currentQty,
                  shopId: p.shopId,
                  shopCode: p.shopCode,
                  shopName: p.shopName,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <PackagePlus className="h-3.5 w-3.5" />
              Add New Stock
            </button>
          )}
        </div>

        <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-900 flex items-start gap-2">
          <ShieldCheck className="h-4 w-4 text-blue-700 shrink-0 mt-0.5" />
          <span>
            You can update product <strong>name, image, brand, category, unit, barcode, description, and stock/expiry alert levels</strong>, or <strong>add new stock</strong>. Selling price, purchase cost, SKU, preferred supplier, archiving, and deletion remain locked for the Owner. All edits show in the history below and notify the Owner.
          </span>
        </div>

        {/* Summary Card with Locked Owner-Only Fields */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-col sm:flex-row gap-4 items-start justify-between">
            <div className="flex gap-4 items-start min-w-0">
              {p.imageUrl ? (
                <img
                  src={p.imageUrl}
                  alt={p.name}
                  referrerPolicy="no-referrer"
                  className="h-20 w-20 rounded-xl object-cover border border-slate-200 shrink-0"
                />
              ) : (
                <div className="h-20 w-20 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                  <Package className="h-7 w-7 text-slate-400" />
                </div>
              )}
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <ShopBadge shopId={p.shopId} shopCode={p.shopCode} shopName={p.shopName} />
                  <span className="text-[11px] font-medium text-emerald-700 uppercase tracking-wide">
                    {p.status}
                  </span>
                </div>
                <h2 className="font-display text-lg font-bold text-slate-900">{p.name}</h2>
                <div className="grid grid-cols-3 gap-4 pt-1 text-xs">
                  <div>
                    <div className="text-slate-500 flex items-center gap-1">
                      <Lock className="h-3 w-3" /> SKU
                    </div>
                    <div className="font-mono font-semibold text-slate-900">{p.sku}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 flex items-center gap-1">
                      <Lock className="h-3 w-3" /> Selling Price
                    </div>
                    <div className="font-mono font-bold text-blue-700">
                      {formatPKR(p.sellingPricePaisa)}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Saleable Stock</div>
                    <div className="font-mono font-semibold text-slate-900">
                      {compareQty(p.saleableQty ?? p.currentQty, 0) > 0
                        ? `${formatQty(p.saleableQty ?? p.currentQty)} ${p.unit}`
                        : <span className="text-rose-700 font-bold">SOLD OUT</span>}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
            {error}
          </div>
        )}
        {savedMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {savedMsg}
          </div>
        )}

        <form
          onSubmit={handleSave}
          className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
        >
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Update Safe Product Details
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Product Name *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Barcode</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault();
                  }}
                  placeholder="EAN / UPC (type or scan)"
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
                <button
                  type="button"
                  onClick={() => setShowBarcodeScanner(true)}
                  title="Scan barcode with camera"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 whitespace-nowrap shrink-0"
                >
                  <ScanBarcode className="h-4 w-4 shrink-0" />
                  <span>Scan</span>
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Brand</label>
              <input
                type="text"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Unit</label>
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                {PRODUCT_UNIT_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.units.map((u) => (
                      <option key={u} value={u}>
                        {formatProductUnitLabel(u)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Min Stock Alert Level
              </label>
              <input
                type="number"
                min={0}
                step="any"
                value={minStockLevel}
                onChange={(e) => setMinStockLevel(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Target / Par Stock Level
              </label>
              <input
                type="number"
                min={0}
                step="any"
                value={targetStockLevel}
                onChange={(e) => setTargetStockLevel(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Expiry Alert Window (Days)
              </label>
              <input
                type="number"
                min={1}
                max={365}
                step="1"
                value={defaultExpiryAlertDays}
                onChange={(e) => setDefaultExpiryAlertDays(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono sm:max-w-xs"
              />
            </div>

            <div className="sm:col-span-2">
              <ProductImagePicker
                label="Product Image (Browse or Take Photo)"
                imageUrl={imageUrl}
                localPreviewUrl={localImagePreview}
                uploading={uploading}
                disabled={saving || archiving}
                error={imageError}
                onSelectImage={handleSelectImage}
                onRemoveImage={handleRemoveImage}
                onRetryUpload={pendingImagePayload ? handleRetryImageUpload : undefined}
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onNavigate(backPath)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>

        {/* Product Edit History (visible to Shopkeeper — cost redacted) */}
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
            <History className="h-4 w-4 text-slate-500" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Product Edit History ({data.editHistory?.length || 0})
            </h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {!data.editHistory || data.editHistory.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No edits recorded for this product yet.
              </div>
            ) : (
              data.editHistory.map((entry) => (
                <div key={entry.id} className="px-5 py-3 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-medium text-slate-900">
                      {entry.actorName}{' '}
                      <span className="text-[11px] font-normal text-slate-500">
                        ({entry.actorRole === 'owner' ? 'Owner' : 'Shopkeeper'})
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {formatDateTimeKarachi(entry.createdAt)}
                    </div>
                  </div>
                  {entry.changes.length > 0 ? (
                    <div className="space-y-1">
                      {entry.changes.map((c, idx) => (
                        <div key={`${entry.id}-${c.field}-${idx}`} className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-medium text-slate-600">{c.label}:</span>
                          <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700 line-through">
                            {c.before}
                          </span>
                          <span className="text-slate-400">→</span>
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-800">
                            {c.after}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-slate-600">{entry.summary || entry.action.replace(/_/g, ' ')}</div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        <AddStockModal
          target={addStockTarget}
          onClose={() => setAddStockTarget(null)}
          onAdded={async ({ addedQty, newQty, productName }) => {
            setAddStockTarget(null);
            setSavedMsg(
              `Added +${formatQty(addedQty)} stock to "${productName}" (new total: ${formatQty(newQty)}). Owner notified.`
            );
            await loadProduct();
          }}
        />
        <BarcodeScannerModal
          open={showBarcodeScanner}
          onClose={() => setShowBarcodeScanner(false)}
          title="Scan Product Barcode"
          defaultContinuous={false}
          showModeToggle={false}
          hideSessionCount
          doneLabel="Close"
          inputPlaceholder="Type or scan barcode manually..."
          helperText="Scan the item's barcode with your camera or upload a photo to update the Barcode field."
          onScanCode={async (rawCode) => {
            const cleaned = normalizeScannedCode(rawCode);
            if (!cleaned) {
              return { status: 'error', code: rawCode, detail: 'Empty barcode detected.' };
            }
            setBarcode(cleaned);
            return {
              status: 'added',
              code: cleaned,
              productName: cleaned,
              detail: 'Barcode updated — click Save Changes to apply',
            };
          }}
        />
      </div>
    );
  }

  // Owner View (Full Edit + Pricing + Price History + Stock Movements + Archive/Restore)
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="button"
            onClick={() => onNavigate(backPath)}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Products
          </button>
          <ShopBadge shopId={p.shopId} shopCode={p.shopCode} shopName={p.shopName} />
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {p.status === 'active' && (
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                setAddStockTarget({
                  id: p.id,
                  name: p.name,
                  sku: p.sku,
                  unit: p.unit,
                  currentQty: p.onHandQty ?? p.currentQty,
                  shopId: p.shopId,
                  shopCode: p.shopCode,
                  shopName: p.shopName,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              <PackagePlus className="h-3.5 w-3.5" />
              Add Stock
            </button>
          )}
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onNavigate(`/owner/inventory/adjust?productId=${p.id}`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Adjust Stock
          </button>
          {p.status === 'archived' ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => handleArchiveOrRestore('restore')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {archiving ? 'Restoring...' : 'Restore Product'}
            </button>
          ) : (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setConfirmArchive(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Archive className="h-3.5 w-3.5" />
              Archive Product
            </button>
          )}
        </div>
      </div>

      <AddStockModal
        target={addStockTarget}
        onClose={() => setAddStockTarget(null)}
        onAdded={async ({ addedQty, newQty, productName }) => {
          setAddStockTarget(null);
          setSavedMsg(`Added +${formatQty(addedQty)} stock to "${productName}" (new total: ${formatQty(newQty)}).`);
          await loadProduct();
        }}
      />

      {/* Owner-only Inventory Valuation & Stock Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Saleable / On Hand</div>
          <div className="mt-1 font-mono text-base font-semibold text-slate-900">
            {formatQty(p.saleableQty ?? p.currentQty)}{' '}
            <span className="text-xs font-normal text-slate-500">
              / {formatQty(p.onHandQty ?? p.currentQty)} {p.unit}
            </span>
          </div>
          {((p.expiredOnHandQty || 0) > 0 || (p.quarantinedQty || 0) > 0) && (
            <div className="text-[11px] font-mono text-rose-700 mt-0.5">
              Exp: {formatQty(p.expiredOnHandQty || 0)} · Quar: {formatQty(p.quarantinedQty || 0)}
            </div>
          )}
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Weighted Avg Cost</div>
          <div className="mt-1 font-mono text-base font-semibold text-slate-900">
            {formatPKR(p.weightedAverageCostPaisa ?? p.purchasePricePaisa ?? 0)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Inventory Cost Value</div>
          <div className="mt-1 font-mono text-base font-semibold text-blue-700">
            {formatPKR(
              p.inventoryValuationPaisa ??
                calcAmountPaisaForQty(p.weightedAverageCostPaisa ?? p.purchasePricePaisa ?? 0, p.currentQty)
            )}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Batches &amp; Nearest Expiry</div>
          <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
            {p.activeBatchCount ?? 0} active
          </div>
          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
            {p.nearestExpiryDate ? formatDateKarachi(p.nearestExpiryDate) : 'No expiry tracked'}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-xs text-slate-500">Catalog &amp; Stock Status</div>
          <div className="mt-1 text-sm font-semibold">
            {compareQty(p.saleableQty ?? p.currentQty, 0) <= 0 ? (
              <span className="text-rose-700 font-bold">SOLD OUT</span>
            ) : compareQty(p.saleableQty ?? p.currentQty, p.minStockLevel) <= 0 ? (
              <span className="text-amber-700">Low Stock</span>
            ) : (
              <span className="text-emerald-700">In Stock</span>
            )}
            <span className="mx-1.5 text-slate-300">·</span>
            <span className="capitalize text-slate-600 font-medium">{p.status}</span>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {savedMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          {savedMsg}
        </div>
      )}

      <form
        onSubmit={handleSave}
        noValidate
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-base font-semibold text-slate-900">
            Edit Product & Pricing
          </h2>
          <div className="text-xs text-slate-400">
            Last updated: {formatDateTimeKarachi(p.updatedAt)}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">Product Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">SKU</label>
            <input
              type="text"
              required
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Barcode</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                placeholder="EAN / UPC (type or scan)"
                className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
              <button
                type="button"
                onClick={() => setShowBarcodeScanner(true)}
                title="Scan barcode with camera"
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 whitespace-nowrap shrink-0"
              >
                <ScanBarcode className="h-4 w-4 shrink-0" />
                <span>Scan</span>
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Uncategorized</option>
              {categories
                .filter((c) => c.status === 'active' || String(c.id) === String(p.categoryId))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.status === 'archived' ? ' (Archived - Historical)' : ''}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Brand / Unit</label>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="Brand"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm"
              >
                {PRODUCT_UNIT_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.units.map((u) => (
                      <option key={u} value={u}>
                        {formatProductUnitLabel(u)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Purchase Price (PKR)
            </label>
            <input
              type="number"
              required
              min={0}
              step="0.01"
              value={purchasePricePkr}
              onChange={(e) => setPurchasePricePkr(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Selling Price (PKR)
            </label>
            <input
              type="number"
              required
              min={0}
              step="0.01"
              value={sellingPricePkr}
              onChange={(e) => setSellingPricePkr(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Min Stock Alert Level
            </label>
            <input
              type="number"
              min={0}
              step="any"
              value={minStockLevel}
              onChange={(e) => setMinStockLevel(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Target / Par Stock Level
            </label>
            <input
              type="number"
              min={0}
              step="any"
              value={targetStockLevel}
              onChange={(e) => setTargetStockLevel(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Preferred Supplier
            </label>
            <select
              value={preferredSupplierId}
              onChange={(e) => setPreferredSupplierId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">None / Auto-detect</option>
              {suppliers
                .filter((s) => s.status === 'active' || String(s.id) === String(p.preferredSupplierId))
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                    {s.status !== 'active' ? ` (${s.status})` : ''}
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Expiry Alert Window (Days)
            </label>
            <input
              type="number"
              min={1}
              max={365}
              step="1"
              value={defaultExpiryAlertDays}
              onChange={(e) => setDefaultExpiryAlertDays(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
          </div>

          <div className="sm:col-span-2 flex flex-wrap items-center gap-5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={batchTrackingEnabled}
                onChange={(e) => setBatchTrackingEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
              />
              Batch Tracking Enabled
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={expiryTrackingEnabled}
                onChange={(e) => setExpiryTrackingEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
              />
              Require Expiry Date on Purchase Receipt
            </label>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Price Change Reason (optional)
            </label>
            <input
              type="text"
              value={priceChangeReason}
              onChange={(e) => setPriceChangeReason(e.target.value)}
              placeholder="e.g. Supplier revision or seasonal pricing"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="sm:col-span-3">
            <ProductImagePicker
              label="Product Image (Browse or Take Photo)"
              imageUrl={imageUrl}
              localPreviewUrl={localImagePreview}
              uploading={uploading}
              disabled={saving}
              error={imageError}
              onSelectImage={handleSelectImage}
              onRemoveImage={handleRemoveImage}
              onRetryUpload={pendingImagePayload ? handleRetryImageUpload : undefined}
            />
          </div>

          <div className="sm:col-span-3">
            <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onNavigate(backPath)}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {saving ? 'Saving...' : 'Save Product Changes'}
          </button>
        </div>
      </form>

      {/* Owner-only Stock Batches Table (FEFO) */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Product Stock Batches — FEFO Order ({data.batches?.length || 0})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Active non-expired batches are consumed earliest-expiry-first at POS.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('/owner/inventory/batches')}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            Manage All Batches
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-2.5">Batch #</th>
                <th className="px-4 py-2.5">Source / Supplier</th>
                <th className="px-4 py-2.5">Expiry Date</th>
                <th className="px-4 py-2.5 text-right">Remaining / Init</th>
                <th className="px-4 py-2.5 text-right">Unit Cost</th>
                <th className="px-5 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {!data.batches || data.batches.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-6 text-center text-slate-500">
                    No batches recorded for this product yet.
                  </td>
                </tr>
              ) : (
                data.batches.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-50">
                    <td className="px-5 py-2.5 font-mono font-semibold text-slate-900">
                      {b.batchNumber}
                      {b.isLegacy && (
                        <span className="ml-1.5 text-[10px] font-sans text-slate-500">(Legacy)</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {b.purchaseNumber || 'Opening / Manual'}
                      {b.supplierName ? ` · ${b.supplierName}` : ''}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-slate-700">
                      {b.expiryDate ? formatDateKarachi(b.expiryDate) : '—'}
                      {b.daysUntilExpiry !== null && b.remainingQuantity > 0 && (
                        <span
                          className={`ml-1.5 text-[11px] ${
                            b.daysUntilExpiry < 0
                              ? 'text-rose-700 font-semibold'
                              : b.daysUntilExpiry <= 30
                              ? 'text-amber-700 font-semibold'
                              : 'text-slate-400'
                          }`}
                        >
                          ({b.daysUntilExpiry < 0 ? `${Math.abs(b.daysUntilExpiry)}d ago` : `${b.daysUntilExpiry}d`})
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                      <span className="font-semibold text-slate-900">{formatQty(b.remainingQuantity)}</span>
                      <span className="text-slate-400"> / {formatQty(b.initialQuantity)}</span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-700">
                      {formatPKR(b.unitCostSnapshotPaisa)}
                    </td>
                    <td className="px-5 py-2.5 capitalize font-medium">
                      <span
                        className={
                          b.effectiveStatus === 'expired'
                            ? 'text-rose-700'
                            : b.effectiveStatus === 'quarantined'
                            ? 'text-amber-700'
                            : b.effectiveStatus === 'active'
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                        }
                      >
                        {b.effectiveStatus.replace('_', ' ')}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Price Change History
            </h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {data.priceHistory.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No price changes recorded yet.
              </div>
            ) : (
              data.priceHistory.map((ph) => (
                <div key={ph.id} className="px-5 py-3 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-medium text-slate-900 capitalize">
                      {ph.priceType} Price · {ph.changedByName || 'Owner'}
                    </div>
                    <div className="text-slate-500">
                      {ph.reason || 'Updated'} · {formatDateTimeKarachi(ph.createdAt)}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <span className="text-slate-400 line-through mr-1.5">
                      {formatPKR(ph.previousPricePaisa)}
                    </span>
                    <span className="font-semibold text-slate-900">
                      {formatPKR(ph.newPricePaisa)}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Stock Movement History
            </h3>
          </div>
          <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
            {data.stockHistory.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                No inventory movements recorded yet.
              </div>
            ) : (
              data.stockHistory.map((m) => (
                <div key={m.id} className="px-5 py-3 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-medium text-slate-900 capitalize">
                      {m.movementType.replace('_', ' ')} · {m.userName || 'System'}
                    </div>
                    <div className="text-slate-500">
                      {m.reason} · {formatDateTimeKarachi(m.createdAt)}
                    </div>
                  </div>
                  <div className="text-right font-mono tabular-nums">
                    <div
                      className={`font-semibold ${
                        m.quantityChange > 0
                          ? 'text-emerald-700'
                          : m.quantityChange < 0
                          ? 'text-rose-700'
                          : 'text-slate-600'
                      }`}
                    >
                      {m.quantityChange > 0
                        ? `+${formatQty(m.quantityChange)}`
                        : formatQty(m.quantityChange)}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {formatQty(m.previousQty)} → {formatQty(m.newQty)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Owner Product Edit History with Before → After Diffs */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-slate-500" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Product Edit History — Before &amp; After ({data.editHistory?.length || 0})
            </h3>
          </div>
          <span className="text-[11px] text-slate-500">All changes by Owner &amp; Shopkeepers</span>
        </div>
        <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
          {!data.editHistory || data.editHistory.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No edits recorded for this product yet.
            </div>
          ) : (
            data.editHistory.map((entry) => (
              <div key={entry.id} className="px-5 py-3 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-medium text-slate-900">
                    {entry.actorName}{' '}
                    <span className="text-[11px] font-normal text-slate-500">
                      ({entry.actorRole === 'owner' ? 'Owner' : 'Shopkeeper'})
                    </span>
                    <span className="mx-1.5 text-slate-300">·</span>
                    <span className="text-[11px] font-normal text-slate-600 capitalize">
                      {entry.action.replace(/_/g, ' ').toLowerCase()}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono">
                    {formatDateTimeKarachi(entry.createdAt)}
                  </div>
                </div>
                {entry.changes.length > 0 ? (
                  <div className="space-y-1">
                    {entry.changes.map((c, idx) => (
                      <div key={`${entry.id}-${c.field}-${idx}`} className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="font-medium text-slate-600">{c.label}:</span>
                        <span className="rounded bg-rose-50 px-1.5 py-0.5 text-rose-700 line-through">
                          {c.before}
                        </span>
                        <span className="text-slate-400">→</span>
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-800">
                          {c.after}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-slate-600">{entry.summary || 'Updated'}</div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {confirmArchive && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Archive Product?
            </h3>
            <p className="text-sm text-slate-600">
              Archiving <strong>{p.name}</strong> hides it from POS and Shopkeeper product listings
              while preserving all historical orders, price logs, and stock history.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmArchive(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleArchiveOrRestore('archive')}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                Confirm Archive
              </button>
            </div>
          </div>
        </div>
      )}
      <BarcodeScannerModal
        open={showBarcodeScanner}
        onClose={() => setShowBarcodeScanner(false)}
        title="Scan Product Barcode"
        defaultContinuous={false}
        showModeToggle={false}
        hideSessionCount
        doneLabel="Close"
        inputPlaceholder="Type or scan barcode manually..."
        helperText="Scan the item's barcode with your camera or upload a photo to update the Barcode field."
        onScanCode={async (rawCode) => {
          const cleaned = normalizeScannedCode(rawCode);
          if (!cleaned) {
            return { status: 'error', code: rawCode, detail: 'Empty barcode detected.' };
          }
          setBarcode(cleaned);
          return {
            status: 'added',
            code: cleaned,
            productName: cleaned,
            detail: 'Barcode updated — click Save Changes to apply',
          };
        }}
      />
    </div>
  );
};
