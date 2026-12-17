import type { Product } from '../src/types/pos.ts';

export type CsvImportIdentityRow = {
  title: string;
  category?: string;
  variantTitle?: string;
  unit?: string;
  sku?: string;
  barcode?: string;
};

export type ExistingVariantMatch = {
  product: Product;
  variant: Product['variants'][number];
};

export function normalizeSkuIdentity(value: unknown): string {
  return String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
}

export function normalizeBarcodeIdentity(value: unknown): string {
  return String(value ?? '').trim().replace(/\s+/g, '');
}

/**
 * Resolve an incoming CSV row to one existing variant using either identifier.
 * If SKU and barcode point to different variants, or supplied identity/catalog
 * fields disagree with the matched record, fail closed instead of merging data.
 */
export function resolveExistingCsvVariant(
  products: Product[],
  tenantId: string,
  row: CsvImportIdentityRow,
): { match: ExistingVariantMatch | null; error: string | null } {
  const sku = normalizeSkuIdentity(row.sku);
  const barcode = normalizeBarcodeIdentity(row.barcode);
  const tenantVariants = products
    .filter((product) => product.tenantId === tenantId)
    .flatMap((product) => product.variants.map((variant) => ({ product, variant })));

  const skuMatches = sku ? tenantVariants.filter(({ variant }) => normalizeSkuIdentity(variant.sku) === sku) : [];
  const barcodeMatches = barcode ? tenantVariants.filter(({ variant }) => normalizeBarcodeIdentity(variant.barcode) === barcode) : [];

  if (skuMatches.length > 1 || barcodeMatches.length > 1) {
    return { match: null, error: 'Existing catalog contains ambiguous duplicate SKU or barcode records. Resolve the catalog conflict before importing.' };
  }
  const skuMatch = skuMatches[0];
  const barcodeMatch = barcodeMatches[0];
  if (skuMatch && barcodeMatch &&
      (skuMatch.product.id !== barcodeMatch.product.id || skuMatch.variant.id !== barcodeMatch.variant.id)) {
    return { match: null, error: 'The supplied SKU and barcode belong to different existing variants. No stock was changed.' };
  }

  const match = skuMatch || barcodeMatch;
  if (!match) return { match: null, error: null };

  if (sku && normalizeSkuIdentity(match.variant.sku) !== sku) {
    return { match: null, error: 'SKU does not match the existing variant.' };
  }
  if (barcode && normalizeBarcodeIdentity(match.variant.barcode) !== barcode) {
    return { match: null, error: 'Barcode does not match the existing variant.' };
  }
  if (String(row.title || '').trim().toLocaleLowerCase() !== match.product.title.trim().toLocaleLowerCase() ||
      String(row.category || 'General').trim().toLocaleLowerCase() !== match.product.category.trim().toLocaleLowerCase() ||
      String(row.variantTitle || 'Standard').trim().toLocaleLowerCase() !== match.variant.title.trim().toLocaleLowerCase() ||
      String(row.unit || 'pcs').trim().toLocaleLowerCase() !== String(match.product.unit || 'pcs').trim().toLocaleLowerCase()) {
    return { match: null, error: 'SKU/barcode matched an existing record, but product, category, variant, or unit details differ. Review the catalog instead of merging automatically.' };
  }
  return { match, error: null };
}

/** Accept only positive safe whole-number quantities; never round imported stock. */
export function parsePositiveWholeRestockQuantity(value: unknown): number | null {
  const quantity = Number(value);
  return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}


/** Resolve selected Inventory In rows by tenant-scoped IDs, not potentially duplicated SKU/barcode values. */
export function resolveExistingInventoryTarget(
  products: Product[], tenantId: string,
  row: CsvImportIdentityRow & { productId?: string; variantId?: string },
): { match: ExistingVariantMatch | null; error: string | null } {
  if (!row.productId || !row.variantId) return { match: null, error: 'Inventory In requires both an existing productId and variantId.' };
  const product = products.find((item) => item.tenantId === tenantId && item.id === row.productId);
  const variant = product?.variants.find((item) => item.id === row.variantId);
  if (!product || !variant) return { match: null, error: 'The selected product or variant no longer exists in this store. Refresh and submit again.' };
  if (String(row.title || '').trim().toLowerCase() !== product.title.trim().toLowerCase() ||
      String(row.category || 'General').trim().toLowerCase() !== product.category.trim().toLowerCase() ||
      String(row.variantTitle || 'Standard').trim().toLowerCase() !== variant.title.trim().toLowerCase() ||
      String(row.unit || 'pcs').trim().toLowerCase() !== String(product.unit || 'pcs').trim().toLowerCase() ||
      (row.sku !== undefined && normalizeSkuIdentity(row.sku) !== normalizeSkuIdentity(variant.sku)) ||
      (row.barcode !== undefined && normalizeBarcodeIdentity(row.barcode) !== normalizeBarcodeIdentity(variant.barcode))) {
    return { match: null, error: 'The selected product identity changed after Inventory In was opened. Refresh and submit again.' };
  }
  return { match: { product, variant }, error: null };
}
