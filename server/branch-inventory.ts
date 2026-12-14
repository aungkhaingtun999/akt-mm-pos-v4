import type { BranchInventoryBalance, BranchLocation, Product } from '../src/types/pos.ts';

export interface BranchInventoryKey {
  tenantId: string;
  locationId: string;
  productId: string;
  variantId: string;
}

export interface BranchInventoryDelta extends BranchInventoryKey {
  delta: number;
  updatedAt: string;
}

function matchesKey(row: BranchInventoryBalance, key: BranchInventoryKey): boolean {
  return row.tenantId === key.tenantId &&
    row.locationId === key.locationId &&
    row.productId === key.productId &&
    row.variantId === key.variantId;
}

function assertUniqueBalance(balances: BranchInventoryBalance[], key: BranchInventoryKey): BranchInventoryBalance | undefined {
  const matches = balances.filter((row) => matchesKey(row, key));
  if (matches.length > 1) {
    throw new Error('Duplicate branch inventory balance exists for this tenant, branch, product, and variant.');
  }
  return matches[0];
}

export function getBranchInventoryQuantity(
  balances: BranchInventoryBalance[],
  key: BranchInventoryKey,
): number {
  const balance = assertUniqueBalance(balances, key);
  if (!balance) return 0;
  if (!Number.isSafeInteger(balance.quantity) || balance.quantity < 0) {
    throw new Error('Branch inventory balance is invalid.');
  }
  return balance.quantity;
}

/**
 * Applies an immutable, tenant-scoped stock delta to one branch balance.
 * This helper deliberately does not migrate legacy ProductVariant.inventoryQty
 * or change checkout/refund behavior; callers must opt into branch routing separately.
 */
export function applyBranchInventoryDelta(
  balances: BranchInventoryBalance[],
  locations: BranchLocation[],
  products: Product[],
  change: BranchInventoryDelta,
): { balances: BranchInventoryBalance[]; balance: BranchInventoryBalance } {
  if (!change.tenantId || !change.locationId || !change.productId || !change.variantId) {
    throw new Error('Tenant, branch, product, and variant are required.');
  }
  if (!Number.isSafeInteger(change.delta) || change.delta === 0) {
    throw new Error('A valid non-zero integer stock delta is required.');
  }
  if (!change.updatedAt || Number.isNaN(Date.parse(change.updatedAt))) {
    throw new Error('A valid stock update timestamp is required.');
  }

  const location = locations.find((row) => row.id === change.locationId);
  if (!location || location.tenantId !== change.tenantId) {
    throw new Error('Branch does not belong to this tenant.');
  }

  const product = products.find((row) => row.id === change.productId);
  const variant = product?.variants.find((row) => row.id === change.variantId);
  if (!product || product.tenantId !== change.tenantId || !variant) {
    throw new Error('Product variant does not belong to this tenant.');
  }

  const current = assertUniqueBalance(balances, change);
  const currentQuantity = current?.quantity ?? 0;
  if (!Number.isSafeInteger(currentQuantity) || currentQuantity < 0) {
    throw new Error('Branch inventory balance is invalid.');
  }
  const nextQuantity = currentQuantity + change.delta;
  if (!Number.isSafeInteger(nextQuantity) || nextQuantity < 0) {
    throw new Error('Branch stock adjustment would reduce inventory below zero.');
  }

  const nextBalance: BranchInventoryBalance = current
    ? { ...current, quantity: nextQuantity, updatedAt: change.updatedAt }
    : {
        id: `branch_stock:${change.tenantId}:${change.locationId}:${change.productId}:${change.variantId}`,
        tenantId: change.tenantId,
        locationId: change.locationId,
        productId: change.productId,
        variantId: change.variantId,
        quantity: nextQuantity,
        updatedAt: change.updatedAt,
      };

  const nextBalances = current
    ? balances.map((row) => row === current ? nextBalance : row)
    : [...balances, nextBalance];

  return { balances: nextBalances, balance: nextBalance };
}
