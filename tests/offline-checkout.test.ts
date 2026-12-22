import assert from 'node:assert/strict';
import test from 'node:test';
import { createPendingOfflineCheckoutEvent } from '../src/lib/offline-checkout.ts';
import type { OfflineCheckoutRequest } from '../src/lib/offline-checkout.ts';
import type { TenantDatabaseIdentity } from '../src/lib/tenant-device-identity.ts';

const identity: TenantDatabaseIdentity = {
  tenantId: 'tenant-a',
  actorId: 'staff-a',
  deviceId: '123e4567-e89b-42d3-a456-426614174000',
  databaseFileName: 'tenant-a-device-a.sqlite3',
};
const request: OfflineCheckoutRequest = {
  checkoutRequestId: '123e4567-e89b-42d3-a456-426614174001',
  tenantId: 'tenant-a',
  customerName: 'Walk-in Customer',
  paymentMethod: 'cash',
  discountMmk: 0,
  items: [{ productId: 'product-a', variantId: 'variant-a', quantity: 2, modifiers: [] }],
};
const createdAt = '2026-12-22T04:00:00.000Z';

test('creates a tenant/actor/device-scoped pending order outbox event', () => {
  const event = createPendingOfflineCheckoutEvent(identity, request, createdAt);
  assert.equal(event.eventId, request.checkoutRequestId);
  assert.equal(event.aggregateType, 'order');
  assert.equal(event.aggregateId, request.checkoutRequestId);
  assert.equal(event.operation, 'create');
  assert.equal(event.baseRevision, 0);
  assert.deepEqual(event.payload, {
    kind: 'pending_offline_checkout',
    status: 'pending_sync',
    checkoutRequestId: request.checkoutRequestId,
    tenantId: identity.tenantId,
    actorId: identity.actorId,
    deviceId: identity.deviceId,
    createdAt,
    request,
  });
  assert.equal('totalMmk' in event.payload, false, 'local intent must not claim an authoritative total');
  assert.equal('completedAt' in event.payload, false, 'local intent must not claim completion');
});

test('rejects cross-tenant checkout requests', () => {
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, { ...request, tenantId: 'tenant-b' }, createdAt),
    /does not match/,
  );
});

test('rejects empty carts and invalid quantities', () => {
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, { ...request, items: [] }, createdAt),
    /empty cart/,
  );
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, {
      ...request,
      items: [{ productId: 'product-a', variantId: 'variant-a', quantity: 1.5, modifiers: [] }],
    }, createdAt),
    /positive whole numbers/,
  );
});

test('rejects invalid amounts and unsupported payment methods', () => {
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, { ...request, discountMmk: -1 }, createdAt),
    /non-negative/,
  );
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, { ...request, paymentMethod: 'crypto' as never }, createdAt),
    /Unsupported checkout payment method/,
  );
});

test('retries retain the same checkout and event identity', () => {
  const first = createPendingOfflineCheckoutEvent(identity, request, createdAt);
  const retry = createPendingOfflineCheckoutEvent(identity, request, createdAt);
  assert.equal(retry.eventId, first.eventId);
  assert.equal(retry.aggregateId, first.aggregateId);
  assert.deepEqual(retry.payload, first.payload);
});

test('rejects malformed request IDs and mismatched modifiers', () => {
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, { ...request, checkoutRequestId: 'bad-id' }, createdAt),
    /must be a UUID/,
  );
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, {
      ...request,
      items: [{ productId: 'product-a', variantId: 'variant-a', quantity: 1, modifiers: [{ groupName: 'Size', optionLabel: 'Large', extraMmk: Number.NaN }] }],
    }, createdAt),
    /modifiers are invalid/,
  );
});
