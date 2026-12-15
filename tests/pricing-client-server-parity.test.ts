import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { calculatePriceFromRules } from '../src/core/pricing-rules.ts';
import type { PricingRule } from '../src/types/pos.ts';

const asOf = '2026-12-15T10:30:00.000Z';
const tenantId = 'ten_mingalar_mart';
const productId = 'prod_ret_1';
const variantId = 'var_ret_1a';

function approvedRule(overrides: Partial<PricingRule>): PricingRule {
  return {
    id: 'rule-parity-promo',
    tenantId,
    productId,
    variantId,
    kind: 'promotion',
    version: 1,
    unitPriceMmk: 8750.25,
    status: 'approved',
    effectiveFrom: '2026-12-15T00:00:00.000Z',
    createdAt: asOf,
    updatedAt: asOf,
    ...overrides,
  };
}

test('POS preview and server checkout both use the same shared persisted pricing adapter', () => {
  const root = process.cwd();
  const posTerminal = fs.readFileSync(path.join(root, 'src/components/PosTerminal.tsx'), 'utf8');
  const server = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');

  assert.match(posTerminal, /import\s*\{\s*calculatePriceFromRules\s*\}\s*from\s*['"]\.\.\/core\/pricing-rules['"]/);
  assert.match(posTerminal, /calculatePriceFromRules\s*\(/);
  assert.match(posTerminal, /import\s*\{\s*roundMmk\s*\}\s*from\s*['"]\.\.\/core\/pricing['"]/);
  assert.match(posTerminal, /roundMmk\(variant\.priceMmk\s*\+\s*modExtra\)/);
  assert.match(posTerminal, /roundMmk\(pricing\.unitPriceMmk\s*\+\s*modifierExtra\)/);
  assert.match(posTerminal, /roundMmk\(Math\.max\(0,\s*Number\(discountInput\)/);
  assert.match(server, /import\s*\{\s*calculatePriceFromRules\s*\}\s*from\s*['"]\.\/src\/core\/pricing-rules\.ts['"]/);
  assert.match(server, /calculatePriceFromRules\s*\(/);
  assert.match(app, /pricingRules=\{\(data\.pricingRules\s*\|\|\s*\[\]\)\.filter\(\(rule\)\s*=>\s*rule\.tenantId\s*===\s*activeTenant\.id\s*&&\s*rule\.status\s*===\s*['"]approved['"]\)\}/);
});

test('client preview and server checkout produce identical price snapshots for the same frozen request', () => {
  const rules: PricingRule[] = [
    approvedRule({ id: 'parity-promotion', kind: 'promotion', unitPriceMmk: 8750.25 }),
    approvedRule({ id: 'parity-wholesale', kind: 'wholesale', minQuantity: 5, unitPriceMmk: 8200 }),
    approvedRule({ id: 'parity-minimum', kind: 'minimum', minimumSellingPriceMmk: 7800 }),
    approvedRule({ id: 'parity-customer', kind: 'customer_special', customerId: 'cus_parity', unitPriceMmk: 7900 }),
  ];
  const request = {
    tenantId,
    productId,
    variantId,
    customerId: 'cus_parity',
    retailPriceMmk: 10000,
    quantity: 5,
    asOf,
  };

  // POS preview and server checkout import the same pure adapter. JSON cloning
  // represents the serialized rule snapshot crossing the client/server boundary.
  const clientPreview = calculatePriceFromRules({ ...request, rules });
  const serverCheckout = calculatePriceFromRules({
    ...request,
    rules: JSON.parse(JSON.stringify(rules)) as PricingRule[],
  });

  assert.deepEqual(clientPreview, serverCheckout);
  assert.deepEqual(clientPreview, {
    unitPriceMmk: 7900,
    minimumSellingPriceMmk: 7800,
    source: 'customer_special',
    appliedRuleId: 'parity-customer',
    appliedRuleVersion: 1,
    quantity: 5,
  });
});

test('pricing parity keeps retail fallback and minimum-price rejection consistent', () => {
  const rules: PricingRule[] = [
    approvedRule({ id: 'future-promotion', kind: 'promotion', unitPriceMmk: 1000, effectiveFrom: '2026-12-16T00:00:00.000Z' }),
    approvedRule({ id: 'expired-promotion', kind: 'promotion', unitPriceMmk: 1000, effectiveFrom: '2026-12-14T00:00:00.000Z', effectiveTo: '2026-12-14T23:59:59.999Z' }),
    approvedRule({ id: 'minimum-floor', kind: 'minimum', minimumSellingPriceMmk: 9000 }),
  ];
  const request = {
    rules,
    tenantId,
    productId,
    variantId,
    retailPriceMmk: 10000,
    quantity: 1,
    asOf,
  };

  const clientPreview = calculatePriceFromRules(request);
  const serverCheckout = calculatePriceFromRules({ ...request, rules: [...rules] });
  assert.deepEqual(clientPreview, serverCheckout);
  assert.equal(clientPreview.unitPriceMmk, 10000);
  assert.equal(clientPreview.source, 'retail');

  const belowMinimum = [
    ...rules,
    approvedRule({ id: 'active-low-promotion', kind: 'promotion', unitPriceMmk: 8500 }),
  ];
  assert.throws(
    () => calculatePriceFromRules({ ...request, rules: belowMinimum }),
    /below the minimum selling price/,
  );
});
