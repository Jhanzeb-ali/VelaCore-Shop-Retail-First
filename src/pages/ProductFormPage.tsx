import React, { useEffect, useState } from 'react';
import { ArrowLeft, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { PRODUCT_UNITS, type ProductUnit, parsePkrToPaisaStrict } from '../shared/catalog.ts';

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
  minStockLevel?: string;
  targetStockLevel?: string;
  defaultExpiryAlertDays?: string;
  image?: string;
}

export const ProductFormPage: React.FC<{
  onNavigate: (path: string) => void;
}> = ({ onNavigate }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const base = isOwner ? '/owner' : '/seller';
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection, effectiveShopId } =
    useTargetWriteShop();

  const [categories, setCategories] = useState<CategoryOption[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierOption[]>([]);
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState<string>('');
  const [preferredSupplierId, setPreferredSupplierId] = useState<string>('');
  const [brand, setBrand] = useState('');
  const [unit, setUnit] = useState<ProductUnit>('Piece');
  const [description, setDescription] = useState('');
  const [purchasePricePkr, setPurchasePricePkr] = useState('');
  const [sellingPricePkr, setSellingPricePkr] = useState('');
  const [minStockLevel, setMinStockLevel] = useState('5');
  const [targetStockLevel, setTargetStockLevel] = useState('0');
  const [batchTrackingEnabled, setBatchTrackingEnabled] = useState(true);
  const [expiryTrackingEnabled, setExpiryTrackingEnabled] = useState(false);
  const [defaultExpiryAlertDays, setDefaultExpiryAlertDays] = useState('30');
  const [imageUrl, setImageUrl] = useState('');
  const [imageStorageKey, setImageStorageKey] = useState('');

  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  useEffect(() => {
    Promise.all([
      apiFetch<{ categories: CategoryOption[] }>('/api/categories?status=active', {
        headers: shopHeaders,
      }),
      apiFetch<{ suppliers: SupplierOption[] }>('/api/suppliers?status=active', {
        headers: shopHeaders,
      }),
    ])
      .then(([catRes, supRes]) => {
        setCategories(catRes.categories);
        setSuppliers(supRes.suppliers);
      })
      .catch(() => {});
  }, [effectiveShopId, shopHeaders]);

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

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const nextFieldErrs: FieldErrors = { ...fieldErrors, image: undefined };
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      nextFieldErrs.image = 'Only JPEG, PNG, or WebP images are allowed.';
      setFieldErrors(nextFieldErrs);
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      nextFieldErrs.image = 'Image size must be 2 MB or less.';
      setFieldErrors(nextFieldErrs);
      return;
    }

    setFieldErrors(nextFieldErrs);
    setUploading(true);
    setError(null);
    const previousTempKey = imageStorageKey;

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read image file'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{ url: string; storageKey: string }>(
        '/api/products/upload-image',
        {
          method: 'POST',
          headers: shopHeaders,
          body: JSON.stringify({
            fileName: file.name,
            mimeType: file.type,
            dataBase64: dataUrl,
          }),
        }
      );
      setImageUrl(res.url);
      setImageStorageKey(res.storageKey);
      if (previousTempKey && previousTempKey !== res.storageKey) {
        await cleanupTempUpload(previousTempKey);
      }
    } catch (err: unknown) {
      setFieldErrors((prev) => ({
        ...prev,
        image: err instanceof Error ? err.message : 'Image upload failed',
      }));
    } finally {
      setUploading(false);
    }
  };

  const handleClearImage = async () => {
    const oldKey = imageStorageKey;
    setImageUrl('');
    setImageStorageKey('');
    if (oldKey) {
      await cleanupTempUpload(oldKey);
    }
  };

  const validateForm = (): boolean => {
    const errs: FieldErrors = {};
    if (!name.trim()) errs.name = 'Product name is required.';
    if (!sku.trim()) errs.sku = 'SKU is required.';

    try {
      parsePkrToPaisaStrict(purchasePricePkr === '' ? '0' : purchasePricePkr);
    } catch (err) {
      errs.purchasePricePkr = err instanceof Error ? err.message : 'Invalid purchase price.';
    }

    try {
      parsePkrToPaisaStrict(sellingPricePkr === '' ? '0' : sellingPricePkr);
    } catch (err) {
      errs.sellingPricePkr = err instanceof Error ? err.message : 'Invalid selling price.';
    }

    const minStockNum = Number(minStockLevel);
    if (!Number.isInteger(minStockNum) || minStockNum < 0) {
      errs.minStockLevel = 'Minimum stock threshold must be a whole number of 0 or greater.';
    }

    const targetStockNum = Number(targetStockLevel || '0');
    if (!Number.isInteger(targetStockNum) || targetStockNum < 0) {
      errs.targetStockLevel = 'Target stock level must be a whole number of 0 or greater.';
    }

    const alertDaysNum = Number(defaultExpiryAlertDays || '30');
    if (!Number.isInteger(alertDaysNum) || alertDaysNum < 1 || alertDaysNum > 365) {
      errs.defaultExpiryAlertDays = 'Expiry alert days must be between 1 and 365.';
    }

    setFieldErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || uploading) return;
    if (needsSelection) {
      setError('Please select a target branch shop first.');
      return;
    }
    setError(null);
    if (!validateForm()) return;

    setSubmitting(true);
    try {
      const res = await apiFetch<{ product: { id: number } }>('/api/products', {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({
          sku: sku.trim(),
          barcode: barcode.trim() || null,
          name: name.trim(),
          categoryId: categoryId ? Number(categoryId) : null,
          preferredSupplierId: preferredSupplierId ? Number(preferredSupplierId) : null,
          brand: brand.trim() || null,
          unit,
          description: description.trim() || null,
          purchasePricePkr: purchasePricePkr.trim() || '0',
          sellingPricePkr: sellingPricePkr.trim() || '0',
          openingQty: 0,
          minStockLevel: parseInt(minStockLevel || '5', 10),
          targetStockLevel: parseInt(targetStockLevel || '0', 10),
          batchTrackingEnabled,
          expiryTrackingEnabled,
          defaultExpiryAlertDays: parseInt(defaultExpiryAlertDays || '30', 10),
          imageUrl: imageUrl || null,
          imageStorageKey: imageStorageKey || null,
        }),
      });
      onNavigate(`${base}/products/${res.product.id}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create product');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (imageStorageKey) {
      await cleanupTempUpload(imageStorageKey);
    }
    onNavigate(`${base}/products`);
  };

  return (
    <div className="max-w-3xl space-y-5">
      <button
        type="button"
        onClick={handleCancel}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to Products
      </button>

      <TargetShopBanner
        label="Target Product Branch"
        overrideShopId={overrideShopId}
        setOverrideShopId={setOverrideShopId}
      />

      <form
        onSubmit={handleSubmit}
        noValidate
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div>
          <h2 className="font-display text-lg font-semibold text-slate-900">Add New Product</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Define product catalog details, pricing in PKR, and low-stock alert threshold. Initial
            stock quantities are managed through Inventory & Stock Purchases.
          </p>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Product Name <span className="text-rose-600">*</span>
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Gentle Daily Face Wash 150ml"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              SKU <span className="text-rose-600">*</span>
            </label>
            <input
              type="text"
              value={sku}
              onChange={(e) => setSku(e.target.value)}
              placeholder="e.g. FW-150-01"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
            />
            {fieldErrors.sku && <p className="mt-1 text-xs text-rose-600">{fieldErrors.sku}</p>}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Barcode (optional)
            </label>
            <input
              type="text"
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
              placeholder="EAN / UPC"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
            />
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
              {PRODUCT_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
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
              step="1"
              value={minStockLevel}
              onChange={(e) => setMinStockLevel(e.target.value)}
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
              onChange={(e) => setPurchasePricePkr(e.target.value)}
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
              onChange={(e) => setSellingPricePkr(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.sellingPricePkr && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.sellingPricePkr}</p>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Target / Par Stock Level
            </label>
            <input
              type="number"
              min={0}
              step="1"
              value={targetStockLevel}
              onChange={(e) => setTargetStockLevel(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.targetStockLevel && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.targetStockLevel}</p>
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
              onChange={(e) => setDefaultExpiryAlertDays(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            {fieldErrors.defaultExpiryAlertDays && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.defaultExpiryAlertDays}</p>
            )}
          </div>

          <div className="flex flex-col justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={batchTrackingEnabled}
                onChange={(e) => setBatchTrackingEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
              />
              Enable Batch / Lot Tracking
            </label>
            <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={expiryTrackingEnabled}
                onChange={(e) => setExpiryTrackingEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
              />
              Require Expiry Dates on Receipt
            </label>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Product Image (JPEG, PNG, or WebP · max 2 MB)
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer">
                <Upload className="h-3.5 w-3.5" />
                {uploading ? 'Uploading...' : imageUrl ? 'Replace Image' : 'Upload Image'}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={uploading || submitting}
                  onChange={handleImageUpload}
                  className="hidden"
                />
              </label>
              {imageUrl && (
                <div className="flex items-center gap-2">
                  <img
                    src={imageUrl}
                    alt="Product preview"
                    referrerPolicy="no-referrer"
                    className="h-12 w-12 rounded-lg object-cover border border-slate-200"
                  />
                  <button
                    type="button"
                    onClick={handleClearImage}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Remove
                  </button>
                </div>
              )}
            </div>
            {fieldErrors.image && (
              <p className="mt-1 text-xs text-rose-600">{fieldErrors.image}</p>
            )}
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

        <div className="flex justify-end gap-3 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={handleCancel}
            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || uploading || needsSelection}
            className="rounded-lg bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            {submitting ? 'Saving Product...' : 'Save Product'}
          </button>
        </div>
      </form>
    </div>
  );
};
