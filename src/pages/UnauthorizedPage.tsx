import React from 'react';
import { ShieldOff } from 'lucide-react';

export const UnauthorizedPage: React.FC<{
  homePath: string;
  onNavigate: (path: string) => void;
}> = ({ homePath, onNavigate }) => {
  return (
    <div className="rounded-xl border border-rose-200 bg-white p-8 text-center max-w-md mx-auto mt-10 shadow-xs">
      <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-rose-50 text-rose-700">
        <ShieldOff className="h-5 w-5" />
      </div>
      <h2 className="font-display text-lg font-semibold text-slate-900">Access Denied (403)</h2>
      <p className="mt-1.5 text-sm text-slate-600">
        Your Shopkeeper account does not have permission to view Owner financial, inventory cost, or
        administration pages.
      </p>
      <button
        type="button"
        onClick={() => onNavigate(homePath)}
        className="mt-5 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
      >
        Return to Counter Dashboard
      </button>
    </div>
  );
};
