import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { formatDateTimeKarachi } from '../lib/format.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface AuditRow {
  id: number;
  userId: number | null;
  userName: string | null;
  userRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  previousValues: unknown;
  newValues: unknown;
  ipAddress: string | null;
  createdAt: string;
}

export const ActivityLogsPage: React.FC = () => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [entityType, setEntityType] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ entityType });
      if (search.trim()) params.set('q', search.trim());
      const res = await apiFetch<{ logs: AuditRow[] }>(`/api/audit-logs?${params.toString()}`);
      setLogs(res.logs);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [entityType]);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
          className="relative flex-1 min-w-[220px]"
        >
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by action, user, or entity ID..."
            className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs"
          />
        </form>

        <select
          value={entityType}
          onChange={(e) => setEntityType(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
        >
          <option value="all">All Entities</option>
          <option value="order">Sales Orders</option>
          <option value="return">Customer Returns</option>
          <option value="payment">Payments</option>
          <option value="customer">Customers</option>
          <option value="product">Products</option>
          <option value="stock_count">Stock Counts</option>
          <option value="inventory_movement">Inventory Movements</option>
          {isOwner && (
            <>
              <option value="stock_purchase">Stock Purchases</option>
              <option value="user">Users &amp; Shopkeepers</option>
              <option value="session">Login / Logout</option>
              <option value="expense">Expenses</option>
              <option value="shop_settings">Settings</option>
              <option value="backup">Backups</option>
            </>
          )}
        </select>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
              <tr>
                <th className="px-5 py-3">Timestamp (PKT)</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Entity</th>
                <th className="px-5 py-3">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <TableRowsSkeleton columns={5} rows={6} />
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-8 text-center text-slate-500">
                    No activity logs recorded yet.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50 align-top">
                    <td className="px-5 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">
                      {formatDateTimeKarachi(l.createdAt)}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-medium text-slate-900">{l.userName || 'System'}</div>
                      <div className="text-slate-400 capitalize">
                        {l.userRole === 'seller'
                          ? 'Shopkeeper'
                          : l.userRole === 'owner'
                          ? 'Owner'
                          : l.userRole}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-800">
                      {l.action}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      {l.entityType}
                      {l.entityId ? ` #${l.entityId}` : ''}
                    </td>
                    <td className="px-5 py-3 text-xs font-mono text-slate-500 max-w-md truncate">
                      {l.newValues ? JSON.stringify(l.newValues) : '—'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
