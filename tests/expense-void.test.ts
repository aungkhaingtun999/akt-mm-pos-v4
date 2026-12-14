import assert from 'node:assert/strict';
import test from 'node:test';
import { voidExpense } from '../server/expense-void.ts';
import type { ExpenseRecord, ShiftSession } from '../src/types/pos.ts';

function expense(overrides: Partial<ExpenseRecord> = {}): ExpenseRecord {
  return {
    id: 'exp-1', tenantId: 'tenant-1', category: 'utilities', title: 'Electricity',
    amountMmk: 5000, paidFromCashDrawer: true, recordedBy: 'Owner',
    createdAt: '2026-12-14T08:00:00.000Z', shiftId: 'shift-1', ...overrides,
  };
}
function shift(overrides: Partial<ShiftSession> = {}): ShiftSession {
  return {
    id: 'shift-1', tenantId: 'tenant-1', cashierName: 'Cashier', status: 'open',
    openedAt: '2026-12-14T07:00:00.000Z', openingCashMmk: 10000,
    cashSalesMmk: 0, digitalSalesMmk: 0, expectedCashMmk: 5000, orderCount: 0,
    ...overrides,
  };
}

test('voids expense and restores cash to its exact originating open shift', () => {
  const e = expense();
  const s = shift();
  const result = voidExpense(e, [s], 'Owner', 'Entered twice', '2026-12-14T09:00:00.000Z');
  assert.equal(s.expectedCashMmk, 10000);
  assert.equal(result.cashReversed, true);
  assert.equal(e.voidedBy, 'Owner');
  assert.equal(e.voidReason, 'Entered twice');
});

test('does not change a closed shift when voiding an old expense', () => {
  const e = expense();
  const s = shift({ status: 'closed', actualCashMmk: 5000 });
  const result = voidExpense(e, [s], 'Owner', 'Wrong entry', '2026-12-14T09:00:00.000Z');
  assert.equal(s.expectedCashMmk, 5000);
  assert.equal(result.cashReversed, false);
});

test('does not change a different open shift', () => {
  const e = expense();
  const s = shift({ id: 'shift-2', expectedCashMmk: 7000 });
  const result = voidExpense(e, [s], 'Owner', 'Wrong entry', '2026-12-14T09:00:00.000Z');
  assert.equal(s.expectedCashMmk, 7000);
  assert.equal(result.cashReversed, false);
});

test('requires a reason and rejects repeated voids', () => {
  const e = expense();
  assert.throws(() => voidExpense(e, [shift()], 'Owner', '  ', '2026-12-14T09:00:00.000Z'), /reason is required/i);
  voidExpense(e, [shift()], 'Owner', 'Reason', '2026-12-14T09:00:00.000Z');
  assert.throws(() => voidExpense(e, [shift()], 'Owner', 'Again', '2026-12-14T10:00:00.000Z'), /already been voided/i);
});
