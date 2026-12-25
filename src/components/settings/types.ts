import type { ShopSettings } from '../../context/AuthContext.tsx';

export type SettingsSectionId =
  | 'general'
  | 'shop-info'
  | 'branding'
  | 'regional'
  | 'invoice'
  | 'inventory'
  | 'pos'
  | 'udhar'
  | 'returns'
  | 'notifications'
  | 'security'
  | 'backups'
  | 'system-health';

export const SETTINGS_SECTIONS: Array<{
  id: SettingsSectionId;
  label: string;
  group: string;
  description: string;
}> = [
  {
    id: 'general',
    label: 'General (Global)',
    group: 'Store & Appearance',
    description: 'Platform-wide application title, login screen subtitle, default owner dashboard preset, and core runtime invariants.',
  },
  {
    id: 'shop-info',
    label: 'Shop Information (Branch)',
    group: 'Store & Appearance',
    description: 'Selected branch display name, contact number, email, and storefront address.',
  },
  {
    id: 'branding',
    label: 'Branding & Appearance',
    group: 'Store & Appearance',
    description: 'Branch-specific shop logo upload and platform-wide application theme preference.',
  },
  {
    id: 'regional',
    label: 'Currency & Regional',
    group: 'Store & Appearance',
    description: 'Locked PKR accounting ledger, Asia/Karachi timezone, and platform-wide display formatting.',
  },
  {
    id: 'invoice',
    label: 'Invoice & Printing',
    group: 'Operations & Policies',
    description: 'Selected branch thermal/A4 layout defaults, custom footer, and return policy for future invoices.',
  },
  {
    id: 'inventory',
    label: 'Inventory & Batches',
    group: 'Operations & Policies',
    description: 'Selected branch low stock defaults, batch/expiry defaults, and stock count variance rules.',
  },
  {
    id: 'pos',
    label: 'Sales & POS Rules',
    group: 'Operations & Policies',
    description: 'Selected branch shopkeeper discount caps, price override permission, payment methods, and customer policy.',
  },
  {
    id: 'udhar',
    label: 'Udhar & Late Charges (Global)',
    group: 'Operations & Policies',
    description: 'Owner-only 15-day grace period and weekly/monthly percentage late charges across all branches.',
  },
  {
    id: 'returns',
    label: 'Returns & Refunds',
    group: 'Operations & Policies',
    description: 'Selected branch refund methods and overdue refund reminder SLA.',
  },
  {
    id: 'notifications',
    label: 'Alerts & Automation',
    group: 'Operations & Policies',
    description: 'Selected branch alert thresholds, daily/weekly summaries, and scheduled automation jobs.',
  },
  {
    id: 'security',
    label: 'User & Security',
    group: 'Protection & Recovery',
    description: 'Platform-wide session timeout, failed login lockout policy, active sessions, and security logs.',
  },
  {
    id: 'backups',
    label: 'Backup & Restore',
    group: 'Protection & Recovery',
    description: 'Verified full multi-shop compressed/encrypted backups, integrity verification, and safe restore testing.',
  },
  {
    id: 'system-health',
    label: 'System Health & Storage',
    group: 'Protection & Recovery',
    description: 'Turso (libSQL) latency/counts, Cloudflare R2 storage breakdown, orphan cleanup, and env readiness.',
  },
];

export interface OwnerSettingsHubResponse {
  shopId?: number | null;
  platformSettings?: Partial<ShopSettings> | null;
  shopSettings?: Partial<ShopSettings> | null;
  settings: ShopSettings;
  lockedPolicies: {
    currency: string;
    timezone: string;
    negativeStockAllowed: boolean;
    historicalInvoicesImmutable: boolean;
    sellerReturnApprovalNotRequired: boolean;
  };
  recentSettingsAuditLogs: Array<{
    id: number;
    action: string;
    entityType: string;
    ipAddress: string | null;
    createdAt: string;
    userName: string | null;
  }>;
}

export interface ActiveSessionRow {
  id: number;
  userId: number;
  username: string;
  fullName: string;
  role: string;
  isActiveUser: boolean;
  userLastLoginAt: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  lastActivityAt: string;
  expiresAt: string;
  createdAt: string;
  isCurrent: boolean;
}

export interface SecurityOverviewResponse {
  policy: {
    sessionTimeoutMinutes: number;
    maxLoginAttempts: number;
    csrfProtectionEnabled: boolean;
    httpOnlyCookiesEnforced: boolean;
    passwordHashingAlgorithm: string;
  };
  summary: {
    activeSessionsCount: number;
    lockedAccountsCount: number;
  };
  sessions: ActiveSessionRow[];
  userAccounts: Array<{
    id: number;
    username: string;
    fullName: string;
    role: string;
    isActive: boolean;
    mustChangePassword: boolean;
    failedLoginAttempts: number;
    lockedUntil: string | null;
    lastLoginAt: string | null;
  }>;
  recentSecurityLogs: Array<{
    id: number;
    action: string;
    entityType: string;
    entityId: string | null;
    ipAddress: string | null;
    createdAt: string;
    userName: string | null;
    userRole: string | null;
  }>;
}

export interface BackupRecord {
  id: number;
  backupNumber: string;
  backupType: 'manual' | 'daily' | 'weekly';
  backupStatus: 'creating' | 'completed' | 'failed' | 'deleted';
  storageLocation: 'r2' | string;
  objectKey: string | null;
  fileSizeBytes: number;
  checksumSha256: string | null;
  payloadChecksumSha256: string | null;
  isEncrypted: boolean;
  tableCountsJson: Record<string, number> | null;
  verificationStatus: 'pending' | 'verified' | 'failed';
  verifiedAt: string | null;
  verificationDetailsJson: Record<string, unknown> | null;
  errorMessage: string | null;
  expiresAt: string | null;
  createdAt: string;
  completedAt: string | null;
  createdByName: string | null;
}

export interface RestoreLogRecord {
  id: number;
  backupId: number;
  backupNumberSnapshot: string;
  restoreMode: 'dry_run' | 'isolated_schema_verify' | 'controlled_apply';
  status: 'started' | 'completed' | 'failed' | 'rejected';
  verificationSummaryJson: Record<string, unknown> | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  initiatedByName: string | null;
}

export interface BackupsListResponse {
  backups: BackupRecord[];
  restoreLogs: RestoreLogRecord[];
  r2Configured: boolean;
  encryptionConfigured: boolean;
}

export interface StorageStatusResponse {
  r2Status: {
    configured: boolean;
    mode: 'r2' | 'r2_unconfigured';
    healthy: boolean;
    reachable: boolean;
    authVerified: boolean;
    probeVerified: boolean;
    probeCleanupVerified: boolean;
    probeLatencyMs: number | null;
    bucketName?: string | null;
    endpointHost?: string | null;
    publicUrlConfigured?: boolean;
    missingEnvVars?: string[];
    detail: string;
  };
  assets: {
    totalAssetsCount: number;
    totalAssetsBytes: number;
    r2AssetsCount: number;
    productImagesCount: number;
    productImagesBytes: number;
    expenseAttachmentsCount: number;
    expenseAttachmentsBytes: number;
    logoAssetsCount: number;
    logoAssetsBytes: number;
    orphanedCount: number;
    orphanedBytes: number;
    orphanedAssets: Array<{
      storageKey: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      createdAt: string;
    }>;
  };
  backups: {
    activeBackupsCount: number;
    r2BackupsCount: number;
    totalBackupBytes: number;
  };
}

export interface SystemHealthResponse {
  application: {
    name: string;
    version: string;
    nodeVersion: string;
    environment: string;
    timezone: string;
    currency: string;
  };
  database: {
    engine: string;
    role?: 'active_turso';
    connected: boolean;
    latencyMs: number;
    databaseSizeBytes: number;
    recordCounts: Record<string, number>;
  };
  targetDatabase?: {
    engine: string;
    role: 'primary';
    configured: boolean;
    mode: string;
    targetHost: string | null;
    connected: boolean;
    healthy: boolean;
    latencyMs: number | null;
    queryCheckPassed: boolean;
    foreignKeysEnabled: boolean;
    transactionCheckPassed: boolean;
    foundationSchemaReady: boolean;
    existingFoundationTables: string[];
    missingFoundationTables: string[];
    detail: string;
  };
  storage: StorageStatusResponse['r2Status'];
  storageUsage: StorageStatusResponse;
  backups: {
    lastCompletedBackup: {
      id: number;
      backupNumber: string;
      backupType: string;
      storageLocation: string;
      fileSizeBytes: number;
      completedAt: string;
    } | null;
    lastVerifiedBackup: {
      id: number;
      backupNumber: string;
      verifiedAt: string;
    } | null;
    autoBackupEnabled: boolean;
    autoBackupFrequency: string;
    backupRetentionDays: number;
  };
  security: {
    activeSessionsCount: number;
    sessionTimeoutMinutes: number;
    maxLoginAttempts: number;
  };
  configurationReadiness: {
    r2Configured: boolean;
    tursoConfigured?: boolean;
    tursoHealthy?: boolean;
    cronSecretConfigured: boolean;
    backupEncryptionConfigured: boolean;
    ownerBootstrapSecretConfigured: boolean;
    smtpOrResendConfigured: boolean;
  };
  recentScheduledJobs: Array<{
    id: number;
    jobName: string;
    status: string;
    triggeredBy: string;
    startedAt: string;
    durationMs: number | null;
    errorMessage: string | null;
  }>;
  recentCriticalAlerts: Array<{
    id: number;
    title: string;
    message: string;
    severity: string;
    createdAt: string;
  }>;
}
