import React, { useState } from 'react';
import { Check, RefreshCw, X } from 'lucide-react';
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
  onReview: (requestId: string, decision: 'approve' | 'reject', note: string) => Promise<void>;
}

export const InventoryApprovalQueue: React.FC<InventoryApprovalQueueProps> = ({
  requests, products, customers, canReview, currentUserId, loading, error, onRefresh, onReview,
}) => {
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const submitReview = async (id: string, decision: 'approve' | 'reject') => {
    setBusyId(id);
    setActionError(null);
    try {
      await onReview(id, decision, notes[id] || '');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to review this request.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            {canReview ? 'Maker–Checker Review Queue' : 'My Change Requests'}
          </h3>
          <p className="text-[11px] text-slate-500">
            {canReview
              ? 'Review requests submitted by other staff. Your own requests cannot be approved.'
              : 'Your requests remain pending until a different Checker reviews them.'}
          </p>
        </div>
        <button type="button" onClick={onRefresh} disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 disabled:opacity-50">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>
      {(error || actionError) && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {actionError || error}
        </div>
      )}
      {loading && requests.length === 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 text-xs text-slate-500">Loading approval requests…</div>
      )}
      {!loading && requests.length === 0 && (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white p-6 text-center text-xs text-slate-500">
          No approval requests found for this store.
        </div>
      )}
      <div className="space-y-3">
        {requests.map((request) => {
          const ownRequest = request.makerId === currentUserId;
          const reviewable = canReview && request.status === 'pending' && !ownRequest;
          return (
            <article key={request.id} className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900">{request.summary}</div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {request.makerName} · {request.action.replaceAll('_', ' ')} · {new Date(request.createdAt).toLocaleString()}
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-slate-400">{request.id}</div>
                </div>
                <span className={`rounded-full px-2 py-1 text-[10px] font-semibold uppercase ${
                  request.status === 'approved' ? 'bg-emerald-50 text-emerald-700' :
                  request.status === 'rejected' ? 'bg-red-50 text-red-700' : 'bg-amber-50 text-amber-700'
                }`}>{request.status}</span>
              </div>
              {request.action === 'pricing_rule_upsert' ? (() => {
                const payload = request.payload;
                const before = request.beforeSnapshot || {};
                const kindLabels: Record<string, string> = {
                  customer_special: 'Customer Special', promotion: 'Promotion',
                  wholesale: 'Wholesale Tier', minimum: 'Minimum Selling Price',
                };
                const money = (value: unknown) => value === undefined || value === null || value === ''
                  ? '—' : `${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MMK`;
                const date = (value: unknown) => value ? new Date(String(value)).toLocaleString() : '—';
                const product = products.find((item) => item.id === payload.productId);
                const variant = product?.variants.find((item) => item.id === payload.variantId);
                const customer = payload.customerId ? customers.find((item) => item.id === payload.customerId) : undefined;
                const oldPrice = before.kind === 'minimum' ? before.minimumSellingPriceMmk : before.unitPriceMmk;
                const newPrice = payload.kind === 'minimum' ? payload.minimumSellingPriceMmk : payload.unitPriceMmk;
                return (
                  <div className="mt-3 space-y-3 rounded-lg border border-blue-100 bg-blue-50/50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800">Pricing Rule Comparison</span>
                      <span className="text-[10px] text-slate-500">{kindLabels[String(payload.kind)] || String(payload.kind)}</span>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded-md bg-white p-3">
                        <div className="text-[10px] font-semibold uppercase text-slate-500">Previous approved rule</div>
                        <div className="mt-1 text-xs font-semibold text-slate-800">{before.id ? `Version ${String(before.version ?? '—')}` : 'New rule — no previous version'}</div>
                        <div className="mt-1 text-sm font-bold text-slate-700">{before.id ? money(oldPrice) : '—'}</div>
                        <div className="mt-1 text-[10px] text-slate-500">Effective: {before.id ? date(before.effectiveFrom) : '—'}{before.effectiveTo ? ` → ${date(before.effectiveTo)}` : ''}</div>
                      </div>
                      <div className="rounded-md bg-white p-3">
                        <div className="text-[10px] font-semibold uppercase text-blue-700">Proposed rule</div>
                        <div className="mt-1 text-xs font-semibold text-slate-800">Version {String(payload.version ?? '—')}</div>
                        <div className="mt-1 text-sm font-bold text-blue-800">{money(newPrice)}</div>
                        <div className="mt-1 text-[10px] text-slate-500">Effective: {date(payload.effectiveFrom)}{payload.effectiveTo ? ` → ${date(payload.effectiveTo)}` : ''}</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 gap-1 text-[11px] text-slate-600 sm:grid-cols-2">
                      <div>Product: <strong className="text-slate-800">{product?.title || 'Unknown product'}</strong> <span className="font-mono text-[10px]">({String(payload.productId || '—')})</span></div>
                      <div>Variant: <strong className="text-slate-800">{variant?.title || 'Unknown variant'}</strong> <span className="font-mono text-[10px]">({String(payload.variantId || '—')})</span></div>
                      {Boolean(payload.customerId) && <div>Customer: <strong className="text-slate-800">{customer?.name || 'Unknown customer'}</strong> <span className="font-mono text-[10px]">({String(payload.customerId)})</span></div>}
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
              })() : (
                <details className="mt-3">
                  <summary className="cursor-pointer text-[11px] font-medium text-blue-700">View submitted details</summary>
                  <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-slate-50 p-3 text-[10px] text-slate-700">{JSON.stringify(request.payload, null, 2)}</pre>
                </details>
              )}
              {(request.checkerName || request.reviewNote) && (
                <div className="mt-2 text-[11px] text-slate-500">
                  Reviewed by {request.checkerName || 'Checker'}{request.reviewNote ? ` · ${request.reviewNote}` : ''}
                </div>
              )}
              {reviewable && (
                <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
                  <textarea value={notes[request.id] || ''} onChange={(e) => setNotes((prev) => ({ ...prev, [request.id]: e.target.value }))}
                    maxLength={1000} rows={2} placeholder="Optional review note"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-800" />
                  <div className="flex justify-end gap-2">
                    <button type="button" disabled={busyId === request.id} onClick={() => submitReview(request.id, 'reject')}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 disabled:opacity-50">
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                    <button type="button" disabled={busyId === request.id} onClick={() => submitReview(request.id, 'approve')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      <Check className="h-3.5 w-3.5" /> Approve
                    </button>
                  </div>
                </div>
              )}
              {canReview && request.status === 'pending' && ownRequest && (
                <p className="mt-2 text-[11px] text-amber-700">Self-approval is not allowed. Another Checker must review this request.</p>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
};
