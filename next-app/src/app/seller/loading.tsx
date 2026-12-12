import React from 'react';

export default function SellerLoading() {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="rounded-xl border border-slate-200 bg-white px-8 py-6 text-center shadow-xs">
        <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-slate-200 border-t-blue-700" />
        <div className="mt-3 text-xs font-medium text-slate-500">Loading workspace module...</div>
      </div>
    </div>
  );
}
