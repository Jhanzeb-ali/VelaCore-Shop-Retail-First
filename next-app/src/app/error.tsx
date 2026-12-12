'use client';

import React, { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('VelaCore App Router error boundary caught:', error?.digest || error?.message);
  }, [error]);

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="rounded-xl border border-slate-200 bg-white p-8 text-center max-w-md w-full shadow-xs">
        <h1 className="font-display text-base font-semibold text-slate-900">
          Something went wrong
        </h1>
        <p className="mt-1.5 text-sm text-slate-500">
          An unexpected error occurred while rendering this page.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          className="mt-4 inline-flex items-center justify-center rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
        >
          Try Again
        </button>
      </div>
    </main>
  );
}
