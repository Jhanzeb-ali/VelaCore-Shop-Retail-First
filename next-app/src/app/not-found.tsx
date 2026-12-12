import React from 'react';
import Link from 'next/link';

export default function NotFoundPage() {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center max-w-md w-full shadow-xs">
        <div className="mx-auto mb-3 h-10 w-10 rounded-lg bg-slate-100 text-slate-700 font-display font-bold flex items-center justify-center text-sm">
          404
        </div>
        <h1 className="font-display text-base font-semibold text-slate-900">Route Not Found</h1>
        <p className="mt-1 text-sm text-slate-500">
          The requested page does not exist or is unavailable in this workspace.
        </p>
        <Link
          href="/"
          className="mt-5 inline-flex items-center justify-center rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
        >
          Return to Workspace
        </Link>
      </div>
    </div>
  );
}
