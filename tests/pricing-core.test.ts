import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateUnitPrice, roundMmk } from '../src/core/pricing.ts';

const approvedTier = {
  id: 'wholesale-12',
  version: 2,
  minQuantity: 12,
  unitPriceMmk: '900.125',
  status: 'approved' as const,
};

test('retail price is the default when no eligible rule exists', () => {
  assert.deepEqual(calculateUnitPrice({
    retailPriceMmk: '1000.00', quantity: 1, asOf: '2026-12-15T00:00:00.000Z',
  }), { unitPriceMmk: 1000, source: 'retail', quantity: 1 });
});

test('customer special price has highest precedence', () => {
  const result = calculateUnitPrice({
    retailPriceMmk: 1000, customerSpecialPrice: { id: 'special-1', version: 4, unitPriceMmk: '850.50', status: 'approved' }, quantity: 20,
    asOf: '2026-12-15T00:00:00.000Z',
    promotion: { id: 'promo', version: 1, unitPriceMmk: 800, status: 'approved', effectiveFrom: '2026-01-01' },
    wholesaleTiers: [approvedTier],
  });
  assert.equal(result.source, 'customer_special');
  assert.equal(result.unitPriceMmk, 850.5);
  assert.equal(result.appliedRuleId, 'special-1');
});

test('approved effective promotion takes precedence over wholesale', () => {
  const result = calculateUnitPrice({
    retailPriceMmk: 1000, quantity: 24, asOf: '2026-12-15',
    promotion: { id: 'promo-1', version: 3, unitPriceMmk: '875.555', status: 'approved', effectiveFrom: '2026-12-01' },
    wholesaleTiers: [approvedTier],
  });
  assert.equal(result.source, 'promotion');
  assert.equal(result.unitPriceMmk, 875.56);
  assert.equal(result.appliedRuleVersion, 3);
});

test('pending or expired promotion is ignored', () => {
  const result = calculateUnitPrice({
    retailPriceMmk: 1000, quantity: 1, asOf: '2026-12-15',
    promotion: { id: 'promo-pending', version: 1, unitPriceMmk: 700, status: 'pending', effectiveFrom: '2026-01-01' },
  });
  assert.equal(result.source, 'retail');
});

test('highest eligible approved wholesale quantity tier wins', () => {
  const result = calculateUnitPrice({
    retailPriceMmk: 1000, quantity: 24, asOf: '2026-12-15',
    wholesaleTiers: [
      { ...approvedTier, minQuantity: 6, unitPriceMmk: 950 },
      { ...approvedTier, minQuantity: 12, unitPriceMmk: '900.125' },
      { ...approvedTier, id: 'tier-24', minQuantity: 24, unitPriceMmk: 850 },
      { ...approvedTier, id: 'pending-tier', minQuantity: 30, unitPriceMmk: 700, status: 'pending' },
    ],
  });
  assert.equal(result.source, 'wholesale');
  assert.equal(result.unitPriceMmk, 850);
  assert.equal(result.appliedRuleId, 'tier-24');
});

test('minimum selling price blocks a lower selected price', () => {
  assert.throws(() => calculateUnitPrice({
    retailPriceMmk: 1000, customerSpecialPrice: { id: 'special-1', version: 1, unitPriceMmk: 800, status: 'approved' }, minimumSellingPriceMmk: 850,
    quantity: 1, asOf: '2026-12-15',
  }), /below the minimum selling price/);
});

test('MMK rounding uses half-up at two decimal places', () => {
  assert.equal(roundMmk('511.875'), 511.88);
  assert.equal(roundMmk('1.004'), 1);
  assert.equal(roundMmk('1.005'), 1.01);
});

test('invalid quantity, money, and effective rule dates are rejected', () => {
  assert.throws(() => calculateUnitPrice({ retailPriceMmk: 100, quantity: 0, asOf: '2026-12-15' }), /positive safe integer/);
  assert.throws(() => calculateUnitPrice({ retailPriceMmk: 'not-money', quantity: 1, asOf: '2026-12-15' }), /valid monetary value/);
  assert.throws(() => calculateUnitPrice({
    retailPriceMmk: 1000, quantity: 1, asOf: '2026-12-15',
    promotion: { id: 'bad-date', version: 1, unitPriceMmk: 900, status: 'approved', effectiveFrom: 'not-a-date' },
  }), /effectiveFrom must be a valid date/);
  assert.throws(() => calculateUnitPrice({
    retailPriceMmk: 1000, quantity: 1, asOf: '2026-12-15',
    promotion: { id: 'bad-range', version: 1, unitPriceMmk: 900, status: 'approved', effectiveFrom: '2026-12-16', effectiveTo: '2026-12-15' },
  }), /effectiveTo cannot be earlier/);
});
