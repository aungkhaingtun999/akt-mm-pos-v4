import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acknowledgeOutboxEntry,
  createOutboxEntry,
  markOutboxAttempt,
  returnOutboxEntryToPending,
  validateSyncEvent,
  type SyncEvent,
} from '../src/lib/offline-sync-contract.ts';

const event: SyncEvent<{ totalMmk: number }> = {
  eventId: '123e4567-e89b-42d3-a456-426614174000',
  tenantId: 'tenant-a',
  deviceId: 'device-a',
  actorId: 'staff-a',
  aggregateType: 'order',
  aggregateId: 'order-a',
  operation: 'create',
  baseRevision: 10,
  occurredAt: '2026-12-21T10:00:00.000Z',
  schemaVersion: 1,
  payload: { totalMmk: 1200 },
};

test('creates a pending tenant-scoped outbox entry without changing the source event', () => {
  const entry = createOutboxEntry(event);
  assert.equal(entry.status, 'pending');
  assert.equal(entry.attempts, 0);
  assert.equal(entry.event.tenantId, 'tenant-a');
  assert.notEqual(entry.event, event);
  assert.deepEqual(entry.event, event);
});

test('validates event identity, tenant/device/actor scope, revision and timestamp', () => {
  assert.doesNotThrow(() => validateSyncEvent(event));
  assert.throws(() => validateSyncEvent({ ...event, eventId: 'not-a-uuid' }), /UUID/u);
  assert.throws(() => validateSyncEvent({ ...event, tenantId: ' ' }), /Tenant ID/u);
  assert.throws(() => validateSyncEvent({ ...event, deviceId: '' }), /Device ID/u);
  assert.throws(() => validateSyncEvent({ ...event, actorId: '' }), /Actor ID/u);
  assert.throws(() => validateSyncEvent({ ...event, baseRevision: -1 }), /Base revision/u);
  assert.throws(() => validateSyncEvent({ ...event, occurredAt: 'invalid' }), /timestamp/u);
  assert.throws(() => validateSyncEvent({ ...event, schemaVersion: 2 }), /schema version/u);
});

test('records a send attempt and safely returns a failed attempt to pending', () => {
  const pending = createOutboxEntry(event);
  const inFlight = markOutboxAttempt(pending, '2026-12-21T10:01:00.000Z');
  assert.equal(inFlight.status, 'in_flight');
  assert.equal(inFlight.attempts, 1);
  assert.equal(returnOutboxEntryToPending(inFlight).status, 'pending');
});

test('acknowledges only a matching tenant event with an advanced cloud revision', () => {
  const entry = markOutboxAttempt(createOutboxEntry(event), '2026-12-21T10:01:00.000Z');
  const receipt = { eventId: event.eventId, tenantId: event.tenantId, acceptedRevision: 11 };
  const acknowledged = acknowledgeOutboxEntry(entry, receipt);
  assert.equal(acknowledged.status, 'acknowledged');
  assert.equal(acknowledged.acknowledgedRevision, 11);
  assert.equal(acknowledgeOutboxEntry(acknowledged, receipt), acknowledged);
  assert.throws(() => acknowledgeOutboxEntry(entry, { ...receipt, tenantId: 'tenant-b' }), /does not match/u);
  assert.throws(() => acknowledgeOutboxEntry(entry, { ...receipt, acceptedRevision: 10 }), /advance/u);
});

test('prevents acknowledged events from being resent or reset', () => {
  const entry = createOutboxEntry(event);
  const acknowledged = acknowledgeOutboxEntry(entry, {
    eventId: event.eventId,
    tenantId: event.tenantId,
    acceptedRevision: 11,
  });
  assert.throws(() => markOutboxAttempt(acknowledged, '2026-12-21T10:02:00.000Z'), /cannot be sent/u);
  assert.throws(() => returnOutboxEntryToPending(acknowledged), /cannot return/u);
  assert.throws(() => acknowledgeOutboxEntry(acknowledged, {
    eventId: event.eventId,
    tenantId: event.tenantId,
    acceptedRevision: 12,
  }), /Conflicting acknowledgement/u);
});
