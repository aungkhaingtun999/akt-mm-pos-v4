import { createHash } from 'node:crypto';
import type { PosDatabase } from '../src/types/pos';

export type LegacyStockIssueCode =
  | 'SOURCE_COLLECTION_INVALID'
  | 'INVALID_VARIANTS_COLLECTION'
  | 'INVALID_PRODUCT_ID'
  | 'INVALID_VARIANT_ID'
  | 'DUPLICATE_TENANT_ID'
  | 'DUPLICATE_LOCATION_ID'
  | 'DUPLICATE_PRODUCT_ID'
  | 'MISSING_TENANT'
  | 'MISSING_STOCK_LOCATION_ID'
  | 'LOCATION_NOT_FOUND'
  | 'LOCATION_TENANT_MISMATCH'
  | 'LOCATION_INACTIVE'
  | 'DUPLICATE_VARIANT_ID'
  | 'INVALID_INVENTORY_QUANTITY'
  | 'TOTAL_QUANTITY_OVERFLOW';

export interface LegacyStockIssue {
  code: LegacyStockIssueCode;
  severity: 'BLOCKER';
  tenantId?: string;
  productId?: string;
  variantId?: string;
  locationId?: string;
  message: string;
}

export interface LegacyStockPreflightGroup {
  tenantId: string;
  locationId: string;
  variantCount: number;
  totalQuantity: number;
}

export interface LegacyStockPreflightReport {
  status: 'READY_FOR_REVIEW' | 'BLOCKED';
  sourceVariantCount: number;
  validatedVariantCount: number;
  totalQuantity: number;
  logicalFingerprintSha256: string;
  groups: LegacyStockPreflightGroup[];
  issues: LegacyStockIssue[];
  safety: {
    readOnly: true;
    databaseWrites: false;
    migrationExecuted: false;
    sourceFileSha256Included: false;
  };
}

interface CanonicalStockRow {
  tenantId: string;
  locationId: string | null;
  productId: string;
  variantId: string;
  quantity: number | null;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 160;
}

/**
 * Builds a deterministic, read-only audit of legacy ProductVariant.inventoryQty.
 *
 * The legacy quantity is mapped only to the tenant's explicitly configured
 * stockLocationId when that location exists, belongs to the same tenant, and
 * is active. This helper never creates or repairs locations and never writes
 * to the supplied PosDatabase object.
 */
export function buildLegacyStockPreflightReport(db: PosDatabase): LegacyStockPreflightReport {
  const issues: LegacyStockIssue[] = [];
  const tenants = Array.isArray(db?.tenants) ? db.tenants : [];
  const locations = Array.isArray(db?.locations) ? db.locations : [];
  const products = Array.isArray(db?.products) ? db.products : [];

  if (!Array.isArray(db?.tenants)) issues.push({ code: 'SOURCE_COLLECTION_INVALID', severity: 'BLOCKER', message: 'Source tenants collection is missing or invalid.' });
  if (!Array.isArray(db?.products)) issues.push({ code: 'SOURCE_COLLECTION_INVALID', severity: 'BLOCKER', message: 'Source products collection is missing or invalid.' });
  if (!Array.isArray(db?.locations)) issues.push({ code: 'SOURCE_COLLECTION_INVALID', severity: 'BLOCKER', message: 'Source locations collection is missing or invalid; branch mapping cannot be verified.' });

  const tenantCounts = new Map<string, number>();
  for (const tenant of tenants) {
    if (validId(tenant?.id)) tenantCounts.set(tenant.id, (tenantCounts.get(tenant.id) ?? 0) + 1);
  }
  for (const [tenantId, count] of tenantCounts) {
    if (count > 1) issues.push({
      code: 'DUPLICATE_TENANT_ID', severity: 'BLOCKER', tenantId,
      message: 'Tenant ID is duplicated; ownership cannot be resolved safely.',
    });
  }

  const tenantById = new Map(tenants.filter((t) => validId(t?.id)).map((t) => [t.id, t]));
  const locationCounts = new Map<string, number>();
  for (const location of locations) {
    if (validId(location?.id)) locationCounts.set(location.id, (locationCounts.get(location.id) ?? 0) + 1);
  }
  for (const [locationId, count] of locationCounts) {
    if (count > 1) issues.push({
      code: 'DUPLICATE_LOCATION_ID', severity: 'BLOCKER', locationId,
      message: 'Location ID is duplicated; branch ownership cannot be resolved safely.',
    });
  }
  const locationById = new Map(locations.filter((l) => validId(l?.id)).map((l) => [l.id, l]));

  const resolvedLocationByTenant = new Map<string, string | null>();
  for (const tenant of tenants) {
    if (!validId(tenant?.id) || tenantCounts.get(tenant.id) !== 1) continue;
    if (!validId(tenant.stockLocationId)) {
      issues.push({
        code: 'MISSING_STOCK_LOCATION_ID', severity: 'BLOCKER', tenantId: tenant.id,
        message: 'Tenant has no valid stockLocationId; legacy stock cannot be assigned to a branch.',
      });
      resolvedLocationByTenant.set(tenant.id, null);
      continue;
    }
    const location = locationById.get(tenant.stockLocationId);
    if (!location || locationCounts.get(tenant.stockLocationId) !== 1) {
      issues.push({
        code: 'LOCATION_NOT_FOUND', severity: 'BLOCKER', tenantId: tenant.id,
        locationId: tenant.stockLocationId,
        message: 'Configured stockLocationId does not resolve to exactly one location.',
      });
      resolvedLocationByTenant.set(tenant.id, null);
      continue;
    }
    if (location.tenantId !== tenant.id) {
      issues.push({
        code: 'LOCATION_TENANT_MISMATCH', severity: 'BLOCKER', tenantId: tenant.id,
        locationId: location.id,
        message: 'Configured stock location belongs to a different tenant.',
      });
      resolvedLocationByTenant.set(tenant.id, null);
      continue;
    }
    if (location.isActive !== true) {
      issues.push({
        code: 'LOCATION_INACTIVE', severity: 'BLOCKER', tenantId: tenant.id,
        locationId: location.id,
        message: 'Configured stock location is inactive.',
      });
      resolvedLocationByTenant.set(tenant.id, null);
      continue;
    }
    resolvedLocationByTenant.set(tenant.id, location.id);
  }

  const productCounts = new Map<string, number>();
  for (const product of products) {
    if (validId(product?.id)) productCounts.set(product.id, (productCounts.get(product.id) ?? 0) + 1);
  }
  for (const [productId, count] of productCounts) {
    if (count > 1) issues.push({
      code: 'DUPLICATE_PRODUCT_ID', severity: 'BLOCKER', productId,
      message: 'Product ID is duplicated; variant ownership cannot be resolved safely.',
    });
  }

  const rows: CanonicalStockRow[] = [];
  const seenVariantKeys = new Set<string>();
  let sourceVariantCount = 0;
  let validatedVariantCount = 0;

  for (const product of products) {
    const productId = validId(product?.id) ? product.id : '(invalid-product-id)';
    if (!validId(product?.id)) issues.push({ code: 'INVALID_PRODUCT_ID', severity: 'BLOCKER', productId, message: 'Product ID is missing or invalid.' });
    const tenantId = validId(product?.tenantId) ? product.tenantId : '(invalid-tenant-id)';
    const tenantExists = tenantById.has(tenantId) && tenantCounts.get(tenantId) === 1;
    if (!tenantExists) {
      issues.push({
        code: 'MISSING_TENANT', severity: 'BLOCKER', tenantId, productId,
        message: 'Product references a tenant that does not resolve to exactly one tenant.',
      });
    }
    const locationId = tenantExists ? (resolvedLocationByTenant.get(tenantId) ?? null) : null;
    if (!Array.isArray(product?.variants)) {
      issues.push({
        code: 'INVALID_VARIANTS_COLLECTION', severity: 'BLOCKER', tenantId, productId,
        message: 'Product variants collection is missing or invalid; stock rows cannot be fully audited.',
      });
    }
    const variants = Array.isArray(product?.variants) ? product.variants : [];

    for (const variant of variants) {
      sourceVariantCount += 1;
      const variantId = validId(variant?.id) ? variant.id : '(invalid-variant-id)';
      const key = JSON.stringify([tenantId, productId, variantId]);
      const duplicateVariant = seenVariantKeys.has(key);
      if (duplicateVariant) {
        issues.push({
          code: 'DUPLICATE_VARIANT_ID', severity: 'BLOCKER', tenantId, productId, variantId,
          message: 'Variant key is duplicated within the tenant/product scope.',
        });
      }
      seenVariantKeys.add(key);

      const quantity = variant?.inventoryQty;
      const quantityValid = Number.isSafeInteger(quantity) && quantity >= 0;
      if (!quantityValid) {
        issues.push({
          code: 'INVALID_INVENTORY_QUANTITY', severity: 'BLOCKER', tenantId, productId, variantId,
          message: 'Legacy inventoryQty must be a non-negative safe integer.',
        });
      }

      const identityValid = validId(product?.id) && productCounts.get(product.id) === 1
        && validId(variant?.id) && tenantExists && !duplicateVariant;
      const rowLocationId = identityValid ? locationId : null;
      rows.push({
        tenantId,
        locationId: rowLocationId,
        productId,
        variantId,
        quantity: quantityValid ? quantity : null,
      });
      if (identityValid && rowLocationId !== null && quantityValid) validatedVariantCount += 1;
    }
  }

  rows.sort((a, b) =>
    compareText(a.tenantId, b.tenantId)
    || compareText(a.locationId ?? '', b.locationId ?? '')
    || compareText(a.productId, b.productId)
    || compareText(a.variantId, b.variantId)
    || ((a.quantity ?? -1) - (b.quantity ?? -1)),
  );
  const logicalFingerprintSha256 = createHash('sha256')
    .update(JSON.stringify(rows))
    .digest('hex');

  const grouped = new Map<string, LegacyStockPreflightGroup>();
  for (const row of rows) {
    if (row.locationId === null || row.quantity === null) continue;
    const key = JSON.stringify([row.tenantId, row.locationId]);
    const group = grouped.get(key) ?? {
      tenantId: row.tenantId,
      locationId: row.locationId,
      variantCount: 0,
      totalQuantity: 0,
    };
    group.variantCount += 1;
    group.totalQuantity += row.quantity;
    grouped.set(key, group);
  }
  const groups = [...grouped.values()].sort((a, b) =>
    compareText(a.tenantId, b.tenantId) || compareText(a.locationId, b.locationId),
  );
  for (const group of groups) {
    if (!Number.isSafeInteger(group.totalQuantity)) issues.push({
      code: 'TOTAL_QUANTITY_OVERFLOW', severity: 'BLOCKER', tenantId: group.tenantId, locationId: group.locationId,
      message: 'Tenant/location aggregate stock total exceeds the safe integer range.',
    });
  }
  const totalQuantity = groups.reduce((sum, group) => sum + group.totalQuantity, 0);
  if (!Number.isSafeInteger(totalQuantity)) issues.push({
    code: 'TOTAL_QUANTITY_OVERFLOW', severity: 'BLOCKER',
    message: 'Aggregate legacy stock total exceeds the safe integer range.',
  });

  return {
    status: issues.length === 0 ? 'READY_FOR_REVIEW' : 'BLOCKED',
    sourceVariantCount,
    validatedVariantCount,
    totalQuantity,
    logicalFingerprintSha256,
    groups,
    issues: issues.sort((a, b) =>
      compareText(a.code, b.code)
      || compareText(a.tenantId ?? '', b.tenantId ?? '')
      || compareText(a.productId ?? '', b.productId ?? '')
      || compareText(a.variantId ?? '', b.variantId ?? '')
      || compareText(a.locationId ?? '', b.locationId ?? ''),
    ),
    safety: {
      readOnly: true,
      databaseWrites: false,
      migrationExecuted: false,
      sourceFileSha256Included: false,
    },
  };
}
