import assert from 'node:assert/strict';
import test from 'node:test';
import { getHistoricalUnitCostMmk } from '../src/lib/report-cogs.ts';
import type { ItemLedgerEntry } from '../src/types/pos.ts';

function sale(overrides: Partial<ItemLedgerEntry> = {}): ItemLedgerEntry {
  return {
    id: 'ledger-1',
    tenantId: 'tenant-1',
    productId: 'product-1',
    productTitle: 'Tea',
    variantId: 'variant-1',
    variantTitle: 'Cup',
    sku: 'TEA-1',
    type: 'sale',
    qtyDelta: -2,
    balanceAfter: 8,
    unitCostMmk: 1200,
    unitPriceMmk: 2500,
    referenceId: 'POS-1042',
    note: 'POS Sale',
    actorName: 'Cashier',
    createdAt: '2026-12-14T00:00:00.000Z',
    ...overrides,
  };
}

test('uses the checkout-time cost snapshot for the matching order line', () => {
  assert.equal(
    getHistoricalUnitCostMmk('POS-1042', 'product-1', 'variant-1', [sale()]),
    1200,
  );
});

test('calculates weighted average when the same variant has multiple sale ledger rows', () => {
  const entries = [
    sale({ qtyDelta: -2, unitCostMmk: 1000 }),
    sale({ id: 'ledger-2', qtyDelta: -1, unitCostMmk: 1600 }),
  ];
  assert.equal(
    getHistoricalUnitCostMmk('POS-1042', 'product-1', 'variant-1', entries),
    1200,
  );
});

test('does not mix costs from another order, product, variant, or non-sale entry', () => {
  const entries = [
    sale({ referenceId: 'POS-1043', unitCostMmk: 900 }),
    sale({ productId: 'product-2', unitCostMmk: 800 }),
    sale({ variantId: 'variant-2', unitCostMmk: 700 }),
    sale({ type: 'purchase_in', unitCostMmk: 600 }),
  ];
  assert.equal(
    getHistoricalUnitCostMmk('POS-1042', 'product-1', 'variant-1', entries),
    null,
  );
});

test('returns null when a sale ledger row has no valid cost snapshot', () => {
  assert.equal(
    getHistoricalUnitCostMmk(
      'POS-1042',
      'product-1',
      'variant-1',
      [sale({ unitCostMmk: undefined })],
    ),
    null,
  );
});
