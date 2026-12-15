import React, { useMemo, useState } from 'react';
import type { Customer, PricingRule, Product } from '../types/pos';
import { formatMmk } from '../lib/format';

interface PricingRulesPanelProps {
  tenantId: string;
  products: Product[];
  customers: Customer[];
  rules: PricingRule[];
  canSubmit: boolean;
  onSubmit: (payload: Record<string, unknown>, summary: string, productId: string) => Promise<void>;
}

function getLocalDateInputValue(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export const PricingRulesPanel: React.FC<PricingRulesPanelProps> = ({
  tenantId, products, customers, rules, canSubmit, onSubmit,
}) => {
  const [productId, setProductId] = useState(products[0]?.id || '');
  const product = products.find((item) => item.id === productId);
  const [variantId, setVariantId] = useState(product?.variants[0]?.id || '');
  const [kind, setKind] = useState<PricingRule['kind']>('promotion');
  const [price, setPrice] = useState('');
  const [minimum, setMinimum] = useState('');
  const [minQuantity, setMinQuantity] = useState('6');
  const [customerId, setCustomerId] = useState(customers[0]?.id || '');
  const [from, setFrom] = useState(getLocalDateInputValue);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const variant = product?.variants.find((item) => item.id === variantId);
  const current = useMemo(() => rules.filter((rule) => rule.productId === productId && rule.variantId === variantId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [rules, productId, variantId]);
  const matching = current.find((rule) => {
    if (rule.kind !== kind) return false;
    if (kind === 'wholesale') return rule.minQuantity === Number(minQuantity);
    if (kind === 'customer_special') return rule.customerId === customerId;
    return true;
  });
  const changeProduct = (id: string) => {
    setProductId(id);
    setVariantId(products.find((item) => item.id === id)?.variants[0]?.id || '');
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit || !product || !variant) return;
    setBusy(true); setError(null); setMessage(null);
    try {
      const ruleId = matching?.id || `pr_${crypto.randomUUID()}`;
      const payload: Record<string, unknown> = {
        tenantId, ruleId, version: matching ? matching.version + 1 : 1,
        productId, variantId, kind, effectiveFrom: new Date(`${from}T00:00:00.000Z`).toISOString(),
        ...(to ? { effectiveTo: new Date(`${to}T23:59:59.999Z`).toISOString() } : {}),
        ...(kind === 'minimum' ? { minimumSellingPriceMmk: Number(minimum) } : { unitPriceMmk: Number(price) }),
        ...(kind === 'wholesale' ? { minQuantity: Number(minQuantity) } : {}),
        ...(kind === 'customer_special' ? { customerId } : {}),
      };
      const summary = `Pricing ${kind.replace('_', ' ')}: ${product.title} / ${variant.title}`;
      await onSubmit(payload, summary, productId);
      setMessage('Pricing change submitted for Checker approval. Active POS prices remain unchanged until approval.');
      setPrice(''); setMinimum('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit pricing change.');
    } finally { setBusy(false); }
  };

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Pricing Rules</h3>
        <p className="mt-1 text-xs text-slate-500">Submit customer specials, promotions, wholesale tiers and minimum selling prices. A different Checker must approve each change before it affects checkout.</p>
      </div>
      {!canSubmit && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-800">Your account does not have Maker permission to submit pricing changes.</p>}
      {message && <p className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800">{message}</p>}
      {error && <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700">{error}</p>}
      <form onSubmit={submit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="space-y-1 text-xs text-slate-600">Product
          <select value={productId} onChange={(e) => changeProduct(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2">
            {products.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs text-slate-600">Variant
          <select value={variantId} onChange={(e) => setVariantId(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2">
            {product?.variants.map((item) => <option key={item.id} value={item.id}>{item.title} · {item.sku}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-xs text-slate-600">Rule type
          <select value={kind} onChange={(e) => setKind(e.target.value as PricingRule['kind'])} className="w-full rounded-lg border border-slate-300 p-2">
            <option value="customer_special">Customer Special</option><option value="promotion">Promotion</option>
            <option value="wholesale">Wholesale Tier</option><option value="minimum">Minimum Selling Price</option>
          </select>
        </label>
        {kind === 'customer_special' && <label className="space-y-1 text-xs text-slate-600">Customer
          <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2">
            {customers.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.phone}</option>)}
          </select>
        </label>}
        {kind === 'wholesale' && <label className="space-y-1 text-xs text-slate-600">Minimum quantity
          <input type="number" min="1" step="1" value={minQuantity} onChange={(e) => setMinQuantity(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2" />
        </label>}
        {kind === 'minimum' ? <label className="space-y-1 text-xs text-slate-600">Minimum price (MMK)
          <input required type="number" min="0.01" step="0.01" value={minimum} onChange={(e) => setMinimum(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2" />
        </label> : <label className="space-y-1 text-xs text-slate-600">Unit selling price (MMK)
          <input required type="number" min="0.01" step="0.01" value={price} onChange={(e) => setPrice(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2" />
        </label>}
        <label className="space-y-1 text-xs text-slate-600">Effective from
          <input required type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2" />
        </label>
        <label className="space-y-1 text-xs text-slate-600">Effective until (optional)
          <input type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} className="w-full rounded-lg border border-slate-300 p-2" />
        </label>
        <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-slate-500">{matching ? `Next version: v${matching.version + 1}` : 'New rule: v1'} · Retail reference: {variant ? formatMmk(variant.priceMmk) : '—'}</p>
          <button type="submit" disabled={!canSubmit || busy || !variant || (kind === 'customer_special' && customers.length === 0)} className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? 'Submitting…' : 'Submit for Checker approval'}</button>
        </div>
      </form>
      <div className="border-t border-slate-100 pt-3">
        <h4 className="mb-2 text-xs font-semibold text-slate-700">Active approved rules for selected variant</h4>
        {current.length === 0 ? <p className="text-xs text-slate-500">No approved pricing rules for this variant.</p> : <div className="space-y-2">
          {current.map((rule) => <div key={rule.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs">
            <span className="font-medium text-slate-800">{rule.kind.replace('_', ' ')} · v{rule.version}</span>
            <span className="text-slate-600">{rule.kind === 'minimum' ? formatMmk(rule.minimumSellingPriceMmk || 0) : formatMmk(rule.unitPriceMmk || 0)} · {rule.effectiveFrom ? new Date(rule.effectiveFrom).toLocaleDateString() : '—'}</span>
          </div>)}
        </div>}
      </div>
    </section>
  );
};
