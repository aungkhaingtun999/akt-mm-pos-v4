import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesCashierSalesFilter, resolveCashierSalesFilter } from '../src/lib/cashier-sales.ts';

const order = (cashierId?: string, cashierName?: string) => ({ cashierId, cashierName });

test('cashier report is locked to authenticated cashier ID even when all cashiers was selected', () => {
  const filter = resolveCashierSalesFilter('cashier', 'stf_kyaw', 'all');
  assert.equal(filter, 'stf_kyaw');
  assert.equal(matchesCashierSalesFilter(order('stf_kyaw', 'ကျော်ဇင်လတ်'), filter), true);
  assert.equal(matchesCashierSalesFilter(order('stf_other', 'ကျော်ဇင်လတ်'), filter), false);
});

test('same-name staff are never conflated by display name', () => {
  const filter = resolveCashierSalesFilter('cashier', 'stf_kyaw', 'legacy-name:ကျော်ဇင်လတ်');
  assert.equal(filter, 'stf_kyaw');
  assert.equal(matchesCashierSalesFilter(order('stf_other', 'ကျော်ဇင်လတ်'), filter), false);
});

test('legacy orders without cashier IDs are not guessed into a cashier account', () => {
  const filter = resolveCashierSalesFilter('cashier', 'stf_kyaw', 'all');
  assert.equal(matchesCashierSalesFilter(order(undefined, 'ကျော်ဇင်လတ်'), filter), false);
  assert.equal(matchesCashierSalesFilter(order(), filter), false);
  assert.equal(matchesCashierSalesFilter(order(undefined, 'ကျော်ဇင်လတ်'), 'legacy-name:ကျော်ဇင်လတ်'), true);
  assert.equal(matchesCashierSalesFilter(order(), 'unassigned'), true);
});

test('manager and owner may select one cashier or all cashiers', () => {
  assert.equal(resolveCashierSalesFilter('manager', 'stf_mgr', 'stf_kyaw'), 'stf_kyaw');
  assert.equal(resolveCashierSalesFilter('store_owner', 'stf_owner', 'all'), 'all');
  assert.equal(matchesCashierSalesFilter(order('stf_kyaw', 'ကျော်ဇင်လတ်'), 'stf_kyaw'), true);
  assert.equal(matchesCashierSalesFilter(order('stf_other', 'Other'), 'stf_kyaw'), false);
});
