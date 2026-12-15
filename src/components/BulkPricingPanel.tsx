import React, { useMemo, useState } from 'react';
import type { Product } from '../types/pos';
import { formatMmk } from '../lib/format';
import { minimumPriceForGrossMargin } from '../core/pricing';

type Scope = 'all' | 'category' | 'selected';
type Formula = 'increase' | 'decrease' | 'margin' | 'fixed';

interface BulkPriceChange {
  productId: string;
  variantId: string;
  expectedPriceMmk: number;
  expectedCostMmk: number;
  priceMmk: number;
}

interface BulkPricingPanelProps {
  tenantId: string;
  products: Product[];
  canSubmit: boolean;
  canViewCost: boolean;
  onSubmit: (payload: Record<string, unknown>, summary: string) => Promise<void>;
}

export const BulkPricingPanel: React.FC<BulkPricingPanelProps> = ({
  tenantId, products, canSubmit, canViewCost, onSubmit,
}) => {
  const [scope, setScope] = useState<Scope>('all');
  const [category, setCategory] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [formula, setFormula] = useState<Formula>('increase');
  const [amount, setAmount] = useState('10');
  const [minimumMargin, setMinimumMargin] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const categories = useMemo(() => [...new Set(products.map((p) => p.category || 'General'))].sort(), [products]);
  const eligibleProducts = useMemo(() => {
    if (scope === 'category') return products.filter((p) => (p.category || 'General') === category);
    if (scope === 'selected') return products.filter((p) => selected.includes(p.id));
    return products;
  }, [products, scope, category, selected]);

  const margin = Number(minimumMargin);
  const value = Number(amount);
  const preview = useMemo(() => eligibleProducts.flatMap((product) => product.variants.map((variant) => {
    let next = variant.priceMmk;
    if (formula === 'increase') next = variant.priceMmk * (1 + value / 100);
    if (formula === 'decrease') next = variant.priceMmk * (1 - value / 100);
    if (formula === 'margin') next = variant.costMmk * (1 + value / 100);
    if (formula === 'fixed') next = value;
    next = Math.round((next + Number.EPSILON) * 100) / 100;
    return { product, variant, next };
  })), [eligibleProducts, formula, value]);

  const invalidInput = !Number.isFinite(value) || value < 0 ||
    (formula === 'decrease' && value >= 100) ||
    (formula === 'fixed' && value <= 0) ||
    !Number.isFinite(margin) || margin < 0 || margin >= 100;

  const changes: BulkPriceChange[] = preview.map(({ product, variant, next }) => ({
    productId: product.id, variantId: variant.id,
    expectedPriceMmk: variant.priceMmk, expectedCostMmk: variant.costMmk, priceMmk: next,
  }));
  const belowCost = Number.isFinite(margin) && margin >= 0 && margin < 100
    ? preview.filter(({ variant, next }) => next < minimumPriceForGrossMargin(variant.costMmk, margin))
    : [];
  const changedCount = preview.filter(({ variant, next }) => next !== variant.priceMmk).length;
  const allSelected = products.length > 0 && selected.length === products.length;

  const toggleProduct = (id: string) => setSelected((current) =>
    current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);

  const submit = async () => {
    setError(''); setMessage('');
    if (!canSubmit) { setError('Maker permission is required.'); return; }
    if (invalidInput) { setError('Enter a valid adjustment and minimum margin.'); return; }
    if (!changes.length) { setError('No products or variants match this scope.'); return; }
    if (changes.length > 500) { setError('A single approval request is limited to 500 variants. Narrow the scope and submit in smaller batches.'); return; }
    if (belowCost.length) { setError(`${belowCost.length} variant(s) would fall below cost plus the minimum margin. Increase the price or lower the margin requirement.`); return; }
    if (!changedCount) { setError('The calculated prices are unchanged.'); return; }
    setBusy(true);
    try {
      await onSubmit({
        tenantId, scope, category: scope === 'category' ? category : undefined,
        formula, amount: value, minimumMarginPct: margin, items: changes,
      }, `Bulk retail price update: ${changes.length} variants`);
      setMessage(`Submitted ${changes.length} variant price changes for independent Checker approval. Current POS prices remain unchanged until approval.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit bulk pricing request.');
    } finally { setBusy(false); }
  };

  return (
    <section className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Bulk / Global Retail Pricing</h3>
        <p className="mt-1 text-xs text-slate-600">Set retail prices across all products, one category, or selected products. Changes are submitted as one Maker–Checker approval and do not activate before approval.</p>
        <p className="mt-1 text-[11px] text-indigo-800">This updates base Retail Price only. Existing approved customer-special, promotion, and wholesale rules are preserved and continue to follow the pricing engine priority.</p>
      </div>
      {!canViewCost && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">Cost values are hidden for your role. Server-side cost and margin checks still apply.</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-xs text-emerald-800">{message}</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-2 text-xs text-red-700">{error}</p>}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <label className="space-y-1 text-xs text-slate-600">Apply to
          <select value={scope} onChange={(e) => setScope(e.target.value as Scope)} className="w-full rounded-lg border border-slate-300 bg-white p-2">
            <option value="all">All products</option>
            <option value="category">One category</option>
            <option value="selected">Selected products</option>
          </select>
        </label>
        {scope === 'category' && <label className="space-y-1 text-xs text-slate-600">Category
          <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white p-2">
            <option value="">Choose category</option>
            {categories.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>}
        <label className="space-y-1 text-xs text-slate-600">Pricing formula
          <select value={formula} onChange={(e) => setFormula(e.target.value as Formula)} className="w-full rounded-lg border border-slate-300 bg-white p-2">
            <option value="increase">Increase current retail by %</option>
            <option value="decrease">Decrease current retail by %</option>
            <option value="margin" disabled={!canViewCost}>Set markup over cost by %</option>
            <option value="fixed">Set same fixed price (MMK)</option>
          </select>
        </label>
        <label className="space-y-1 text-xs text-slate-600">{formula === 'fixed' ? 'New retail price (MMK)' : formula === 'margin' ? 'Markup over cost (%)' : 'Adjustment (%)'}
          <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white p-2" />
        </label>
        <label className="space-y-1 text-xs text-slate-600">Minimum gross margin (%) — price floor = cost ÷ (1 − margin)
          <input type="number" min="0" max="99.99" step="0.01" value={minimumMargin} onChange={(e) => setMinimumMargin(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white p-2" />
        </label>
      </div>
      {scope === 'selected' && <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
        <label className="flex items-center gap-2 text-xs font-medium"><input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? [] : products.map((p) => p.id))} /> Select all products</label>
        {products.map((product) => <label key={product.id} className="flex items-center gap-2 text-xs text-slate-700">
          <input type="checkbox" checked={selected.includes(product.id)} onChange={() => toggleProduct(product.id)} />
          {product.title} <span className="text-slate-400">· {product.category}</span>
        </label>)}
      </div>}
      <div className="rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap justify-between gap-2 text-xs">
          <span className="font-semibold text-slate-800">Price preview</span>
          <span className="text-slate-500">{preview.length} variants · {changedCount} price changes</span>
        </div>
        <div className="mt-2 max-h-52 overflow-auto">
          {preview.slice(0, 100).map(({ product, variant, next }) => <div key={variant.id} className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5 text-[11px]">
            <span className="min-w-0 truncate text-slate-700">{product.title} / {variant.title}</span>
            <span className="shrink-0 font-mono text-right">{formatMmk(variant.priceMmk)} → <strong>{formatMmk(next)}</strong></span>
          </div>)}
          {preview.length > 100 && <p className="py-2 text-[11px] text-slate-500">Showing first 100 of {preview.length} variants.</p>}
          {!preview.length && <p className="py-3 text-xs text-slate-500">No variants match this selection.</p>}
        </div>
        <div className="mt-2 flex flex-wrap justify-between gap-2 text-[11px]">
          <span className={belowCost.length ? 'text-red-700' : 'text-emerald-700'}>{belowCost.length} variants below required cost + margin</span>
          <span className="text-slate-500">Approval required before POS changes</span>
        </div>
      </div>
      <button type="button" disabled={!canSubmit || busy || invalidInput || !preview.length || belowCost.length > 0 || changes.length > 500 || (scope === 'category' && !category)} onClick={submit} className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
        {busy ? 'Submitting…' : 'Submit bulk price changes for Checker approval'}
      </button>
    </section>
  );
};
