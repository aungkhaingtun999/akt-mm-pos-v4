import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRefundUnitCostMmk } from '../server/refund-cost.ts';

test('refund restock uses immutable sale-time unit cost when available', () => {
  assert.equal(resolveRefundUnitCostMmk(7200.5, 10000), 7200.5);
});

test('legacy orders without cost snapshot fall back to current variant cost', () => {
  assert.equal(resolveRefundUnitCostMmk(undefined, 10000), 10000);
});

test('refund cost rejects invalid values', () => {
  assert.throws(() => resolveRefundUnitCostMmk(Number.NaN, 10000), /finite non-negative/);
  assert.throws(() => resolveRefundUnitCostMmk(undefined, -1), /finite non-negative/);
});
