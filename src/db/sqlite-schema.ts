import { relations, sql } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * VelaCore Phase C — Complete SQLite / Turso (libSQL) Business Schema
 *
 * Source of truth: `src/db/schema.ts` (48 PostgreSQL operational tables + 24 relation sets).
 *
 * Key PostgreSQL -> SQLite/libSQL Type Mappings:
 * - `serial` PK                 -> `integer('id').primaryKey({ autoIncrement: true })`
 * - `text` PK (`auth_rate_limits`) -> `text('key').primaryKey()`
 * - non-serial integer FK PK    -> `integer(...).primaryKey().references(..., { onDelete: 'cascade' })`
 * - `bigint(..., { mode: 'number' })` (integer paisa / file bytes) -> `integer(..., { mode: 'number' })` (signed 64-bit exact integer)
 * - `boolean`                   -> `integer(..., { mode: 'boolean' })`
 * - `timestamp(..., { withTimezone: true })` -> `integer(..., { mode: 'timestamp_ms' })` (UTC epoch milliseconds)
 * - `defaultNow()`              -> `.default(sql\`(CAST(unixepoch('subsec') * 1000 AS INTEGER))\`)`
 * - `jsonb`                     -> `text(..., { mode: 'json' })` with identical TypeScript `$type<...>()`
 *
 * Tables are declared in strict parent-before-child topological dependency order
 * (matching `VELACORE_PG_TABLE_MIGRATION_MANIFEST`) so `PRAGMA foreign_keys = ON`
 * is satisfied cleanly during DDL creation and future Phase D operations.
 */

const sqliteNowMs = sql`(CAST(unixepoch('subsec') * 1000 AS INTEGER))`;

// ============================================================================
// TIER 1: INDEPENDENT ROOT TABLES
// ============================================================================

// 1. Shops (Branches / Storefronts managed by central Owner)
export const shops = sqliteTable(
  'shops',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull().unique(), // e.g. 'SHP-001'
    name: text('name').notNull(),
    normalizedName: text('normalized_name'),
    city: text('city'),
    area: text('area'),
    address: text('address').notNull().default(''),
    phone: text('phone'),
    email: text('email'),
    status: text('status').notNull().default('active'), // 'active' | 'inactive' | 'archived'
    isPrimary: integer('is_primary', { mode: 'boolean' }).notNull().default(false),
    notes: text('notes'),
    createdByUserId: integer('created_by_user_id'),
    archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('shops_normalized_name_uidx').on(table.normalizedName),
    index('shops_status_idx').on(table.status),
    index('shops_city_idx').on(table.city),
  ]
);

// 2. Platform Settings (Global Owner-level security, backup & app configuration)
export const platformSettings = sqliteTable('platform_settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  appName: text('app_name').notNull().default('VelaCore'),
  loginWelcomeSubtitle: text('login_welcome_subtitle'),
  currency: text('currency').notNull().default('PKR'),
  timezone: text('timezone').notNull().default('Asia/Karachi'),
  currencyDisplayFormat: text('currency_display_format').notNull().default('Rs.'),
  dateFormat: text('date_format').notNull().default('DD MMM YYYY'),
  themePreference: text('theme_preference').notNull().default('light'),
  defaultDashboardPreset: text('default_dashboard_preset').notNull().default('today'),
  sessionTimeoutMinutes: integer('session_timeout_minutes').notNull().default(720),
  maxLoginAttempts: integer('max_login_attempts').notNull().default(5),
  autoBackupEnabled: integer('auto_backup_enabled', { mode: 'boolean' }).notNull().default(false),
  autoBackupFrequency: text('auto_backup_frequency').notNull().default('daily'), // 'daily' | 'weekly'
  backupRetentionDays: integer('backup_retention_days').notNull().default(30),
  udharLateChargeEnabled: integer('udhar_late_charge_enabled', { mode: 'boolean' })
    .notNull()
    .default(true),
  udharGraceDays: integer('udhar_grace_days').notNull().default(15),
  udharChargeFrequency: text('udhar_charge_frequency').notNull().default('weekly'), // 'weekly' | 'monthly'
  udharChargeRateBps: integer('udhar_charge_rate_bps').notNull().default(500), // 500 = 5.00%
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
});

// 3. Users (Owner & Shopkeepers — DB role remains 'owner' | 'seller')
export const users = sqliteTable(
  'users',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    uid: text('uid').unique(),
    username: text('username').notNull().unique(),
    email: text('email').unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone'),
    role: text('role').notNull().default('seller'), // 'owner' | 'seller' (Shopkeeper)
    assignedShopId: integer('assigned_shop_id').references(() => shops.id),
    passwordHash: text('password_hash'),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' }).notNull().default(false),
    passwordUpdatedAt: integer('password_updated_at', { mode: 'timestamp_ms' }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    failedLoginAttempts: integer('failed_login_attempts').notNull().default(0),
    lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
    lastLoginAt: integer('last_login_at', { mode: 'timestamp_ms' }),
    archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('users_role_idx').on(table.role),
    index('users_active_idx').on(table.isActive),
    index('users_assigned_shop_idx').on(table.assignedShopId),
  ]
);

// 2. Persistent Rate Limits (Text PK preserved)
export const authRateLimits = sqliteTable(
  'auth_rate_limits',
  {
    key: text('key').primaryKey(),
    attempts: integer('attempts').notNull().default(1),
    resetAt: integer('reset_at', { mode: 'timestamp_ms' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [index('auth_rate_limits_reset_idx').on(table.resetAt)]
);

// 3. Categories (Shop-scoped)
export const categories = sqliteTable(
  'categories',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    name: text('name').notNull(),
    normalizedName: text('normalized_name'),
    slug: text('slug').notNull(),
    description: text('description'),
    status: text('status').notNull().default('active'), // 'active' | 'archived'
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('categories_shop_slug_uidx').on(table.shopId, table.slug),
    uniqueIndex('categories_shop_normalized_name_uidx').on(table.shopId, table.normalizedName),
    index('categories_shop_status_idx').on(table.shopId, table.status),
    index('categories_status_idx').on(table.status),
    index('categories_name_idx').on(table.name),
  ]
);

// 4. Suppliers (Shop-scoped)
export const suppliers = sqliteTable(
  'suppliers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    supplierCode: text('supplier_code'),
    name: text('name').notNull(),
    normalizedName: text('normalized_name'),
    contactPerson: text('contact_person'),
    phone: text('phone'),
    normalizedPhone: text('normalized_phone'),
    alternatePhone: text('alternate_phone'),
    email: text('email'),
    address: text('address'),
    city: text('city'),
    taxRegistrationNumber: text('tax_registration_number'),
    notes: text('notes'),
    status: text('status').notNull().default('active'), // 'active' | 'inactive' | 'archived'
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('suppliers_shop_code_uidx').on(table.shopId, table.supplierCode),
    uniqueIndex('suppliers_shop_normalized_name_uidx').on(table.shopId, table.normalizedName),
    index('suppliers_shop_status_idx').on(table.shopId, table.status),
    index('suppliers_normalized_phone_idx').on(table.normalizedPhone),
    index('suppliers_status_idx').on(table.status),
    index('suppliers_name_idx').on(table.name),
    index('suppliers_city_idx').on(table.city),
  ]
);

// 5. Customers (Shop-scoped, each shop has its own CUS-WALKIN)
export const customers = sqliteTable(
  'customers',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    customerCode: text('customer_code'),
    name: text('name').notNull(),
    phone: text('phone'),
    normalizedPhone: text('normalized_phone'),
    alternatePhone: text('alternate_phone'),
    normalizedAlternatePhone: text('normalized_alternate_phone'),
    cnic: text('cnic'),
    normalizedCnic: text('normalized_cnic'),
    email: text('email'),
    address: text('address'),
    city: text('city'),
    notes: text('notes'),
    status: text('status').notNull().default('active'), // 'active' | 'inactive'
    isWalkIn: integer('is_walk_in', { mode: 'boolean' }).notNull().default(false),
    storeCreditPaisa: integer('store_credit_paisa', { mode: 'number' }).notNull().default(0),
    mergedIntoCustomerId: integer('merged_into_customer_id'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('customers_shop_code_uidx').on(table.shopId, table.customerCode),
    index('customers_phone_idx').on(table.phone),
    uniqueIndex('customers_shop_normalized_phone_uidx').on(table.shopId, table.normalizedPhone),
    uniqueIndex('customers_shop_normalized_cnic_uidx').on(table.shopId, table.normalizedCnic),
    index('customers_shop_status_idx').on(table.shopId, table.status),
    index('customers_shop_walkin_idx').on(table.shopId, table.isWalkIn),
    index('customers_status_idx').on(table.status),
    index('customers_city_idx').on(table.city),
    index('customers_name_idx').on(table.name),
  ]
);

// 6. Chart of Accounts
export const chartOfAccounts = sqliteTable(
  'chart_of_accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    accountType: text('account_type').notNull(), // 'asset' | 'liability' | 'equity' | 'income' | 'contra_revenue' | 'expense'
    subType: text('sub_type').notNull().default('general'),
    normalBalance: text('normal_balance').notNull(), // 'debit' | 'credit'
    description: text('description'),
    isSystem: integer('is_system', { mode: 'boolean' }).notNull().default(false),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('coa_normalized_name_uidx').on(table.normalizedName),
    index('coa_type_idx').on(table.accountType),
  ]
);

// 7. Shop Settings (1 row per shop_id for shop branding, receipts, POS & policies)
export const shopSettings = sqliteTable(
  'shop_settings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    appName: text('app_name').notNull().default('VelaCore'),
    shopName: text('shop_name').notNull().default('VelaCore Retail Store'),
    shopLogoUrl: text('shop_logo_url'),
    contactNumber: text('contact_number').notNull().default('+92 300 0000000'),
    shopEmail: text('shop_email'),
    shopAddress: text('shop_address').notNull().default('Karachi, Pakistan'),
    currency: text('currency').notNull().default('PKR'),
    timezone: text('timezone').notNull().default('Asia/Karachi'),
    invoiceFooter: text('invoice_footer').notNull().default('Thank you for shopping with us!'),
    returnPolicy: text('return_policy')
      .notNull()
      .default('Valid returns accepted within 7 days with original invoice.'),
    thankYouMessage: text('thank_you_message')
      .notNull()
      .default('Thank you for shopping with VelaCore!'),
    defaultInvoiceLayout: text('default_invoice_layout').notNull().default('classic'), // 'classic' | 'compact' | 'modern'
    thermalPaperWidth: text('thermal_paper_width').notNull().default('80mm'), // '58mm' | '80mm' | 'A4'
    showSkuOnInvoice: integer('show_sku_on_invoice', { mode: 'boolean' }).notNull().default(true),
    showSellerOnInvoice: integer('show_seller_on_invoice', { mode: 'boolean' }).notNull().default(true),
    defaultLowStockLevel: integer('default_low_stock_level').notNull().default(5),
    sellerMaxDiscountPercent: integer('seller_max_discount_percent').notNull().default(0),
    allowSellerPriceOverride: integer('allow_seller_price_override', { mode: 'boolean' }).notNull().default(false),
    paymentMethods: text('payment_methods', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(['Cash', 'Bank Transfer', 'Digital Payment']),
    defaultDashboardPreset: text('default_dashboard_preset').notNull().default('today'),
    themePreference: text('theme_preference').notNull().default('light'), // 'light' | 'dark' | 'system'
    loginWelcomeSubtitle: text('login_welcome_subtitle'),
    currencyDisplayFormat: text('currency_display_format').notNull().default('Rs.'), // 'Rs.' | 'PKR'
    dateFormat: text('date_format').notNull().default('DD MMM YYYY'),
    showReturnPolicyOnInvoice: integer('show_return_policy_on_invoice', { mode: 'boolean' }).notNull().default(true),
    allowNegativeStock: integer('allow_negative_stock', { mode: 'boolean' }).notNull().default(false),
    batchTrackingDefault: integer('batch_tracking_default', { mode: 'boolean' }).notNull().default(true),
    expiryTrackingDefault: integer('expiry_tracking_default', { mode: 'boolean' }).notNull().default(true),
    stockCountDiscrepancyNoteRequired: integer('stock_count_discrepancy_note_required', { mode: 'boolean' })
      .notNull()
      .default(true),
    defaultPaymentMethod: text('default_payment_method').notNull().default('Cash'),
    customerSelectionOptional: integer('customer_selection_optional', { mode: 'boolean' }).notNull().default(true),
    defaultWalkInCustomerEnabled: integer('default_walk_in_customer_enabled', { mode: 'boolean' }).notNull().default(true),
    autoPrintReceipt: integer('auto_print_receipt', { mode: 'boolean' }).notNull().default(false),
    posSearchMode: text('pos_search_mode').notNull().default('instant'), // 'instant' | 'barcode_priority'
    supportedRefundMethods: text('supported_refund_methods', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default(['cash', 'bank_transfer', 'digital', 'store_credit', 'balance_adjustment']),
    refundReminderHours: integer('refund_reminder_hours').notNull().default(24),
    sessionTimeoutMinutes: integer('session_timeout_minutes').notNull().default(720),
    maxLoginAttempts: integer('max_login_attempts').notNull().default(5),
    autoBackupEnabled: integer('auto_backup_enabled', { mode: 'boolean' }).notNull().default(false),
    autoBackupFrequency: text('auto_backup_frequency').notNull().default('daily'), // 'daily' | 'weekly'
    backupRetentionDays: integer('backup_retention_days').notNull().default(30),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [uniqueIndex('shop_settings_shop_uidx').on(table.shopId)]
);

// ============================================================================
// TIER 2: DIRECT ROOT CHILDREN
// ============================================================================

// 8. Sessions
export const sessions = sqliteTable(
  'sessions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tokenHash: text('token_hash').notNull().unique(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    activeShopId: integer('active_shop_id').references(() => shops.id),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    lastActivityAt: integer('last_activity_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_idx').on(table.expiresAt),
  ]
);

// 8b. Owner Action Confirmations (Short-lived single-use server-side password re-auth tokens)
export const ownerActionConfirmations = sqliteTable(
  'owner_action_confirmations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    tokenHash: text('token_hash').notNull().unique(),
    ownerUserId: integer('owner_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    actionType: text('action_type').notNull(), // 'delete' | 'void' | 'edit' | 'archive' | 'shop_manage' | 'user_manage'
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    shopId: integer('shop_id').references(() => shops.id),
    ipAddress: text('ip_address'),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    usedAt: integer('used_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('owner_action_conf_owner_idx').on(table.ownerUserId),
    index('owner_action_conf_expires_idx').on(table.expiresAt),
  ]
);

// 9. Uploaded Assets (R2 metadata; shop-scoped for strict tenant isolation)
export const uploadedAssets = sqliteTable(
  'uploaded_assets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id').references(() => shops.id),
    storageKey: text('storage_key').notNull().unique(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    checksumSha256: text('checksum_sha256'),
    dataBase64: text('data_base64'),
    r2Url: text('r2_url'),
    uploadedBy: integer('uploaded_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [index('uploaded_assets_shop_idx').on(table.shopId)]
);

// 10. Products (Shop-scoped)
export const products = sqliteTable(
  'products',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    sku: text('sku').notNull(),
    normalizedSku: text('normalized_sku'),
    barcode: text('barcode'),
    normalizedBarcode: text('normalized_barcode'),
    name: text('name').notNull(),
    categoryId: integer('category_id').references(() => categories.id),
    brand: text('brand'),
    imageUrl: text('image_url'),
    imageStorageKey: text('image_storage_key'),
    description: text('description'),
    unit: text('unit').notNull().default('Piece'),
    purchasePricePaisa: integer('purchase_price_paisa', { mode: 'number' }).notNull().default(0),
    sellingPricePaisa: integer('selling_price_paisa', { mode: 'number' }).notNull().default(0),
    currentQty: integer('current_qty').notNull().default(0),
    minStockLevel: integer('min_stock_level').notNull().default(5),
    batchTrackingEnabled: integer('batch_tracking_enabled', { mode: 'boolean' }).notNull().default(false),
    expiryTrackingEnabled: integer('expiry_tracking_enabled', { mode: 'boolean' }).notNull().default(false),
    defaultExpiryAlertDays: integer('default_expiry_alert_days').notNull().default(30),
    targetStockLevel: integer('target_stock_level').notNull().default(0),
    preferredSupplierId: integer('preferred_supplier_id').references(() => suppliers.id),
    status: text('status').notNull().default('active'), // 'active' | 'archived'
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('products_shop_sku_uidx').on(table.shopId, table.sku),
    uniqueIndex('products_shop_normalized_sku_uidx').on(table.shopId, table.normalizedSku),
    uniqueIndex('products_shop_barcode_uidx').on(table.shopId, table.barcode),
    uniqueIndex('products_shop_normalized_barcode_uidx').on(table.shopId, table.normalizedBarcode),
    index('products_shop_status_idx').on(table.shopId, table.status),
    index('products_shop_category_idx').on(table.shopId, table.categoryId),
    index('products_name_idx').on(table.name),
    index('products_category_idx').on(table.categoryId),
    index('products_status_idx').on(table.status),
    index('products_brand_idx').on(table.brand),
    index('products_preferred_supplier_idx').on(table.preferredSupplierId),
  ]
);

// 11. Supplier Notes
export const supplierNotes = sqliteTable(
  'supplier_notes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    supplierId: integer('supplier_id')
      .references(() => suppliers.id, { onDelete: 'cascade' })
      .notNull(),
    noteType: text('note_type').notNull().default('communication'),
    note: text('note').notNull(),
    createdBy: integer('created_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('supplier_notes_supplier_idx').on(table.supplierId),
    index('supplier_notes_created_at_idx').on(table.createdAt),
  ]
);

// 12. Expense Categories (NULL shop_id = global defaults, non-null = shop custom)
export const expenseCategories = sqliteTable(
  'expense_categories',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id').references(() => shops.id),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    accountId: integer('account_id')
      .references(() => chartOfAccounts.id)
      .notNull(),
    description: text('description'),
    isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
    status: text('status').notNull().default('active'), // 'active' | 'archived'
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('expense_categories_shop_norm_uidx').on(table.shopId, table.normalizedName),
    index('expense_categories_shop_status_idx').on(table.shopId, table.status),
    index('expense_categories_status_idx').on(table.status),
  ]
);

// 13. Audit Logs
export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id').references(() => shops.id),
    userId: integer('user_id').references(() => users.id),
    userRole: text('user_role').notNull(),
    action: text('action').notNull(),
    actionResult: text('action_result').notNull().default('allowed'), // 'allowed' | 'denied' | 'failed'
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    previousValues: text('previous_values', { mode: 'json' }).$type<unknown>(),
    newValues: text('new_values', { mode: 'json' }).$type<unknown>(),
    ipAddress: text('ip_address'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('audit_logs_shop_created_idx').on(table.shopId, table.createdAt),
    index('audit_logs_created_at_idx').on(table.createdAt),
    index('audit_logs_entity_idx').on(table.entityType, table.entityId),
  ]
);

// 14. Notifications
export const notifications = sqliteTable(
  'notifications',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id').references(() => shops.id),
    recipientUserId: integer('recipient_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    message: text('message').notNull(),
    notificationType: text('notification_type').notNull(),
    severity: text('severity').notNull().default('info'),
    relatedEntityType: text('related_entity_type'),
    relatedEntityId: text('related_entity_id'),
    actionUrl: text('action_url'),
    metadataJson: text('metadata_json', { mode: 'json' }).$type<unknown>(),
    isRead: integer('is_read', { mode: 'boolean' }).notNull().default(false),
    readAt: integer('read_at', { mode: 'timestamp_ms' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    deduplicationKey: text('deduplication_key'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('notifications_shop_created_idx').on(table.shopId, table.createdAt),
    index('notifications_recipient_read_created_idx').on(
      table.recipientUserId,
      table.isRead,
      table.createdAt
    ),
    index('notifications_recipient_type_idx').on(table.recipientUserId, table.notificationType),
    index('notifications_expires_at_idx').on(table.expiresAt),
    uniqueIndex('notifications_dedup_uidx').on(table.recipientUserId, table.deduplicationKey),
  ]
);

// 15. Shop Notification Settings (1 row per shop_id)
export const shopNotificationSettings = sqliteTable(
  'shop_notification_settings',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    lowStockAlertEnabled: integer('low_stock_alert_enabled', { mode: 'boolean' }).notNull().default(true),
    lowStockThresholdOverride: integer('low_stock_threshold_override'),
    expiryAlertDaysJson: text('expiry_alert_days_json', { mode: 'json' })
      .$type<number[]>()
      .notNull()
      .default([7, 30, 60, 90]),
    expiryAlertsEnabled: integer('expiry_alerts_enabled', { mode: 'boolean' }).notNull().default(true),
    pendingRefundAlertHours: integer('pending_refund_alert_hours').notNull().default(24),
    pendingRefundAlertsEnabled: integer('pending_refund_alerts_enabled', { mode: 'boolean' }).notNull().default(true),
    customerBalanceThresholdPaisa: integer('customer_balance_threshold_paisa', { mode: 'number' })
      .notNull()
      .default(500000),
    customerOverdueDays: integer('customer_overdue_days').notNull().default(14),
    customerBalanceAlertsEnabled: integer('customer_balance_alerts_enabled', { mode: 'boolean' }).notNull().default(true),
    supplierPaymentAlertDays: integer('supplier_payment_alert_days').notNull().default(7),
    supplierBalanceThresholdPaisa: integer('supplier_balance_threshold_paisa', { mode: 'number' })
      .notNull()
      .default(500000),
    supplierAlertsEnabled: integer('supplier_alerts_enabled', { mode: 'boolean' }).notNull().default(true),
    largeAdjustmentThresholdUnits: integer('large_adjustment_threshold_units').notNull().default(20),
    largeStockLossThresholdPaisa: integer('large_stock_loss_threshold_paisa', { mode: 'number' })
      .notNull()
      .default(500000),
    dailySummaryEnabled: integer('daily_summary_enabled', { mode: 'boolean' }).notNull().default(true),
    weeklySummaryEnabled: integer('weekly_summary_enabled', { mode: 'boolean' }).notNull().default(true),
    dailySummaryTimeKarachi: text('daily_summary_time_karachi').notNull().default('21:00'),
    weeklySummaryDayOfWeek: integer('weekly_summary_day_of_week').notNull().default(0),
    retentionDays: integer('retention_days').notNull().default(90),
    optionalChannelsJson: text('optional_channels_json', { mode: 'json' })
      .$type<{ emailEnabled: boolean; smsEnabled: boolean; whatsappEnabled: boolean }>()
      .notNull()
      .default({ emailEnabled: false, smsEnabled: false, whatsappEnabled: false }),
    updatedBy: integer('updated_by').references(() => users.id),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [uniqueIndex('shop_notif_settings_shop_uidx').on(table.shopId)]
);

// 16. User Notification Preferences (Non-autoincrement PK -> users.id)
export const userNotificationPreferences = sqliteTable('user_notification_preferences', {
  userId: integer('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  inventoryEnabled: integer('inventory_enabled', { mode: 'boolean' }).notNull().default(true),
  expiryEnabled: integer('expiry_enabled', { mode: 'boolean' }).notNull().default(true),
  salesEnabled: integer('sales_enabled', { mode: 'boolean' }).notNull().default(true),
  returnsEnabled: integer('returns_enabled', { mode: 'boolean' }).notNull().default(true),
  refundsEnabled: integer('refunds_enabled', { mode: 'boolean' }).notNull().default(true),
  customersEnabled: integer('customers_enabled', { mode: 'boolean' }).notNull().default(true),
  suppliersEnabled: integer('suppliers_enabled', { mode: 'boolean' }).notNull().default(true),
  accountingEnabled: integer('accounting_enabled', { mode: 'boolean' }).notNull().default(true),
  systemEnabled: integer('system_enabled', { mode: 'boolean' }).notNull().default(true),
  securityEnabled: integer('security_enabled', { mode: 'boolean' }).notNull().default(true),
  dailySummaryEnabled: integer('daily_summary_enabled', { mode: 'boolean' }).notNull().default(true),
  weeklySummaryEnabled: integer('weekly_summary_enabled', { mode: 'boolean' }).notNull().default(true),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
});

// 17. Scheduled Job Runs
export const scheduledJobRuns = sqliteTable(
  'scheduled_job_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    jobName: text('job_name').notNull(),
    runKey: text('run_key').notNull(),
    status: text('status').notNull().default('running'), // 'running' | 'completed' | 'failed' | 'skipped_locked'
    triggeredBy: text('triggered_by').notNull().default('cron'), // 'cron' | 'owner_manual'
    triggeredByUserId: integer('triggered_by_user_id').references(() => users.id),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    durationMs: integer('duration_ms'),
    summaryJson: text('summary_json', { mode: 'json' }).$type<unknown>(),
    errorMessage: text('error_message'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('scheduled_job_runs_name_started_idx').on(table.jobName, table.startedAt),
    index('scheduled_job_runs_status_idx').on(table.status),
  ]
);

// 18. Database Backups
export const databaseBackups = sqliteTable(
  'database_backups',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    backupNumber: text('backup_number').notNull().unique(),
    backupType: text('backup_type').notNull().default('manual'), // 'manual' | 'daily' | 'weekly'
    backupStatus: text('backup_status').notNull().default('creating'), // 'creating' | 'completed' | 'failed' | 'deleted'
    storageLocation: text('storage_location').notNull().default('database'), // 'r2' | 'database'
    objectKey: text('object_key'),
    fileSizeBytes: integer('file_size_bytes', { mode: 'number' }).notNull().default(0),
    checksumSha256: text('checksum_sha256'),
    payloadChecksumSha256: text('payload_checksum_sha256'),
    isEncrypted: integer('is_encrypted', { mode: 'boolean' }).notNull().default(false),
    tableCountsJson: text('table_counts_json', { mode: 'json' }).$type<Record<string, number>>(),
    verificationStatus: text('verification_status').notNull().default('pending'), // 'pending' | 'verified' | 'failed'
    verifiedAt: integer('verified_at', { mode: 'timestamp_ms' }),
    verificationDetailsJson: text('verification_details_json', { mode: 'json' }).$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
    createdBy: integer('created_by').references(() => users.id),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (table) => [
    index('db_backups_status_created_idx').on(table.backupStatus, table.createdAt),
    index('db_backups_expires_idx').on(table.expiresAt),
  ]
);

// ============================================================================
// TIER 3: PRODUCT / CUSTOMER / NOTIFICATION / BACKUP CHILDREN
// ============================================================================

// 19. Customer Notes
export const customerNotes = sqliteTable(
  'customer_notes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    customerId: integer('customer_id')
      .references(() => customers.id, { onDelete: 'cascade' })
      .notNull(),
    noteType: text('note_type').notNull().default('follow_up'),
    note: text('note').notNull(),
    isPrivate: integer('is_private', { mode: 'boolean' }).notNull().default(false),
    relatedProductId: integer('related_product_id').references(() => products.id),
    createdBy: integer('created_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('customer_notes_customer_idx').on(table.customerId),
    index('customer_notes_created_at_idx').on(table.createdAt),
  ]
);

// 20. Inventory Balances (Shop-scoped)
export const inventoryBalances = sqliteTable(
  'inventory_balances',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    quantityOnHand: integer('quantity_on_hand').notNull().default(0),
    weightedAverageCostPaisa: integer('weighted_average_cost_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    openingStockInitialized: integer('opening_stock_initialized', { mode: 'boolean' }).notNull().default(false),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('inventory_balances_product_uidx').on(table.productId),
    index('inventory_balances_shop_idx').on(table.shopId),
  ]
);

// 21. Product Price History (Shop-scoped)
export const productPriceHistory = sqliteTable(
  'product_price_history',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    priceType: text('price_type').notNull(), // 'selling' | 'purchase'
    previousPricePaisa: integer('previous_price_paisa', { mode: 'number' }).notNull(),
    newPricePaisa: integer('new_price_paisa', { mode: 'number' }).notNull(),
    previousPurchasePricePaisa: integer('previous_purchase_price_paisa', { mode: 'number' }),
    newPurchasePricePaisa: integer('new_purchase_price_paisa', { mode: 'number' }),
    previousSellingPricePaisa: integer('previous_selling_price_paisa', { mode: 'number' }),
    newSellingPricePaisa: integer('new_selling_price_paisa', { mode: 'number' }),
    changedBy: integer('changed_by')
      .references(() => users.id)
      .notNull(),
    reason: text('reason'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('price_history_product_idx').on(table.productId),
    index('price_history_shop_idx').on(table.shopId, table.productId),
  ]
);

// 22. Product Alert States (Non-autoincrement PK -> products.id)
export const productAlertStates = sqliteTable('product_alert_states', {
  productId: integer('product_id')
    .primaryKey()
    .references(() => products.id, { onDelete: 'cascade' }),
  lowStockAlertActive: integer('low_stock_alert_active', { mode: 'boolean' }).notNull().default(false),
  outOfStockAlertActive: integer('out_of_stock_alert_active', { mode: 'boolean' }).notNull().default(false),
  alertCycle: integer('alert_cycle').notNull().default(1),
  lastAlertQty: integer('last_alert_qty'),
  lastAlertAt: integer('last_alert_at', { mode: 'timestamp_ms' }),
  lastRecoveredAt: integer('last_recovered_at', { mode: 'timestamp_ms' }),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
});

// 23. Notification Delivery Logs
export const notificationDeliveryLogs = sqliteTable(
  'notification_delivery_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    notificationId: integer('notification_id')
      .references(() => notifications.id, { onDelete: 'cascade' })
      .notNull(),
    channel: text('channel').notNull(), // 'in_app' | 'email' | 'sms' | 'whatsapp'
    status: text('status').notNull(), // 'delivered' | 'skipped_unconfigured' | 'failed'
    provider: text('provider'),
    errorMessage: text('error_message'),
    attemptedAt: integer('attempted_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [index('notif_delivery_logs_notif_idx').on(table.notificationId)]
);

// 24. Database Backup Blobs (Retained in schema for legacy/restore read compatibility; Phase A writes backups only to R2)
export const databaseBackupBlobs = sqliteTable('database_backup_blobs', {
  backupId: integer('backup_id')
    .primaryKey()
    .references(() => databaseBackups.id, { onDelete: 'cascade' }),
  contentEncoding: text('content_encoding').notNull().default('gzip'), // 'gzip' | 'aes-256-gcm+gzip'
  ivHex: text('iv_hex'),
  authTagHex: text('auth_tag_hex'),
  dataBase64: text('data_base64').notNull(),
  createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
});

// 25. Database Restore Logs
export const databaseRestoreLogs = sqliteTable(
  'database_restore_logs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    backupId: integer('backup_id').references(() => databaseBackups.id),
    backupNumberSnapshot: text('backup_number_snapshot').notNull(),
    restoreMode: text('restore_mode').notNull(), // 'dry_run' | 'isolated_schema_verify' | 'controlled_apply'
    status: text('status').notNull(), // 'started' | 'completed' | 'failed' | 'rejected'
    confirmationPhraseUsed: text('confirmation_phrase_used'),
    verificationSummaryJson: text('verification_summary_json', { mode: 'json' }).$type<Record<string, unknown>>(),
    errorMessage: text('error_message'),
    initiatedBy: integer('initiated_by')
      .references(() => users.id)
      .notNull(),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
  },
  (table) => [index('db_restore_logs_backup_idx').on(table.backupId, table.startedAt)]
);

// ============================================================================
// TIER 4: PURCHASING & BATCH INVENTORY
// ============================================================================

// 26. Stock Purchases (Shop-scoped)
export const stockPurchases = sqliteTable(
  'stock_purchases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    purchaseNumber: text('purchase_number').notNull().unique(),
    supplierId: integer('supplier_id').references(() => suppliers.id),
    supplierName: text('supplier_name'),
    supplierPhone: text('supplier_phone'),
    supplierInvoiceNumber: text('supplier_invoice_number'),
    purchaseDate: integer('purchase_date', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    subtotalPaisa: integer('subtotal_paisa', { mode: 'number' }).notNull(),
    discountAmountPaisa: integer('discount_amount_paisa', { mode: 'number' }).notNull().default(0),
    additionalExpensesPaisa: integer('additional_expenses_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    totalAmountPaisa: integer('total_amount_paisa', { mode: 'number' }).notNull(),
    paidAmountPaisa: integer('paid_amount_paisa', { mode: 'number' }).notNull().default(0),
    paymentStatus: text('payment_status').notNull().default('unpaid'), // 'unpaid' | 'partial' | 'paid'
    purchaseStatus: text('purchase_status').notNull().default('draft'), // 'draft' | 'received' | 'cancelled'
    notes: text('notes'),
    idempotencyKey: text('idempotency_key'),
    receiveIdempotencyKey: text('receive_idempotency_key'),
    createdBy: integer('created_by')
      .references(() => users.id)
      .notNull(),
    receivedBy: integer('received_by').references(() => users.id),
    receivedAt: integer('received_at', { mode: 'timestamp_ms' }),
    cancelledBy: integer('cancelled_by').references(() => users.id),
    cancelledAt: integer('cancelled_at', { mode: 'timestamp_ms' }),
    cancelReason: text('cancel_reason'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('stock_purchases_shop_date_idx').on(table.shopId, table.purchaseDate),
    index('stock_purchases_shop_status_idx').on(table.shopId, table.purchaseStatus),
    index('stock_purchases_date_idx').on(table.purchaseDate),
    index('stock_purchases_supplier_idx').on(table.supplierId),
    index('stock_purchases_status_idx').on(table.purchaseStatus),
    index('stock_purchases_payment_status_idx').on(table.paymentStatus),
    uniqueIndex('stock_purchases_idempotency_uidx').on(table.idempotencyKey),
    uniqueIndex('stock_purchases_receive_idem_uidx').on(table.receiveIdempotencyKey),
  ]
);

// 27. Stock Purchase Items
export const stockPurchaseItems = sqliteTable(
  'stock_purchase_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    purchaseId: integer('purchase_id')
      .references(() => stockPurchases.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    productNameSnapshot: text('product_name_snapshot'),
    skuSnapshot: text('sku_snapshot'),
    unitSnapshot: text('unit_snapshot'),
    quantity: integer('quantity').notNull(),
    purchasePricePaisa: integer('purchase_price_paisa', { mode: 'number' }).notNull(),
    discountAmountPaisa: integer('discount_amount_paisa', { mode: 'number' }).notNull().default(0),
    lineTotalPaisa: integer('line_total_paisa', { mode: 'number' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [index('stock_purchase_items_purchase_idx').on(table.purchaseId)]
);

// 28. Purchase Payments (Shop-scoped)
export const purchasePayments = sqliteTable(
  'purchase_payments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    paymentNumber: text('payment_number').notNull().unique(),
    purchaseId: integer('purchase_id')
      .references(() => stockPurchases.id)
      .notNull(),
    amountPaisa: integer('amount_paisa', { mode: 'number' }).notNull(),
    entryType: text('entry_type').notNull().default('payment'), // 'payment' | 'reversal' | 'adjustment'
    paymentMethod: text('payment_method').notNull(), // 'cash' | 'bank_transfer' | 'digital_payment' | 'other'
    referenceNumber: text('reference_number'),
    notes: text('notes'),
    idempotencyKey: text('idempotency_key'),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    recordedBy: integer('recorded_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('purchase_payments_shop_paid_idx').on(table.shopId, table.paidAt),
    index('purchase_payments_purchase_idx').on(table.purchaseId),
    index('purchase_payments_paid_at_idx').on(table.paidAt),
    uniqueIndex('purchase_payments_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// 29. Inventory Batches (Shop-scoped)
export const inventoryBatches = sqliteTable(
  'inventory_batches',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    batchNumber: text('batch_number').notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    purchaseId: integer('purchase_id').references(() => stockPurchases.id),
    purchaseItemId: integer('purchase_item_id').references(() => stockPurchaseItems.id),
    supplierId: integer('supplier_id').references(() => suppliers.id),
    manufacturingDate: text('manufacturing_date'),
    expiryDate: text('expiry_date'),
    receivedDate: integer('received_date', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    initialQuantity: integer('initial_quantity').notNull(),
    remainingQuantity: integer('remaining_quantity').notNull(),
    unitCostSnapshotPaisa: integer('unit_cost_snapshot_paisa', { mode: 'number' }).notNull().default(0),
    status: text('status').notNull().default('active'), // 'active' | 'quarantined' | 'expired' | 'depleted' | 'written_off'
    isLegacy: integer('is_legacy', { mode: 'boolean' }).notNull().default(false),
    parentBatchId: integer('parent_batch_id'),
    quarantineReason: text('quarantine_reason'),
    quarantinedAt: integer('quarantined_at', { mode: 'timestamp_ms' }),
    quarantinedBy: integer('quarantined_by').references(() => users.id),
    writtenOffQty: integer('written_off_qty').notNull().default(0),
    writtenOffReason: text('written_off_reason'),
    writtenOffType: text('written_off_type'), // 'expired' | 'damaged' | 'lost'
    writtenOffAt: integer('written_off_at', { mode: 'timestamp_ms' }),
    writtenOffBy: integer('written_off_by').references(() => users.id),
    notes: text('notes'),
    createdBy: integer('created_by').references(() => users.id),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('inv_batches_shop_status_expiry_idx').on(table.shopId, table.status, table.expiryDate),
    index('inv_batches_product_number_idx').on(table.productId, table.batchNumber),
    index('inv_batches_product_status_idx').on(table.productId, table.status),
    index('inv_batches_status_expiry_idx').on(table.status, table.expiryDate),
    index('inv_batches_expiry_idx').on(table.expiryDate),
    index('inv_batches_purchase_idx').on(table.purchaseId),
    index('inv_batches_supplier_idx').on(table.supplierId),
  ]
);

// 30. Stock Purchase Batch Allocations
export const stockPurchaseBatchAllocations = sqliteTable(
  'stock_purchase_batch_allocations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    purchaseId: integer('purchase_id')
      .references(() => stockPurchases.id, { onDelete: 'cascade' })
      .notNull(),
    purchaseItemId: integer('purchase_item_id')
      .references(() => stockPurchaseItems.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    batchId: integer('batch_id').references(() => inventoryBatches.id),
    batchNumber: text('batch_number').notNull(),
    manufacturingDate: text('manufacturing_date'),
    expiryDate: text('expiry_date'),
    quantity: integer('quantity').notNull(),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('sp_batch_alloc_purchase_idx').on(table.purchaseId),
    index('sp_batch_alloc_item_idx').on(table.purchaseItemId),
    index('sp_batch_alloc_batch_idx').on(table.batchId),
  ]
);

// 31. Inventory Movements (Shop-scoped)
export const inventoryMovements = sqliteTable(
  'inventory_movements',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    batchId: integer('batch_id').references(() => inventoryBatches.id),
    batchNumberSnapshot: text('batch_number_snapshot'),
    movementType: text('movement_type').notNull(),
    quantityChange: integer('quantity_change').notNull(),
    previousQty: integer('previous_qty').notNull(),
    newQty: integer('new_qty').notNull(),
    unitCostSnapshotPaisa: integer('unit_cost_snapshot_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    totalCostPaisa: integer('total_cost_paisa', { mode: 'number' }).notNull().default(0),
    referenceType: text('reference_type'),
    referenceId: integer('reference_id'),
    reason: text('reason').notNull(),
    notes: text('notes'),
    idempotencyKey: text('idempotency_key'),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('inv_movements_shop_created_idx').on(table.shopId, table.createdAt),
    index('inv_movements_product_idx').on(table.productId),
    index('inv_movements_batch_idx').on(table.batchId),
    index('inv_movements_created_at_idx').on(table.createdAt),
    index('inv_movements_type_idx').on(table.movementType),
    uniqueIndex('inv_movements_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// 32. Stock Counts (Shop-scoped)
export const stockCounts = sqliteTable(
  'stock_counts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    countNumber: text('count_number').notNull().unique(),
    status: text('status').notNull().default('in_progress'), // 'draft' | 'in_progress' | 'completed' | 'cancelled'
    scopeType: text('scope_type').notNull().default('full'), // 'full' | 'category' | 'custom'
    categoryId: integer('category_id').references(() => categories.id),
    notes: text('notes'),
    idempotencyKey: text('idempotency_key'),
    startedBy: integer('started_by')
      .references(() => users.id)
      .notNull(),
    completedBy: integer('completed_by').references(() => users.id),
    cancelledBy: integer('cancelled_by').references(() => users.id),
    cancelReason: text('cancel_reason'),
    startedAt: integer('started_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
    cancelledAt: integer('cancelled_at', { mode: 'timestamp_ms' }),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('stock_counts_shop_status_idx').on(table.shopId, table.status),
    index('stock_counts_status_idx').on(table.status),
    index('stock_counts_started_at_idx').on(table.startedAt),
    uniqueIndex('stock_counts_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// 33. Stock Count Items
export const stockCountItems = sqliteTable(
  'stock_count_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    stockCountId: integer('stock_count_id')
      .references(() => stockCounts.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    batchId: integer('batch_id').references(() => inventoryBatches.id),
    batchNumberSnapshot: text('batch_number_snapshot'),
    expiryDateSnapshot: text('expiry_date_snapshot'),
    expectedQuantity: integer('expected_quantity').notNull(),
    countedQuantity: integer('counted_quantity'),
    differenceQuantity: integer('difference_quantity').notNull().default(0),
    concurrentMovementDetected: integer('concurrent_movement_detected', { mode: 'boolean' }).notNull().default(false),
    currentSystemQtyAtConfirm: integer('current_system_qty_at_confirm'),
    adjustmentReason: text('adjustment_reason'),
    notes: text('notes'),
    appliedMovementId: integer('applied_movement_id').references(() => inventoryMovements.id),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('stock_count_items_count_idx').on(table.stockCountId),
    index('stock_count_items_product_idx').on(table.productId),
    index('stock_count_items_batch_idx').on(table.batchId),
  ]
);

// ============================================================================
// TIER 5: SALES, RETURNS, REFUNDS, PAYMENTS, INVOICES
// ============================================================================

// 34. Orders (Shop-scoped)
export const orders = sqliteTable(
  'orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    orderNumber: text('order_number').notNull().unique(),
    invoiceNumber: text('invoice_number').notNull().unique(),
    idempotencyKey: text('idempotency_key').unique(),
    customerId: integer('customer_id')
      .references(() => customers.id)
      .notNull(),
    customerNameSnapshot: text('customer_name_snapshot'),
    customerPhoneSnapshot: text('customer_phone_snapshot'),
    customerCnicSnapshot: text('customer_cnic_snapshot'),
    sellerId: integer('seller_id')
      .references(() => users.id)
      .notNull(),
    subtotalPaisa: integer('subtotal_paisa', { mode: 'number' }).notNull(),
    discountPaisa: integer('discount_paisa', { mode: 'number' }).notNull().default(0),
    discountType: text('discount_type'), // 'none' | 'fixed' | 'line_and_order'
    discountReason: text('discount_reason'),
    discountAppliedBy: integer('discount_applied_by').references(() => users.id),
    extraChargesPaisa: integer('extra_charges_paisa', { mode: 'number' }).notNull().default(0),
    grandTotalPaisa: integer('grand_total_paisa', { mode: 'number' }).notNull(),
    paidAmountPaisa: integer('paid_amount_paisa', { mode: 'number' }).notNull().default(0),
    returnedAmountPaisa: integer('returned_amount_paisa', { mode: 'number' }).notNull().default(0),
    udharFeeChargedPaisa: integer('udhar_fee_charged_paisa', { mode: 'number' }).notNull().default(0),
    udharFeePaidPaisa: integer('udhar_fee_paid_paisa', { mode: 'number' }).notNull().default(0),
    udharFeeWaivedPaisa: integer('udhar_fee_waived_paisa', { mode: 'number' }).notNull().default(0),
    paymentStatus: text('payment_status').notNull().default('paid'), // 'paid' | 'partial' | 'unpaid'
    paymentMethodSummary: text('payment_method_summary'),
    returnStatus: text('return_status').notNull().default('none'), // 'none' | 'partial' | 'full'
    orderStatus: text('order_status').notNull().default('completed'), // 'completed' | 'cancelled'
    notes: text('notes'),
    soldAt: integer('sold_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    cancelledBy: integer('cancelled_by').references(() => users.id),
    cancelledAt: integer('cancelled_at', { mode: 'timestamp_ms' }),
    cancelReason: text('cancel_reason'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('orders_shop_sold_at_idx').on(table.shopId, table.soldAt),
    index('orders_shop_status_sold_idx').on(table.shopId, table.orderStatus, table.soldAt),
    index('orders_seller_idx').on(table.sellerId),
    index('orders_customer_idx').on(table.customerId),
    index('orders_created_at_idx').on(table.createdAt),
    index('orders_sold_at_idx').on(table.soldAt),
    index('orders_status_idx').on(table.orderStatus),
    index('orders_payment_status_idx').on(table.paymentStatus),
    index('orders_status_sold_at_idx').on(table.orderStatus, table.soldAt),
    index('orders_seller_sold_at_idx').on(table.sellerId, table.soldAt),
  ]
);

// 35. Order Items
export const orderItems = sqliteTable(
  'order_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: integer('order_id')
      .references(() => orders.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    skuSnapshot: text('sku_snapshot').notNull(),
    unitSnapshot: text('unit_snapshot').notNull(),
    categoryIdSnapshot: integer('category_id_snapshot'),
    categoryNameSnapshot: text('category_name_snapshot'),
    quantity: integer('quantity').notNull(),
    unitSellingPricePaisa: integer('unit_selling_price_paisa', { mode: 'number' }).notNull(),
    unitPurchaseCostPaisa: integer('unit_purchase_cost_paisa', { mode: 'number' }).notNull(),
    totalCostSnapshotPaisa: integer('total_cost_snapshot_paisa', { mode: 'number' }).notNull().default(0),
    lineSubtotalPaisa: integer('line_subtotal_paisa', { mode: 'number' }).notNull(),
    lineDiscountPaisa: integer('line_discount_paisa', { mode: 'number' }).notNull().default(0),
    allocatedDiscountPaisa: integer('allocated_discount_paisa', { mode: 'number' }).notNull().default(0),
    netLineTotalPaisa: integer('net_line_total_paisa', { mode: 'number' }).notNull(),
    returnedQty: integer('returned_qty').notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('order_items_order_idx').on(table.orderId),
    index('order_items_product_idx').on(table.productId),
    index('order_items_category_idx').on(table.categoryIdSnapshot),
  ]
);

// 36. Sale Batch Allocations
export const saleBatchAllocations = sqliteTable(
  'sale_batch_allocations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    orderId: integer('order_id')
      .references(() => orders.id, { onDelete: 'cascade' })
      .notNull(),
    orderItemId: integer('order_item_id')
      .references(() => orderItems.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    batchId: integer('batch_id')
      .references(() => inventoryBatches.id)
      .notNull(),
    batchNumberSnapshot: text('batch_number_snapshot').notNull(),
    expiryDateSnapshot: text('expiry_date_snapshot'),
    quantityAllocated: integer('quantity_allocated').notNull(),
    returnedQuantity: integer('returned_quantity').notNull().default(0),
    unitCostSnapshotPaisa: integer('unit_cost_snapshot_paisa', { mode: 'number' }).notNull().default(0),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('sale_batch_alloc_order_idx').on(table.orderId),
    index('sale_batch_alloc_item_idx').on(table.orderItemId),
    index('sale_batch_alloc_batch_idx').on(table.batchId),
  ]
);

// 37. Returns (Shop-scoped)
export const returns = sqliteTable(
  'returns',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    returnNumber: text('return_number').notNull().unique(),
    idempotencyKey: text('idempotency_key').unique(),
    orderId: integer('order_id')
      .references(() => orders.id)
      .notNull(),
    invoiceNumber: text('invoice_number').notNull(),
    sellerId: integer('seller_id')
      .references(() => users.id)
      .notNull(),
    customerId: integer('customer_id')
      .references(() => customers.id)
      .notNull(),
    reason: text('reason').notNull(),
    reasonNote: text('reason_note'),
    refundMethod: text('refund_method').notNull().default('pending'),
    refundStatus: text('refund_status').notNull().default('pending'),
    totalRefundPaisa: integer('total_refund_paisa', { mode: 'number' }).notNull(),
    refundedAmountPaisa: integer('refunded_amount_paisa', { mode: 'number' }).notNull().default(0),
    flaggedForReview: integer('flagged_for_review', { mode: 'boolean' }).notNull().default(false),
    flagReason: text('flag_reason'),
    notes: text('notes'),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('returns_shop_created_idx').on(table.shopId, table.createdAt),
    index('returns_order_idx').on(table.orderId),
    index('returns_seller_idx').on(table.sellerId),
    index('returns_created_at_idx').on(table.createdAt),
    index('returns_refund_status_idx').on(table.refundStatus),
    index('returns_reason_idx').on(table.reason),
    index('returns_customer_idx').on(table.customerId),
    index('returns_seller_created_at_idx').on(table.sellerId, table.createdAt),
  ]
);

// 38. Return Items
export const returnItems = sqliteTable(
  'return_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    returnId: integer('return_id')
      .references(() => returns.id, { onDelete: 'cascade' })
      .notNull(),
    orderItemId: integer('order_item_id')
      .references(() => orderItems.id)
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    productNameSnapshot: text('product_name_snapshot').notNull().default(''),
    skuSnapshot: text('sku_snapshot').notNull().default(''),
    unitSnapshot: text('unit_snapshot').notNull().default('Piece'),
    quantity: integer('quantity').notNull(),
    unitSellingPricePaisa: integer('unit_selling_price_paisa', { mode: 'number' }).notNull(),
    unitPurchaseCostPaisa: integer('unit_purchase_cost_paisa', { mode: 'number' }).notNull(),
    allocatedDiscountPaisa: integer('allocated_discount_paisa', { mode: 'number' }).notNull().default(0),
    netReturnUnitAmountPaisa: integer('net_return_unit_amount_paisa', { mode: 'number' }).notNull().default(0),
    refundAmountPaisa: integer('refund_amount_paisa', { mode: 'number' }).notNull(),
    disposition: text('disposition').notNull(), // 'restock' | 'damaged' | 'expired'
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('return_items_return_idx').on(table.returnId),
    index('return_items_order_item_idx').on(table.orderItemId),
    index('return_items_product_idx').on(table.productId),
  ]
);

// 39. Return Batch Allocations
export const returnBatchAllocations = sqliteTable(
  'return_batch_allocations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    returnId: integer('return_id')
      .references(() => returns.id, { onDelete: 'cascade' })
      .notNull(),
    returnItemId: integer('return_item_id')
      .references(() => returnItems.id, { onDelete: 'cascade' })
      .notNull(),
    orderItemId: integer('order_item_id')
      .references(() => orderItems.id)
      .notNull(),
    productId: integer('product_id')
      .references(() => products.id)
      .notNull(),
    saleBatchAllocationId: integer('sale_batch_allocation_id').references(() => saleBatchAllocations.id),
    batchId: integer('batch_id').references(() => inventoryBatches.id),
    batchNumberSnapshot: text('batch_number_snapshot').notNull(),
    quantity: integer('quantity').notNull(),
    disposition: text('disposition').notNull(), // 'restock' | 'damaged' | 'expired'
    restockStatus: text('restock_status').notNull(), // 'restocked' | 'quarantined' | 'non_saleable'
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('ret_batch_alloc_return_idx').on(table.returnId),
    index('ret_batch_alloc_item_idx').on(table.returnItemId),
    index('ret_batch_alloc_batch_idx').on(table.batchId),
  ]
);

// 40. Refunds (Shop-scoped)
export const refunds = sqliteTable(
  'refunds',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    refundNumber: text('refund_number').notNull().unique(),
    returnId: integer('return_id')
      .references(() => returns.id, { onDelete: 'cascade' })
      .notNull(),
    orderId: integer('order_id')
      .references(() => orders.id)
      .notNull(),
    customerId: integer('customer_id')
      .references(() => customers.id)
      .notNull(),
    amountPaisa: integer('amount_paisa', { mode: 'number' }).notNull(),
    refundMethod: text('refund_method').notNull(),
    status: text('status').notNull().default('completed'),
    referenceNumber: text('reference_number'),
    idempotencyKey: text('idempotency_key').unique(),
    processedByUserId: integer('processed_by_user_id')
      .references(() => users.id)
      .notNull(),
    notes: text('notes'),
    refundedAt: integer('refunded_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('refunds_shop_refunded_idx').on(table.shopId, table.refundedAt),
    index('refunds_return_idx').on(table.returnId),
    index('refunds_order_idx').on(table.orderId),
    index('refunds_processed_by_idx').on(table.processedByUserId),
    index('refunds_refunded_at_idx').on(table.refundedAt),
  ]
);

// 41. Payments (Shop-scoped)
export const payments = sqliteTable(
  'payments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    paymentNumber: text('payment_number').notNull().unique(),
    referenceType: text('reference_type').notNull(), // 'order' | 'return' | 'adjustment'
    referenceId: integer('reference_id').notNull(),
    orderId: integer('order_id').references(() => orders.id),
    returnId: integer('return_id').references(() => returns.id),
    customerId: integer('customer_id').references(() => customers.id),
    paymentMethod: text('payment_method').notNull(),
    transactionType: text('transaction_type').notNull(),
    entryType: text('entry_type').notNull().default('payment'),
    amountPaisa: integer('amount_paisa', { mode: 'number' }).notNull(),
    lateFeePortionPaisa: integer('late_fee_portion_paisa', { mode: 'number' }).notNull().default(0),
    referenceNumber: text('reference_number'),
    idempotencyKey: text('idempotency_key'),
    sellerId: integer('seller_id')
      .references(() => users.id)
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id)
      .notNull(),
    notes: text('notes'),
    receivedAt: integer('received_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('payments_shop_received_idx').on(table.shopId, table.receivedAt),
    index('payments_shop_tx_received_idx').on(table.shopId, table.transactionType, table.receivedAt),
    index('payments_order_idx').on(table.orderId),
    index('payments_return_idx').on(table.returnId),
    index('payments_created_at_idx').on(table.createdAt),
    index('payments_received_at_idx').on(table.receivedAt),
    index('payments_seller_received_idx').on(table.sellerId, table.receivedAt),
    index('payments_user_received_at_idx').on(table.userId, table.receivedAt),
    index('payments_tx_type_idx').on(table.transactionType, table.entryType),
    index('payments_tx_type_received_at_idx').on(table.transactionType, table.receivedAt),
    index('payments_tx_type_order_idx').on(table.transactionType, table.orderId),
    uniqueIndex('payments_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// 42. Invoices (Shop-scoped)
export const invoices = sqliteTable(
  'invoices',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    invoiceNumber: text('invoice_number').notNull().unique(),
    orderId: integer('order_id')
      .references(() => orders.id)
      .notNull(),
    orderNumberSnapshot: text('order_number_snapshot').notNull(),
    sellerId: integer('seller_id')
      .references(() => users.id)
      .notNull(),
    customerId: integer('customer_id')
      .references(() => customers.id)
      .notNull(),
    invoiceStatus: text('invoice_status').notNull().default('issued'), // 'issued' | 'void'
    shopNameSnapshot: text('shop_name_snapshot').notNull(),
    shopAddressSnapshot: text('shop_address_snapshot').notNull(),
    shopPhoneSnapshot: text('shop_phone_snapshot').notNull(),
    shopEmailSnapshot: text('shop_email_snapshot'),
    shopLogoUrlSnapshot: text('shop_logo_url_snapshot'),
    invoiceFooterSnapshot: text('invoice_footer_snapshot').notNull(),
    returnPolicySnapshot: text('return_policy_snapshot').notNull(),
    thankYouMessageSnapshot: text('thank_you_message_snapshot').notNull(),
    layoutSnapshot: text('layout_snapshot').notNull().default('classic'),
    paperSizeSnapshot: text('paper_size_snapshot').notNull().default('80mm'),
    showSkuSnapshot: integer('show_sku_snapshot', { mode: 'boolean' }).notNull().default(true),
    showSellerSnapshot: integer('show_seller_snapshot', { mode: 'boolean' }).notNull().default(true),
    customerNameSnapshot: text('customer_name_snapshot').notNull(),
    customerPhoneSnapshot: text('customer_phone_snapshot'),
    sellerNameSnapshot: text('seller_name_snapshot').notNull(),
    subtotalPaisa: integer('subtotal_paisa', { mode: 'number' }).notNull(),
    discountPaisa: integer('discount_paisa', { mode: 'number' }).notNull().default(0),
    extraChargesPaisa: integer('extra_charges_paisa', { mode: 'number' }).notNull().default(0),
    grandTotalPaisa: integer('grand_total_paisa', { mode: 'number' }).notNull(),
    paidAtIssuancePaisa: integer('paid_at_issuance_paisa', { mode: 'number' }).notNull().default(0),
    balanceAtIssuancePaisa: integer('balance_at_issuance_paisa', { mode: 'number' }).notNull().default(0),
    paymentStatusAtIssuance: text('payment_status_at_issuance').notNull().default('paid'),
    paymentMethodAtIssuance: text('payment_method_at_issuance').notNull().default('Cash'),
    reprintCount: integer('reprint_count').notNull().default(0),
    lastReprintedAt: integer('last_reprinted_at', { mode: 'timestamp_ms' }),
    issuedAt: integer('issued_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('invoices_order_uidx').on(table.orderId),
    index('invoices_shop_issued_idx').on(table.shopId, table.issuedAt),
    index('invoices_seller_idx').on(table.sellerId),
    index('invoices_issued_at_idx').on(table.issuedAt),
    index('invoices_status_idx').on(table.invoiceStatus),
  ]
);

// 43. Payment Receipts (Shop-scoped)
export const paymentReceipts = sqliteTable(
  'payment_receipts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    receiptNumber: text('receipt_number').notNull().unique(),
    paymentId: integer('payment_id')
      .references(() => payments.id)
      .notNull(),
    orderId: integer('order_id')
      .references(() => orders.id)
      .notNull(),
    invoiceId: integer('invoice_id').references(() => invoices.id),
    sellerId: integer('seller_id')
      .references(() => users.id)
      .notNull(),
    invoiceNumberSnapshot: text('invoice_number_snapshot').notNull(),
    orderNumberSnapshot: text('order_number_snapshot').notNull(),
    customerNameSnapshot: text('customer_name_snapshot').notNull(),
    customerPhoneSnapshot: text('customer_phone_snapshot'),
    shopNameSnapshot: text('shop_name_snapshot').notNull(),
    shopAddressSnapshot: text('shop_address_snapshot').notNull(),
    shopPhoneSnapshot: text('shop_phone_snapshot').notNull(),
    amountReceivedPaisa: integer('amount_received_paisa', { mode: 'number' }).notNull(),
    paymentMethod: text('payment_method').notNull(),
    referenceNumber: text('reference_number'),
    receivedByNameSnapshot: text('received_by_name_snapshot').notNull(),
    remainingBalanceAfterPaisa: integer('remaining_balance_after_paisa', { mode: 'number' })
      .notNull()
      .default(0),
    receivedAt: integer('received_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('payment_receipts_payment_uidx').on(table.paymentId),
    index('payment_receipts_shop_received_idx').on(table.shopId, table.receivedAt),
    index('payment_receipts_order_idx').on(table.orderId),
    index('payment_receipts_seller_idx').on(table.sellerId),
    index('payment_receipts_received_at_idx').on(table.receivedAt),
  ]
);

// ============================================================================
// TIER 6: ACCOUNTING & EXPENSES
// ============================================================================

// 44. Expenses (Shop-scoped)
export const expenses = sqliteTable(
  'expenses',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    expenseNumber: text('expense_number').notNull().unique(),
    category: text('category').notNull(),
    categoryId: integer('category_id').references(() => expenseCategories.id),
    accountId: integer('account_id').references(() => chartOfAccounts.id),
    description: text('description').notNull(),
    amountPaisa: integer('amount_paisa', { mode: 'number' }).notNull(),
    expenseDate: integer('expense_date', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    paymentMethod: text('payment_method').notNull(),
    status: text('status').notNull().default('posted'), // 'draft' | 'posted' | 'reversed'
    paidStatus: text('paid_status').notNull().default('paid'), // 'unpaid' | 'partial' | 'paid'
    paidAmountPaisa: integer('paid_amount_paisa', { mode: 'number' }).notNull().default(0),
    referenceNumber: text('reference_number'),
    attachmentUrl: text('attachment_url'),
    attachmentStorageKey: text('attachment_storage_key'),
    attachmentName: text('attachment_name'),
    notes: text('notes'),
    reversedBy: integer('reversed_by').references(() => users.id),
    reversedAt: integer('reversed_at', { mode: 'timestamp_ms' }),
    reversalReason: text('reversal_reason'),
    idempotencyKey: text('idempotency_key'),
    createdBy: integer('created_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('expenses_shop_date_idx').on(table.shopId, table.expenseDate),
    index('expenses_shop_status_idx').on(table.shopId, table.status),
    index('expenses_date_idx').on(table.expenseDate),
    index('expenses_status_idx').on(table.status),
    index('expenses_category_idx').on(table.categoryId),
    uniqueIndex('expenses_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// 45. Expense Payments (Shop-scoped)
export const expensePayments = sqliteTable(
  'expense_payments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    paymentNumber: text('payment_number').notNull().unique(),
    expenseId: integer('expense_id')
      .references(() => expenses.id)
      .notNull(),
    amountPaisa: integer('amount_paisa', { mode: 'number' }).notNull(),
    entryType: text('entry_type').notNull().default('payment'), // 'payment' | 'reversal'
    paymentMethod: text('payment_method').notNull(),
    accountId: integer('account_id')
      .references(() => chartOfAccounts.id)
      .notNull(),
    referenceNumber: text('reference_number'),
    notes: text('notes'),
    idempotencyKey: text('idempotency_key'),
    paidAt: integer('paid_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    recordedBy: integer('recorded_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('exp_pay_shop_paid_idx').on(table.shopId, table.paidAt),
    index('exp_pay_expense_idx').on(table.expenseId),
    index('exp_pay_paid_at_idx').on(table.paidAt),
    uniqueIndex('exp_pay_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// 46. Double-Entry Journal Entries Header (Shop-scoped)
export const journalEntries = sqliteTable(
  'journal_entries',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    entryNumber: text('entry_number').notNull().unique(),
    entryDate: integer('entry_date', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    description: text('description').notNull(),
    sourceType: text('source_type').notNull(),
    sourceId: text('source_id').notNull(),
    sourceEvent: text('source_event').notNull(),
    referenceNumber: text('reference_number'),
    reversalOfEntryId: integer('reversal_of_entry_id'),
    reversedByEntryId: integer('reversed_by_entry_id'),
    status: text('status').notNull().default('posted'), // 'posted' | 'reversed'
    totalDebitPaisa: integer('total_debit_paisa', { mode: 'number' }).notNull(),
    totalCreditPaisa: integer('total_credit_paisa', { mode: 'number' }).notNull(),
    idempotencyKey: text('idempotency_key'),
    notes: text('notes'),
    createdBy: integer('created_by').references(() => users.id),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    uniqueIndex('je_source_uidx').on(table.sourceType, table.sourceId, table.sourceEvent),
    uniqueIndex('je_idempotency_uidx').on(table.idempotencyKey),
    index('je_shop_date_idx').on(table.shopId, table.entryDate),
    index('je_shop_status_date_idx').on(table.shopId, table.status, table.entryDate),
    index('je_entry_date_idx').on(table.entryDate),
    index('je_status_entry_date_idx').on(table.status, table.entryDate),
    index('je_source_lookup_idx').on(table.sourceType, table.sourceId),
  ]
);

// 47. Double-Entry Journal Entry Lines
export const journalEntryLines = sqliteTable(
  'journal_entry_lines',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    journalEntryId: integer('journal_entry_id')
      .references(() => journalEntries.id)
      .notNull(),
    accountId: integer('account_id')
      .references(() => chartOfAccounts.id)
      .notNull(),
    accountCodeSnapshot: text('account_code_snapshot').notNull(),
    accountNameSnapshot: text('account_name_snapshot').notNull(),
    debitPaisa: integer('debit_paisa', { mode: 'number' }).notNull().default(0),
    creditPaisa: integer('credit_paisa', { mode: 'number' }).notNull().default(0),
    memo: text('memo'),
    lineOrder: integer('line_order').notNull().default(1),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('jel_entry_idx').on(table.journalEntryId),
    index('jel_account_idx').on(table.accountId),
  ]
);

// 48. Cash & Bank Movements (Shop-scoped)
export const cashAccountMovements = sqliteTable(
  'cash_account_movements',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    shopId: integer('shop_id')
      .references(() => shops.id)
      .notNull(),
    movementNumber: text('movement_number').notNull().unique(),
    accountId: integer('account_id')
      .references(() => chartOfAccounts.id)
      .notNull(),
    counterAccountId: integer('counter_account_id')
      .references(() => chartOfAccounts.id)
      .notNull(),
    movementType: text('movement_type').notNull(), // 'opening_balance' | 'owner_capital' | 'owner_drawings' | 'manual_adjustment' | 'account_transfer'
    direction: text('direction').notNull(), // 'inflow' | 'outflow'
    amountPaisa: integer('amount_paisa', { mode: 'number' }).notNull(),
    movementDate: integer('movement_date', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
    referenceNumber: text('reference_number'),
    reason: text('reason').notNull(),
    notes: text('notes'),
    journalEntryId: integer('journal_entry_id').references(() => journalEntries.id),
    idempotencyKey: text('idempotency_key'),
    createdBy: integer('created_by')
      .references(() => users.id)
      .notNull(),
    createdAt: integer('created_at', { mode: 'timestamp_ms' }).default(sqliteNowMs).notNull(),
  },
  (table) => [
    index('cash_mov_shop_date_idx').on(table.shopId, table.movementDate),
    index('cash_mov_account_idx').on(table.accountId),
    index('cash_mov_date_idx').on(table.movementDate),
    uniqueIndex('cash_mov_idempotency_uidx').on(table.idempotencyKey),
  ]
);

// ============================================================================
// DRIZZLE RELATIONS (Mirrors all 24 relation sets in `src/db/schema.ts`)
// ============================================================================

export const categoriesRelations = relations(categories, ({ many }) => ({
  products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  category: one(categories, {
    fields: [products.categoryId],
    references: [categories.id],
  }),
  movements: many(inventoryMovements),
  priceHistory: many(productPriceHistory),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  customer: one(customers, {
    fields: [orders.customerId],
    references: [customers.id],
  }),
  seller: one(users, {
    fields: [orders.sellerId],
    references: [users.id],
  }),
  invoice: one(invoices, {
    fields: [orders.id],
    references: [invoices.orderId],
  }),
  items: many(orderItems),
  returns: many(returns),
  payments: many(payments),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderItems.productId],
    references: [products.id],
  }),
}));

export const returnsRelations = relations(returns, ({ one, many }) => ({
  order: one(orders, {
    fields: [returns.orderId],
    references: [orders.id],
  }),
  seller: one(users, {
    fields: [returns.sellerId],
    references: [users.id],
  }),
  customer: one(customers, {
    fields: [returns.customerId],
    references: [customers.id],
  }),
  items: many(returnItems),
  refunds: many(refunds),
}));

export const returnItemsRelations = relations(returnItems, ({ one }) => ({
  returnRecord: one(returns, {
    fields: [returnItems.returnId],
    references: [returns.id],
  }),
  orderItem: one(orderItems, {
    fields: [returnItems.orderItemId],
    references: [orderItems.id],
  }),
  product: one(products, {
    fields: [returnItems.productId],
    references: [products.id],
  }),
}));

export const refundsRelations = relations(refunds, ({ one }) => ({
  returnRecord: one(returns, {
    fields: [refunds.returnId],
    references: [returns.id],
  }),
  order: one(orders, {
    fields: [refunds.orderId],
    references: [orders.id],
  }),
  customer: one(customers, {
    fields: [refunds.customerId],
    references: [customers.id],
  }),
  processedBy: one(users, {
    fields: [refunds.processedByUserId],
    references: [users.id],
  }),
}));

export const stockPurchasesRelations = relations(stockPurchases, ({ one, many }) => ({
  creator: one(users, {
    fields: [stockPurchases.createdBy],
    references: [users.id],
  }),
  items: many(stockPurchaseItems),
}));

export const stockPurchaseItemsRelations = relations(stockPurchaseItems, ({ one }) => ({
  purchase: one(stockPurchases, {
    fields: [stockPurchaseItems.purchaseId],
    references: [stockPurchases.id],
  }),
  product: one(products, {
    fields: [stockPurchaseItems.productId],
    references: [products.id],
  }),
}));

export const journalEntriesRelations = relations(journalEntries, ({ many }) => ({
  lines: many(journalEntryLines),
}));

export const journalEntryLinesRelations = relations(journalEntryLines, ({ one }) => ({
  entry: one(journalEntries, {
    fields: [journalEntryLines.journalEntryId],
    references: [journalEntries.id],
  }),
  account: one(chartOfAccounts, {
    fields: [journalEntryLines.accountId],
    references: [chartOfAccounts.id],
  }),
}));

export const expenseCategoriesRelations = relations(expenseCategories, ({ one }) => ({
  account: one(chartOfAccounts, {
    fields: [expenseCategories.accountId],
    references: [chartOfAccounts.id],
  }),
}));

export const expensesRelations = relations(expenses, ({ one, many }) => ({
  expenseCategory: one(expenseCategories, {
    fields: [expenses.categoryId],
    references: [expenseCategories.id],
  }),
  account: one(chartOfAccounts, {
    fields: [expenses.accountId],
    references: [chartOfAccounts.id],
  }),
  payments: many(expensePayments),
}));

export const expensePaymentsRelations = relations(expensePayments, ({ one }) => ({
  expense: one(expenses, {
    fields: [expensePayments.expenseId],
    references: [expenses.id],
  }),
  account: one(chartOfAccounts, {
    fields: [expensePayments.accountId],
    references: [chartOfAccounts.id],
  }),
}));

export const customerNotesRelations = relations(customerNotes, ({ one }) => ({
  customer: one(customers, {
    fields: [customerNotes.customerId],
    references: [customers.id],
  }),
  author: one(users, {
    fields: [customerNotes.createdBy],
    references: [users.id],
  }),
  product: one(products, {
    fields: [customerNotes.relatedProductId],
    references: [products.id],
  }),
}));

export const supplierNotesRelations = relations(supplierNotes, ({ one }) => ({
  supplier: one(suppliers, {
    fields: [supplierNotes.supplierId],
    references: [suppliers.id],
  }),
  author: one(users, {
    fields: [supplierNotes.createdBy],
    references: [users.id],
  }),
}));

export const inventoryBatchesRelations = relations(inventoryBatches, ({ one }) => ({
  product: one(products, {
    fields: [inventoryBatches.productId],
    references: [products.id],
  }),
  purchase: one(stockPurchases, {
    fields: [inventoryBatches.purchaseId],
    references: [stockPurchases.id],
  }),
  supplier: one(suppliers, {
    fields: [inventoryBatches.supplierId],
    references: [suppliers.id],
  }),
}));

export const stockCountsRelations = relations(stockCounts, ({ one, many }) => ({
  category: one(categories, {
    fields: [stockCounts.categoryId],
    references: [categories.id],
  }),
  starter: one(users, {
    fields: [stockCounts.startedBy],
    references: [users.id],
  }),
  items: many(stockCountItems),
}));

export const stockCountItemsRelations = relations(stockCountItems, ({ one }) => ({
  stockCount: one(stockCounts, {
    fields: [stockCountItems.stockCountId],
    references: [stockCounts.id],
  }),
  product: one(products, {
    fields: [stockCountItems.productId],
    references: [products.id],
  }),
  batch: one(inventoryBatches, {
    fields: [stockCountItems.batchId],
    references: [inventoryBatches.id],
  }),
}));

export const notificationsRelations = relations(notifications, ({ one, many }) => ({
  recipient: one(users, {
    fields: [notifications.recipientUserId],
    references: [users.id],
  }),
  deliveryLogs: many(notificationDeliveryLogs),
}));

export const notificationDeliveryLogsRelations = relations(notificationDeliveryLogs, ({ one }) => ({
  notification: one(notifications, {
    fields: [notificationDeliveryLogs.notificationId],
    references: [notifications.id],
  }),
}));

export const productAlertStatesRelations = relations(productAlertStates, ({ one }) => ({
  product: one(products, {
    fields: [productAlertStates.productId],
    references: [products.id],
  }),
}));

export const databaseBackupsRelations = relations(databaseBackups, ({ one, many }) => ({
  creator: one(users, {
    fields: [databaseBackups.createdBy],
    references: [users.id],
  }),
  blob: one(databaseBackupBlobs, {
    fields: [databaseBackups.id],
    references: [databaseBackupBlobs.backupId],
  }),
  restoreLogs: many(databaseRestoreLogs),
}));

export const databaseRestoreLogsRelations = relations(databaseRestoreLogs, ({ one }) => ({
  backup: one(databaseBackups, {
    fields: [databaseRestoreLogs.backupId],
    references: [databaseBackups.id],
  }),
  initiator: one(users, {
    fields: [databaseRestoreLogs.initiatedBy],
    references: [users.id],
  }),
}));

export const sqliteBusinessTables = {
  shops,
  platformSettings,
  users,
  authRateLimits,
  categories,
  suppliers,
  customers,
  chartOfAccounts,
  shopSettings,
  sessions,
  ownerActionConfirmations,
  uploadedAssets,
  products,
  supplierNotes,
  expenseCategories,
  auditLogs,
  notifications,
  shopNotificationSettings,
  userNotificationPreferences,
  scheduledJobRuns,
  databaseBackups,
  customerNotes,
  inventoryBalances,
  productPriceHistory,
  productAlertStates,
  notificationDeliveryLogs,
  databaseBackupBlobs,
  databaseRestoreLogs,
  stockPurchases,
  stockPurchaseItems,
  purchasePayments,
  inventoryBatches,
  stockPurchaseBatchAllocations,
  inventoryMovements,
  stockCounts,
  stockCountItems,
  orders,
  orderItems,
  saleBatchAllocations,
  returns,
  returnItems,
  returnBatchAllocations,
  refunds,
  payments,
  invoices,
  paymentReceipts,
  expenses,
  expensePayments,
  journalEntries,
  journalEntryLines,
  cashAccountMovements,
};

export const sqliteBusinessRelations = {
  categoriesRelations,
  productsRelations,
  ordersRelations,
  orderItemsRelations,
  returnsRelations,
  returnItemsRelations,
  refundsRelations,
  stockPurchasesRelations,
  stockPurchaseItemsRelations,
  journalEntriesRelations,
  journalEntryLinesRelations,
  expenseCategoriesRelations,
  expensesRelations,
  expensePaymentsRelations,
  customerNotesRelations,
  supplierNotesRelations,
  inventoryBatchesRelations,
  stockCountsRelations,
  stockCountItemsRelations,
  notificationsRelations,
  notificationDeliveryLogsRelations,
  productAlertStatesRelations,
  databaseBackupsRelations,
  databaseRestoreLogsRelations,
};

export const sqliteBusinessSchema = {
  ...sqliteBusinessTables,
  ...sqliteBusinessRelations,
};

export const SQLITE_BUSINESS_TABLE_NAMES = [
  'shops',
  'platform_settings',
  'users',
  'auth_rate_limits',
  'categories',
  'suppliers',
  'customers',
  'chart_of_accounts',
  'shop_settings',
  'sessions',
  'owner_action_confirmations',
  'uploaded_assets',
  'products',
  'supplier_notes',
  'expense_categories',
  'audit_logs',
  'notifications',
  'shop_notification_settings',
  'user_notification_preferences',
  'scheduled_job_runs',
  'database_backups',
  'customer_notes',
  'inventory_balances',
  'product_price_history',
  'product_alert_states',
  'notification_delivery_logs',
  'database_backup_blobs',
  'database_restore_logs',
  'stock_purchases',
  'stock_purchase_items',
  'purchase_payments',
  'inventory_batches',
  'stock_purchase_batch_allocations',
  'inventory_movements',
  'stock_counts',
  'stock_count_items',
  'orders',
  'order_items',
  'sale_batch_allocations',
  'returns',
  'return_items',
  'return_batch_allocations',
  'refunds',
  'payments',
  'invoices',
  'payment_receipts',
  'expenses',
  'expense_payments',
  'journal_entries',
  'journal_entry_lines',
  'cash_account_movements',
] as const;
