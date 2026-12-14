import assert from 'node:assert/strict';
import test from 'node:test';
import type { BranchInventoryBalance, BranchLocation, Product } from '../src/types/pos.ts';
import {
  applyBranchInventoryDelta,
  getBranchInventoryQuantity,
} from '../server/branch-inventory.ts';

const locations: BranchLocation[] = [
  { id: 'loc-main', tenantId: 'tenant-a', name: 'Main Branch', code: 'MAIN', isActive: true, createdAt: '2026-12-15T00:00:00.000Z' },
  { id: 'loc-other', tenantId: 'tenant-b', name: 'Other Branch', code: 'MAIN', isActive: true, createdAt: '2026-12-15T00:00:00.000Z' },
];
const products: Product[] = [
  {
    id: 'product-a', tenantId: 'tenant-a', title: 'Test Product', handle: 'test-product', category: 'Test',
    variants: [{ id: 'variant-a', title: 'Standard', sku: 'SKU-A', barcode: '1001', priceMmk: 1000, costMmk: 500, inventoryQty: 20, lowStockThreshold: 2, options: {} }],
    createdAt: '2026-12-15T00:00:00.000Z',
  },
  {
    id: 'product-b', tenantId: 'tenant-b', title: 'Other Product', handle: 'other-product', category: 'Test',
    variants: [{ id: 'variant-b', title: 'Standard', sku: 'SKU-B', barcode: '1002', priceMmk: 1000, costMmk: 500, inventoryQty: 8, lowStockThreshold: 2, options: {} }],
    createdAt: '2026-12-15T00:00:00.000Z',
  },
];
const key = { tenantId: 'tenant-a', locationId: 'loc-main', productId: 'product-a', variantId: 'variant-a' };
const timestamp = '2026-12-15T10:00:00.000Z';

test('missing branch balance reads as zero without changing legacy product stock', () => {
  const balances: BranchInventoryBalance[] = [];
  assert.equal(getBranchInventoryQuantity(balances, key), 0);
  assert.equal(products[0].variants[0].inventoryQty, 20);
  assert.equal(balances.length, 0);
});

test('branch stock receives an immutable opening delta and preserves the source array', () => {
  const original: BranchInventoryBalance[] = [];
  const result = applyBranchInventoryDelta(original, locations, products, { ...key, delta: 12, updatedAt: timestamp });
  assert.equal(original.length, 0);
  assert.equal(result.balances.length, 1);
  assert.equal(result.balance.quantity, 12);
  assert.equal(result.balance.locationId, 'loc-main');
  assert.equal(result.balance.tenantId, 'tenant-a');
  assert.match(result.balance.id, /^branch_stock:/);
  assert.equal(products[0].variants[0].inventoryQty, 20);
});

test('branch stock deltas update only the matching branch balance', () => {
  const initial = applyBranchInventoryDelta([], locations, products, { ...key, delta: 12, updatedAt: timestamp });
  const result = applyBranchInventoryDelta(initial.balances, locations, products, { ...key, delta: -5, updatedAt: '2026-12-15T10:05:00.000Z' });
  assert.equal(result.balance.quantity, 7);
  assert.equal(result.balances.length, 1);
  assert.equal(getBranchInventoryQuantity(result.balances, key), 7);
});

test('rejects stock reductions below zero and invalid integer deltas', () => {
  assert.throws(
    () => applyBranchInventoryDelta([], locations, products, { ...key, delta: -1, updatedAt: timestamp }),
    /below zero/,
  );
  assert.throws(
    () => applyBranchInventoryDelta([], locations, products, { ...key, delta: 1.5, updatedAt: timestamp }),
    /non-zero integer/,
  );
  assert.throws(
    () => applyBranchInventoryDelta([], locations, products, { ...key, delta: 0, updatedAt: timestamp }),
    /non-zero integer/,
  );
});

test('rejects cross-tenant branch and product references', () => {
  assert.throws(
    () => applyBranchInventoryDelta([], locations, products, { ...key, locationId: 'loc-other', delta: 1, updatedAt: timestamp }),
    /does not belong to this tenant/,
  );
  assert.throws(
    () => applyBranchInventoryDelta([], locations, products, { ...key, productId: 'product-b', variantId: 'variant-b', delta: 1, updatedAt: timestamp }),
    /does not belong to this tenant/,
  );
});

test('rejects duplicate balances for the same branch inventory key', () => {
  const duplicate: BranchInventoryBalance[] = [
    { id: 'one', ...key, quantity: 3, updatedAt: timestamp },
    { id: 'two', ...key, quantity: 4, updatedAt: timestamp },
  ];
  assert.throws(() => getBranchInventoryQuantity(duplicate, key), /Duplicate branch inventory balance/);
  assert.throws(
    () => applyBranchInventoryDelta(duplicate, locations, products, { ...key, delta: 1, updatedAt: timestamp }),
    /Duplicate branch inventory balance/,
  );
});

test('rejects invalid persisted balances and timestamps', () => {
  const invalid: BranchInventoryBalance[] = [{ id: 'bad', ...key, quantity: -2, updatedAt: timestamp }];
  assert.throws(() => getBranchInventoryQuantity(invalid, key), /balance is invalid/);
  assert.throws(
    () => applyBranchInventoryDelta([], locations, products, { ...key, delta: 1, updatedAt: 'not-a-date' }),
    /valid stock update timestamp/,
  );
});
