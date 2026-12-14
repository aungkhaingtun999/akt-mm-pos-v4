import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCheckoutReplay } from '../server/checkout-idempotency.ts';
import type { Order } from '../src/types/pos.ts';

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord_1',
    checkoutRequestId: '123e4567-e89b-42d3-a456-426614174000',
    checkoutRequestFingerprint: 'fingerprint-a',
    displayId: 'POS-1042',
    tenantId: 'tenant-a',
    salesChannelId: 'channel-a',
    customerName: 'Walk-in Customer',
    businessMode: 'retail',
    status: 'completed',
    paymentMethod: 'cash',
    subtotalMmk: 1000,
    discountMmk: 0,
    taxMmk: 0,
    totalMmk: 1000,
    items: [],
    createdAt: '2026-12-14T00:00:00.000Z',
    ...overrides,
  };
}

test('same tenant, request ID and fingerprint replay the original order', () => {
  const order = makeOrder();
  const result = resolveCheckoutReplay([order], 'tenant-a', order.checkoutRequestId!, 'fingerprint-a');
  assert.equal(result.kind, 'replay');
  if (result.kind === 'replay') assert.equal(result.order.id, order.id);
});

test('same request ID with changed checkout details is rejected as conflict', () => {
  const order = makeOrder();
  const result = resolveCheckoutReplay([order], 'tenant-a', order.checkoutRequestId!, 'fingerprint-b');
  assert.equal(result.kind, 'conflict');
});

test('request IDs are isolated by tenant', () => {
  const order = makeOrder();
  const result = resolveCheckoutReplay([order], 'tenant-b', order.checkoutRequestId!, 'fingerprint-a');
  assert.equal(result.kind, 'none');
});

test('unknown request ID proceeds as a new checkout', () => {
  const result = resolveCheckoutReplay([makeOrder()], 'tenant-a', '123e4567-e89b-42d3-a456-426614174001', 'fingerprint-a');
  assert.equal(result.kind, 'none');
});
