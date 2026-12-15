import type { Order, OperatorRole } from '../types/pos';

/** Cashiers are always scoped to their authenticated identity in the sales report. */
export function resolveCashierSalesFilter(role: OperatorRole, currentCashierId: string, selectedFilter: string): string {
  return role === 'cashier' ? currentCashierId.trim() : selectedFilter;
}

/** Match cashier IDs exactly; name matching is reserved for explicitly selected legacy rows. */
export function matchesCashierSalesFilter(order: Pick<Order, 'cashierId' | 'cashierName'>, filter: string): boolean {
  if (filter === 'all') return true;
  if (filter === 'unassigned') return !order.cashierId && !order.cashierName;
  if (filter.startsWith('legacy-name:')) {
    return !order.cashierId && order.cashierName === filter.slice('legacy-name:'.length);
  }
  return Boolean(filter) && order.cashierId === filter;
}
