import type { Order } from '../src/types/pos.ts';

export type CheckoutReplayResult =
  | { kind: 'none' }
  | { kind: 'replay'; order: Order }
  | { kind: 'conflict' };

export function resolveCheckoutReplay(
  orders: Order[],
  tenantId: string,
  requestId: string,
  fingerprint: string,
): CheckoutReplayResult {
  const existing = orders.find(
    (order) => order.tenantId === tenantId && order.checkoutRequestId === requestId,
  );
  if (!existing) return { kind: 'none' };
  if (existing.checkoutRequestFingerprint !== fingerprint) return { kind: 'conflict' };
  return { kind: 'replay', order: existing };
}
