import React, { useCallback, useEffect, useState } from 'react';
import { Archive, Edit2, Plus, RotateCcw, Search, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { useShopScope } from '../context/ShopScopeContext.tsx';
import { TargetShopBanner, useTargetWriteShop } from '../components/OwnerWriteShopSelector.tsx';
import { OwnerShopTabs, ShopBadge } from '../components/ShopBadge.tsx';
import { OwnerPasswordConfirmModal } from '../components/OwnerPasswordConfirmModal.tsx';
import { TableRowsSkeleton } from '../components/Loaders.tsx';

interface CategoryRow {
  id: number;
  shopId?: number;
  shopCode?: string | null;
  shopName?: string | null;
  name: string;
  slug: string;
  description: string | null;
  status: 'active' | 'archived';
  isActive: boolean;
  productCount: number;
  activeProductCount: number;
}

export const CategoriesPage: React.FC = () => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { isAllShopsMode } = useShopScope();
  const showShopCol = isOwner && isAllShopsMode;
  const { overrideShopId, setOverrideShopId, shopHeaders, needsSelection } = useTargetWriteShop();

  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'archived' | 'all'>('all');

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editing, setEditing] = useState<CategoryRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [editConfirmAuth, setEditConfirmAuth] = useState(false);

  const [confirmArchive, setConfirmArchive] = useState<CategoryRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ status: statusFilter });
      if (search.trim()) params.set('q', search.trim());
      const res = await apiFetch<{ categories: CategoryRow[] }>(
        `/api/categories?${params.toString()}`
      );
      setCategories(res.categories);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load categories');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (needsSelection) {
      setError('Select a target branch shop first.');
      return;
    }
    setError(null);
    setNotice(null);
    if (!name.trim()) {
      setError('Category name is required.');
      return;
    }
    setSubmitting(true);
    try {
      await apiFetch('/api/categories', {
        method: 'POST',
        headers: shopHeaders,
        body: JSON.stringify({ name: name.trim(), description: description.trim() || null }),
      });
      setNotice(`Category "${name.trim()}" created.`);
      setName('');
      setDescription('');
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create category');
    } finally {
      setSubmitting(false);
    }
  };

  const openEdit = (cat: CategoryRow) => {
    setEditing(cat);
    setEditName(cat.name);
    setEditDescription(cat.description || '');
    setError(null);
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || editSaving) return;
    setEditConfirmAuth(true);
  };

  const executeAuthorizedUpdate = async (confirmationToken: string) => {
    if (!editing || editSaving) return;
    setEditSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/categories/${editing.id}`, {
        method: 'PATCH',
        headers: {
          ...shopHeaders,
          'X-Owner-Action-Token': confirmationToken,
        },
        body: JSON.stringify({
          name: editName.trim(),
          description: editDescription.trim() || null,
        }),
      });
      setNotice(`Category "${editName.trim()}" updated.`);
      setEditing(null);
      setEditConfirmAuth(false);
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update category');
    } finally {
      setEditSaving(false);
    }
  };

  const handleArchiveOrRestore = async (cat: CategoryRow, action: 'archive' | 'restore') => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/categories/${cat.id}/${action}`, {
        method: 'POST',
        headers: shopHeaders,
      });
      setConfirmArchive(null);
      setNotice(
        action === 'archive'
          ? `Archived "${cat.name}". Existing products keep their historical reference.`
          : `Restored "${cat.name}" to active categories.`
      );
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update category status');
    }
  };

  const colCount = 5 + (showShopCol ? 1 : 0);

  return (
    <div className="space-y-4">
      <TargetShopBanner
        label="Category Branch Scope"
        overrideShopId={overrideShopId}
        setOverrideShopId={setOverrideShopId}
      />
      <OwnerShopTabs label="Categories by Shop" />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <form
        onSubmit={handleCreate}
        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <h2 className="font-display text-base font-semibold text-slate-900">Add Category</h2>
        {error && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {notice}
          </div>
        )}
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Category Name <span className="text-rose-600">*</span>
          </label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Skincare, Serums, Lip Care"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Description (optional)
          </label>
          <textarea
            rows={2}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Short description of products in this category..."
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={submitting || needsSelection}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
        >
          <Plus className="h-4 w-4" />
          {submitting ? 'Creating...' : 'Create Category'}
        </button>
      </form>

      <div className="lg:col-span-2 space-y-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search categories by name or description..."
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs focus:border-blue-600 focus:outline-none"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'active' | 'archived' | 'all')}
            aria-label="Filter categories by status"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="all">All Statuses</option>
            <option value="active">Active</option>
            <option value="archived">Archived</option>
          </select>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900">
              Product Categories ({categories.length})
            </h2>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="px-5 py-3">Name</th>
                  {showShopCol && <th className="px-4 py-3">Shop</th>}
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Products</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading ? (
                  <TableRowsSkeleton columns={colCount} rows={5} />
                ) : categories.length === 0 ? (
                  <tr>
                    <td colSpan={colCount} className="px-5 py-8 text-center text-slate-500">
                      No categories found.
                    </td>
                  </tr>
                ) : (
                  categories.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-5 py-3 font-medium text-slate-900">{c.name}</td>
                      {showShopCol && (
                        <td className="px-4 py-3">
                          <ShopBadge shopId={c.shopId} shopCode={c.shopCode} shopName={c.shopName} compact />
                        </td>
                      )}
                      <td className="px-4 py-3 text-xs text-slate-500 max-w-xs truncate">
                        {c.description || '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-slate-700">
                        {c.productCount}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <span
                          className={
                            c.status === 'active'
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-400 font-medium'
                          }
                        >
                          {c.status === 'active' ? 'Active' : 'Archived'}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
                        {isOwner ? (
                          <>
                            <button
                              type="button"
                              onClick={() => openEdit(c)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100"
                            >
                              <Edit2 className="h-3 w-3" />
                              Edit
                            </button>
                            {c.status === 'active' ? (
                              <button
                                type="button"
                                onClick={() => setConfirmArchive(c)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100"
                              >
                                <Archive className="h-3 w-3" />
                                Archive
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleArchiveOrRestore(c, 'restore')}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-blue-700 hover:bg-blue-50"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Restore
                              </button>
                            )}
                          </>
                        ) : (
                          <span className="text-[11px] text-slate-400">View only</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Edit Category Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <form
            onSubmit={handleUpdate}
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-lg space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-semibold text-slate-900">Edit Category</h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Category Name</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Description (optional)
              </label>
              <textarea
                rows={2}
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
              >
                {editSaving ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Archive Category Confirmation Modal */}
      {confirmArchive && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 sm:p-6 shadow-lg space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Archive Category?
            </h3>
            <p className="text-sm text-slate-600">
              {confirmArchive.productCount > 0 ? (
                <>
                  <strong>{confirmArchive.name}</strong> currently has{' '}
                  <strong>{confirmArchive.productCount}</strong> linked product(s). Archiving it
                  prevents assigning new products to this category while keeping all existing
                  historical product references intact.
                </>
              ) : (
                <>
                  Archiving <strong>{confirmArchive.name}</strong> hides it from active category
                  selectors. You can restore it anytime.
                </>
              )}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmArchive(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleArchiveOrRestore(confirmArchive, 'archive')}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                Confirm Archive
              </button>
            </div>
          </div>
        </div>
      )}

      <OwnerPasswordConfirmModal
        open={editConfirmAuth && Boolean(editing)}
        title={`Confirm Category Edit (${editing?.name || ''})`}
        description="Modifying an existing catalog category updates classification metadata across historical and active items in this branch."
        actionLabel="Save Category Changes"
        actionType="security_action"
        entityType="category"
        entityId={editing?.id ?? null}
        onConfirm={executeAuthorizedUpdate}
        onClose={() => setEditConfirmAuth(false)}
      />
      </div>
    </div>
  );
};
