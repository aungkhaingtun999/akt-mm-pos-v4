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

test('preserves the checkout-time shift identity, including an explicit no-shift snapshot', () => {
  const activeShiftEvent = createPendingOfflineCheckoutEvent(identity, {
    ...request,
    shiftId: 'shift-original',
  }, createdAt);
  assert.equal(activeShiftEvent.payload.request.shiftId, 'shift-original');

  const noShiftEvent = createPendingOfflineCheckoutEvent(identity, {
    ...request,
    shiftId: null,
  }, createdAt);
  assert.equal(noShiftEvent.payload.request.shiftId, null);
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


test('records a server conflict as metadata without changing the original checkout request', async () => {
  const { recordPendingOfflineCheckoutSyncError } = await import('../src/lib/offline-checkout.ts');
  const originalPayload = {
    kind: 'pending_offline_checkout',
    status: 'pending_sync',
    checkoutRequestId: request.checkoutRequestId,
    tenantId: identity.tenantId,
    actorId: identity.actorId,
    deviceId: identity.deviceId,
    createdAt,
    request,
  };
  const statements: Array<{ sql: string; params?: unknown[] }> = [];
  let selectCount = 0;
  const client = {
    exec: async (sql: string, params?: unknown[]) => { statements.push({ sql, params }); },
    select: async () => {
      selectCount += 1;
      if (selectCount === 1) return [{
        tenant_id: identity.tenantId, device_id: identity.deviceId, actor_id: identity.actorId,
        aggregate_type: 'order', aggregate_id: request.checkoutRequestId, operation: 'create', status: 'pending',
      }];
      return [{ payload_json: JSON.stringify(originalPayload) }];
    },
  } as never;
  await recordPendingOfflineCheckoutSyncError(client, identity, request.checkoutRequestId, {
    status: 409, message: 'Stock changed; review this checkout.',
  }, '2026-12-22T04:05:00.000Z');
  const update = statements.find((entry) => entry.sql.includes('UPDATE local_pending_records'));
  assert.ok(update);
  const updated = JSON.parse(String(update.params?.[0])) as Record<string, unknown>;
  assert.deepEqual(updated.request, request, 'the original checkout intent must remain byte-for-byte equivalent as data');
  assert.deepEqual(updated.lastSyncError, {
    status: 409,
    message: 'Stock changed; review this checkout.',
    detectedAt: '2026-12-22T04:05:00.000Z',
  });
  assert.equal(updated.status, 'pending_sync');
  assert.equal(statements.at(-1)?.sql, 'COMMIT');
});

test('does not attach sync errors to another actor or an already acknowledged checkout', async () => {
  const { recordPendingOfflineCheckoutSyncError } = await import('../src/lib/offline-checkout.ts');
  const statements: string[] = [];
  const client = {
    exec: async (sql: string) => { statements.push(sql); },
    select: async () => [{
      tenant_id: identity.tenantId, device_id: identity.deviceId, actor_id: 'other-staff',
      aggregate_type: 'order', aggregate_id: request.checkoutRequestId, operation: 'create', status: 'pending',
    }],
  } as never;
  await assert.rejects(
    recordPendingOfflineCheckoutSyncError(client, identity, request.checkoutRequestId, {
      status: 409, message: 'Conflict',
    }, createdAt),
    /authenticated actor\/device/,
  );
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.some((sql) => sql.includes('UPDATE local_pos_records')), false);
});


test('validates optional cashier-visible price snapshots without treating them as authoritative totals', () => {
  const event = createPendingOfflineCheckoutEvent(identity, {
    ...request,
    expectedTotalMmk: 1250,
    items: [{ ...request.items[0]!, expectedUnitPriceMmk: 625 }],
  }, createdAt);
  assert.equal(event.payload.request.expectedTotalMmk, 1250);
  assert.equal(event.payload.request.items[0]?.expectedUnitPriceMmk, 625);
  assert.equal('totalMmk' in event.payload, false);
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, { ...request, expectedTotalMmk: -1 }, createdAt),
    /Expected total must be a finite non-negative amount/,
  );
  assert.throws(
    () => createPendingOfflineCheckoutEvent(identity, {
      ...request,
      items: [{ ...request.items[0]!, expectedUnitPriceMmk: Number.NaN }],
    }, createdAt),
    /Expected unit price must be a finite non-negative amount/,
  );
});
