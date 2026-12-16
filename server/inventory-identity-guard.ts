import type { Product, ProductVariant } from '../src/types/pos.ts';

export type VariantIdentityInput = Pick<ProductVariant, 'sku' | 'barcode'> & { id?: string };

export function normalizeSkuIdentity(value: unknown): string {
  return String(value ?? '').trim().replace(/\\s+/g, '').toUpperCase();
}

export function normalizeBarcodeIdentity(value: unknown): string {
  // Preserve punctuation and leading zeroes; only remove scanner/input whitespace.
  return String(value ?? '').trim().replace(/\\s+/g, '');
}

/**
 * Returns a human-readable conflict when any non-empty SKU or barcode is already
 * assigned to another variant in this tenant or repeated inside the candidate batch.
 * SKU and barcode are separate identity namespaces.
 */
export function validateVariantIdentityUniqueness(
  products: Product[],
  tenantId: string,
  candidates: VariantIdentityInput[],
  excludeProductId?: string,
): string | null {
  const skuOwners = new Map<string, string>();
  const barcodeOwners = new Map<string, string>();

  for (const product of products) {
    if (product.tenantId !== tenantId || product.id === excludeProductId) continue;
    for (const variant of product.variants || []) {
      const label = `${product.title} / ${variant.title || 'Variant'}`;
      const sku = normalizeSkuIdentity(variant.sku);
      const barcode = normalizeBarcodeIdentity(variant.barcode);
      if (sku) skuOwners.set(sku, label);
      if (barcode) barcodeOwners.set(barcode, label);
    }
  }

  for (const candidate of candidates) {
    const sku = normalizeSkuIdentity(candidate.sku);
    const barcode = normalizeBarcodeIdentity(candidate.barcode);
    if (sku) {
      const owner = skuOwners.get(sku);
      if (owner) return `Duplicate SKU "${candidate.sku}" is already assigned to ${owner} in this store.`;
      skuOwners.set(sku, 'another variant in this request');
    }
    if (barcode) {
      const owner = barcodeOwners.get(barcode);
      if (owner) return `Duplicate barcode "${candidate.barcode}" is already assigned to ${owner} in this store.`;
      barcodeOwners.set(barcode, 'another variant in this request');
    }
  }
  return null;
}
