import test from 'node:test';
import assert from 'node:assert/strict';
import type { PricingRule } from '../src/types/pos.ts';
import {
  validatePricingRuleDraft,
  validatePricingRuleIdentity,
  validatePricingRuleVersion,
} from '../server/pricing-rule-guard.ts';

const base: PricingRule = {
  id: 'rule-1', tenantId: 'tenant-a', productId: 'product-1', variantId: 'variant-1',
  kind: 'promotion', version: 1, unitPriceMmk: 900, status: 'approved',
  effectiveFrom: '2026-12-15T00:00:00.000Z', createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

test('new rule must start at version 1 and updates must increment exactly once', () => {
  assert.equal(validatePricingRuleVersion(undefined, 'rule-1', 1), null);
  assert.match(validatePricingRuleVersion(undefined, 'rule-1', 2) || '', /version 1/);
  assert.equal(validatePricingRuleVersion(base, 'rule-1', 2), null);
  assert.match(validatePricingRuleVersion(base, 'rule-1', 3) || '', /stale/);
});

test('rule identity cannot be changed across versions', () => {
  assert.equal(validatePricingRuleIdentity(base, { productId: 'product-1', variantId: 'variant-1', kind: 'promotion' }), null);
  assert.match(validatePricingRuleIdentity(base, { productId: 'product-2', variantId: 'variant-1', kind: 'promotion' }) || '', /identity/);
  assert.match(validatePricingRuleIdentity(base, { productId: 'product-1', variantId: 'variant-1', kind: 'wholesale' }) || '', /identity/);
});

test('promotion requires a valid effective start and positive price', () => {
  assert.equal(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'promotion', productId: 'p', variantId: 'v', unitPriceMmk: 900, effectiveFrom: '2026-12-15T00:00:00Z' }), null);
  assert.match(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'promotion', productId: 'p', variantId: 'v', unitPriceMmk: 0, effectiveFrom: '2026-12-15T00:00:00Z' }) || '', /price/);
});

test('minimum rule accepts zero but rejects negative values', () => {
  assert.equal(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'minimum', productId: 'p', variantId: 'v', minimumSellingPriceMmk: 0, effectiveFrom: '2026-12-15T00:00:00Z' }), null);
  assert.match(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'minimum', productId: 'p', variantId: 'v', minimumSellingPriceMmk: -1, effectiveFrom: '2026-12-15T00:00:00Z' }) || '', /price/);
});

test('wholesale and customer special rules require their respective selectors', () => {
  assert.match(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'wholesale', productId: 'p', variantId: 'v', unitPriceMmk: 10, minQuantity: 0, effectiveFrom: '2026-12-15T00:00:00Z' }) || '', /quantity/);
  assert.match(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'customer_special', productId: 'p', variantId: 'v', unitPriceMmk: 10, effectiveFrom: '2026-12-15T00:00:00Z' }) || '', /customerId/);
});

test('effective end cannot precede effective start', () => {
  assert.match(validatePricingRuleDraft({ ruleId: 'r', version: 1, kind: 'promotion', productId: 'p', variantId: 'v', unitPriceMmk: 10, effectiveFrom: '2026-12-16T00:00:00Z', effectiveTo: '2026-12-15T00:00:00Z' }) || '', /dates/);
});


test('customer special and wholesale selector fields are immutable rule identity', () => {
  const special: PricingRule = { ...base, id: 'special-a', kind: 'customer_special', customerId: 'customer-a' };
  assert.equal(validatePricingRuleIdentity(special, {
    productId: 'product-1', variantId: 'variant-1', kind: 'customer_special', customerId: 'customer-a',
  }), null);
  assert.match(validatePricingRuleIdentity(special, {
    productId: 'product-1', variantId: 'variant-1', kind: 'customer_special', customerId: 'customer-b',
  }) || '', /identity/);

  const tier: PricingRule = { ...base, id: 'tier-6', kind: 'wholesale', minQuantity: 6 };
  assert.equal(validatePricingRuleIdentity(tier, {
    productId: 'product-1', variantId: 'variant-1', kind: 'wholesale', minQuantity: 6,
  }), null);
  assert.match(validatePricingRuleIdentity(tier, {
    productId: 'product-1', variantId: 'variant-1', kind: 'wholesale', minQuantity: 12,
  }) || '', /identity/);
});
