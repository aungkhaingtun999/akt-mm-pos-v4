import React, { useMemo, useState } from 'react';
import { Plus, Search, Trash2, X, PackagePlus } from 'lucide-react';
import type { InventoryBatch, Product, ProductVariant, Tenant } from '../types/pos';

type IntakeRow = {
  productId: string;
  variantId: string;
  quantity: string;
  unitCostMmk: string;
  supplier: string;
  batchNo: string;
  expiryDate: string;
};

type BulkImportPayload = {
  tenantId: string;
  upsertBySku: boolean;
  importMode: 'restock_existing';
  importReference?: string;
  rows: Array<{
    title: string;
    category: string;
    variantTitle: string;
    sku?: string;
    barcode?: string;
    unit?: string;
    priceMmk: number;
    costMmk: number;
    inventoryQty: number;
    supplier?: string;
    batchNo?: string;
    expiryDate?: string;
    lowStockThreshold: number;
  }>;
};

interface InventoryInModalProps {
  tenant: Tenant;
  products: Product[];
  inventoryBatches: InventoryBatch[];
  onClose: () => void;
  onSubmit: (payload: BulkImportPayload) => Promise<unknown>;
  onSubmitted: (message: string) => void;
}

export const InventoryInModal: React.FC<InventoryInModalProps> = ({
  tenant, products, inventoryBatches, onClose, onSubmit, onSubmitted,
}) => {
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState('');
  const [rows, setRows] = useState<IntakeRow[]>([]);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const tenantProducts = useMemo(
    () => products.filter((product) => product.tenantId === tenant.id),
    [products, tenant.id],
  );
  const choices = useMemo(() => tenantProducts.flatMap((product) =>
    product.variants.filter((variant) => Boolean(variant.sku.trim() || variant.barcode.trim())).map((variant) => ({ product, variant })),
  ), [tenantProducts]);
  const filteredChoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return choices;
    return choices.filter(({ product, variant }) =>
      [product.title, product.category, variant.title, variant.sku, variant.barcode]
        .some((value) => value.toLowerCase().includes(q)),
    );
  }, [choices, query]);
  const selected = choices.find(({ product, variant }) => selection === `${product.id}::${variant.id}`);

  const addSelected = () => {
    if (!selected) return;
    if (rows.some((row) => row.productId === selected.product.id && row.variantId === selected.variant.id)) {
      setError('This variant is already in the intake list. Edit its quantity instead of adding it twice.');
      return;
    }
    setRows((current) => [...current, {
      productId: selected.product.id,
      variantId: selected.variant.id,
      quantity: '1',
      unitCostMmk: String(selected.variant.costMmk),
      supplier: '',
      batchNo: '',
      expiryDate: '',
    }]);
    setSelection('');
    setError(null);
  };

  const updateRow = (index: number, patch: Partial<IntakeRow>) => {
    setRows((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!rows.length) {
      setError('Select at least one existing product variant.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const resolved = rows.map((row) => {
        const product = tenantProducts.find((item) => item.id === row.productId);
        const variant = product?.variants.find((item) => item.id === row.variantId);
        const quantity = Number(row.quantity);
        const unitCost = Number(row.unitCostMmk);
        if (!product || !variant) throw new Error('A selected product changed or is no longer available. Close and reopen Inventory In.');
        if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new Error(`Enter a positive whole-number quantity for ${product.title}.`);
        if (!Number.isSafeInteger(unitCost) || unitCost < 0) throw new Error(`Enter a valid non-negative whole-number unit cost for ${product.title}.`);
        return {
          title: product.title,
          category: product.category,
          variantTitle: variant.title,
          sku: variant.sku || undefined,
          barcode: variant.barcode || undefined,
          unit: product.unit || 'pcs',
          priceMmk: variant.priceMmk,
          costMmk: unitCost,
          inventoryQty: quantity,
          lowStockThreshold: variant.lowStockThreshold,
          supplier: row.supplier.trim() || undefined,
          batchNo: row.batchNo.trim() || undefined,
          expiryDate: row.expiryDate || undefined,
        };
      });
      await onSubmit({
        tenantId: tenant.id,
        upsertBySku: false,
        importMode: 'restock_existing',
        importReference: reference.trim() || undefined,
        rows: resolved,
      });
      onSubmitted(`Inventory In request submitted for Checker approval (${resolved.length} item(s)). Stock has not changed yet.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit Inventory In request.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3" role="dialog" aria-modal="true" aria-labelledby="inventory-in-title">
      <form onSubmit={submit} className="w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
          <div>
            <h3 id="inventory-in-title" className="flex items-center gap-2 text-sm font-semibold text-slate-900"><PackagePlus className="h-4 w-4 text-emerald-700" />Inventory In · {tenant.name}</h3>
            <p className="mt-1 text-[11px] text-slate-500">Select existing products only. One item or multiple items can be submitted as a single Maker–Checker request.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-slate-500 hover:bg-slate-100" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search product, variant, SKU or barcode" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-xs text-slate-900" />
          </div>
          <div className="flex gap-2">
            <select value={selection} onChange={(event) => setSelection(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-800 sm:w-72">
              <option value="">Choose existing product / variant</option>
              {filteredChoices.map(({ product, variant }) => (
                <option key={`${product.id}::${variant.id}`} value={`${product.id}::${variant.id}`}>
                  {product.title} · {variant.title} · {variant.sku || 'No SKU'}
                </option>
              ))}
            </select>
            <button type="button" onClick={addSelected} disabled={!selected} className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"><Plus className="h-3.5 w-3.5" />Add</button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {choices.length === 0 && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">No existing variants have an SKU or barcode. Add a unique SKU or barcode to the product first; Inventory In will not guess product identity.</div>}
          {rows.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">No items selected yet. Search and add an existing product above.</div>
          ) : rows.map((row, index) => {
            const product = tenantProducts.find((item) => item.id === row.productId)!;
            const variant = product.variants.find((item) => item.id === row.variantId)!;
            return (
              <div key={row.variantId} className="grid gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_100px_130px_150px_130px_145px_auto] lg:items-end">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-slate-900">{product.title} · {variant.title}</div>
                  <div className="truncate text-[11px] text-slate-500">SKU {variant.sku || '—'} · Barcode {variant.barcode || '—'} · Current stock {variant.inventoryQty} {product.unit || 'pcs'}</div>
                  <div className="text-[10px] text-slate-400">Product identity and selling price are locked.</div>
                  <div className="mt-2 space-y-1">
                    {inventoryBatches.filter((batch) => batch.tenantId === tenant.id && batch.productId === product.id && batch.variantId === variant.id && batch.remainingQty > 0)
                      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
                      .map((batch) => (
                        <div key={batch.id} className="flex flex-wrap gap-x-2 text-[10px] text-slate-500">
                          <span>Lot: {batch.batchNo || 'Legacy / unlabelled'}</span>
                          <span>Remaining: {batch.remainingQty}</span>
                          <span>Cost: {batch.unitCostMmk.toLocaleString()} MMK</span>
                          <span>Expiry: {batch.expiryDate || 'Not recorded'}</span>
                          {batch.expiryDate && batch.expiryDate < new Date().toISOString().slice(0, 10) && <span className="font-semibold text-red-600">Expired</span>}
                        </div>
                      ))}
                    {inventoryBatches.filter((batch) => batch.tenantId === tenant.id && batch.productId === product.id && batch.variantId === variant.id && batch.remainingQty > 0).length === 0 &&
                      <div className="text-[10px] text-amber-700">No recorded batch balance. Review stock migration before selling.</div>}
                  </div>
                </div>
                <label className="text-[10px] text-slate-500">Add quantity
                  <input type="number" min="1" step="1" inputMode="numeric" value={row.quantity} onChange={(event) => updateRow(index, { quantity: event.target.value })} className="mt-1 w-full rounded border border-slate-200 px-2 py-2 text-xs text-slate-900" />
                </label>
                <label className="text-[10px] text-slate-500">Unit cost (MMK)
                  <input type="number" min="0" step="1" inputMode="numeric" value={row.unitCostMmk} onChange={(event) => updateRow(index, { unitCostMmk: event.target.value })} className="mt-1 w-full rounded border border-slate-200 px-2 py-2 text-xs text-slate-900" />
                </label>
                <label className="text-[10px] text-slate-500">Supplier (optional)
                  <input value={row.supplier} maxLength={120} onChange={(event) => updateRow(index, { supplier: event.target.value })} className="mt-1 w-full rounded border border-slate-200 px-2 py-2 text-xs text-slate-900" />
                </label>
                <label className="text-[10px] text-slate-500">Batch / Lot No. (optional)
                  <input value={row.batchNo} maxLength={100} onChange={(event) => updateRow(index, { batchNo: event.target.value })} className="mt-1 w-full rounded border border-slate-200 px-2 py-2 text-xs text-slate-900" />
                </label>
                <label className="text-[10px] text-slate-500">Expiry date (optional)
                  <input type="date" value={row.expiryDate} onChange={(event) => updateRow(index, { expiryDate: event.target.value })} className="mt-1 w-full rounded border border-slate-200 px-2 py-2 text-xs text-slate-900" />
                </label>
                <button type="button" onClick={() => setRows((current) => current.filter((_, rowIndex) => rowIndex !== index))} className="flex h-8 w-8 items-center justify-center rounded border border-red-200 text-red-600 hover:bg-red-50" aria-label="Remove item"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            );
          })}
        </div>

        <label className="mt-4 block text-[11px] font-medium text-slate-600">Purchase reference / invoice number (optional)
          <input value={reference} onChange={(event) => setReference(event.target.value)} maxLength={100} placeholder="e.g. INV-2026-001" className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900" />
        </label>
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800">Stock is not increased immediately. The Checker must approve the request. Supplier, batch / lot and expiry are stored on each purchase-in ledger entry; product master identity and selling price are not overwritten.</p>
        {error && <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
        <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-3">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700">Cancel</button>
          <button type="submit" disabled={busy || rows.length === 0} className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">{busy ? 'Submitting…' : `Submit ${rows.length || ''} item(s) for approval`}</button>
        </div>
      </form>
    </div>
  );
};
