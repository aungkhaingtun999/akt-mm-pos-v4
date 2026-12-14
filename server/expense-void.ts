import type { ExpenseRecord, ShiftSession } from '../src/types/pos.ts';

export interface ExpenseVoidResult {
  cashReversed: boolean;
  shiftId?: string;
}

/**
 * Void an expense without deleting its financial history.
 * Only reverse cash from the exact originating shift while that shift is open.
 * Closed shifts remain immutable and require a separate, explicit reconciliation.
 */
export function voidExpense(
  expense: ExpenseRecord,
  shifts: ShiftSession[],
  actorName: string,
  reason: string,
  now: string,
): ExpenseVoidResult {
  const normalizedReason = reason.trim();
  if (!normalizedReason) throw new Error('A void reason is required.');
  if (expense.voidedAt) throw new Error('Expense has already been voided.');

  expense.voidedAt = now;
  expense.voidedBy = actorName;
  expense.voidReason = normalizedReason;

  if (!expense.paidFromCashDrawer || !expense.shiftId) {
    return { cashReversed: false };
  }

  const shift = shifts.find((item) => item.id === expense.shiftId && item.tenantId === expense.tenantId);
  if (!shift || shift.status !== 'open') return { cashReversed: false, shiftId: expense.shiftId };

  shift.expectedCashMmk += expense.amountMmk;
  return { cashReversed: true, shiftId: shift.id };
}
