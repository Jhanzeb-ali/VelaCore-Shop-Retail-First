import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, ShieldAlert, X } from 'lucide-react';
import {
  confirmOwnerActionPassword,
  type OwnerReauthActionType,
} from '../lib/api.ts';

interface OwnerPasswordConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  actionLabel?: string;
  danger?: boolean;
  actionType: OwnerReauthActionType;
  entityType: string;
  entityId?: string | number | null;
  shopId?: number | null;
  onConfirm: (confirmationToken: string) => Promise<void> | void;
  onClose: () => void;
  children?: React.ReactNode;
}

export const OwnerPasswordConfirmModal: React.FC<OwnerPasswordConfirmModalProps> = ({
  open,
  title,
  description,
  actionLabel = 'Confirm with Owner Password',
  danger = true,
  actionType,
  entityType,
  entityId = null,
  shopId = null,
  onConfirm,
  onClose,
  children,
}) => {
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setPassword('');
      setShowPw(false);
      setError(null);
      setSubmitting(false);
    }
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Enter your Owner account password to authorize this action.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const { confirmationToken } = await confirmOwnerActionPassword({
        password,
        actionType,
        entityType,
        entityId,
        shopId,
      });
      await onConfirm(confirmationToken);
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Password verification failed. Please check your password and retry.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 sm:p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !submitting) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div
              className={`mt-0.5 flex h-9 w-9 items-center justify-center rounded-lg border shrink-0 ${
                danger
                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                  : 'border-blue-200 bg-blue-50 text-blue-700'
              }`}
            >
              {danger ? <ShieldAlert className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
            </div>
            <div>
              <h3 className="font-display text-base font-semibold text-slate-900">{title}</h3>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">{description}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close confirmation dialog"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {children}

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Owner Password Verification <span className="text-rose-600">*</span>
          </label>
          <div className="relative">
            <Lock className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type={showPw ? 'text' : 'password'}
              required
              autoFocus
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter Owner password to authorize"
              className="w-full rounded-lg border border-slate-300 pl-9 pr-10 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => setShowPw((v) => !v)}
              aria-label={showPw ? 'Hide password' : 'Show password'}
              className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600 p-0.5"
            >
              {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting}
            className={`rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60 whitespace-nowrap shrink-0 ${
              danger ? 'bg-rose-700 hover:bg-rose-800' : 'bg-blue-700 hover:bg-blue-800'
            }`}
          >
            {submitting ? 'Verifying...' : actionLabel}
          </button>
        </div>
      </form>
    </div>
  );
};
