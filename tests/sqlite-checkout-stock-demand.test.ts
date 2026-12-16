import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateStockDemand,
  type StockDemandLine,
} from '../server/sqlite-checkout-stock-demand.ts';

function line(overrides: Partial<StockDemandLine> = {}): StockDemandLine {
  return {
    tenantId: 'tenant-a',
    locationId: 'main',
    productId: 'product-a',
    variantId: 'variant-a',
    quantity: 1,
    ...overrides,
  };
}

test('duplicate cart lines aggregate before stock availability is checked', () => {
  const result = aggregateStockDemand([
    line({ quantity: 2 }),
    line({ quantity: 3 }),
    line({ quantity: 4, productId: 'product-b' }),
  ]);

  assert.deepEqual(result, [
    {
      tenantId: 'tenant-a',
      locationId: 'main',
      productId: 'product-a',
      variantId: 'variant-a',
      quantity: 5,
    },
    {
      tenantId: 'tenant-a',
      locationId: 'main',
      productId: 'product-b',
      variantId: 'variant-a',
      quantity: 4,
    },
  ]);
});

test('demand is never combined across tenant, branch, product, or variant boundaries', () => {
  const result = aggregateStockDemand([
    line({ quantity: 2 }),
    line({ quantity: 3, tenantId: 'tenant-b' }),
    line({ quantity: 4, locationId: 'branch-2' }),
    line({ quantity: 5, variantId: 'variant-b' }),
  ]);

  assert.equal(result.length, 4);
  assert.deepEqual(result.map((item) => item.quantity), [2, 3, 4, 5]);
});

test('empty carts and invalid identifiers or quantities are rejected', () => {
  assert.throws(() => aggregateStockDemand([]), /At least one/);
  assert.throws(() => aggregateStockDemand([line({ tenantId: ' ' })]), /Tenant ID/);
  assert.throws(() => aggregateStockDemand([line({ quantity: 0 })]), /positive safe integer/);
  assert.throws(() => aggregateStockDemand([line({ quantity: 1.5 })]), /positive safe integer/);
});

test('aggregate quantity overflow is rejected', () => {
  assert.throws(
    () => aggregateStockDemand([
      line({ quantity: Number.MAX_SAFE_INTEGER }),
      line({ quantity: 1 }),
    ]),
    /safe integer range/,
  );
});
