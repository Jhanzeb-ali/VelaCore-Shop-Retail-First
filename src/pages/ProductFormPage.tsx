import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, Loader2, ScanBarcode, Sparkles } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { normalizeScannedCode } from '../lib/barcode.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { isPathPending, useNavigationStatus } from '../context/NavigationContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import {
  ProductImagePicker,
  type SelectedImagePayload,
} from '../components/ProductImagePicker.tsx';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal.tsx';
import {
  PRODUCT_UNIT_GROUPS,
  calcAmountPaisaForQty,
  compareQty,
  formatProductUnitLabel,
  type ProductUnit,
  parsePkrToPaisaStrict,
  parseQuantityStrict,
} from '../shared/catalog.ts';
import { formatPKR } from '../lib/format.ts';

interface CategoryOption {
  id: number;
  name: string;
}

interface SupplierOption {
  id: number;
  name: string;
}

interface FieldErrors {
  name?: string;
  sku?: string;
  barcode?: string;
  purchasePricePkr?: string;
  sellingPricePkr?: string;
  openingQty?: string;
  openingExpiryDate?: string;
  minStockLevel?: string;
  targetStockLevel?: string;
  defaultExpiryAlertDays?: string;
  image?: string;
}

function generateSkuFromName(productName: string): string {
  const tokens = productName
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const prefix =
    tokens.length === 0
      ? 'PRD'
      : tokens.length === 1
        ? tokens[0].slice(0, 6)
        : tokens
            .slice(0, 2)
            .map((t) => t.slice(0, 3))
            .join('-');
  const suffix = String(Math.floor(100 + Math.random() * 900));
  return `${prefix}-${suffix}`;
}

export const ProductFormPage: React.FC<{
  onNavigate: (path: string) => void;
}> = ({ onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection, effectiveShopId } =
    useTargetWriteShop();

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const prevShopIdRef = useRef<number | null>(effectiveShopId);

  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [showBarcodeScanner, setShowBarcodeScanner] = useState(false);
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [preferredSupplierId, setPreferredSupplierId] = useState<string>('');
  const [brand, setBrand] = useState('');
  const [unit, setUnit] = useState<ProductUnit>('Piece');
  const [description, setDescription] = useState('');
  const [purchasePricePkr, setPurchasePricePkr] = useState('');
  const [sellingPricePkr, setSellingPricePkr] = useState('');
  const [openingQty, setOpeningQty] = useState('0');
  const [openingBatchNumber, setOpeningBatchNumber] = useState('');
  const [openingManufacturingDate, setOpeningManufacturingDate] = useState('');
  const [openingExpiryDate, setOpeningExpiryDate] = useState('');
  const [minStockLevel, setMinStockLevel] = useState('5');
  const [targetStockLevel, setTargetStockLevel] = useState('0');
  const [batchTrackingEnabled, setBatchTrackingEnabled] = useState(true);
  const [expiryTrackingEnabled, setExpiryTrackingEnabled] = useState(false);
  const [defaultExpiryAlertDays, setDefaultExpiryAlertDays] = useState('30');

  // Image state (local preview shows immediately even while upload runs or fails)
  const [imageUrl, setImageUrl] = useState('');
  const [imageStorageKey, setImageStorageKey] = useState('');
  const [localImagePreview, setLocalImagePreview] = useState('');
  const [pendingImagePayload, setPendingImagePayload] = useState<SelectedImagePayload | null>(null);

  const [uploading, setUploading] = useState(false);
  const [loadingRefs, setLoadingRefs] = useState(false);
  const [submittingMode, setSubmittingMode] = useState<'save' | 'another' | null>(null);
  const [leavingPage, setLeavingPage] = useState(false);
  const submitting = submittingMode !== null;
  const { isNavigating, pendingPath } = useNavigationStatus();
  const [error, setError] = useState<string | null>(null);
  const [lastCreated, setLastCreated] = useState<{ id: number; name: string; sku: string } | null>(
    null
  );
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  const clearFieldError = (field: keyof FieldErrors) => {
    setFieldErrors((prev) => (prev[field] ? { ...prev, [field]: undefined } : prev));
  };

  useEffect(() => {
    if (prevShopIdRef.current !== effectiveShopId) {
      // Prevent stale cross-shop category/supplier IDs when switching branches
      setCategoryId('');
      setPreferredSupplierId('');
      prevShopIdRef.current = effectiveShopId;
    }

    if (!effectiveShopId) {
      setCategories([]);
      setSuppliers([]);
      return;
    }

    let cancelled = false;
    setLoadingRefs(true);
    Promise.all([
      apiFetch<{ categories: CategoryOption[] }>('/api/categories?status=active', {
        headers: shopHeaders,
      }),
      apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=active', {
        headers: shopHeaders,
      }),
    ])
      .then(([catRes, supRes]) => {
        if (cancelled) return;
        setCategories(catRes.categories);
        setSuppliers(supRes.suppliers);
      })
      .catch(() => {
        if (!cancelled) {
          setCategories([]);
          setSuppliers([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingRefs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveShopId, shopHeaders]);

  const marginPreview = useMemo(() => {
    if (!isOwner) return null;
    if (purchasePricePkr.trim() === '' || sellingPricePkr.trim() === '') return null;
    const cost = Number(purchasePricePkr);
    const sell = Number(sellingPricePkr);
    if (!Number.isFinite(cost) || !Number.isFinite(sell) || cost < 0 || sell < 0) return null;
    const profit = sell - cost;
    const pct = sell > 0 ? (profit / sell) * 100 : 0;
    return { profit, pct, isLoss: sell < cost };
  }, [isOwner, purchasePricePkr, sellingPricePkr]);

  const cleanupTempUpload = async (key: string) => {
    if (!key) return;
    try {
      await apiFetch(`/api/products/images/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers: shopHeaders,
      });
    } catch {
      // ignore cleanup errors
    }
  };

  const uploadPayload = async (payload: SelectedImagePayload) => {
    setUploading(true);
    clearFieldError('image');
    setError(null);
    const previousTempKey = imageStorageKey;

    try {
      const res = await apiFetch<{ url: string; storageKey: string }>(
        '/api/products/upload-image',
        {
          method: 'POST',
          headers: shopHeaders,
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
      if (previousTempKey && previousTempKey !== res.storageKey) {
        await cleanupTempUpload(previousTempKey);
      }
    } catch (err: unknown) {
      setImageUrl('');
      setImageStorageKey('');
      setPendingImagePayload(payload);
      setFieldErrors((prev) => ({
        ...prev,
        image: err instanceof Error ? err.message : 'Image upload failed',
      }));
    } finally {
      setUploading(false);
    }
  };

  const handleSelectImage = async (payload: SelectedImagePayload, previewDataUrl: string) => {
    setLocalImagePreview(previewDataUrl);
    await uploadPayload(payload);
  };

  const handleRetryUpload = async () => {
    if (!pendingImagePayload) return;
    await uploadPayload(pendingImagePayload);
  };

  const handleClearImage = async () => {
    const oldKey = imageStorageKey;
    setImageUrl('');
    setImageStorageKey('');
    setLocalImagePreview('');
    setPendingImagePayload(null);
    clearFieldError('image');
    if (oldKey) {
      await cleanupTempUpload(oldKey);
    }
  };

  const validateForm = (): boolean => {
    const errs: FieldErrors = {};
    if (!name.trim()) errs.name = 'Product name is required.';
    if (!sku.trim()) errs.sku = 'SKU is required.';

    if (purchasePricePkr.trim() === '') {
      errs.purchasePricePkr = 'Purchase price is required (enter 0 if none).';
    } else {
      try {
        parsePkrToPaisaStrict(purchasePricePkr);
      } catch (err) {
        errs.purchasePricePkr = err instanceof Error ? err.message : 'Invalid purchase price.';
      }
    }

    if (sellingPricePkr.trim() === '') {
      errs.sellingPricePkr = 'Selling price is required.';
    } else {
      try {
        parsePkrToPaisaStrict(sellingPricePkr);
      } catch (err) {
        errs.sellingPricePkr = err instanceof Error ? err.message : 'Invalid selling price.';
      }
    }

    let openingQtyNum = 0;
    try {
      openingQtyNum = parseQuantityStrict(openingQty === '' ? '0' : openingQty, {
        allowZero: true,
        max: 1_000_000,
        label: 'Opening stock quantity',
      });
    } catch (err) {
      errs.openingQty =
        err instanceof Error
          ? err.message
          : 'Opening stock quantity must be between 0 and 1,000,000 (up to 3 decimals).';
    }

    if (openingQtyNum > 0 && expiryTrackingEnabled && !openingExpiryDate.trim()) {
      errs.openingExpiryDate =
        'Expiry date is required when expiry tracking is enabled and opening stock is greater than 0.';
    } else if (
      openingQtyNum > 0 &&
      openingManufacturingDate.trim() &&
      openingExpiryDate.trim() &&
      openingExpiryDate < openingManufacturingDate
    ) {
      errs.openingExpiryDate = 'Expiry date cannot be earlier than manufacturing date.';
    }

    try {
      parseQuantityStrict(minStockLevel === '' ? '0' : minStockLevel, {
        allowZero: true,
        max: 1_000_000,
        label: 'Minimum stock threshold',
      });
    } catch (err) {
      errs.minStockLevel =
        err instanceof Error
          ? err.message
          : 'Minimum stock threshold must be 0 or greater (up to 3 decimals).';
    }

    try {
      parseQuantityStrict(targetStockLevel === '' ? '0' : targetStockLevel, {
        allowZero: true,
        max: 1_000_000,
        label: 'Target stock level',
      });
    } catch (err) {
      errs.targetStockLevel =
        err instanceof Error
          ? err.message
          : 'Target stock level must be 0 or greater (up to 3 decimals).';
    }

    const alertDaysNum = Number(defaultExpiryAlertDays || '30');
    if (!Number.isInteger(alertDaysNum) || alertDaysNum < 1 || alertDaysNum > 365) {
      errs.defaultExpiryAlertDays = 'Expiry alert days must be between 1 and 365.';
    }

    if (localImagePreview && !imageStorageKey && pendingImagePayload) {
      errs.image =
        'Selected image has not finished uploading yet. Click "Retry Upload" or remove it before saving.';
    }

    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const resetForNextProduct = () => {
    setName('');
    setSku('');
    setBarcode('');
    setBrand('');
    setDescription('');
    setPurchasePricePkr('');
    setSellingPricePkr('');
    setOpeningQty('0');
    setOpeningBatchNumber('');
    setOpeningManufacturingDate('');
    setOpeningExpiryDate('');
    setImageUrl('');
    setImageStorageKey('');
    setLocalImagePreview('');
    setPendingImagePayload(null);
    setFieldErrors({});
    setTimeout(() => nameInputRef.current?.focus(), 0);
  };

  const submitProduct = async (addAnother: boolean) => {
    if (submitting || uploading) return;
    if (needsSelection) {
      setError('Please select a target branch shop first.');
      return;
    }
    setError(null);
    setLastCreated(null);
    if (!validateForm()) return;

    const openingQtyVal = parseQuantityStrict(openingQty === '' ? '0' : openingQty, {
      allowZero: true,
      max: 1_000_000,
    });
    const minStockVal = parseQuantityStrict(minStockLevel === '' ? '5' : minStockLevel, {
      allowZero: true,
      max: 1_000_000,
    });
    const targetStockVal = parseQuantityStrict(targetStockLevel === '' ? '0' : targetStockLevel, {
      allowZero: true,
      max: 1_000_000,
    });
    const savedName = name.trim();
    const savedSku = sku.trim();
    setSubmittingMode(addAnother ? 'another' : 'save');
    try {
      const res = await apiFetch<{ product: { id: number } }>('/api/products', {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({
          sku: savedSku,
          barcode: barcode.trim() || null,
          name: savedName,
          categoryId: categoryId ? Number(categoryId) : null,
          preferredSupplierId: preferredSupplierId ? Number(preferredSupplierId) : null,
          brand: brand.trim() || null,
          unit,
          description: description.trim() || null,
          purchasePricePkr: purchasePricePkr.trim() || '0',
          sellingPricePkr: sellingPricePkr.trim() || '0',
          openingQty: openingQtyVal,
          openingBatchNumber: openingQtyVal > 0 ? openingBatchNumber.trim() || null : null,
          openingManufacturingDate:
            openingQtyVal > 0 ? openingManufacturingDate.trim() || null : null,
          openingExpiryDate: openingQtyVal > 0 ? openingExpiryDate.trim() || null : null,
          minStockLevel: minStockVal,
          targetStockLevel: targetStockVal,
          batchTrackingEnabled: Boolean(batchTrackingEnabled || expiryTrackingEnabled),
          expiryTrackingEnabled,
          defaultExpiryAlertDays: parseInt(defaultExpiryAlertDays || '30', 10),
          imageUrl: imageUrl || null,
          imageStorageKey: imageStorageKey || null,
        }),
      });

      if (addAnother) {
        setLastCreated({ id: res.product.id, name: savedName, sku: savedSku });
        resetForNextProduct();
      } else {
        onNavigate(`${base}/products/${res.product.id}`);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create product');
    } finally {
      setSubmittingMode(null);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitProduct(false);
  };

  const handleCancel = async () => {
    if (leavingPage) return;
    setLeavingPage(true);
    if (imageStorageKey) {
      await cleanupTempUpload(imageStorageKey);
    }
    onNavigate(`${base}/products`);
  };

  const minStockNumVal = Number(minStockLevel) || 0;
  const targetStockNumVal = Number(targetStockLevel) || 0;
  const openingQtyValPreview = useMemo(() => {
    try {
      return openingQty.trim() === ''
        ? 0
        : parseQuantityStrict(openingQty, { allowZero: true, max: 1_000_000 });
    } catch {
      return Math.max(0, Number(openingQty) || 0);
    }
  }, [openingQty]);
  const openingStockValuePaisa = useMemo(() => {
    if (openingQtyValPreview <= 0 || !purchasePricePkr.trim()) return 0;
    try {
      const unitPaisa = parsePkrToPaisaStrict(purchasePricePkr);
      return calcAmountPaisaForQty(unitPaisa, openingQtyValPreview);
    } catch {
      return 0;
    }
  }, [openingQtyValPreview, purchasePricePkr]);

  return (
    <div className="max-w-3xl space-y-5">
      <button
        type="button"
        disabled={leavingPage || isPathPending(`${base}/products`, pendingPath, isNavigating)}
        onClick={handleCancel}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 disabled:opacity-60"
      >
        {leavingPage || isPathPending(`${base}/products`, pendingPath, isNavigating) ? (
          <Loader2 className="h-4 w-4 animate-spin text-blue-700" />
        ) : (
          <ArrowLeft className="h-4 w-4" />
        )}
        {leavingPage || isPathPending(`${base}/products`, pendingPath, isNavigating)
          ? 'Returning to Products...'
          : 'Back to Products'}
      </button>

      <TargetShopBanner
        label="Target Product Branch"
        overrideShopId={overrideShopId}
        setOverrideShopId={setOverrideShopId}
      />

      {lastCreated && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
            <span>
              <strong>{lastCreated.name}</strong> ({lastCreated.sku}) saved successfully. You can
              add another product below.
            </span>
          </div>
          <button
            type="button"
            disabled={isNavigating}
            onClick={() => onNavigate(`${base}/products/${lastCreated.id}`)}
            className="inline-flex items-center gap-1 font-semibold text-emerald-800 underline hover:text-emerald-950 disabled:opacity-60"
          >
            {isPathPending(`${base}/products/${lastCreated.id}`, pendingPath, isNavigating) && (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            View Product
          </button>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        noValidate
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">Add New Product</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Add product photo (browse or camera), catalog details, pricing in PKR, actual opening
            stock in this branch, and low-stock alert threshold.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700"
          >
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Product Image Picker — Prominent preview + Browse + Live Camera */}
          <div className="sm:col-span-2">
            <ProductImagePicker
              label="Product Image (optional — Browse or Take Photo)"
              imageUrl={imageUrl}
              localPreviewUrl={localImagePreview}
              uploading={uploading}
              disabled={submitting || needsSelection}
              error={fieldErrors.image || null}
              onSelectImage={handleSelectImage}
              onRemoveImage={handleClearImage}
              onRetryUpload={pendingImagePayload ? handleRetryUpload : undefined}
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Product Name <span className="text-rose-600">*</span>
            </label>
            <input
              ref={nameInputRef}
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                clearFieldError('name');
              }}
              placeholder="e.g. Gentle Daily Face Wash 150ml"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-medium text-slate-700">
                SKU <span className="text-rose-600">*</span>
              </label>
              <button
                type="button"
                onClick={() => {
                  setSku(generateSkuFromName(name));
                  clearFieldError('sku');
                }}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:text-blue-900"
              >
                <Sparkles className="h-3 w-3" />
                Auto SKU
              </button>
            </div>
            <input
              type="text"
              value={sku}
              onChange={(e) => {
                setSku(e.target.value);
                clearFieldError('sku');
              }}
              placeholder="e.g. FW-150-01"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
            />
            {fieldErrors.sku && <p className="mt-1 text-xs text-rose-600">{fieldErrors.sku}</p>}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Barcode (optional)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={barcode}
                onChange={(e) => {
                  setBarcode(e.target.value);
                  clearFieldError('barcode');
                }}
                onKeyDown={(e) => {
                  // Prevent USB barcode scanners sending Enter from submitting prematurely
                  if (e.key === 'Enter') e.preventDefault();
                }}
                placeholder="EAN / UPC (type or scan)"
                className="flex-1 min-w-0 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
              <button
                type="button"
                disabled={submitting || needsSelection}
                onClick={() => setShowBarcodeScanner(true)}
                title="Scan barcode with camera"
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <ScanBarcode className="h-4 w-4 shrink-0" />
                <span>Scan</span>
              </button>
            </div>
            {fieldErrors.barcode && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.barcode}</p>
            )}
          </div>

          <div>
            <label className="flex items-center justify-between text-xs font-medium text-slate-700 mb-1">
              <span>Category</span>
              {loadingRefs && (
                <span className="inline-flex items-center gap-1 text-[11px] font-normal text-blue-700">
                  <Loader2 className="h-3 w-3 animate-spin" /> Loading...
                </span>
              )}
            </label>
            <select
              value={categoryId}
              disabled={loadingRefs}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-70"
            >
              <option value="">{loadingRefs ? 'Loading categories...' : 'Uncategorized'}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Brand (optional)
            </label>
            <input
              type="text"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
              placeholder="e.g. CeraVe, Garnier"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Unit</label>
            <select
              value={unit}
              onChange={(e) => setUnit(e.target.value as ProductUnit)}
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
              Minimum Stock Threshold
            </label>
            <input
              type="number"
              min={0}
              step="any"
              value={minStockLevel}
              onChange={(e) => {
                setMinStockLevel(e.target.value);
                clearFieldError('minStockLevel');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.minStockLevel && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.minStockLevel}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Purchase Price (PKR) <span className="text-rose-600">*</span>
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={purchasePricePkr}
              onChange={(e) => {
                setPurchasePricePkr(e.target.value);
                clearFieldError('purchasePricePkr');
              }}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.purchasePricePkr && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.purchasePricePkr}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Selling Price (PKR) <span className="text-rose-600">*</span>
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={sellingPricePkr}
              onChange={(e) => {
                setSellingPricePkr(e.target.value);
                clearFieldError('sellingPricePkr');
              }}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.sellingPricePkr && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.sellingPricePkr}</p>
            )}
          </div>

          {marginPreview && (
            <div
              className={`sm:col-span-2 rounded-lg border px-3.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
                marginPreview.isLoss
                  ? 'border-amber-300 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              }`}
            >
              <span>
                {marginPreview.isLoss
                  ? 'Warning: Selling price is below purchase cost.'
                  : 'Estimated Unit Profit'}
              </span>
              <span className="font-mono font-semibold tabular-nums">
                PKR{' '}
                {marginPreview.profit.toLocaleString('en-PK', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}{' '}
                ({marginPreview.pct.toFixed(1)}% margin)
              </span>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Target / Par Stock Level
            </label>
            <input
              type="number"
              min={0}
              step="any"
              value={targetStockLevel}
              onChange={(e) => {
                setTargetStockLevel(e.target.value);
                clearFieldError('targetStockLevel');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.targetStockLevel && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.targetStockLevel}</p>
            )}
            {!fieldErrors.targetStockLevel &&
              compareQty(targetStockNumVal, 0) > 0 &&
              compareQty(targetStockNumVal, minStockNumVal) < 0 && (
                <p className="mt-1 text-[11px] text-amber-700">
                  Tip: Target level is normally equal to or higher than minimum threshold.
                </p>
              )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Preferred Supplier (optional)
            </label>
            <select
              value={preferredSupplierId}
              onChange={(e) => setPreferredSupplierId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">None / Auto-detect from last purchase</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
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
              onChange={(e) => {
                setDefaultExpiryAlertDays(e.target.value);
                clearFieldError('defaultExpiryAlertDays');
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.defaultExpiryAlertDays && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.defaultExpiryAlertDays}</p>
            )}
          </div>

          <div className="sm:col-span-2 rounded-lg border border-blue-200 bg-blue-50/50 p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <label
                  htmlFor="opening-stock-qty"
                  className="block text-xs font-semibold text-slate-900"
                >
                  Opening / Current Stock Quantity ({unit})
                </label>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Enter how much stock is currently available in this branch. Leave 0 if you want to
                  add stock later via Purchases or Inventory.
                </p>
              </div>
              {isOwner && openingQtyValPreview > 0 && openingStockValuePaisa > 0 && (
                <div className="text-right">
                  <div className="text-[11px] text-slate-500">Opening Stock Value</div>
                  <div className="font-mono text-xs font-semibold text-blue-700">
                    {formatPKR(openingStockValuePaisa)}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <input
                  id="opening-stock-qty"
                  type="number"
                  min={0}
                  max={1000000}
                  step="any"
                  value={openingQty}
                  onChange={(e) => {
                    setOpeningQty(e.target.value);
                    clearFieldError('openingQty');
                    clearFieldError('openingExpiryDate');
                  }}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
                />
                {fieldErrors.openingQty && (
                  <p className="mt-1 text-xs text-rose-600">{fieldErrors.openingQty}</p>
                )}
              </div>

              {Number(openingQty) > 0 && (
                <div>
                  <input
                    type="text"
                    aria-label="Opening batch number"
                    value={openingBatchNumber}
                    onChange={(e) => setOpeningBatchNumber(e.target.value)}
                    placeholder={`Batch # (default: OPEN-${sku.trim() || 'SKU'})`}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
              )}
            </div>

            {Number(openingQty) > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Manufacturing Date (optional)
                  </label>
                  <input
                    type="date"
                    value={openingManufacturingDate}
                    onChange={(e) => {
                      setOpeningManufacturingDate(e.target.value);
                      clearFieldError('openingExpiryDate');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-700 mb-1">
                    Expiry Date{' '}
                    {expiryTrackingEnabled ? (
                      <span className="text-rose-600">*</span>
                    ) : (
                      '(optional)'
                    )}
                  </label>
                  <input
                    type="date"
                    required={expiryTrackingEnabled && Number(openingQty) > 0}
                    value={openingExpiryDate}
                    onChange={(e) => {
                      setOpeningExpiryDate(e.target.value);
                      clearFieldError('openingExpiryDate');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm focus:border-blue-600 focus:outline-none"
                  />
                  {fieldErrors.openingExpiryDate && (
                    <p className="mt-1 text-xs text-rose-600">{fieldErrors.openingExpiryDate}</p>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-col justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 sm:col-span-2 sm:flex-row sm:items-center sm:justify-start sm:gap-6">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={batchTrackingEnabled || expiryTrackingEnabled}
                disabled={expiryTrackingEnabled}
                onChange={(e) => setBatchTrackingEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 disabled:opacity-70"
              />
              Enable Batch / Lot Tracking
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={expiryTrackingEnabled}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setExpiryTrackingEnabled(checked);
                  if (checked) setBatchTrackingEnabled(true);
                  clearFieldError('openingExpiryDate');
                }}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
              />
              Require Expiry Dates on Receipt
            </label>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Description (optional)
            </label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional notes, variant details, or packaging description..."
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div className="flex flex-wrap justify-end gap-2.5 pt-3 border-t border-slate-100">
          <button
            type="button"
            disabled={leavingPage || submitting}
            onClick={handleCancel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {leavingPage && <Loader2 className="h-4 w-4 animate-spin text-blue-700" />}
            {leavingPage ? 'Cancelling...' : 'Cancel'}
          </button>
          <button
            type="button"
            onClick={() => void submitProduct(true)}
            disabled={submitting || uploading || needsSelection || leavingPage}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-60"
          >
            {submittingMode === 'another' && <Loader2 className="h-4 w-4 animate-spin" />}
            {submittingMode === 'another' ? 'Saving...' : 'Save & Add Another'}
          </button>
          <button
            type="submit"
            disabled={submitting || uploading || needsSelection || leavingPage}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            {submittingMode === 'save' && <Loader2 className="h-4 w-4 animate-spin" />}
            {submittingMode === 'save' ? 'Saving Product...' : 'Save Product'}
          </button>
        </div>
      </form>

      <BarcodeScannerModal
        open={showBarcodeScanner}
        onClose={() => setShowBarcodeScanner(false)}
        title="Scan Product Barcode"
        defaultContinuous={false}
        showModeToggle={false}
        hideSessionCount
        doneLabel="Close"
        inputPlaceholder="Type or scan barcode manually..."
        helperText="Scan the item's barcode with your camera or upload a photo to fill the Barcode field."
        onScanCode={async (rawCode) => {
          const cleaned = normalizeScannedCode(rawCode);
          if (!cleaned) {
            return {
              status: 'error',
              code: rawCode,
              detail: 'Empty barcode detected. Please try again.',
            };
          }
          setBarcode(cleaned);
          clearFieldError('barcode');
          return {
            status: 'added',
            code: cleaned,
            productName: cleaned,
            detail: 'Barcode filled into form',
          };
        }}
      />
    </div>
  );
};
