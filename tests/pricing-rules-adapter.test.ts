import assert from 'node:assert/strict';
import test from 'node:test';
import type { PricingRule } from '../src/types/pos.ts';
import { calculatePriceFromRules } from '../src/core/pricing-rules.ts';

const base: PricingRule = {
  id: 'promo-1', tenantId: 'tenant-a', productId: 'product-a', variantId: 'variant-a',
  kind: 'promotion', version: 1, unitPriceMmk: 900, status: 'approved',
  effectiveFrom: '2026-12-01T00:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
};

function calculate(rules: PricingRule[], overrides: Partial<Parameters<typeof calculatePriceFromRules>[0]> = {}) {
  return calculatePriceFromRules({
    rules, tenantId: 'tenant-a', productId: 'product-a', variantId: 'variant-a',
    retailPriceMmk: 1000, quantity: 1, asOf: '2026-12-15T00:00:00.000Z',
    ...overrides,
  });
}

test('persisted pending, rejected, expired and cross-tenant rules cannot affect price', () => {
  const result = calculate([
    base,
    { ...base, id: 'pending', unitPriceMmk: 100, status: 'pending' },
    { ...base, id: 'rejected', unitPriceMmk: 200, status: 'rejected' },
    { ...base, id: 'expired', unitPriceMmk: 300, effectiveTo: '2026-12-10T00:00:00.000Z' },
    { ...base, id: 'other-tenant', tenantId: 'tenant-b', unitPriceMmk: 400 },
    { ...base, id: 'future', unitPriceMmk: 500, effectiveFrom: '2026-12-20T00:00:00.000Z' },
  ]);
  assert.equal(result.source, 'promotion');
  assert.equal(result.unitPriceMmk, 900);
  assert.equal(result.appliedRuleId, 'promo-1');
});

test('customer special applies only to the selected customer and wins over promotion', () => {
  const special: PricingRule = {
    ...base, id: 'special-1', kind: 'customer_special', customerId: 'customer-a', unitPriceMmk: 850,
  };
  assert.equal(calculate([base, special], { customerId: 'customer-a' }).appliedRuleId, 'special-1');
  assert.equal(calculate([base, special], { customerId: 'customer-b' }).appliedRuleId, 'promo-1');
  assert.equal(calculate([special]).source, 'retail');
});

test('highest eligible wholesale tier is delegated to the shared pricing core', () => {
  const six: PricingRule = { ...base, id: 'wholesale-6', kind: 'wholesale', minQuantity: 6, unitPriceMmk: 950 };
  const twelve: PricingRule = { ...base, id: 'wholesale-12', kind: 'wholesale', minQuantity: 12, unitPriceMmk: 900 };
  const result = calculate([six, twelve], { quantity: 12 });
  assert.equal(result.source, 'wholesale');
  assert.equal(result.appliedRuleId, 'wholesale-12');
  assert.equal(result.unitPriceMmk, 900);
});

test('highest effective minimum price is enforced', () => {
  const min1: PricingRule = { ...base, id: 'min-1', kind: 'minimum', minimumSellingPriceMmk: 800 };
  const min2: PricingRule = { ...base, id: 'min-2', kind: 'minimum', minimumSellingPriceMmk: 950 };
  assert.throws(() => calculate([base, min1, min2]), /below the minimum selling price/);
  assert.equal(calculate([min1, min2]).minimumSellingPriceMmk, 950);
});

test('latest effective start wins for overlapping promotions', () => {
  const later: PricingRule = {
    ...base, id: 'promo-later', version: 2, unitPriceMmk: 875,
    effectiveFrom: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
  };
  assert.equal(calculate([base, later]).appliedRuleId, 'promo-later');
});
