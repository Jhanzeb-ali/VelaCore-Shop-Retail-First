import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Database,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../../lib/api.ts';
import { formatDateTimeKarachi } from '../../lib/format.ts';
import type { SystemHealthResponse } from './types.ts';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SystemHealthSection: React.FC = () => {
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [cleaning, setCleaning] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cleanupMsg, setCleanupMsg] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<SystemHealthResponse>('/api/owner/system-health');
      setHealth(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load system health');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHealth();
  }, [loadHealth]);

  const handleCleanupOrphans = async () => {
    setCleaning(true);
    setError(null);
    setCleanupMsg(null);
    try {
      const res = await apiFetch<{ deletedCount: number; reclaimedBytes: number }>(
        '/api/owner/storage/cleanup-orphans',
        { method: 'POST' }
      );
      setCleanupMsg(
        `Cleaned up ${res.deletedCount} orphaned asset(s) (${formatBytes(res.reclaimedBytes)} reclaimed). Historical product, expense, and invoice logo assets remain protected.`
      );
      setConfirmCleanup(false);
      await loadHealth();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Orphan cleanup failed');
    } finally {
      setCleaning(false);
    }
  };

  if (loading && !health) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
        Inspecting Turso database, Cloudflare R2 storage, and security readiness...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {cleanupMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{cleanupMsg}</span>
        </div>
      )}

      {/* Top Health KPI Cards */}
      {health && (
        <>
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">
                System Health &amp; Operational Readiness
              </h3>
              <p className="text-xs text-slate-500">
                {health.application.name} v{health.application.version} · Node{' '}
                {health.application.nodeVersion} · {health.application.currency} ·{' '}
                {health.application.timezone}
              </p>
            </div>
            <button
              type="button"
              onClick={loadHealth}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Checks
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Active Temporary Database */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <Database className="h-4 w-4 text-blue-700" />
                  Active Database (Turso)
                </div>
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                    health.database.connected
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {health.database.connected ? `${health.database.latencyMs} ms` : 'Disconnected'}
                </span>
              </div>
              <div className="text-sm font-semibold text-slate-900">{health.database.engine}</div>
              <div className="text-xs text-slate-500">
                Size: <span className="font-mono">{formatBytes(health.database.databaseSizeBytes)}</span>{' '}
                · Orders: <span className="font-mono">{health.database.recordCounts.orders ?? 0}</span>{' '}
                · Invoices:{' '}
                <span className="font-mono">{health.database.recordCounts.invoices ?? 0}</span>
              </div>
            </div>

            {/* R2 Storage */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <Cloud className="h-4 w-4 text-blue-700" />
                  Object Storage (R2)
                </div>
                <span
                  className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                    health.storage.configured && health.storage.healthy
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {health.storage.configured
                    ? health.storage.healthy
                      ? `Verified${health.storage.probeLatencyMs ? ` · ${health.storage.probeLatencyMs} ms` : ''}`
                      : 'Probe Failed'
                    : 'Not Configured'}
                </span>
              </div>
              <div className="text-sm font-semibold text-slate-900">
                {health.storage.configured
                  ? health.storage.bucketName
                  : 'Cloudflare R2 Required'}
              </div>
              <div className="text-xs text-slate-500 truncate" title={health.storage.detail}>
                {health.storage.detail}
              </div>
            </div>

            {/* Backup Health */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <ShieldCheck className="h-4 w-4 text-blue-700" />
                  Latest Verified Backup
                </div>
                <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                  {health.backups.autoBackupEnabled
                    ? `Auto (${health.backups.autoBackupFrequency})`
                    : 'Manual Only'}
                </span>
              </div>
              <div className="text-sm font-semibold text-slate-900 font-mono">
                {health.backups.lastCompletedBackup?.backupNumber || 'None Yet'}
              </div>
              <div className="text-xs text-slate-500">
                {health.backups.lastVerifiedBackup
                  ? `Verified ${formatDateTimeKarachi(health.backups.lastVerifiedBackup.verifiedAt)}`
                  : 'Run verification on a backup snapshot'}
              </div>
            </div>
          </div>

          {/* Storage Asset Breakdown & Orphan Cleanup */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4 text-blue-700" />
                  <h4 className="font-display text-sm font-semibold text-slate-900">
                    Storage Usage &amp; Orphaned Asset Maintenance
                  </h4>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Uploaded assets are cross-checked against products, expenses, shop logo, and
                  immutable historical invoice logo snapshots before deletion.
                </p>
              </div>
              {health.storageUsage.assets.orphanedCount > 0 && !confirmCleanup && (
                <button
                  type="button"
                  onClick={() => setConfirmCleanup(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clean Up {health.storageUsage.assets.orphanedCount} Orphaned Asset(s)
                </button>
              )}
            </div>

            {confirmCleanup && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>
                    Remove {health.storageUsage.assets.orphanedCount} unreferenced uploaded file(s) (
                    {formatBytes(health.storageUsage.assets.orphanedBytes)})? Active products,
                    expenses, current logo, and historical invoice logos are protected.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmCleanup(false)}
                    className="rounded border border-amber-300 bg-white px-3 py-1 font-medium text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={cleaning}
                    onClick={handleCleanupOrphans}
                    className="rounded bg-amber-900 px-3 py-1 font-medium text-white hover:bg-amber-950 disabled:opacity-60"
                  >
                    {cleaning ? 'Cleaning...' : 'Confirm Cleanup'}
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-slate-500">Product Images</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {health.storageUsage.assets.productImagesCount}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatBytes(health.storageUsage.assets.productImagesBytes)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-slate-500">Expense Receipts</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {health.storageUsage.assets.expenseAttachmentsCount}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatBytes(health.storageUsage.assets.expenseAttachmentsBytes)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-slate-500">Shop &amp; Invoice Logos</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {health.storageUsage.assets.logoAssetsCount}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatBytes(health.storageUsage.assets.logoAssetsBytes)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-slate-500">Orphaned Assets</div>
                <div className="mt-1 font-mono text-sm font-semibold text-amber-700">
                  {health.storageUsage.assets.orphanedCount}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatBytes(health.storageUsage.assets.orphanedBytes)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 p-3">
                <div className="text-slate-500">Active Backups</div>
                <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
                  {health.storageUsage.backups.activeBackupsCount}
                </div>
                <div className="text-[11px] text-slate-400">
                  {formatBytes(health.storageUsage.backups.totalBackupBytes)}
                </div>
              </div>
            </div>
          </div>

          {/* Environment Readiness & Recent Cron Runs */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <h4 className="font-display text-sm font-semibold text-slate-900">
                Production Environment Readiness (Non-Sensitive Flags)
              </h4>
              <div className="space-y-2 text-xs">
                {[
                  {
                    label: 'Cloudflare R2 Object Storage (R2_*)',
                    ok: health.configurationReadiness.r2Configured && health.storage.healthy,
                    note: !health.configurationReadiness.r2Configured
                      ? 'Required for all file uploads, receipt uploads, and backups (no DB fallback)'
                      : health.storage.healthy
                      ? 'Configured & verified (PUT/GET/SHA-256/DELETE round-trip)'
                      : 'Configured, but live R2 round-trip check failed',
                  },
                  {
                    label: 'Turso / libSQL Database Health',
                    ok: Boolean(health.targetDatabase?.configured && health.targetDatabase?.healthy),
                    note: !health.targetDatabase?.configured
                      ? 'Turso database connection URL / credentials not configured on server'
                      : health.targetDatabase.healthy
                      ? `Connected (${health.targetDatabase.mode}${health.targetDatabase.latencyMs ? ` · ${health.targetDatabase.latencyMs} ms` : ''}) · foreign_keys=${health.targetDatabase.foreignKeysEnabled ? 'ON' : 'OFF'} · Foundation tables: ${health.targetDatabase.existingFoundationTables.length}/4`
                      : health.targetDatabase.detail,
                  },
                  {
                    label: 'Scheduled Cron Secret (CRON_SECRET)',
                    ok: health.configurationReadiness.cronSecretConfigured,
                    note: health.configurationReadiness.cronSecretConfigured
                      ? 'Configured'
                      : 'Required for automated Vercel/Cloud cron endpoints',
                  },
                  {
                    label: 'Backup Encryption Key (BACKUP_ENCRYPTION_KEY)',
                    ok: health.configurationReadiness.backupEncryptionConfigured,
                    note: health.configurationReadiness.backupEncryptionConfigured
                      ? 'AES-256-GCM active'
                      : 'Set 16+ char secret to encrypt backups at rest',
                  },
                  {
                    label: 'Owner Bootstrap Guard (OWNER_BOOTSTRAP_SECRET)',
                    ok: health.configurationReadiness.ownerBootstrapSecretConfigured,
                    note: health.configurationReadiness.ownerBootstrapSecretConfigured
                      ? 'Configured'
                      : 'Optional on initial store claim',
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2"
                  >
                    <div>
                      <div className="font-medium text-slate-800">{item.label}</div>
                      <div className="text-[11px] text-slate-500">{item.note}</div>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        item.ok
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-800'
                      }`}
                    >
                      {item.ok ? 'Ready' : 'Standby / Not Set'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <h4 className="font-display text-sm font-semibold text-slate-900">
                Database Record Totals &amp; Recent Automation Runs
              </h4>
              <div className="grid grid-cols-3 gap-2 text-xs">
                {Object.entries(health.database.recordCounts).map(([k, v]) => (
                  <div key={k} className="rounded border border-slate-200 px-2.5 py-1.5">
                    <div className="text-[11px] text-slate-500 capitalize">{k}</div>
                    <div className="font-mono font-semibold text-slate-900">{v}</div>
                  </div>
                ))}
              </div>
              <div className="pt-2 space-y-1.5 max-h-48 overflow-y-auto">
                {health.recentScheduledJobs.map((j) => (
                  <div
                    key={j.id}
                    className="flex items-center justify-between rounded border border-slate-200 px-2.5 py-1.5 text-xs"
                  >
                    <div>
                      <span className="font-mono font-medium text-slate-900">{j.jobName}</span>{' '}
                      <span className="text-[11px] text-slate-500">({j.triggeredBy})</span>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        j.status === 'completed'
                          ? 'bg-emerald-50 text-emerald-700'
                          : j.status === 'failed'
                          ? 'bg-rose-50 text-rose-700'
                          : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {j.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
