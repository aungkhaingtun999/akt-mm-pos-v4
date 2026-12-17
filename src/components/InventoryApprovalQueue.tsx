import React, { useMemo, useState } from 'react';
import { Check, CheckCheck, RefreshCw, X } from 'lucide-react';
import type { Customer, InventoryApprovalRequest, Product } from '../types/pos';

interface InventoryApprovalQueueProps {
  requests: InventoryApprovalRequest[];
  products: Product[];
  customers: Customer[];
  canReview: boolean;
  currentUserId: string;
  loading: boolean;
  error: string | null;
  onRefresh: () => Promise<void>;
  onReview: (requestId: string, decision: 'approve' | 'reject', note: string, itemKey?: string) => Promise<void>;
}

type Decision = 'approve' | 'reject';

export const InventoryApprovalQueue: React.FC<InventoryApprovalQueueProps> = ({
  requests, products, customers, canReview, currentUserId, loading, error, onRefresh, onReview,
}) => {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedBulkIds, setExpandedBulkIds] = useState<string[]>([]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const reviewableRequests = useMemo(() => requests.filter((request) =>
    canReview && request.status === 'pending' && request.makerId !== currentUserId
  ), [requests, canReview, currentUserId]);
  const reviewTargets: Array<{ token: string; requestId: string; itemKey?: string; label: string }> = reviewableRequests.flatMap((request) => {
    if (request.action === 'bulk_price_update' && Array.isArray(request.payload.items)) {
      return (request.payload.items as Array<Record<string, unknown>>).flatMap((item) => {
        const itemKey = `${String(item.productId)}:${String(item.variantId)}`;
        if (request.itemReviews?.[itemKey]) return [];
        return [{ token: `${request.id}::${itemKey}`, requestId: request.id, itemKey, label: `${request.summary} · ${itemKey}` }];
      });
    }
    if (request.action === 'bulk_import' && Array.isArray(request.payload.rows)) {
      return (request.payload.rows as Array<Record<string, unknown>>).flatMap((_row, index) => {
        const itemKey = `row:${index}`;
        if (request.itemReviews?.[itemKey]) return [];
        return [{ token: `${request.id}::${itemKey}`, requestId: request.id, itemKey, label: `${request.summary} · CSV row ${index + 1}` }];
      });
    }
    return [{ token: request.id, requestId: request.id, label: request.summary }];
  });
  const reviewableIds = reviewTargets.map((target) => target.token);
  const selectedReviewableIds = selectedIds.filter((id) => reviewableIds.includes(id));
  const allSelected = reviewableIds.length > 0 && selectedReviewableIds.length === reviewableIds.length;

  const toggleSelected = (id: string) => {
    setSelectedIds((current) => current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id]);
    setActionError(null);
    setActionMessage(null);
  };

  const selectAll = () => {
    setSelectedIds(reviewableIds);
    setActionError(null);
    setActionMessage(null);
  };

  const clearSelection = () => {
    setSelectedIds([]);
    setActionError(null);
    setActionMessage(null);
  };

  const submitReview = async (id: string, decision: Decision, itemKey?: string) => {
    setBusyId(id);
    setActionError(null);
    setActionMessage(null);
    const token = itemKey ? `${id}::${itemKey}` : id;
    try {
      await onReview(id, decision, notes[id] || '', itemKey);
      setSelectedIds((current) => current.filter((item) => item !== token));
      setActionMessage(itemKey
        ? `Variant ${decision === 'approve' ? 'approved' : 'rejected'} successfully. Other variants remain pending.`
        : `Request ${decision === 'approve' ? 'approved' : 'rejected'} successfully.`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to review this request.');
    } finally {
      setBusyId(null);
    }
  };

  const submitBatch = async (decision: Decision) => {
    const targets = reviewTargets.filter((target) => selectedReviewableIds.includes(target.token));
    if (!targets.length || batchBusy) return;
    const confirmed = window.confirm(
      decision === 'approve'
        ? `Approve all ${targets.length} selected variant(s) / request(s)? Each decision will be checked and saved separately.`
        : `Reject all ${targets.length} selected variant(s) / request(s)? Each decision will be saved separately.`
    );
    if (!confirmed) return;

    setBatchBusy(true);
    setActionError(null);
    setActionMessage(null);
    const failed: string[] = [];
    let completed = 0;
    for (const target of targets) {
      try {
        await onReview(target.requestId, decision, notes[target.requestId] || '', target.itemKey);
        completed += 1;
        setSelectedIds((current) => current.filter((id) => id !== target.token));
      } catch (err) {
        failed.push(`${target.label}: ${err instanceof Error ? err.message : 'Review failed'}`);
      }
    }
    setBatchBusy(false);
    if (failed.length) {
      setActionError(`${completed} completed; ${failed.length} failed. ${failed.slice(0, 2).join(' | ')}`);
    } else {
      setActionMessage(`${completed} selected item(s) ${decision === 'approve' ? 'approved' : 'rejected'} successfully.`);
    }
  };

  const money = (value: unknown) => value === undefined || value === null || value === ''
    ? '—' : `${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MMK`;

  return (
    <section className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              {canReview ? 'Approval Center' : 'My Change Requests'}
            </h3>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {canReview
                ? 'Choose requests to review. Your own requests are excluded.'
                : 'Your requests remain pending until another Checker reviews them.'}
            </p>
          </div>
          <button type="button" onClick={onRefresh} disabled={loading || batchBusy}
            aria-label="Refresh approval requests"
            className="inline-flex shrink-0 items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold text-slate-700 disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {canReview && reviewableRequests.length > 0 && (
          <div className="mt-4 rounded-xl bg-slate-50 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-700">
                {selectedReviewableIds.length} of {reviewTargets.length} selected
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={selectAll} disabled={batchBusy || allSelected}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40">
                  All
                </button>
                <button type="button" onClick={clearSelection} disabled={batchBusy || selectedReviewableIds.length === 0}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 disabled:opacity-40">
                  Cancel
                </button>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" onClick={() => void submitBatch('approve')}
                disabled={batchBusy || selectedReviewableIds.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-3 py-3 text-sm font-bold text-white disabled:opacity-40">
                <CheckCheck className="h-4 w-4" /> Approve selected
              </button>
              <button type="button" onClick={() => void submitBatch('reject')}
                disabled={batchBusy || selectedReviewableIds.length === 0}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-200 bg-white px-3 py-3 text-sm font-bold text-red-700 disabled:opacity-40">
                <X className="h-4 w-4" /> Reject selected
              </button>
            </div>
            {batchBusy && <p className="mt-2 text-xs text-slate-500">Reviewing selected requests one by one… Please keep this page open.</p>}
          </div>
        )}
      </div>

      {(error || actionError) && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-3 text-xs leading-5 text-red-700">
          {actionError || error}
        </div>
      )}
      {actionMessage && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-3 text-xs text-emerald-800">
          {actionMessage}
        </div>
      )}
      {loading && requests.length === 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs text-slate-500">Loading approval requests…</div>
      )}
      {!loading && requests.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
          No approval requests found for this store.
        </div>
      )}

      <div className="space-y-3">
        {requests.map((request) => {
          const ownRequest = request.makerId === currentUserId;
          const reviewable = canReview && request.status === 'pending' && !ownRequest;
          const bulkItems = request.action === 'bulk_price_update' && Array.isArray(request.payload.items)
            ? request.payload.items as Array<Record<string, unknown>> : [];
          const isBulkPricing = request.action === 'bulk_price_update';
          const isBulkImport = request.action === 'bulk_import';
          const isItemReviewAction = isBulkPricing || isBulkImport;
          const selected = !isItemReviewAction && selectedReviewableIds.includes(request.id);
          const scope = String(request.payload.scope || 'selected');
          const formula = String(request.payload.formula || 'price adjustment');
          const amount = Number(request.payload.amount || 0);
          const formulaLabel = formula === 'increase' ? `Increase ${amount}%`
            : formula === 'decrease' ? `Decrease ${amount}%`
            : formula === 'margin' ? `Cost + ${amount}% margin`
            : formula === 'fixed' ? `Set fixed price: ${money(amount)}` : formula;
          return (
            <article key={request.id} className={`overflow-hidden rounded-2xl border bg-white shadow-sm ${selected ? 'border-emerald-400 ring-2 ring-emerald-100' : 'border-slate-200'}`}>
              <div className="p-4">
                <div className="flex items-start gap-3">
                  {reviewable && !isItemReviewAction && (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      aria-label={`Select ${request.action === 'ledger_entry' ? `Manual stock entry for ${products.find((item) => item.id === request.payload.productId)?.title || 'product'}` : request.summary}`}
                      onClick={() => toggleSelected(request.id)}
                      disabled={batchBusy || Boolean(busyId)}
                      className={`mt-0.5 flex h-12 w-12 shrink-0 touch-manipulation items-center justify-center rounded-xl border-2 transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        selected
                          ? 'border-emerald-700 bg-emerald-700 text-white'
                          : 'border-slate-400 bg-white text-transparent active:border-emerald-600'
                      }`}
                    >
                      <Check className="h-6 w-6" aria-hidden="true" />
                    </button>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h4 className="text-sm font-bold leading-5 text-slate-900">{request.action === 'ledger_entry' ? `Manual stock entry · ${products.find((item) => item.id === request.payload.productId)?.title || 'Unknown product'}` : request.summary}</h4>
                      <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide ${
                        request.status === 'approved' ? 'bg-emerald-50 text-emerald-700' :
                        request.status === 'rejected' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-800'
                      }`}>{request.status}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-500">{request.makerName} · {request.action.replaceAll('_', ' ')}</p>
                    <p className="mt-1 text-[11px] text-slate-400">{new Date(request.createdAt).toLocaleString()}</p>
                  </div>
                </div>

                {isBulkPricing ? (
                  <div className="mt-4 space-y-3 rounded-xl bg-slate-50 p-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-lg bg-white p-3">
                        <p className="text-[10px] font-semibold uppercase text-slate-500">Products / variants</p>
                        <p className="mt-1 text-lg font-bold text-slate-900">{bulkItems.length}</p>
                      </div>
                      <div className="rounded-lg bg-white p-3">
                        <p className="text-[10px] font-semibold uppercase text-slate-500">Rule</p>
                        <p className="mt-1 text-sm font-bold text-slate-900">{formulaLabel}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px] text-slate-600">
                      <span className="rounded-full bg-white px-2.5 py-1">Scope: {scope === 'all' ? 'All products' : scope === 'category' ? `Category: ${String(request.payload.category || '—')}` : 'Selected products'}</span>
                      <span className="rounded-full bg-white px-2.5 py-1">Minimum margin: {Number(request.payload.minimumMarginPct || 0)}%</span>
                    </div>
                    <div className="space-y-2">
                      {(expandedBulkIds.includes(request.id) ? bulkItems : bulkItems.slice(0, 4)).map((item, index) => {
                        const product = products.find((entry) => entry.id === item.productId);
                        const variant = product?.variants.find((entry) => entry.id === item.variantId);
                        return (
                          (() => {
                            const itemKey = `${String(item.productId)}:${String(item.variantId)}`;
                            const itemReview = request.itemReviews?.[itemKey];
                            const itemToken = `${request.id}::${itemKey}`;
                            const itemSelected = selectedReviewableIds.includes(itemToken);
                            return (
                              <div key={itemToken} className={`rounded-lg border bg-white p-3 ${itemSelected ? 'border-emerald-400 ring-1 ring-emerald-100' : 'border-slate-100'}`}>
                                <div className="flex items-start gap-2">
                                  {reviewable && !itemReview && (
                                    <button type="button" role="checkbox" aria-checked={itemSelected}
                                      aria-label={`Select ${product?.title || 'Product'} ${variant?.title || 'Variant'}`}
                                      onClick={() => toggleSelected(itemToken)} disabled={batchBusy || Boolean(busyId)}
                                      className={`flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-xl border-2 disabled:opacity-50 ${itemSelected ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-400 bg-white text-transparent'}`}>
                                      <Check className="h-5 w-5" aria-hidden="true" />
                                    </button>
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <p className="break-words text-xs font-semibold leading-5 text-slate-800">{product?.title || 'Product'} · {variant?.title || 'Variant'}</p>
                                    <p className="mt-1 text-[10px] text-slate-500">Before: {money(item.expectedPriceMmk)}</p>
                                  </div>
                                  <div className="shrink-0 text-right">
                                    <p className="text-xs font-bold text-emerald-800">{money(item.priceMmk)}</p>
                                    <p className="text-[10px] text-slate-500">Proposed</p>
                                  </div>
                                </div>
                                {itemReview ? (
                                  <div className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px]">
                                    <strong className={itemReview.status === 'approved' ? 'text-emerald-700' : 'text-red-700'}>{itemReview.status.toUpperCase()}</strong>
                                    <span className="ml-2 text-slate-500">by {itemReview.checkerName} · {new Date(itemReview.reviewedAt).toLocaleString()}</span>
                                    {itemReview.reviewNote && <p className="mt-1 text-slate-600">{itemReview.reviewNote}</p>}
                                  </div>
                                ) : reviewable ? (
                                  <div className="mt-3 grid grid-cols-2 gap-2">
                                    <button type="button" disabled={batchBusy || busyId === request.id}
                                      onClick={() => void submitReview(request.id, 'reject', itemKey)}
                                      className="min-h-11 rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-700 disabled:opacity-50">Reject this variant</button>
                                    <button type="button" disabled={batchBusy || busyId === request.id}
                                      onClick={() => void submitReview(request.id, 'approve', itemKey)}
                                      className="min-h-11 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-50">Approve this variant</button>
                                  </div>
                                ) : null}
                              </div>
                            );
                          })()
                        );
                      })}
                      {bulkItems.length > 4 && (
                        <button
                          type="button"
                          aria-expanded={expandedBulkIds.includes(request.id)}
                          onClick={() => setExpandedBulkIds((current) => current.includes(request.id)
                            ? current.filter((id) => id !== request.id)
                            : [...current, request.id])}
                          className="min-h-11 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-center text-xs font-semibold text-blue-700 touch-manipulation active:bg-blue-50"
                        >
                          {expandedBulkIds.includes(request.id) ? 'Show fewer variants' : `Show ${bulkItems.length - 4} more variants`}
                        </button>
                      )}
                    </div>
                  </div>
                 ) : request.action === 'bulk_import' ? (() => {
                  const rows = Array.isArray(request.payload.rows)
                    ? request.payload.rows as Array<Record<string, unknown>> : [];
                  const columns: Array<{ key: string; label: string }> = [
                    { key: 'title', label: 'Product' },
                    { key: 'category', label: 'Category' },
                    { key: 'variantTitle', label: 'Variant' },
                    { key: 'sku', label: 'SKU' },
                    { key: 'barcode', label: 'Barcode' },
                    { key: 'unit', label: 'Unit' },
                    { key: 'supplier', label: 'Supplier' },
                    { key: 'batchNo', label: 'Batch / Lot' },
                    { key: 'expiryDate', label: 'Expiry Date' },
                    { key: 'description', label: 'Description' },
                    { key: 'priceMmk', label: 'Price (MMK)' },
                    { key: 'costMmk', label: 'Cost (MMK)' },
                    { key: 'inventoryQty', label: 'Opening stock' },
                  ];
                  const display = (value: unknown) => value === undefined || value === null || value === ''
                    ? '—'
                    : typeof value === 'number'
                      ? value.toLocaleString('en-US')
                      : String(value);
                  return (
                    <div className="mt-4 space-y-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">{request.payload.importMode === 'restock_existing' ? 'Inventory In Review' : 'CSV Import Review'}</span>
                        <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-600">
                          {rows.length} row(s) · {request.payload.upsertBySku === true ? 'Update matching SKU' : 'Create new products'}
                        </span>
                      </div>
                      {rows.length === 0 ? (
                        <p className="rounded-lg bg-white p-3 text-xs text-amber-700">No import rows were found in this request. Do not approve until the request is checked.</p>
                      ) : (
                        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                          <table className="w-full min-w-[1050px] text-left text-xs">
                            <thead className="bg-slate-50 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                              <tr>
                                <th className="px-2 py-2">#</th><th className="px-2 py-2">Select</th>
                                {columns.map((column) => <th key={column.key} className="px-3 py-2 whitespace-nowrap">{column.label}</th>)}<th className="px-2 py-2">Decision</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {rows.map((row, index) => {
                                const itemKey = `row:${index}`;
                                const itemReview = request.itemReviews?.[itemKey];
                                const itemToken = `${request.id}::${itemKey}`;
                                const itemSelected = selectedReviewableIds.includes(itemToken);
                                return (
                                  <tr key={itemToken} className={`align-top hover:bg-slate-50/70 ${itemSelected ? 'bg-emerald-50' : ''}`}>
                                    <td className="px-2 py-2 font-mono text-slate-400">{index + 1}</td>
                                    <td className="px-2 py-2">
                                      {reviewable && !itemReview && (
                                        <button type="button" role="checkbox" aria-checked={itemSelected}
                                          aria-label={`Select CSV row ${index + 1}`}
                                          onClick={() => toggleSelected(itemToken)} disabled={batchBusy || Boolean(busyId)}
                                          className={`flex h-10 w-10 touch-manipulation items-center justify-center rounded-lg border-2 disabled:opacity-50 ${itemSelected ? 'border-emerald-700 bg-emerald-700 text-white' : 'border-slate-400 bg-white text-transparent'}`}>
                                          <Check className="h-5 w-5" aria-hidden="true" />
                                        </button>
                                      )}
                                    </td>
                                    {columns.map((column) => (
                                      <td key={column.key} className="max-w-[220px] break-words px-3 py-2 text-slate-700">{display(row[column.key])}</td>
                                    ))}
                                    <td className="min-w-[150px] px-2 py-2">
                                      {itemReview ? <span className={`text-[10px] font-bold uppercase ${itemReview.status === 'approved' ? 'text-emerald-700' : 'text-red-700'}`}>{itemReview.status} · {itemReview.checkerName}</span> : reviewable ? (
                                        <div className="flex flex-col gap-1">
                                          <button type="button" disabled={batchBusy || busyId === request.id} onClick={() => void submitReview(request.id, 'approve', itemKey)} className="min-h-9 rounded-lg bg-emerald-700 px-2 py-1 text-[10px] font-bold text-white">Approve row</button>
                                          <button type="button" disabled={batchBusy || busyId === request.id} onClick={() => void submitReview(request.id, 'reject', itemKey)} className="min-h-9 rounded-lg border border-red-200 px-2 py-1 text-[10px] font-bold text-red-700">Reject row</button>
                                        </div>
                                      ) : null}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                      <p className="text-[10px] text-slate-500">Review the imported values above before approving. This preview does not modify product or stock records.</p>
                    </div>
                  );
                })( ) : request.action === 'ledger_entry' ? (() => {
                  const payload = request.payload;
                  const product = products.find((item) => item.id === payload.productId);
                  const variant = product?.variants.find((item) => item.id === payload.variantId);
                  const typeLabels: Record<string, string> = {
                    opening_stock: 'Opening stock', purchase_in: 'Stock received', sale: 'Sale',
                    return_restock: 'Customer return', damage_out: 'Damaged / expired stock out',
                    adjustment: 'Stock adjustment', csv_import: 'CSV stock import',
                  };
                  const ledgerType = String(payload.type || 'adjustment');
                  const qtyDelta = Number(payload.qtyDelta || 0);
                  const quantityLabel = Number.isFinite(qtyDelta)
                    ? `${qtyDelta > 0 ? '+' : ''}${qtyDelta.toLocaleString('en-US')} ${Math.abs(qtyDelta) === 1 ? 'unit' : 'units'}`
                    : '—';
                  return (
                    <div className="mt-3 space-y-3 rounded-xl border border-amber-100 bg-amber-50/50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">Manual stock ledger review</span>
                        <span className="rounded-full bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-600">{typeLabels[ledgerType] || ledgerType.replaceAll('_', ' ')}</span>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-lg bg-white p-3"><p className="text-[10px] font-semibold uppercase text-slate-500">Product</p><p className="mt-1 break-words text-sm font-semibold text-slate-900">{product?.title || 'Product not found'}</p></div>
                        <div className="rounded-lg bg-white p-3"><p className="text-[10px] font-semibold uppercase text-slate-500">Variant</p><p className="mt-1 break-words text-sm font-semibold text-slate-900">{variant?.title || 'Variant not found'}</p></div>
                        <div className="rounded-lg bg-white p-3"><p className="text-[10px] font-semibold uppercase text-slate-500">Quantity change</p><p className={`mt-1 text-lg font-bold ${qtyDelta < 0 ? 'text-red-700' : qtyDelta > 0 ? 'text-emerald-700' : 'text-slate-700'}`}>{quantityLabel}</p></div>
                        <div className="rounded-lg bg-white p-3"><p className="text-[10px] font-semibold uppercase text-slate-500">Reason / note</p><p className="mt-1 break-words text-sm text-slate-800">{String(payload.note || 'No note provided')}</p></div>
                      </div>
                    </div>
                  );
                })() : request.action === 'pricing_rule_upsert' ? (() => {
                  const payload = request.payload;
                  const before = request.beforeSnapshot || {};
                  const kindLabels: Record<string, string> = {
                    customer_special: 'Customer Special', promotion: 'Promotion',
                    wholesale: 'Wholesale Tier', minimum: 'Minimum Selling Price',
                  };
                  const date = (value: unknown) => value ? new Date(String(value)).toLocaleString() : '—';
                  const product = products.find((item) => item.id === payload.productId);
                  const variant = product?.variants.find((item) => item.id === payload.variantId);
                  const customer = payload.customerId ? customers.find((item) => item.id === payload.customerId) : undefined;
                  const oldPrice = before.kind === 'minimum' ? before.minimumSellingPriceMmk : before.unitPriceMmk;
                  const newPrice = payload.kind === 'minimum' ? payload.minimumSellingPriceMmk : payload.unitPriceMmk;
                  return (
                    <div className="mt-4 space-y-3 rounded-xl border border-blue-100 bg-blue-50/50 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800">Pricing Rule Comparison</span>
                        <span className="text-[10px] text-slate-500">{kindLabels[String(payload.kind)] || String(payload.kind)}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="rounded-lg bg-white p-3">
                          <p className="text-[10px] font-semibold uppercase text-slate-500">Previous approved rule</p>
                          <p className="mt-1 text-xs font-semibold text-slate-800">{before.id ? `Version ${String(before.version ?? '—')}` : 'New rule — no previous version'}</p>
                          <p className="mt-1 text-sm font-bold text-slate-700">{before.id ? money(oldPrice) : '—'}</p>
                          <p className="mt-1 text-[10px] text-slate-500">Effective: {before.id ? date(before.effectiveFrom) : '—'}{before.effectiveTo ? ` → ${date(before.effectiveTo)}` : ''}</p>
                        </div>
                        <div className="rounded-lg bg-white p-3">
                          <p className="text-[10px] font-semibold uppercase text-blue-700">Proposed rule</p>
                          <p className="mt-1 text-xs font-semibold text-slate-800">Version {String(payload.version ?? '—')}</p>
                          <p className="mt-1 text-sm font-bold text-blue-800">{money(newPrice)}</p>
                          <p className="mt-1 text-[10px] text-slate-500">Effective: {date(payload.effectiveFrom)}{payload.effectiveTo ? ` → ${date(payload.effectiveTo)}` : ''}</p>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-1 text-[11px] text-slate-600">
                        <div>Product: <strong className="text-slate-800">{product?.title || 'Unknown product'}</strong></div>
                        <div>Variant: <strong className="text-slate-800">{variant?.title || 'Unknown variant'}</strong></div>
                        {Boolean(payload.customerId) && <div>Customer: <strong className="text-slate-800">{customer?.name || 'Unknown customer'}</strong></div>}
                        {Boolean(payload.minQuantity !== undefined) && <div>Minimum quantity: <strong>{String(payload.minQuantity)}</strong></div>}
                        <div>Rule ID: <span className="font-mono">{String(payload.ruleId || '—')}</span></div>
                      </div>
                      {Boolean(before.id) && oldPrice !== undefined && newPrice !== undefined && (
                        <div className="text-[11px] font-medium text-slate-700">
                          Price change: {Number(newPrice) > Number(oldPrice) ? 'Increase' : Number(newPrice) < Number(oldPrice) ? 'Decrease' : 'No price change'}
                        </div>
                      )}
                    </div>
                  );
                })() : (() => {
                  const payloadEntries = Object.entries(request.payload || {});
                  const formatKey = (key: string) => key.replace(/([A-Z])/g, ' $1').replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase());
                  const formatValue = (key: string, value: unknown): string => {
                    if (value === null || value === undefined || value === '') return '—';
                    if (key === 'productId' && typeof value === 'string') {
                      return products.find((item) => item.id === value)?.title || 'Product not found';
                    }
                    if (key === 'variantId' && typeof value === 'string') {
                      for (const item of products) {
                        const match = item.variants.find((entry) => entry.id === value);
                        if (match) return match.title;
                      }
                      return 'Variant not found';
                    }
                    if (key === 'customerId' && typeof value === 'string') {
                      return customers.find((item) => item.id === value)?.name || 'Customer not found';
                    }
                    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
                    if (Array.isArray(value)) return `${value.length} item(s)`;
                    if (typeof value === 'object') return 'Additional structured details';
                    return String(value);
                  };
                  return (
                    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                      <p className="mb-2 text-xs font-semibold text-slate-800">Request summary</p>
                      {payloadEntries.length ? (
                        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {payloadEntries.map(([key, value]) => (
                            <div key={key} className="min-w-0 rounded-lg bg-white p-3">
                              <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{formatKey(key)}</dt>
                              <dd className="mt-1 break-words text-sm text-slate-800">{formatValue(key, value)}</dd>
                              {Array.isArray(value) && value.length > 0 && (
                                <ul className="mt-2 space-y-1 text-xs text-slate-600">
                                  {value.slice(0, 10).map((entry, index) => (
                                    <li key={index} className="break-words">{typeof entry === 'object' && entry !== null ? Object.entries(entry as Record<string, unknown>).map(([childKey, childValue]) => `${formatKey(childKey)}: ${formatValue(childKey, childValue)}`).join(' · ') : String(entry)}</li>
                                  ))}
                                  {value.length > 10 && <li>And {value.length - 10} more…</li>}
                                </ul>
                              )}
                              {value !== null && typeof value === 'object' && !Array.isArray(value) && (
                                <dl className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                                  {Object.entries(value as Record<string, unknown>).map(([childKey, childValue]) => (
                                    <div key={childKey} className="flex flex-wrap gap-1"><dt className="font-medium">{formatKey(childKey)}:</dt><dd className="break-words">{formatValue(childKey, childValue)}</dd></div>
                                  ))}
                                </dl>
                              )}
                            </div>
                          ))}
                        </dl>
                      ) : <p className="text-xs text-slate-500">No additional request details.</p>}
                    </div>
                  );
                })()}

                {(request.checkerName || request.reviewNote) && (
                  <p className="mt-3 text-[11px] text-slate-500">Reviewed by {request.checkerName || 'Checker'}{request.reviewNote ? ` · ${request.reviewNote}` : ''}</p>
                )}
                {reviewable && !isItemReviewAction && (
                  <div className="mt-4 space-y-3 border-t border-slate-100 pt-3">
                    <textarea value={notes[request.id] || ''} onChange={(e) => setNotes((prev) => ({ ...prev, [request.id]: e.target.value }))}
                      maxLength={1000} rows={2} placeholder="Optional review note"
                      className="w-full resize-y rounded-xl border border-slate-200 px-3 py-3 text-sm text-slate-800 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" />
                    <div className="grid grid-cols-2 gap-2">
                      <button type="button" disabled={busyId === request.id || batchBusy} onClick={() => void submitReview(request.id, 'reject')}
                        className="inline-flex items-center justify-center gap-2 rounded-xl border border-red-200 px-3 py-3 text-sm font-bold text-red-700 disabled:opacity-50">
                        <X className="h-4 w-4" /> Reject
                      </button>
                      <button type="button" disabled={busyId === request.id || batchBusy} onClick={() => void submitReview(request.id, 'approve')}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 px-3 py-3 text-sm font-bold text-white disabled:opacity-50">
                        <Check className="h-4 w-4" /> Approve
                      </button>
                    </div>
                  </div>
                )}
                {canReview && request.status === 'pending' && ownRequest && (
                  <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Self-approval is not allowed. Another Checker must review this request.</p>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
};
