export const PRODUCT_UNIT_GROUPS = [
  {
    label: 'General & Count',
    units: [
      'Piece',
      'Pair',
      'Unit',
      'Set',
      'Kit',
      'Dozen',
      'Half Dozen',
      'Gross',
      'Lot',
      'Serving',
    ],
  },
  {
    label: 'Fabric, Clothes & Laces',
    units: [
      'Meter',
      'Centimeter',
      'Yard (Gaz)',
      'Foot',
      'Inch',
      'Running Foot',
      'Suit',
      'Than (Bolt)',
      'Roll',
      'Reel',
      'Spool',
      'Bobbin',
      'Coil',
      'Hank',
      'Lace Card',
      'Strip',
      'Bale',
    ],
  },
  {
    label: 'Liquid & Volume',
    units: [
      'Liter',
      'Milliliter',
      'Gallon',
      'Bottle',
      'Jar',
      'Can',
      'Canister',
      'Drum',
      'Barrel',
      'Vial',
      'Ampoule',
      'Drop',
    ],
  },
  {
    label: 'Weight & Bulk',
    units: [
      'Kilogram',
      'Gram',
      'Milligram',
      'Pound (lb)',
      'Ounce (oz)',
      'Mann (40 kg)',
      'Quintal',
      'Ton',
      'Tola',
      'Masha',
      'Ratti',
    ],
  },
  {
    label: 'Packaging & Containers',
    units: [
      'Pack',
      'Packet',
      'Box',
      'Carton',
      'Case',
      'Crate',
      'Tray',
      'Bag',
      'Sack (Bori)',
      'Bundle',
      'Bunch',
      'Pouch',
      'Sachet',
      'Tube',
      'Tin',
      'Bucket',
      'Cone',
      'Cylinder',
      'Cup',
      'Bar',
      'Cake',
      'Blister',
    ],
  },
  {
    label: 'Pharmacy, Stationery & Hardware',
    units: [
      'Tablet',
      'Capsule',
      'Dose',
      'Sheet',
      'Plate',
      'Card',
      'Ream',
      'Pad',
      'Book',
      'Notebook',
      'Folder',
      'Square Foot',
      'Square Meter',
      'Cubic Foot',
      'Other',
    ],
  },
] as const;

export const PRODUCT_UNITS = [
  'Piece',
  'Pair',
  'Unit',
  'Set',
  'Kit',
  'Dozen',
  'Half Dozen',
  'Gross',
  'Lot',
  'Serving',
  'Meter',
  'Centimeter',
  'Yard (Gaz)',
  'Foot',
  'Inch',
  'Running Foot',
  'Suit',
  'Than (Bolt)',
  'Roll',
  'Reel',
  'Spool',
  'Bobbin',
  'Coil',
  'Hank',
  'Lace Card',
  'Strip',
  'Bale',
  'Liter',
  'Milliliter',
  'Gallon',
  'Bottle',
  'Jar',
  'Can',
  'Canister',
  'Drum',
  'Barrel',
  'Vial',
  'Ampoule',
  'Drop',
  'Kilogram',
  'Gram',
  'Milligram',
  'Pound (lb)',
  'Ounce (oz)',
  'Mann (40 kg)',
  'Quintal',
  'Ton',
  'Tola',
  'Masha',
  'Ratti',
  'Pack',
  'Packet',
  'Box',
  'Carton',
  'Case',
  'Crate',
  'Tray',
  'Bag',
  'Sack (Bori)',
  'Bundle',
  'Bunch',
  'Pouch',
  'Sachet',
  'Tube',
  'Tin',
  'Bucket',
  'Cone',
  'Cylinder',
  'Cup',
  'Bar',
  'Cake',
  'Blister',
  'Tablet',
  'Capsule',
  'Dose',
  'Sheet',
  'Plate',
  'Card',
  'Ream',
  'Pad',
  'Book',
  'Notebook',
  'Folder',
  'Square Foot',
  'Square Meter',
  'Cubic Foot',
  'Other',
] as const;

export type ProductUnit = (typeof PRODUCT_UNITS)[number];

export const PRODUCT_UNIT_LABELS: Partial<Record<ProductUnit, string>> = {
  Piece: 'Piece (pc)',
  Meter: 'Meter (m)',
  Centimeter: 'Centimeter (cm)',
  'Yard (Gaz)': 'Yard / Gaz (yd)',
  Foot: 'Foot (ft)',
  Inch: 'Inch (in)',
  'Running Foot': 'Running Foot (rft)',
  Liter: 'Liter (L)',
  Milliliter: 'Milliliter (mL)',
  Gallon: 'Gallon (gal)',
  Kilogram: 'Kilogram (kg)',
  Gram: 'Gram (g)',
  Milligram: 'Milligram (mg)',
  'Square Foot': 'Square Foot (sq ft)',
  'Square Meter': 'Square Meter (sq m)',
  'Cubic Foot': 'Cubic Foot (cu ft)',
  'Than (Bolt)': 'Than / Bolt',
  'Sack (Bori)': 'Sack / Bori',
  Dozen: 'Dozen (12)',
  'Half Dozen': 'Half Dozen (6)',
  Gross: 'Gross (144)',
};

export function formatProductUnitLabel(unit: string): string {
  return PRODUCT_UNIT_LABELS[unit as ProductUnit] || unit;
}

export const PURCHASE_PAYMENT_METHODS = [
  'cash',
  'bank_transfer',
  'digital_payment',
  'other',
] as const;

export type PurchasePaymentMethod = (typeof PURCHASE_PAYMENT_METHODS)[number];

export const PURCHASE_PAYMENT_METHOD_LABELS: Record<PurchasePaymentMethod, string> = {
  cash: 'Cash',
  bank_transfer: 'Bank Transfer',
  digital_payment: 'Digital Payment',
  other: 'Other',
};

export const INVENTORY_ADJUSTMENT_TYPES = [
  'manual_increase',
  'manual_decrease',
  'damaged',
  'expired',
  'lost',
  'stock_correction',
] as const;

export type InventoryAdjustmentType = (typeof INVENTORY_ADJUSTMENT_TYPES)[number];

export const BATCH_STATUSES = [
  'active',
  'quarantined',
  'expired',
  'depleted',
  'written_off',
] as const;

export type BatchStatus = (typeof BATCH_STATUSES)[number];

export const BATCH_STATUS_LABELS: Record<BatchStatus, string> = {
  active: 'Active',
  quarantined: 'Quarantined',
  expired: 'Expired',
  depleted: 'Depleted',
  written_off: 'Written Off',
};

export const STOCK_COUNT_STATUSES = [
  'draft',
  'in_progress',
  'completed',
  'cancelled',
] as const;

export type StockCountStatus = (typeof STOCK_COUNT_STATUSES)[number];

export const STOCK_COUNT_STATUS_LABELS: Record<StockCountStatus, string> = {
  draft: 'Draft',
  in_progress: 'In Progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const EXPIRY_ALERT_WINDOWS = [7, 30, 60, 90] as const;

export const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  opening_stock: 'Opening Stock',
  purchase: 'Purchase Received',
  sale: 'Sale',
  sale_cancellation: 'Sale Cancelled (Restocked)',
  return_restock: 'Customer Return Restocked',
  return_damaged: 'Customer Return (Damaged)',
  return_expired: 'Customer Return (Expired)',
  damaged: 'Damaged Stock',
  expired: 'Expired Stock',
  lost: 'Lost / Missing Stock',
  manual_increase: 'Manual Stock Increase',
  manual_decrease: 'Manual Stock Decrease',
  stock_correction: 'Stock Count Correction',
};

export const RETURN_REASONS = [
  'Wrong product purchased',
  'Damaged product',
  'Expired product',
  'Product quality issue',
  'Customer changed mind',
  'Wrong item supplied',
  'Other',
] as const;

export type ReturnReason = (typeof RETURN_REASONS)[number];

export const RETURN_DISPOSITIONS = ['restock', 'damaged', 'expired'] as const;
export type ReturnDisposition = (typeof RETURN_DISPOSITIONS)[number];

export const RETURN_DISPOSITION_LABELS: Record<string, string> = {
  restock: 'Restock / Saleable',
  damaged: 'Damaged / Not Saleable',
  expired: 'Expired / Not Saleable',
  not_resaleable: 'Damaged / Not Saleable',
};

export const REFUND_METHODS = [
  'cash',
  'bank_transfer',
  'digital',
  'store_credit',
  'balance_adjustment',
] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];

export const REFUND_METHOD_LABELS: Record<string, string> = {
  pending: 'Pending Refund',
  cash: 'Cash Refund',
  bank_transfer: 'Bank Transfer Refund',
  digital: 'Digital Wallet Refund',
  store_credit: 'Store Credit',
  balance_adjustment: 'Unpaid Balance Adjustment',
};

export const REFUND_STATUSES = ['pending', 'partial', 'refunded'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const REFUND_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  partial: 'Partially Refunded',
  refunded: 'Refunded',
};

/**
 * Decimal-safe conversion from PKR decimal string/number to integer paisa.
 * Avoids floating-point rounding drift (e.g. 19.99 * 100 = 1998.9999999999998).
 */
export function parsePkrToPaisaStrict(value: string | number): number {
  const raw = typeof value === 'number' ? String(value) : value.trim();
  if (!raw || (typeof value === 'number' && !Number.isFinite(value))) {
    throw new Error('Price must be a valid non-negative number');
  }
  if (raw.startsWith('-')) {
    throw new Error('Price cannot be negative');
  }
  const match = raw.match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    throw new Error('Price must be a valid amount with up to 2 decimal places');
  }
  const whole = Number(match[1]);
  const frac = Number((match[2] || '').padEnd(2, '0'));
  const paisa = whole * 100 + frac;
  if (!Number.isSafeInteger(paisa) || paisa > 10_000_000_000) {
    throw new Error('Price exceeds supported maximum');
  }
  return paisa;
}

export const QTY_SCALE = 1000;
export const MAX_DECIMAL_QTY = 1_000_000;

export function toMilliQty(qty: number): number {
  if (!Number.isFinite(qty)) return 0;
  const milli = Math.round(qty * QTY_SCALE);
  return milli === 0 ? 0 : milli;
}

export function fromMilliQty(milli: number): number {
  if (!Number.isFinite(milli)) return 0;
  const val = Math.round(milli) / QTY_SCALE;
  return val === 0 ? 0 : val;
}

export function normalizeQty(qty: number): number {
  return fromMilliQty(toMilliQty(qty));
}

export function addQty(a: number, b: number): number {
  return fromMilliQty(toMilliQty(a) + toMilliQty(b));
}

export function subQty(a: number, b: number): number {
  return fromMilliQty(toMilliQty(a) - toMilliQty(b));
}

export function compareQty(a: number, b: number): -1 | 0 | 1 {
  const diff = toMilliQty(a) - toMilliQty(b);
  if (diff < 0) return -1;
  if (diff > 0) return 1;
  return 0;
}

export function formatQty(
  qty: number | null | undefined,
  options?: { grouped?: boolean; decimalsWhenDecimal?: boolean }
): string {
  const milli = toMilliQty(Number(qty ?? 0));
  const negative = milli < 0;
  const absMilli = Math.abs(milli);
  const whole = Math.floor(absMilli / QTY_SCALE);
  const frac = absMilli % QTY_SCALE;
  const wholeStr = options?.grouped ? whole.toLocaleString('en-PK') : String(whole);
  const sign = negative && absMilli > 0 ? '-' : '';
  if (frac === 0) {
    return `${sign}${wholeStr}`;
  }
  const fracTrimmed = String(frac).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${wholeStr}.${fracTrimmed}`;
}

export function parseQuantityStrict(
  value: string | number,
  options?: {
    allowZero?: boolean;
    min?: number;
    max?: number;
    label?: string;
  }
): number {
  const label = options?.label || 'Quantity';
  const allowZero = options?.allowZero ?? false;
  const min = options?.min ?? (allowZero ? 0 : 0.001);
  const max = options?.max ?? MAX_DECIMAL_QTY;

  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${label} must be a valid number`);
  }
  const raw = typeof value === 'number' ? String(value) : value.trim();
  if (!raw) {
    throw new Error(`${label} is required`);
  }
  if (raw.startsWith('-')) {
    throw new Error(`${label} cannot be negative`);
  }
  const match = raw.match(/^(\d+)(?:\.(\d{1,3}))?$/);
  if (!match) {
    throw new Error(`${label} must be a valid number with up to 3 decimal places`);
  }
  const whole = Number(match[1]);
  const frac = Number((match[2] || '').padEnd(3, '0'));
  const milli = whole * QTY_SCALE + frac;
  const qty = milli / QTY_SCALE;

  if (!allowZero && milli <= 0) {
    throw new Error(`${label} must be greater than zero`);
  }
  if (milli < toMilliQty(min)) {
    throw new Error(`${label} must be at least ${formatQty(min)}`);
  }
  if (qty > max) {
    throw new Error(`${label} cannot exceed ${max.toLocaleString('en-PK')}`);
  }
  return qty;
}

function divBigIntHalfAwayFromZero(numerator: bigint, denominator: bigint): number {
  if (denominator === 0n) return 0;
  const sign = (numerator < 0n) !== (denominator < 0n) ? -1n : 1n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return Number(sign * rounded);
}

/**
 * Exact paisa calculation for decimal quantities scaled by 1/1000 milli-units.
 * Uses BigInt multiplication + half-away-from-zero rounding to prevent float drift.
 */
export function calcAmountPaisaForQty(unitPaisa: number, qty: number): number {
  const unit = BigInt(Math.round(unitPaisa));
  const milli = BigInt(toMilliQty(qty));
  if (unit === 0n || milli === 0n) return 0;
  return divBigIntHalfAwayFromZero(unit * milli, BigInt(QTY_SCALE));
}

/**
 * Allocates a total paisa amount proportionally using exact milli-unit quantities
 * (e.g. partial return of 1.25 meters out of 4.5 meters purchased).
 */
export function allocateProportionalPaisa(
  totalPaisa: number,
  partQty: number,
  wholeQty: number
): number {
  const total = BigInt(Math.round(totalPaisa));
  const partMilli = BigInt(toMilliQty(partQty));
  const wholeMilli = BigInt(toMilliQty(wholeQty));
  if (total === 0n || partMilli === 0n || wholeMilli <= 0n) return 0;
  return divBigIntHalfAwayFromZero(total * partMilli, wholeMilli);
}

/**
 * Exact Weighted Average Cost calculation in paisa/unit supporting decimal quantities.
 */
export function calcWeightedAverageCostPaisaDecimal(
  existingQty: number,
  existingWacPaisa: number,
  receivedQty: number,
  receivedTotalCostPaisa: number
): number {
  const safeExistingMilli = Math.max(0, toMilliQty(existingQty));
  const safeReceivedMilli = Math.max(0, toMilliQty(receivedQty));
  const totalMilli = safeExistingMilli + safeReceivedMilli;
  if (totalMilli <= 0) {
    return safeReceivedMilli > 0
      ? divBigIntHalfAwayFromZero(
          BigInt(Math.round(receivedTotalCostPaisa)) * BigInt(QTY_SCALE),
          BigInt(safeReceivedMilli)
        )
      : Math.round(existingWacPaisa);
  }
  const numerator =
    BigInt(Math.max(0, Math.round(existingWacPaisa))) * BigInt(safeExistingMilli) +
    BigInt(Math.max(0, Math.round(receivedTotalCostPaisa))) * BigInt(QTY_SCALE);
  return divBigIntHalfAwayFromZero(numerator, BigInt(totalMilli));
}

export function formatMovementTypeLabel(movementType: string): string {
  return MOVEMENT_TYPE_LABELS[movementType] || movementType.replace(/_/g, ' ');
}

export function formatPurchasePaymentMethod(method: string): string {
  return (
    PURCHASE_PAYMENT_METHOD_LABELS[method as PurchasePaymentMethod] ||
    method.replace(/_/g, ' ')
  );
}

export const NOTIFICATION_TYPES = [
  'inventory',
  'expiry',
  'sales',
  'returns',
  'refunds',
  'customers',
  'suppliers',
  'accounting',
  'security',
  'system',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export const SELLER_PERMITTED_NOTIFICATION_TYPES: NotificationType[] = [
  'inventory',
  'sales',
  'returns',
  'refunds',
  'security',
  'system',
];

export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
  inventory: 'Inventory',
  expiry: 'Expiry',
  sales: 'Sales',
  returns: 'Returns',
  refunds: 'Refunds',
  customers: 'Customers',
  suppliers: 'Suppliers',
  accounting: 'Accounting',
  security: 'Security',
  system: 'System',
};

export const NOTIFICATION_SEVERITIES = ['info', 'success', 'warning', 'critical'] as const;
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number];

export const AUTOMATION_JOB_NAMES = [
  'daily-scan',
  'weekly-summary',
  'expiry-scan',
  'outstanding-balances',
  'notification-cleanup',
  'daily-backup',
  'weekly-backup',
  'backup-cleanup',
] as const;

export type AutomationJobName = (typeof AUTOMATION_JOB_NAMES)[number];

