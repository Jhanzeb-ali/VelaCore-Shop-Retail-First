import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { apiDownload, apiFetch } from '../../lib/api.ts';
import { formatDateTimeKarachi } from '../../lib/format.ts';
import type { BackupRecord, BackupsListResponse } from './types.ts';
import { TableRowsSkeleton } from '../Loaders.tsx';
import { OwnerPasswordConfirmModal } from '../OwnerPasswordConfirmModal.tsx';

interface BackupsSettingsSectionProps {
  autoBackupEnabled: boolean;
  setAutoBackupEnabled: (v: boolean) => void;
  autoBackupFrequency: 'daily' | 'weekly';
  setAutoBackupFrequency: (v: 'daily' | 'weekly') => void;
  backupRetentionDays: string;
  setBackupRetentionDays: (v: string) => void;
  savingSchedule: boolean;
  onSaveSchedule: (e: React.FormEvent) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const BackupsSettingsSection: React.FC<BackupsSettingsSectionProps> = ({
  autoBackupEnabled,
  setAutoBackupEnabled,
  autoBackupFrequency,
  setAutoBackupFrequency,
  backupRetentionDays,
  setBackupRetentionDays,
  savingSchedule,
  onSaveSchedule,
}) => {
  const [data, setData] = useState<BackupsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [cleaningUp, setCleaningUp] = useState(false);
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [downloadingRaw, setDownloadingRaw] = useState(false);
  const [exportingCsvType, setExportingCsvType] = useState<string | null>(null);
  const [deleteAuthTarget, setDeleteAuthTarget] = useState<BackupRecord | null>(null);
  const [restoreAuthOpen, setRestoreAuthOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Restore Workflow Modal state
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [restoreMode, setRestoreMode] = useState<
    'dry_run' | 'isolated_schema_verify' | 'controlled_apply'
  >('dry_run');
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [restoreResult, setRestoreResult] = useState<Record<string, unknown> | null>(null);

  const loadBackups = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<BackupsListResponse>('/api/owner/backups');
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load backup history');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBackups();
  }, [loadBackups]);

  const handleCreateBackup = async () => {
    setCreating(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ backup: BackupRecord }>('/api/owner/backups', {
        method: 'POST',
        body: JSON.stringify({ backupType: 'manual' }),
      });
      setStatusMsg(
        `Backup ${res.backup.backupNumber} created (${formatBytes(res.backup.fileSizeBytes)}, ${
          res.backup.isEncrypted ? 'AES-256-GCM Encrypted' : 'Gzip Compressed'
        }).`
      );
      await loadBackups();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create persistent backup');
    } finally {
      setCreating(false);
    }
  };

  const handleVerifyBackup = async (bkp: BackupRecord) => {
    setVerifyingId(bkp.id);
    setError(null);
    setStatusMsg(null);
    try {
      await apiFetch(`/api/owner/backups/${bkp.id}/verify`, { method: 'POST' });
      setStatusMsg(
        `Backup ${bkp.backupNumber} passed SHA-256 checksum, decompression, required table, and row count verification.`
      );
      await loadBackups();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Backup verification failed');
      await loadBackups();
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDownloadBackup = async (bkp: BackupRecord) => {
    setDownloadingId(bkp.id);
    setError(null);
    setStatusMsg(null);
    try {
      const sha = await apiDownload(
        `/api/owner/backups/${bkp.id}/download`,
        `velacore-${bkp.backupNumber}.json`
      );
      setStatusMsg(
        `Downloaded verified snapshot ${bkp.backupNumber}${sha ? ` (Payload SHA-256: ${sha.slice(0, 16)}...)` : ''}.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Backup download failed');
    } finally {
      setDownloadingId(null);
    }
  };

  const executeAuthorizedDeleteBackup = async (confirmationToken: string) => {
    if (!deleteAuthTarget) return;
    setError(null);
    setStatusMsg(null);
    await apiFetch(`/api/owner/backups/${deleteAuthTarget.id}`, {
      method: 'DELETE',
      headers: { 'X-Owner-Action-Token': confirmationToken },
    });
    setStatusMsg(`Backup ${deleteAuthTarget.backupNumber} and its stored object were safely deleted.`);
    setDeleteAuthTarget(null);
    await loadBackups();
  };

  const handleCleanupRetention = async () => {
    setCleaningUp(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ scanned: number; protectedRecent: number; deletedCount: number }>(
        '/api/owner/backups/cleanup-expired',
        { method: 'POST' }
      );
      setStatusMsg(
        `Retention cleanup scanned ${res.scanned} backup(s), preserved ${res.protectedRecent} newest, and deleted ${res.deletedCount} expired archive(s).`
      );
      await loadBackups();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to clean up expired backups');
    } finally {
      setCleaningUp(false);
    }
  };

  const handleExecuteRestoreTest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreTarget) return;
    setError(null);
    setRestoreResult(null);
    setRestoreAuthOpen(true);
  };

  const executeAuthorizedRestoreTest = async (confirmationToken: string) => {
    if (!restoreTarget) return;
    setError(null);
    setRestoreResult(null);
    try {
      const res = await apiFetch<{ summary: Record<string, unknown> }>(
        `/api/owner/backups/${restoreTarget.id}/restore`,
        {
          method: 'POST',
          headers: { 'X-Owner-Action-Token': confirmationToken },
          body: JSON.stringify({
            mode: restoreMode,
            confirmationPhrase: confirmPhrase.trim() || undefined,
          }),
        }
      );
      setRestoreResult(res.summary);
      await loadBackups();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Restore workflow error');
      await loadBackups();
      throw err;
    }
  };

  const requiredPhrase =
    restoreTarget && restoreMode === 'isolated_schema_verify'
      ? `VERIFY RESTORE ${restoreTarget.backupNumber}`
      : restoreTarget && restoreMode === 'controlled_apply'
      ? `RESTORE LIVE ${restoreTarget.backupNumber}`
      : '';

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm text-rose-700">
          {error}
        </div>
      )}
      {statusMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Backup Automation Schedule & Security Posture */}
      <form
        onSubmit={onSaveSchedule}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Automated Backup Schedule &amp; Retention
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Serverless cron triggers execute verified snapshots and enforce retention without
              overwriting active data.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium ${
                data?.r2Configured
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-rose-50 text-rose-700'
              }`}
            >
              {data?.r2Configured ? 'Storage: Cloudflare R2 (Exclusive)' : 'R2 Not Configured (Required)'}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium ${
                data?.encryptionConfigured
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-slate-100 text-slate-700'
              }`}
            >
              <Lock className="h-3 w-3" />
              {data?.encryptionConfigured
                ? 'AES-256-GCM Encryption Active'
                : 'Encryption Key Not Configured'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
          <label className="flex items-center gap-2.5 rounded-lg border border-slate-200 px-3.5 py-2.5 text-xs font-medium text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={autoBackupEnabled}
              onChange={(e) => setAutoBackupEnabled(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-blue-700"
            />
            Enable Scheduled Automatic Backups
          </label>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Backup Frequency
            </label>
            <select
              value={autoBackupFrequency}
              onChange={(e) => setAutoBackupFrequency(e.target.value as 'daily' | 'weekly')}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="daily">Daily Snapshot</option>
              <option value="weekly">Weekly Snapshot</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Retention Period (days)
            </label>
            <input
              type="number"
              min={7}
              max={365}
              required
              value={backupRetentionDays}
              onChange={(e) => setBackupRetentionDays(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Minimum 3 newest backups are always preserved.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <button
            type="button"
            onClick={handleCleanupRetention}
            disabled={cleaningUp}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {cleaningUp ? 'Running Cleanup...' : 'Clean Up Expired Backups'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCreateBackup}
              disabled={creating || (data !== null && !data.r2Configured)}
              title={
                data && !data.r2Configured
                  ? 'Configure Cloudflare R2 credentials before creating persistent backups'
                  : undefined
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <DatabaseBackup className="h-3.5 w-3.5" />
              {creating ? 'Creating Snapshot...' : 'Create Verified Backup Now'}
            </button>
            <button
              type="submit"
              disabled={savingSchedule}
              className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              {savingSchedule ? 'Saving...' : 'Save Schedule'}
            </button>
          </div>
        </div>
      </form>

      {/* Persistent Backups Table */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Persistent Backup Snapshots
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Every snapshot records artifact checksum, payload SHA-256, encryption status, and
              verification outcome.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={downloadingRaw}
              onClick={async () => {
                setDownloadingRaw(true);
                try {
                  await apiDownload('/api/backup/export', `velacore-backup-${new Date().toISOString().slice(0, 10)}.json`);
                } finally {
                  setDownloadingRaw(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {downloadingRaw ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {downloadingRaw ? 'Downloading...' : 'Quick Raw JSON'}
            </button>
            <button
              type="button"
              onClick={loadBackups}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">Backup ID &amp; Date</th>
                <th className="py-2 pr-3 font-medium">Type &amp; Storage</th>
                <th className="py-2 pr-3 font-medium">Size &amp; Checksum</th>
                <th className="py-2 pr-3 font-medium">Integrity Status</th>
                <th className="py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? (
                <TableRowsSkeleton columns={5} rows={3} />
              ) : (data?.backups || []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-500">
                    No persistent backups recorded yet. Click "Create Verified Backup Now" above.
                  </td>
                </tr>
              ) : (
                data!.backups.map((b) => (
                  <tr key={b.id}>
                    <td className="py-2.5 pr-3">
                      <div className="font-mono font-semibold text-slate-900">{b.backupNumber}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {formatDateTimeKarachi(b.createdAt)} · {b.createdByName || 'Automation'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="capitalize font-medium text-slate-800">
                        {b.backupType} · {b.storageLocation === 'r2' ? 'Cloudflare R2' : b.storageLocation}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {b.isEncrypted ? 'AES-256-GCM + Gzip' : 'Gzip Compressed'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <div className="font-mono text-slate-800 tabular-nums">
                        {formatBytes(b.fileSizeBytes)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {b.checksumSha256 ? `${b.checksumSha256.slice(0, 14)}...` : '—'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      {b.backupStatus === 'deleted' ? (
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
                          Deleted
                        </span>
                      ) : b.backupStatus === 'failed' ? (
                        <span className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                          Failed
                        </span>
                      ) : b.verificationStatus === 'verified' ? (
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                          <ShieldCheck className="h-3 w-3" /> Verified
                        </span>
                      ) : b.verificationStatus === 'failed' ? (
                        <span className="rounded bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700">
                          Verify Failed
                        </span>
                      ) : (
                        <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                          Pending Verify
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      {b.backupStatus === 'completed' && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={verifyingId === b.id}
                            onClick={() => handleVerifyBackup(b)}
                            className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {verifyingId === b.id ? 'Checking...' : 'Verify'}
                          </button>
                          <button
                            type="button"
                            disabled={downloadingId === b.id}
                            onClick={() => handleDownloadBackup(b)}
                            className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {downloadingId === b.id && <Loader2 className="h-3 w-3 animate-spin" />}
                            {downloadingId === b.id ? 'Downloading...' : 'Download'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRestoreTarget(b);
                              setRestoreMode('dry_run');
                              setConfirmPhrase('');
                              setRestoreResult(null);
                              setError(null);
                            }}
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-100"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Test / Restore
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteAuthTarget(b)}
                            className="rounded border border-rose-200 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
                            title="Delete backup"
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Restore Verification Logs + CSV Exports */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 rounded-xl border border-slate-200 bg-white p-6 space-y-3">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Restore Dry-Run &amp; Verification Audit Logs
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-2 font-medium">Backup</th>
                  <th className="py-2 pr-2 font-medium">Mode</th>
                  <th className="py-2 pr-2 font-medium">Outcome</th>
                  <th className="py-2 font-medium">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.restoreLogs || []).length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-4 text-center text-slate-500">
                      No restore dry-runs or verification checks executed yet.
                    </td>
                  </tr>
                ) : (
                  data!.restoreLogs.map((rl) => (
                    <tr key={rl.id}>
                      <td className="py-2 pr-2 font-mono font-medium text-slate-900">
                        {rl.backupNumberSnapshot}
                      </td>
                      <td className="py-2 pr-2 text-slate-700">{rl.restoreMode}</td>
                      <td className="py-2 pr-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                            rl.status === 'completed'
                              ? 'bg-emerald-50 text-emerald-700'
                              : rl.status === 'rejected'
                              ? 'bg-amber-50 text-amber-800'
                              : 'bg-rose-50 text-rose-700'
                          }`}
                        >
                          {rl.status}
                        </span>
                      </td>
                      <td className="py-2 text-slate-500 tabular-nums">
                        {formatDateTimeKarachi(rl.startedAt)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-2.5">
          <h3 className="font-display text-sm font-semibold text-slate-900">Quick CSV Exports</h3>
          <p className="text-[11px] text-slate-500">
            Download sanitized CSV ledgers or visit Reports Center for custom date-filtered exports.
          </p>
          <div className="space-y-1.5 pt-1">
            {[
              { type: 'products', label: 'Products Catalog CSV' },
              { type: 'inventory', label: 'Inventory Movements CSV' },
              { type: 'orders', label: 'Sales & Orders CSV' },
              { type: 'returns', label: 'Customer Returns CSV' },
              { type: 'customers', label: 'Customers Directory CSV' },
              { type: 'financial', label: 'Operating Expenses CSV' },
            ].map((item) => {
              const isExporting = exportingCsvType === item.type;
              return (
                <button
                  key={item.type}
                  type="button"
                  disabled={Boolean(exportingCsvType)}
                  onClick={async () => {
                    setExportingCsvType(item.type);
                    try {
                      await apiDownload(`/api/exports/${item.type}`, `velacore-${item.type}.csv`);
                    } finally {
                      setExportingCsvType(null);
                    }
                  }}
                  className="w-full flex items-center justify-between rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  <span>{isExporting ? `Exporting ${item.label}...` : item.label}</span>
                  {isExporting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                  ) : (
                    <Download className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Safe Restore Modal */}
      {restoreTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h4 className="font-display text-base font-semibold text-slate-900">
                  Safe Restore &amp; Verification: {restoreTarget.backupNumber}
                </h4>
                <p className="text-xs text-slate-500 mt-0.5">
                  Production sales, invoices, and accounting ledgers are protected from unguarded
                  browser-triggered overwrites.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRestoreTarget(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleExecuteRestoreTest} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Workflow Mode
                </label>
                <div className="space-y-2 text-xs">
                  <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      checked={restoreMode === 'dry_run'}
                      onChange={() => {
                        setRestoreMode('dry_run');
                        setConfirmPhrase('');
                      }}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-semibold text-slate-900">1. Dry-Run Compatibility Check</div>
                      <div className="text-slate-500">
                        Decrypts/decompresses snapshot, verifies SHA-256 checksums, and compares row
                        counts against the live Turso database without modifying data.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 p-3 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      checked={restoreMode === 'isolated_schema_verify'}
                      onChange={() => {
                        setRestoreMode('isolated_schema_verify');
                        setConfirmPhrase('');
                      }}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-semibold text-slate-900">
                        2. Isolated SQLite Schema Restore Test
                      </div>
                      <div className="text-slate-500">
                        Loads all snapshot records inside an isolated in-memory SQLite database,
                        verifies 48-table schema &amp; row parity, then cleans up cleanly with zero live impact.
                      </div>
                    </div>
                  </label>

                  <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/50 p-3 cursor-pointer">
                    <input
                      type="radio"
                      name="restoreMode"
                      checked={restoreMode === 'controlled_apply'}
                      onChange={() => {
                        setRestoreMode('controlled_apply');
                        setConfirmPhrase('');
                      }}
                      className="mt-0.5"
                    />
                    <div>
                      <div className="font-semibold text-amber-900 flex items-center gap-1">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        3. Production Maintenance Restore Guardrail
                      </div>
                      <div className="text-amber-800">
                        Verifies safeguard behavior: in-place live DB overwrite requires executing the
                        offline maintenance runbook after Isolated Schema verification.
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              {requiredPhrase && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Type exact confirmation phrase:{' '}
                    <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-900">
                      {requiredPhrase}
                    </code>
                  </label>
                  <input
                    type="text"
                    required
                    value={confirmPhrase}
                    onChange={(e) => setConfirmPhrase(e.target.value)}
                    placeholder={requiredPhrase}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
                  />
                </div>
              )}

              {restoreResult && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-1">
                  <div className="font-semibold">Verification Succeeded (Live DB Untouched)</div>
                  <pre className="text-[11px] font-mono overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(restoreResult, null, 2)}
                  </pre>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRestoreTarget(null)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800"
                >
                  Authorize &amp; Run Workflow
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <OwnerPasswordConfirmModal
        open={Boolean(deleteAuthTarget)}
        title={`Delete Backup ${deleteAuthTarget?.backupNumber || ''}`}
        description="Deleting this backup permanently removes its stored snapshot archive from Cloudflare R2."
        actionLabel="Delete Backup"
        danger
        actionType="delete"
        entityType="database_backup"
        entityId={deleteAuthTarget?.id ?? null}
        onConfirm={executeAuthorizedDeleteBackup}
        onClose={() => setDeleteAuthTarget(null)}
      />

      <OwnerPasswordConfirmModal
        open={restoreAuthOpen && Boolean(restoreTarget)}
        title={`Authorize Restore Workflow: ${restoreTarget?.backupNumber || ''}`}
        description={`Confirm Owner password to run ${restoreMode.replace(/_/g, ' ')} on backup ${restoreTarget?.backupNumber || ''}.`}
        actionLabel="Execute Restore Workflow"
        danger={restoreMode === 'controlled_apply'}
        actionType="security_action"
        entityType="database_backup"
        entityId={restoreTarget?.id ?? null}
        onConfirm={executeAuthorizedRestoreTest}
        onClose={() => setRestoreAuthOpen(false)}
      />
    </div>
  );
};
