import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  Minus,
  Package,
  Plus,
  ScanBarcode,
  Search,
  ShoppingCart,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { findProductByScannedCode, normalizeScannedCode } from '../lib/barcode.ts';
import { formatDateKarachi, formatPKR, makeIdempotencyKey } from '../lib/format.ts';
import {
  addQty,
  calcAmountPaisaForQty,
  compareQty,
  formatQty,
  normalizeQty,
  parseQuantityStrict,
  subQty,
} from '../shared/catalog.ts';
import { formatCustomerCnic, normalizeCustomerCnic } from '../shared/udhar.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import {
  SalesInvoicePrint,
  type PrintableOrder,
  type PrintableOrderItem,
} from '../components/PrintViews.tsx';
import { BarcodeScannerModal, type ScanOutcome } from '../components/BarcodeScannerModal.tsx';

interface PosProduct {
  id: number;
  sku: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  categoryId: number | null;
  categoryName: string | null;
  imageUrl: string | null;
  unit: string;
  sellingPricePaisa: number;
  availableQty: number;
  currentQty: number;
  expiredQty?: number;
  quarantinedQty?: number;
  activeBatchCount?: number;
  nearestExpiryDate?: string | null;
  minStockLevel: number;
  stockStatus: 'in' | 'low' | 'out';
  status: string;
}

interface PosBatchOption {
  id: number;
  batchNumber: string;
  expiryDate: string | null;
  remainingQuantity: number;
  daysUntilExpiry: number | null;
  fefoRank: number;
  isLegacy: boolean;
}

interface PosCategory {
  id: number;
  name: string;
}

interface PosCustomer {
  id: number;
  customerCode: string | null;
  name: string;
  phone: string | null;
  cnic?: string | null;
  city: string | null;
  status?: 'active' | 'inactive';
  isWalkIn: boolean;
  orderCount?: number;
  outstandingBalancePaisa?: number;
  lateFeeDuePaisa?: number;
  lastPurchaseDate?: string | null;
}

interface PosCustomerPreview {
  customerId: number;
  statsScope: 'store_wide' | 'seller_own';
  orderCount: number;
  netPurchasesPaisa: number;
  outstandingBalancePaisa: number;
  lateFeeDuePaisa?: number;
  overdueOrderCount?: number;
  lastPurchaseDate: string | null;
  notes: Array<{ id: number; noteType: string; note: string; createdAt: string }>;
}

interface CartLine {
  product: PosProduct;
  quantity: number;
  lineDiscountPkr: string;
  overrideSellingPricePkr: string;
  selectedBatchId?: number | null;
}

export const POSPage: React.FC<{
  initialQuery?: string;
  onNavigate?: (path: string) => void;
}> = ({ initialQuery = '', onNavigate }) => {
  const { user, settings } = useAuth();
  const isOwner = user?.role === 'owner';
  const {
    overrideShopId,
    setOverrideShopId,
    effectiveShopId,
    shopHeaders,
    needsSelection,
  } = useTargetWriteShop();
  const sellerMaxDiscountPercent = settings?.sellerMaxDiscountPercent ?? 0;
  const canApplyDiscounts = isOwner || sellerMaxDiscountPercent > 0;
  const canOverridePrice = isOwner || Boolean(settings?.allowSellerPriceOverride);

  const [products, setProducts] = useState<PosProduct[]>([]);
  const [categories, setCategories] = useState<PosCategory[]>([]);
  const [customers, setCustomers] = useState<PosCustomer[]>([]);

  const [search, setSearch] = useState(initialQuery);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [inStockOnly, setInStockOnly] = useState(false);

  const [selectedCustomerId, setSelectedCustomerId] = useState<number | ''>('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [qtyDrafts, setQtyDrafts] = useState<Record<number, string>>({});
  const [productBatchesById, setProductBatchesById] = useState<Record<number, PosBatchOption[]>>({});

  const [discountPkr, setDiscountPkr] = useState<string>('0');
  const [discountReason, setDiscountReason] = useState<string>('');
  const [extraChargesPkr, setExtraChargesPkr] = useState<string>('0');
  const [paymentMethod, setPaymentMethod] = useState<string>('Cash');
  const [paidMode, setPaidMode] = useState<'full' | 'partial' | 'unpaid'>('full');
  const [customPaidPkr, setCustomPaidPkr] = useState<string>('');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [notes, setNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeIdempotencyKey('pos'));

  // Quick New Customer modal
  const [showNewCustomer, setShowNewCustomer] = useState(false);
  const [newCustName, setNewCustName] = useState('');
  const [newCustPhone, setNewCustPhone] = useState('');
  const [newCustCnic, setNewCustCnic] = useState('');
  const [newCustAltPhone, setNewCustAltPhone] = useState('');
  const [newCustCity, setNewCustCity] = useState('');
  const [newCustEmail, setNewCustEmail] = useState('');
  const [newCustAddress, setNewCustAddress] = useState('');
  const [newCustNotes, setNewCustNotes] = useState('');
  const [creatingCustomer, setCreatingCustomer] = useState(false);
  const [customerPreview, setCustomerPreview] = useState<PosCustomerPreview | null>(null);

  // Inline Udhar customer identification (when partial/unpaid selected)
  const [udharName, setUdharName] = useState('');
  const [udharPhone, setUdharPhone] = useState('');
  const [udharCnic, setUdharCnic] = useState('');

  // Completed sale summary & optional invoice preview
  const [completedSale, setCompletedSale] = useState<{
    orderId: number;
    invoiceId: number | null;
    order: PrintableOrder;
    items: PrintableOrderItem[];
    paymentMethod: string;
    showReceipt: boolean;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const cartRef = useRef<CartLine[]>(cart);
  const productsRef = useRef<PosProduct[]>(products);
  cartRef.current = cart;
  productsRef.current = products;

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const fetchOpts = shopHeaders ? { headers: shopHeaders } : undefined;
      const [prodRes, catRes, custRes] = await Promise.all([
        apiFetch<{ products: PosProduct[] }>('/api/pos/products', fetchOpts),
        apiFetch<{ categories: PosCategory[] }>('/api/pos/categories', fetchOpts),
        apiFetch<{ customers: PosCustomer[] }>('/api/customers?status=active&pageSize=200', fetchOpts),
      ]);
      setProducts(prodRes.products);
      setCategories(catRes.categories);
      setCustomers(custRes.customers);
      const validExisting = custRes.customers.some((c) => c.id === Number(selectedCustomerId));
      if (!selectedCustomerId || !validExisting) {
        const allowDefaultWalkIn =
          (settings?.customerSelectionOptional ?? true) &&
          (settings?.defaultWalkInCustomerEnabled ?? true);
        if (allowDefaultWalkIn) {
          const walkIn = custRes.customers.find((c) => c.isWalkIn) || custRes.customers[0];
          setSelectedCustomerId(walkIn ? walkIn.id : '');
        } else {
          setSelectedCustomerId('');
        }
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load POS catalog');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setCart([]);
    setQtyDrafts({});
    setProductBatchesById({});
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveShopId]);

  useEffect(() => {
    const id = Number(selectedCustomerId);
    const chosen = customers.find((c) => c.id === id);
    if (!id || !chosen || chosen.isWalkIn) {
      setCustomerPreview(null);
      setUdharName('');
      setUdharPhone('');
      setUdharCnic('');
      return;
    }
    setUdharName(chosen.name || '');
    setUdharPhone(chosen.phone || '');
    setUdharCnic(chosen.cnic || '');
    let cancelled = false;
    apiFetch<{
      statsScope: 'store_wide' | 'seller_own';
      customer?: { phone?: string | null; cnic?: string | null };
      summary: {
        orderCount: number;
        netPurchasesPaisa: number;
        outstandingBalancePaisa: number;
        totalLateFeesDuePaisa?: number;
        overdueOrderCount?: number;
        lastPurchaseDate: string | null;
      };
      notes: Array<{ id: number; noteType: string; note: string; createdAt: string }>;
    }>(`/api/customers/${id}`, shopHeaders ? { headers: shopHeaders } : undefined)
      .then((res) => {
        if (cancelled) return;
        if (res.customer?.phone && !chosen.phone) setUdharPhone(res.customer.phone);
        if (res.customer?.cnic && !chosen.cnic) setUdharCnic(res.customer.cnic);
        setCustomerPreview({
          customerId: id,
          statsScope: res.statsScope,
          orderCount: res.summary.orderCount,
          netPurchasesPaisa: res.summary.netPurchasesPaisa,
          outstandingBalancePaisa: res.summary.outstandingBalancePaisa,
          lateFeeDuePaisa: res.summary.totalLateFeesDuePaisa ?? 0,
          overdueOrderCount: res.summary.overdueOrderCount ?? 0,
          lastPurchaseDate: res.summary.lastPurchaseDate,
          notes: (res.notes || []).slice(0, 2),
        });
      })
      .catch(() => {
        if (!cancelled) setCustomerPreview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCustomerId, customers, effectiveShopId]);

  useEffect(() => {
    const methods = settings?.paymentMethods;
    if (methods?.length) {
      setPaymentMethod(
        settings?.defaultPaymentMethod && methods.includes(settings.defaultPaymentMethod)
          ? settings.defaultPaymentMethod
          : methods[0]
      );
    }
  }, [settings]);

  // Fast keyboard shortcuts: '/' focuses search, 'F2' opens camera barcode scanner
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'F2' && !showReviewModal && !showNewCustomer && !completedSale) {
        e.preventDefault();
        setShowScanner((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showReviewModal, showNewCustomer, completedSale]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (categoryFilter !== 'all' && String(p.categoryId || '') !== categoryFilter) {
        return false;
      }
      if (inStockOnly && p.availableQty <= 0) {
        return false;
      }
      if (!q) return true;
      return `${p.name} ${p.sku} ${p.barcode || ''} ${p.brand || ''}`.toLowerCase().includes(q);
    });
  }, [products, search, categoryFilter, inStockOnly]);

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) =>
        c.id === Number(selectedCustomerId) ||
        `${c.customerCode || ''} ${c.name} ${c.phone || ''} ${c.cnic || ''} ${c.city || ''}`
          .toLowerCase()
          .includes(q)
    );
  }, [customers, customerSearch, selectedCustomerId]);

  const loadOwnerBatchesForProduct = (productId: number) => {
    if (!isOwner) return;
    apiFetch<{ batches: PosBatchOption[] }>(
      `/api/pos/products/${productId}/batches`,
      shopHeaders ? { headers: shopHeaders } : undefined
    )
      .then((res) => {
        setProductBatchesById((prev) => ({ ...prev, [productId]: res.batches || [] }));
      })
      .catch(() => {});
  };

  const addToCart = (product: PosProduct) => {
    setError(null);
    if (compareQty(product.availableQty, 0) <= 0) {
      setError(`"${product.name}" is Sold Out in this branch.`);
      return;
    }
    if (isOwner) {
      loadOwnerBatchesForProduct(product.id);
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id);
      if (idx >= 0) {
        const existing = prev[idx];
        const remaining = subQty(product.availableQty, existing.quantity);
        if (compareQty(remaining, 0) <= 0) {
          setError(
            `Only ${formatQty(product.availableQty)} ${product.unit}(s) of "${product.name}" available in stock.`
          );
          return prev;
        }
        const stepAdd = compareQty(remaining, 1) >= 0 ? 1 : remaining;
        const nextQty = addQty(existing.quantity, stepAdd);
        const next = [...prev];
        next[idx] = { ...existing, quantity: nextQty };
        setQtyDrafts((d) => {
          const copy = { ...d };
          delete copy[product.id];
          return copy;
        });
        return next;
      }
      const initialQty = compareQty(product.availableQty, 1) >= 0 ? 1 : normalizeQty(product.availableQty);
      return [
        ...prev,
        {
          product,
          quantity: initialQty,
          lineDiscountPkr: '0',
          overrideSellingPricePkr: '',
          selectedBatchId: null,
        },
      ];
    });
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      e.preventDefault();
      const exact = findProductByScannedCode(products, search);
      if (exact) {
        addToCart(exact);
        setSearch('');
      } else if (filteredProducts.length === 1) {
        addToCart(filteredProducts[0]);
        setSearch('');
      }
    }
  };

  const handleScanCode = async (rawCode: string): Promise<ScanOutcome> => {
    const code = normalizeScannedCode(rawCode);
    if (!code) {
      return {
        status: 'error',
        code: rawCode,
        detail: 'Empty barcode detected. Please try again.',
      };
    }

    if (needsSelection) {
      return {
        status: 'error',
        code,
        detail: 'Select an active shop branch above before scanning items.',
      };
    }

    let matched = findProductByScannedCode(productsRef.current, code);

    // Fallback to live server lookup (covers newly created products or catalogs > 300 items)
    if (!matched) {
      try {
        const res = await apiFetch<{ products: PosProduct[] }>(
          `/api/pos/products?q=${encodeURIComponent(code)}`,
          shopHeaders ? { headers: shopHeaders } : undefined
        );
        const serverMatches = res.products || [];
        matched = findProductByScannedCode(serverMatches, code);
        if (matched) {
          const found = matched;
          setProducts((prev) => (prev.some((p) => p.id === found.id) ? prev : [found, ...prev]));
        }
      } catch (err: unknown) {
        return {
          status: 'error',
          code,
          detail: err instanceof Error ? err.message : 'Unable to reach product catalog.',
        };
      }
    }

    if (!matched) {
      return {
        status: 'not_found',
        code,
        detail: 'No active product in this branch matches that barcode or SKU.',
      };
    }

    if (compareQty(matched.availableQty, 0) <= 0) {
      setError(`"${matched.name}" is Sold Out in this branch.`);
      return {
        status: 'out_of_stock',
        code,
        productName: matched.name,
        detail: `Sold out (${matched.sku}) in this branch.`,
      };
    }

    const existingLine = cartRef.current.find((c) => c.product.id === matched!.id);
    if (existingLine) {
      const remaining = subQty(matched.availableQty, existingLine.quantity);
      if (compareQty(remaining, 0) <= 0) {
        const msg = `Max stock (${formatQty(matched.availableQty)} ${matched.unit}) already in cart.`;
        setError(`Only ${formatQty(matched.availableQty)} ${matched.unit}(s) of "${matched.name}" available in stock.`);
        return {
          status: 'out_of_stock',
          code,
          productName: matched.name,
          detail: msg,
        };
      }
      const stepAdd = compareQty(remaining, 1) >= 0 ? 1 : remaining;
      const nextQty = addQty(existingLine.quantity, stepAdd);
      addToCart(matched);
      return {
        status: 'added',
        code,
        productName: matched.name,
        detail: `Updated in cart · Qty: ${formatQty(nextQty)} ${matched.unit}`,
        priceLabel: formatPKR(matched.sellingPricePaisa),
      };
    }

    const initialQty =
      compareQty(matched.availableQty, 1) >= 0 ? 1 : normalizeQty(matched.availableQty);
    addToCart(matched);
    return {
      status: 'added',
      code,
      productName: matched.name,
      detail: `Added to cart · Qty: ${formatQty(initialQty)} ${matched.unit}`,
      priceLabel: formatPKR(matched.sellingPricePaisa),
    };
  };

  const updateCartQty = (productId: number, nextQty: number, clearDraft = true) => {
    setError(null);
    if (compareQty(nextQty, 0) <= 0) {
      setCart((prev) => prev.filter((c) => c.product.id !== productId));
      setQtyDrafts((prev) => {
        const next = { ...prev };
        delete next[productId];
        return next;
      });
      return;
    }
    setCart((prev) =>
      prev.map((c) => {
        if (c.product.id !== productId) return c;
        if (compareQty(nextQty, c.product.availableQty) > 0) {
          setError(
            `Maximum available stock for "${c.product.name}" is ${formatQty(c.product.availableQty)} ${c.product.unit}.`
          );
          const clamped = normalizeQty(c.product.availableQty);
          setQtyDrafts((d) => ({ ...d, [productId]: formatQty(clamped) }));
          return { ...c, quantity: clamped };
        }
        if (clearDraft) {
          setQtyDrafts((d) => {
            const copy = { ...d };
            delete copy[productId];
            return copy;
          });
        }
        return { ...c, quantity: normalizeQty(nextQty) };
      })
    );
  };

  const handleCartQtyDraftChange = (line: CartLine, raw: string) => {
    setQtyDrafts((prev) => ({ ...prev, [line.product.id]: raw }));
    setError(null);
    const trimmed = raw.trim();
    if (!trimmed || trimmed.endsWith('.')) return;
    try {
      const parsed = parseQuantityStrict(trimmed, {
        allowZero: false,
        min: 0.001,
        max: 1_000_000,
      });
      updateCartQty(line.product.id, parsed, false);
    } catch {
      // Allow typing in progress; validated on blur or checkout
    }
  };

  const handleCartQtyBlur = (line: CartLine) => {
    const raw = qtyDrafts[line.product.id];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      setQtyDrafts((prev) => {
        const next = { ...prev };
        delete next[line.product.id];
        return next;
      });
      return;
    }
    try {
      const parsed = parseQuantityStrict(trimmed, {
        allowZero: false,
        min: 0.001,
        max: 1_000_000,
      });
      updateCartQty(line.product.id, parsed, true);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : `Enter a valid quantity (up to 3 decimal places) for "${line.product.name}".`
      );
      setQtyDrafts((prev) => {
        const next = { ...prev };
        delete next[line.product.id];
        return next;
      });
    }
  };

  const updateCartLineField = (
    productId: number,
    field: 'lineDiscountPkr' | 'overrideSellingPricePkr',
    val: string
  ) => {
    setCart((prev) =>
      prev.map((c) => (c.product.id === productId ? { ...c, [field]: val } : c))
    );
  };

  const getEffectiveUnitPricePaisa = (line: CartLine) => {
    if (canOverridePrice && line.overrideSellingPricePkr.trim() !== '') {
      const parsed = Math.round(Number(line.overrideSellingPricePkr) * 100);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return line.product.sellingPricePaisa;
  };

  const getLineDiscountPaisa = (line: CartLine) => {
    if (!canApplyDiscounts) return 0;
    return Math.max(0, Math.round((Number(line.lineDiscountPkr) || 0) * 100));
  };

  const subtotalPaisa = useMemo(
    () => cart.reduce((s, c) => s + calcAmountPaisaForQty(getEffectiveUnitPricePaisa(c), c.quantity), 0),
    [cart, canOverridePrice]
  );

  const totalLineDiscountPaisa = useMemo(
    () => cart.reduce((s, c) => s + getLineDiscountPaisa(c), 0),
    [cart, canApplyDiscounts]
  );

  const orderDiscountPaisa = canApplyDiscounts
    ? Math.max(0, Math.round((Number(discountPkr) || 0) * 100))
    : 0;

  const totalDiscountPaisa = totalLineDiscountPaisa + orderDiscountPaisa;
  const extraChargesPaisa = Math.max(0, Math.round((Number(extraChargesPkr) || 0) * 100));
  const grandTotalPaisa = Math.max(0, subtotalPaisa - totalDiscountPaisa + extraChargesPaisa);

  const effectivePaidPaisa =
    paidMode === 'full'
      ? grandTotalPaisa
      : paidMode === 'unpaid'
      ? 0
      : Math.min(grandTotalPaisa, Math.max(0, Math.round((Number(customPaidPkr) || 0) * 100)));

  const remainingBalancePaisa = Math.max(0, grandTotalPaisa - effectivePaidPaisa);

  const clearCart = () => {
    setCart([]);
    setQtyDrafts({});
    setDiscountPkr('0');
    setDiscountReason('');
    setExtraChargesPkr('0');
    setPaidMode('full');
    setCustomPaidPkr('');
    setReferenceNumber('');
    setNotes('');
    const currentCust = customers.find((c) => c.id === Number(selectedCustomerId));
    if (!currentCust || currentCust.isWalkIn) {
      setUdharName('');
      setUdharPhone('');
      setUdharCnic('');
    }
    setError(null);
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needsSelection) {
      setError('Select an active branch above before adding a customer.');
      return;
    }
    if (newCustCnic.trim() && !normalizeCustomerCnic(newCustCnic)) {
      setError('Enter a valid 13-digit CNIC number (e.g. 42101-1234567-1), or leave CNIC blank.');
      return;
    }
    setError(null);
    setCreatingCustomer(true);
    try {
      const res = await apiFetch<{ customer: PosCustomer }>('/api/customers', {
        method: 'POST',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({
          name: newCustName,
          phone: newCustPhone.trim() || null,
          cnic: newCustCnic.trim() ? formatCustomerCnic(newCustCnic) || newCustCnic.trim() : null,
          alternatePhone: newCustAltPhone.trim() || null,
          city: newCustCity.trim() || null,
          email: newCustEmail.trim() || null,
          address: newCustAddress.trim() || null,
          notes: newCustNotes.trim() || null,
        }),
      });
      setCustomers((prev) => [...prev, res.customer]);
      setSelectedCustomerId(res.customer.id);
      setNewCustName('');
      setNewCustPhone('');
      setNewCustCnic('');
      setNewCustAltPhone('');
      setNewCustCity('');
      setNewCustEmail('');
      setNewCustAddress('');
      setNewCustNotes('');
      setShowNewCustomer(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create customer');
    } finally {
      setCreatingCustomer(false);
    }
  };

  const openCheckoutReview = () => {
    setError(null);
    if (needsSelection) {
      setError('Select an active shop branch above before completing a sale.');
      return;
    }
    if (cart.length === 0) {
      setError('Add at least one product to the cart before completing the sale.');
      return;
    }
    const chosenCustomer = customers.find((c) => c.id === Number(selectedCustomerId));
    const isUdharSale = effectivePaidPaisa < grandTotalPaisa;
    if (isUdharSale) {
      const phoneToUse = chosenCustomer && !chosenCustomer.isWalkIn ? udharPhone || chosenCustomer.phone || '' : udharPhone;
      const cnicToUse = chosenCustomer && !chosenCustomer.isWalkIn ? udharCnic || chosenCustomer.cnic || '' : udharCnic;
      if (!chosenCustomer || chosenCustomer.isWalkIn) {
        if (udharName.trim().length < 2) {
          setError('Udhar sales cannot use Walk-in Customer. Enter customer full name, phone, and 13-digit CNIC.');
          return;
        }
      }
      const phoneDigits = phoneToUse.replace(/\D/g, '');
      if (phoneDigits.length < 7 || phoneDigits.length > 15) {
        setError('Udhar / credit sales require a valid customer contact number (7 to 15 digits).');
        return;
      }
      if (!normalizeCustomerCnic(cnicToUse)) {
        setError('Udhar / credit sales require a valid 13-digit customer CNIC (e.g. 42101-1234567-1).');
        return;
      }
    } else if (
      (!settings?.customerSelectionOptional || !settings?.defaultWalkInCustomerEnabled) &&
      !selectedCustomerId
    ) {
      setError('Customer selection is required by shop settings. Please select or add a customer.');
      return;
    }
    for (const line of cart) {
      const draft = qtyDrafts[line.product.id];
      if (draft !== undefined) {
        try {
          parseQuantityStrict(draft, {
            allowZero: false,
            min: 0.001,
            max: 1_000_000,
            label: `Quantity for "${line.product.name}"`,
          });
        } catch (err: unknown) {
          setError(
            err instanceof Error
              ? err.message
              : `Enter a valid quantity (up to 3 decimal places) for "${line.product.name}".`
          );
          return;
        }
      }
      const lineSub = calcAmountPaisaForQty(getEffectiveUnitPricePaisa(line), line.quantity);
      const lineDisc = getLineDiscountPaisa(line);
      if (lineDisc > lineSub) {
        setError(`Line discount for "${line.product.name}" cannot exceed its line subtotal.`);
        return;
      }
    }
    if (totalDiscountPaisa > subtotalPaisa) {
      setError('Total discount cannot exceed order subtotal.');
      return;
    }
    if (!isOwner && totalDiscountPaisa > 0) {
      const maxDisc = Math.floor((subtotalPaisa * sellerMaxDiscountPercent) / 100);
      if (totalDiscountPaisa > maxDisc) {
        setError(
          sellerMaxDiscountPercent === 0
            ? 'Discounts require Shop Owner authorization.'
            : `Discount exceeds your ${sellerMaxDiscountPercent}% Shopkeeper allowance.`
        );
        return;
      }
    }
    setShowReviewModal(true);
  };

  const handleConfirmCheckout = async () => {
    if (needsSelection) {
      setError('Select an active shop branch above before completing a sale.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const chosenCustomer = customers.find((c) => c.id === Number(selectedCustomerId));
      const isUdharSale = effectivePaidPaisa < grandTotalPaisa;
      const useInlineNewUdharCustomer = isUdharSale && (!chosenCustomer || chosenCustomer.isWalkIn);
      const formattedCnic = formatCustomerCnic(udharCnic);
      const needsCustomerUpdate =
        isUdharSale &&
        chosenCustomer &&
        !chosenCustomer.isWalkIn &&
        (udharPhone.trim() !== (chosenCustomer.phone || '') ||
          (formattedCnic && formattedCnic !== (chosenCustomer.cnic || '')));

      const res = await apiFetch<{
        order: {
          id: number;
          orderNumber: string;
          invoiceNumber: string;
          customerNameSnapshot?: string;
          customerPhoneSnapshot?: string | null;
          customerCnicSnapshot?: string | null;
          subtotalPaisa: number;
          discountPaisa: number;
          extraChargesPaisa: number;
          grandTotalPaisa: number;
          paidAmountPaisa: number;
          paymentStatus: string;
          createdAt: string;
        };
        invoice?: { id: number; invoiceNumber: string } | null;
        items: PrintableOrderItem[];
      }>('/api/pos/checkout', {
        method: 'POST',
        ...(shopHeaders ? { headers: shopHeaders } : {}),
        body: JSON.stringify({
          idempotencyKey,
          ...(useInlineNewUdharCustomer
            ? {
                newCustomer: {
                  name: udharName.trim(),
                  phone: udharPhone.trim(),
                  cnic: formattedCnic || udharCnic.trim(),
                },
              }
            : {
                customerId: selectedCustomerId ? Number(selectedCustomerId) : undefined,
                ...(needsCustomerUpdate
                  ? {
                      customerUpdate: {
                        ...(udharPhone.trim() ? { phone: udharPhone.trim() } : {}),
                        ...(formattedCnic ? { cnic: formattedCnic } : {}),
                      },
                    }
                  : {}),
              }),
          items: cart.map((c) => ({
            productId: c.product.id,
            quantity: normalizeQty(c.quantity),
            lineDiscountPkr: getLineDiscountPaisa(c) / 100,
            ...(canOverridePrice &&
            c.overrideSellingPricePkr.trim() !== '' &&
            Number(c.overrideSellingPricePkr) > 0
              ? { overrideSellingPricePkr: Number(c.overrideSellingPricePkr) }
              : {}),
            ...(isOwner && c.selectedBatchId ? { batchId: c.selectedBatchId } : {}),
          })),
          discountPkr: orderDiscountPaisa / 100,
          discountReason: discountReason.trim() || null,
          extraChargesPkr: extraChargesPaisa / 100,
          paymentMethod,
          paidAmountPkr: effectivePaidPaisa / 100,
          referenceNumber: referenceNumber.trim() || null,
          notes: notes.trim() || null,
        }),
      });

      const cust = customers.find((c) => c.id === Number(selectedCustomerId));
      setCompletedSale({
        orderId: res.order.id,
        invoiceId: res.invoice?.id ?? null,
        order: {
          orderNumber: res.order.orderNumber,
          invoiceNumber: res.order.invoiceNumber,
          customerName:
            res.order.customerNameSnapshot ||
            (useInlineNewUdharCustomer ? udharName.trim() : cust?.name) ||
            'Walk-in Customer',
          customerPhone:
            res.order.customerPhoneSnapshot ??
            (useInlineNewUdharCustomer ? udharPhone.trim() : cust?.phone) ??
            null,
          sellerName: user?.fullName || 'Counter',
          subtotalPaisa: res.order.subtotalPaisa,
          discountPaisa: res.order.discountPaisa,
          extraChargesPaisa: res.order.extraChargesPaisa,
          grandTotalPaisa: res.order.grandTotalPaisa,
          paidAmountPaisa: res.order.paidAmountPaisa,
          paymentStatus: res.order.paymentStatus,
          createdAt: res.order.createdAt,
        },
        items: res.items,
        paymentMethod,
        showReceipt: Boolean(settings?.autoPrintReceipt),
      });

      setShowReviewModal(false);
      clearCart();
      setIdempotencyKey(makeIdempotencyKey('pos'));
      await loadData();
    } catch (err: unknown) {
      setShowReviewModal(false);
      setError(err instanceof Error ? err.message : 'Checkout failed');
    } finally {
      setSubmitting(false);
    }
  };

  const selectedCustomerObj = customers.find((c) => c.id === Number(selectedCustomerId));

  return (
    <div className="space-y-4">
      <div className="no-print">
        <TargetShopBanner
          label="POS Branch"
          compact
          overrideShopId={overrideShopId}
          setOverrideShopId={setOverrideShopId}
        />
      </div>
      {error && (
        <div className="no-print rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-700">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="no-print grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Product Catalog (Left 7 cols) */}
        <div className="lg:col-span-7 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search className="h-4 w-4 text-slate-400 absolute left-3 top-3" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder={
                    settings?.posSearchMode === 'barcode_priority'
                      ? 'Barcode scanner ready — scan SKU/barcode & press Enter to add...'
                      : 'Scan barcode or search product name / SKU (Press / to focus, Enter to add)...'
                  }
                  className="w-full rounded-lg border border-slate-300 pl-9 pr-8 py-2.5 text-sm focus:border-blue-600 focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600"
                    aria-label="Clear search"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={needsSelection}
                  onClick={() => {
                    setError(null);
                    setShowScanner(true);
                  }}
                  title="Scan barcode with camera (F2)"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-700 px-3.5 py-2.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <ScanBarcode className="h-4 w-4 shrink-0" />
                  <span>Scan</span>
                </button>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-700 focus:border-blue-600 focus:outline-none min-w-0 max-w-[180px]"
                >
                  <option value="all">All Categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={String(c.id)}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={inStockOnly}
                  onChange={(e) => setInStockOnly(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                />
                Hide out-of-stock products
              </label>
              <span className="font-mono tabular-nums">
                {filteredProducts.length} active product(s)
              </span>
            </div>
          </div>

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="h-36 rounded-xl border border-slate-200 bg-white animate-pulse"
                />
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              No active products match your search or category filter.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {filteredProducts.map((p) => {
                const outOfStock = p.availableQty <= 0;
                const lowStock = p.stockStatus === 'low';
                const inCartLine = cart.find((c) => c.product.id === p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={outOfStock}
                    onClick={() => addToCart(p)}
                    className={`text-left rounded-xl border p-3 transition-colors flex flex-col justify-between min-h-[146px] ${
                      outOfStock
                        ? 'border-slate-200 bg-slate-100/70 opacity-60 cursor-not-allowed'
                        : inCartLine
                        ? 'border-blue-500 bg-blue-50/30 hover:bg-blue-50/50'
                        : 'border-slate-200 bg-white hover:border-blue-500 hover:bg-blue-50/20'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      {p.imageUrl ? (
                        <img
                          src={p.imageUrl}
                          alt={p.name}
                          referrerPolicy="no-referrer"
                          className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="h-11 w-11 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                          <Package className="h-5 w-5 text-slate-400" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-900 line-clamp-2 leading-snug">
                          {p.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                          {p.sku}
                        </div>
                        {p.categoryName && (
                          <div className="text-[11px] text-slate-400 truncate">
                            {p.categoryName}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 pt-2 border-t border-slate-100 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-sm font-semibold text-blue-700 tabular-nums">
                          {formatPKR(p.sellingPricePaisa)}
                        </span>
                        <span
                          className={`text-xs font-mono tabular-nums ${
                            outOfStock
                              ? 'text-rose-700 font-semibold'
                              : lowStock
                              ? 'text-amber-700 font-semibold'
                              : 'text-emerald-700'
                          }`}
                        >
                          {outOfStock
                            ? 'SOLD OUT'
                            : `${formatQty(p.availableQty)} ${p.unit}${inCartLine ? ` (${formatQty(inCartLine.quantity)} in cart)` : ''}`}
                        </span>
                      </div>
                      {((p.expiredQty || 0) > 0 || (p.quarantinedQty || 0) > 0) && (
                        <div className="text-[10px] font-mono text-rose-700">
                          Blocked: {formatQty(p.expiredQty || 0)} exp · {formatQty(p.quarantinedQty || 0)} quar
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Cart & Checkout (Right 5 cols) */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4 lg:sticky lg:top-20">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3">
            <div className="flex items-center gap-2">
              <ShoppingCart className="h-4 w-4 text-blue-700" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Current Sale Cart
              </h2>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {formatQty(cart.reduce((s, c) => addQty(s, c.quantity), 0))} unit(s)
              </span>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  className="text-xs font-medium text-rose-700 hover:underline"
                >
                  Clear Cart
                </button>
              )}
            </div>
          </div>

          {/* Customer Selection & Quick Search */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600">
              <span>Customer</span>
              <button
                type="button"
                onClick={() => setShowNewCustomer(true)}
                className="inline-flex items-center gap-1 text-blue-700 hover:underline"
              >
                <UserPlus className="h-3.5 w-3.5" />
                Quick Add Customer
              </button>
            </div>
            <input
              type="text"
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
              placeholder="Search customer by name, phone, CNIC, code, or city..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs focus:bg-white focus:border-blue-600 focus:outline-none"
            />
            <select
              value={selectedCustomerId}
              onChange={(e) =>
                setSelectedCustomerId(e.target.value ? Number(e.target.value) : '')
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            >
              {selectedCustomerId === '' && (
                <option value="">-- Select Customer (Required) --</option>
              )}
              {filteredCustomers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.customerCode ? `${c.customerCode} · ` : ''}
                  {c.name}
                  {c.phone ? ` (${c.phone})` : ''}
                  {c.cnic ? ` · CNIC ${c.cnic}` : ''}
                  {c.city ? ` — ${c.city}` : ''}
                </option>
              ))}
            </select>

            {selectedCustomerObj && !selectedCustomerObj.isWalkIn && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium text-slate-800 truncate">
                    {selectedCustomerObj.customerCode || `#${selectedCustomerObj.id}`}
                    {selectedCustomerObj.cnic ? ` · CNIC: ${selectedCustomerObj.cnic}` : ''}
                    {selectedCustomerObj.city ? ` · ${selectedCustomerObj.city}` : ''}
                  </div>
                  {onNavigate && (
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate(
                          `${isOwner ? '/owner' : '/seller'}/customers/${selectedCustomerObj.id}`
                        )
                      }
                      className="text-blue-700 hover:underline shrink-0 font-medium"
                    >
                      View Profile
                    </button>
                  )}
                </div>
                {customerPreview && customerPreview.customerId === selectedCustomerObj.id && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 font-mono tabular-nums">
                      <span>
                        {customerPreview.orderCount} order(s)
                        {customerPreview.statsScope === 'seller_own' ? ' (your sales)' : ''}
                      </span>
                      <span
                        className={
                          customerPreview.outstandingBalancePaisa > 0
                            ? 'text-amber-700 font-semibold'
                            : 'text-slate-600'
                        }
                      >
                        Due: {formatPKR(customerPreview.outstandingBalancePaisa)}
                        {(customerPreview.lateFeeDuePaisa ?? 0) > 0
                          ? ` (+${formatPKR(customerPreview.lateFeeDuePaisa || 0)} fee)`
                          : ''}
                      </span>
                      <span>Last: {formatDateKarachi(customerPreview.lastPurchaseDate)}</span>
                    </div>
                    {customerPreview.notes.length > 0 && (
                      <div className="pt-1 border-t border-slate-200/80 space-y-0.5">
                        {customerPreview.notes.map((n) => (
                          <div key={n.id} className="text-[11px] text-slate-600 truncate">
                            <span className="font-medium text-slate-700">Note:</span> {n.note}
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Cart Items */}
          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 border-y border-slate-100">
            {cart.length === 0 ? (
              <div className="py-8 text-center text-sm text-slate-400">
                Tap products on the left or scan a barcode to start billing.
              </div>
            ) : (
              cart.map((line) => {
                const effUnitPrice = getEffectiveUnitPricePaisa(line);
                const lineSub = calcAmountPaisaForQty(effUnitPrice, line.quantity);
                const lineDisc = getLineDiscountPaisa(line);
                const lineNet = Math.max(0, lineSub - lineDisc);
                const qtyValue = qtyDrafts[line.product.id] ?? formatQty(line.quantity);
                return (
                  <div key={line.product.id} className="py-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-slate-900 truncate">
                          {line.product.name}
                        </div>
                        <div className="text-xs font-mono text-slate-500 tabular-nums">
                          {formatPKR(effUnitPrice)} × {formatQty(line.quantity)} {line.product.unit}
                          {lineDisc > 0 && (
                            <span className="text-rose-700"> (-{formatPKR(lineDisc)})</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            updateCartQty(
                              line.product.id,
                              compareQty(line.quantity, 1) > 0 ? subQty(line.quantity, 1) : 0
                            )
                          }
                          className="h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                          aria-label="Decrease quantity"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <input
                          type="number"
                          min={0.001}
                          max={line.product.availableQty}
                          step="any"
                          value={qtyValue}
                          onChange={(e) => handleCartQtyDraftChange(line, e.target.value)}
                          onBlur={() => handleCartQtyBlur(line)}
                          className="w-16 h-8 text-center font-mono text-sm border border-slate-200 rounded-lg tabular-nums px-1"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (compareQty(line.quantity, line.product.availableQty) >= 0) {
                              setError(
                                `Maximum available stock for "${line.product.name}" is ${formatQty(line.product.availableQty)} ${line.product.unit}.`
                              );
                              return;
                            }
                            const next = addQty(line.quantity, 1);
                            updateCartQty(
                              line.product.id,
                              compareQty(next, line.product.availableQty) > 0
                                ? line.product.availableQty
                                : next
                            );
                          }}
                          className="h-8 w-8 rounded-lg border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                          aria-label="Increase quantity"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => updateCartQty(line.product.id, 0)}
                          className="h-8 w-8 rounded-lg text-slate-400 hover:text-rose-600 flex items-center justify-center"
                          aria-label="Remove item"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="w-24 text-right font-mono text-sm font-semibold tabular-nums shrink-0">
                        {formatPKR(lineNet)}
                      </div>
                    </div>

                    {(canApplyDiscounts || canOverridePrice) && (
                      <div className="grid grid-cols-2 gap-2 pl-1">
                        {canApplyDiscounts && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-slate-500 whitespace-nowrap">
                              Line Disc:
                            </span>
                            <input
                              type="number"
                              min={0}
                              step="0.01"
                              value={line.lineDiscountPkr}
                              onChange={(e) =>
                                updateCartLineField(
                                  line.product.id,
                                  'lineDiscountPkr',
                                  e.target.value
                                )
                              }
                              className="w-full rounded border border-slate-200 px-2 py-1 font-mono text-xs tabular-nums"
                            />
                          </div>
                        )}
                        {canOverridePrice && (
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-slate-500 whitespace-nowrap">
                              Rate (PKR):
                            </span>
                            <input
                              type="number"
                              min={1}
                              step="0.01"
                              placeholder={String(line.product.sellingPricePaisa / 100)}
                              value={line.overrideSellingPricePkr}
                              onChange={(e) =>
                                updateCartLineField(
                                  line.product.id,
                                  'overrideSellingPricePkr',
                                  e.target.value
                                )
                              }
                              className="w-full rounded border border-slate-200 px-2 py-1 font-mono text-xs tabular-nums"
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {isOwner && (productBatchesById[line.product.id]?.length ?? 0) > 0 && (
                      <div className="flex items-center gap-1.5 pl-1">
                        <span className="text-[11px] text-slate-500 whitespace-nowrap">
                          Batch (Owner):
                        </span>
                        <select
                          value={line.selectedBatchId ?? ''}
                          onChange={(e) => {
                            const val = e.target.value ? Number(e.target.value) : null;
                            setCart((prev) =>
                              prev.map((c) =>
                                c.product.id === line.product.id ? { ...c, selectedBatchId: val } : c
                              )
                            );
                          }}
                          className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-700"
                        >
                          <option value="">Auto FEFO (Earliest Expiry First)</option>
                          {(productBatchesById[line.product.id] || []).map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.batchNumber} · Qty: {formatQty(b.remainingQuantity)}
                              {b.expiryDate ? ` · Exp: ${formatDateKarachi(b.expiryDate)}` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Discount & Extra Charges */}
          <div className="grid grid-cols-2 gap-3">
            {canApplyDiscounts ? (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Order Discount (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={discountPkr}
                  onChange={(e) => setDiscountPkr(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs font-medium text-slate-500 mb-1">
                  Discount Policy
                </label>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-500">
                  Owner approval required
                </div>
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Extra Charges (PKR)
              </label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={extraChargesPkr}
                onChange={(e) => setExtraChargesPkr(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          {canApplyDiscounts && totalDiscountPaisa > 0 && (
            <input
              type="text"
              value={discountReason}
              onChange={(e) => setDiscountReason(e.target.value)}
              placeholder="Discount reason (e.g. Loyalty discount, Seasonal offer)..."
              className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
            />
          )}

          {/* Payment Method & Paid Amount */}
          <div className="space-y-2.5 pt-1">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Payment Method
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                >
                  {(settings?.paymentMethods || ['Cash', 'Bank Transfer', 'Digital Payment']).map(
                    (m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Payment Settlement
                </label>
                <div className="flex rounded-lg border border-slate-200 p-0.5 bg-slate-100">
                  {(['full', 'partial', 'unpaid'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setPaidMode(m)}
                      className={`flex-1 py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                        paidMode === m ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {paidMode === 'partial' && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Amount Received Now (PKR)
                </label>
                <input
                  type="number"
                  min={0}
                  max={grandTotalPaisa / 100}
                  step="0.01"
                  value={customPaidPkr}
                  onChange={(e) => setCustomPaidPkr(e.target.value)}
                  placeholder="Enter received PKR amount"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-blue-600 focus:outline-none"
                />
              </div>
            )}

            {paidMode !== 'full' && (
              <div className="rounded-lg border border-amber-200 bg-amber-50/80 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                  <span className="font-semibold text-amber-900">
                    Udhar Verification (Contact + CNIC Required)
                  </span>
                  <span className="font-mono text-[11px] text-amber-800">
                    {settings?.udharGraceDays ?? 15}d free ·{' '}
                    {settings?.udharLateChargeEnabled === false
                      ? 'No late fee'
                      : `${settings?.udharChargePercent ?? 5}% ${
                          settings?.udharChargeFrequency || 'weekly'
                        }`}
                  </span>
                </div>

                {(!selectedCustomerObj || selectedCustomerObj.isWalkIn) ? (
                  <div className="space-y-2">
                    <div className="text-[11px] text-amber-900">
                      Walk-in cash profile cannot take Udhar. Enter customer details below to create
                      their credit profile automatically:
                    </div>
                    <input
                      type="text"
                      value={udharName}
                      onChange={(e) => setUdharName(e.target.value)}
                      placeholder="Customer Full Name *"
                      className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={udharPhone}
                        onChange={(e) => setUdharPhone(e.target.value)}
                        placeholder="Contact # * (0300-1234567)"
                        className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={udharCnic}
                        onChange={(e) => setUdharCnic(e.target.value)}
                        placeholder="13-digit CNIC * (42101-1234567-1)"
                        className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : !selectedCustomerObj.phone || !selectedCustomerObj.cnic ? (
                  <div className="space-y-2">
                    <div className="text-[11px] text-amber-900">
                      Complete missing Contact Number &amp; 13-digit CNIC for{' '}
                      <strong>{selectedCustomerObj.name}</strong> to enable Udhar:
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={udharPhone}
                        onChange={(e) => setUdharPhone(e.target.value)}
                        placeholder="Contact # * (0300-1234567)"
                        className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={udharCnic}
                        onChange={(e) => setUdharCnic(e.target.value)}
                        placeholder="13-digit CNIC * (42101-1234567-1)"
                        className="w-full rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1.5">
                    <span>
                      Verified: <strong>{selectedCustomerObj.name}</strong> ·{' '}
                      <span className="font-mono">{selectedCustomerObj.phone}</span> · CNIC{' '}
                      <span className="font-mono">{selectedCustomerObj.cnic}</span>
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {paidMode !== 'unpaid' && paymentMethod !== 'Cash' && (
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="Transaction / Slip Ref #"
                  className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-mono focus:border-blue-600 focus:outline-none"
                />
              )}
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional order notes..."
                className={`w-full rounded-lg border border-slate-200 px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none ${
                  paidMode !== 'unpaid' && paymentMethod !== 'Cash' ? '' : 'sm:col-span-2'
                }`}
              />
            </div>
          </div>

          {/* Totals Summary */}
          <div className="rounded-lg bg-slate-50 border border-slate-200 p-3.5 space-y-1.5 text-sm">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums">{formatPKR(subtotalPaisa)}</span>
            </div>
            {totalDiscountPaisa > 0 && (
              <div className="flex justify-between text-rose-700">
                <span>Total Discount</span>
                <span className="font-mono tabular-nums">-{formatPKR(totalDiscountPaisa)}</span>
              </div>
            )}
            {extraChargesPaisa > 0 && (
              <div className="flex justify-between text-slate-600">
                <span>Extra Charges</span>
                <span className="font-mono tabular-nums">{formatPKR(extraChargesPaisa)}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-bold text-slate-900 pt-1.5 border-t border-slate-200">
              <span>Grand Total</span>
              <span className="font-mono tabular-nums text-blue-700">
                {formatPKR(grandTotalPaisa)}
              </span>
            </div>
            <div className="flex justify-between text-xs text-slate-500">
              <span>Paid Now / Remaining Due</span>
              <span className="font-mono tabular-nums">
                {formatPKR(effectivePaidPaisa)} / {formatPKR(remainingBalancePaisa)}
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={submitting || cart.length === 0 || needsSelection}
            onClick={openCheckoutReview}
            className="w-full rounded-lg bg-blue-700 py-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50 transition-colors"
          >
            {needsSelection
              ? 'Select Branch Above to Bill'
              : submitting
              ? 'Completing Sale...'
              : `Review & Confirm Sale (${formatPKR(grandTotalPaisa)})`}
          </button>
        </div>
      </div>

      {/* Review Checkout Confirmation Modal */}
      {showReviewModal && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Confirm Sale Summary
              </h3>
              <button
                type="button"
                onClick={() => setShowReviewModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">Customer</span>
                <span className="font-medium text-slate-900">
                  {(!selectedCustomerObj || selectedCustomerObj.isWalkIn) && remainingBalancePaisa > 0
                    ? udharName.trim() || 'New Udhar Customer'
                    : selectedCustomerObj?.name || 'Walk-in Customer'}
                </span>
              </div>
              {remainingBalancePaisa > 0 && (
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Contact / CNIC</span>
                  <span className="font-mono">
                    {udharPhone || selectedCustomerObj?.phone || '—'} ·{' '}
                    {formatCustomerCnic(udharCnic) || selectedCustomerObj?.cnic || udharCnic || '—'}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-500">Cart Items</span>
                <span className="font-mono tabular-nums">
                  {cart.length} line(s) · {formatQty(cart.reduce((s, c) => addQty(s, c.quantity), 0))} unit(s)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Subtotal</span>
                <span className="font-mono tabular-nums">{formatPKR(subtotalPaisa)}</span>
              </div>
              {totalDiscountPaisa > 0 && (
                <div className="flex justify-between text-rose-700">
                  <span>Discount</span>
                  <span className="font-mono tabular-nums">-{formatPKR(totalDiscountPaisa)}</span>
                </div>
              )}
              {extraChargesPaisa > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Extra Charges</span>
                  <span className="font-mono tabular-nums">{formatPKR(extraChargesPaisa)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-base border-t border-slate-200 pt-2">
                <span>Grand Total</span>
                <span className="font-mono tabular-nums text-blue-700">
                  {formatPKR(grandTotalPaisa)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Payment Method</span>
                <span>{effectivePaidPaisa > 0 ? paymentMethod : 'Unpaid / Credit'}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Amount Received Now</span>
                <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                  {formatPKR(effectivePaidPaisa)}
                </span>
              </div>
              {remainingBalancePaisa > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Remaining Balance Due</span>
                  <span className="font-mono font-semibold text-amber-700 tabular-nums">
                    {formatPKR(remainingBalancePaisa)}
                  </span>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowReviewModal(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Back to Cart
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmCheckout}
                className="rounded-lg bg-blue-700 px-5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {submitting ? 'Processing...' : 'Complete Sale'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Customer Modal */}
      {showNewCustomer && (
        <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleCreateCustomer}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 space-y-3.5 shadow-lg"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Add Customer Record
              </h3>
              <button
                type="button"
                onClick={() => setShowNewCustomer(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
              For normal cash purchases, only Customer Name is needed. Phone &amp; CNIC are optional
              for cash and required later if taking Udhar.
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Customer Name *
              </label>
              <input
                type="text"
                required
                value={newCustName}
                onChange={(e) => setNewCustName(e.target.value)}
                placeholder="e.g. Ayesha Khan"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Phone Number (Optional for Cash)
                </label>
                <input
                  type="text"
                  value={newCustPhone}
                  onChange={(e) => setNewCustPhone(e.target.value)}
                  placeholder="0300-1234567"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  CNIC (Optional for Cash / Req. for Udhar)
                </label>
                <input
                  type="text"
                  value={newCustCnic}
                  onChange={(e) => setNewCustCnic(e.target.value)}
                  placeholder="42101-1234567-1"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Alternate Phone
                </label>
                <input
                  type="text"
                  value={newCustAltPhone}
                  onChange={(e) => setNewCustAltPhone(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City</label>
                <input
                  type="text"
                  value={newCustCity}
                  onChange={(e) => setNewCustCity(e.target.value)}
                  placeholder="e.g. Lahore"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email</label>
                <input
                  type="email"
                  value={newCustEmail}
                  onChange={(e) => setNewCustEmail(e.target.value)}
                  placeholder="Optional"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Address</label>
              <input
                type="text"
                value={newCustAddress}
                onChange={(e) => setNewCustAddress(e.target.value)}
                placeholder="Optional street / area"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Preference / Notes (optional)
              </label>
              <input
                type="text"
                value={newCustNotes}
                onChange={(e) => setNewCustNotes(e.target.value)}
                placeholder="Shade preferences or delivery note"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewCustomer(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingCustomer}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white disabled:opacity-60"
              >
                {creatingCustomer ? 'Saving...' : 'Save Customer'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Post-Sale Confirmation Modal */}
      {completedSale && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/50 p-4 flex items-start justify-center">
          <div className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white p-6 my-6 shadow-xl space-y-5">
            <div className="no-print flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
              <div className="flex items-center gap-2 text-emerald-700">
                <CheckCircle2 className="h-5 w-5" />
                <div>
                  <div className="font-display text-base font-semibold text-slate-900">
                    Sale Completed — {completedSale.order.orderNumber}
                  </div>
                  <div className="text-xs font-mono text-slate-500">
                    Ref: {completedSale.order.invoiceNumber}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {onNavigate && completedSale.invoiceId && (
                  <button
                    type="button"
                    onClick={() => {
                      const invId = completedSale.invoiceId;
                      setCompletedSale(null);
                      onNavigate(isOwner ? `/owner/invoices/${invId}` : `/seller/invoices/${invId}`);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                  >
                    Open Invoice & PDF
                  </button>
                )}
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = completedSale.orderId;
                      setCompletedSale(null);
                      onNavigate(
                        isOwner ? `/owner/orders/${targetId}` : `/seller/orders/${targetId}`
                      );
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Eye className="h-3.5 w-3.5" />
                    View Order Details
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCompletedSale(null)}
                  className="rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                >
                  New Sale
                </button>
              </div>
            </div>

            <div className="no-print grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-lg bg-slate-50 border border-slate-200 p-4 text-xs">
              <div>
                <div className="text-slate-500">Customer</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {completedSale.order.customerName}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Grand Total</div>
                <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                  {formatPKR(completedSale.order.grandTotalPaisa)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Paid ({completedSale.paymentMethod})</div>
                <div className="font-mono font-semibold text-emerald-700 mt-0.5 tabular-nums">
                  {formatPKR(completedSale.order.paidAmountPaisa)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Balance Due</div>
                <div className="font-mono font-semibold text-amber-700 mt-0.5 tabular-nums">
                  {formatPKR(
                    Math.max(
                      0,
                      completedSale.order.grandTotalPaisa - completedSale.order.paidAmountPaisa
                    )
                  )}
                </div>
              </div>
            </div>

            <div className="no-print flex justify-between items-center">
              <button
                type="button"
                onClick={() =>
                  setCompletedSale((prev) =>
                    prev ? { ...prev, showReceipt: !prev.showReceipt } : prev
                  )
                }
                className="text-xs font-medium text-blue-700 hover:underline"
              >
                {completedSale.showReceipt ? 'Hide Receipt Preview' : 'Show Receipt / Print View'}
              </button>
            </div>

            {completedSale.showReceipt && (
              <SalesInvoicePrint
                order={completedSale.order}
                items={completedSale.items}
                settings={settings}
                paymentMethodLabel={completedSale.paymentMethod}
              />
            )}
          </div>
        </div>
      )}
      <BarcodeScannerModal
        open={showScanner}
        onClose={() => setShowScanner(false)}
        onScanCode={handleScanCode}
        onSearchFallback={(code) => {
          setSearch(code);
          window.setTimeout(() => searchInputRef.current?.focus(), 40);
        }}
      />
    </div>
  );
};
