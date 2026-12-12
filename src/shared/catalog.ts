export const PRODUCT_UNITS = [
  'Piece',
  'Bottle',
  'Jar',
  'Pack',
  'Packet',
  'Box',
  'Tube',
  'Sachet',
  'Set',
  'Gram',
  'Kilogram',
  'Milliliter',
  'Liter',
  'Other',
] as const;

export type ProductUnit = (typeof PRODUCT_UNITS)[number];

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

