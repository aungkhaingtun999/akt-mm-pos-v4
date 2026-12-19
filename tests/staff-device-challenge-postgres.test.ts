import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PostgresStaffDeviceChallengeStore,
  type StaffChallengeQueryable,
} from '../server/staff-device-challenge-postgres.ts';
import type { StaffDeviceChallengeConsumption } from '../server/staff-signin-lease.ts';

const challenge: StaffDeviceChallengeConsumption = {
  challengeId: '123e4567-e89b-42d3-a456-426614174001',
  nonce: 'A'.repeat(43),
  leaseId: '123e4567-e89b-42d3-a456-426614174000',
  tenantId: 'tenant-test-a',
  deviceId: 'device-installation-a',
  requestId: 'staff-create-request-001',
  devicePublicKeyFingerprint: 'a'.repeat(64),
  consumedAtMs: 1_800_000_060_000,
};

test('PostgreSQL adapter uses one conditional UPDATE with every binding and persisted expiry', async () => {
  let statement = '';
  let values: readonly unknown[] = [];
  const database: StaffChallengeQueryable = {
    async query<Row>(text: string, params: readonly unknown[] = []) {
      statement = text;
      values = params;
      return { rows: [{ challenge_id: challenge.challengeId }] as Row[] };
    },
  };
  const store = new PostgresStaffDeviceChallengeStore(database);

  assert.equal(await store.consumeOnce(challenge), true);
  assert.match(statement, /UPDATE staff_device_challenges/u);
  assert.match(statement, /challenge_id = \$1::uuid/u);
  assert.match(statement, /nonce = \$2/u);
  assert.match(statement, /lease_id = \$3::uuid/u);
  assert.match(statement, /tenant_id = \$4/u);
  assert.match(statement, /device_id = \$5/u);
  assert.match(statement, /request_id = \$6/u);
  assert.match(statement, /device_public_key_fingerprint = \$7/u);
  assert.match(statement, /issued_at <= \$8::timestamptz/u);
  assert.match(statement, /expires_at > \$8::timestamptz/u);
  assert.match(statement, /consumed_at IS NULL/u);
  assert.match(statement, /RETURNING challenge_id/u);
  assert.equal(values.length, 8);
  assert.deepEqual(values.slice(0, 7), [
    challenge.challengeId,
    challenge.nonce,
    challenge.leaseId,
    challenge.tenantId,
    challenge.deviceId,
    challenge.requestId,
    challenge.devicePublicKeyFingerprint,
  ]);
  assert.equal(values[7], new Date(challenge.consumedAtMs).toISOString());
});

test('PostgreSQL adapter rejects an already consumed, expired, or mismatched challenge result', async () => {
  const database: StaffChallengeQueryable = {
    async query<Row>() {
      return { rows: [] as Row[] };
    },
  };
  const store = new PostgresStaffDeviceChallengeStore(database);
  assert.equal(await store.consumeOnce(challenge), false);
});

test('PostgreSQL adapter does not query for an invalid consumption timestamp', async () => {
  let queryCount = 0;
  const database: StaffChallengeQueryable = {
    async query<Row>() {
      queryCount += 1;
      return { rows: [{ challenge_id: challenge.challengeId }] as Row[] };
    },
  };
  const store = new PostgresStaffDeviceChallengeStore(database);

  assert.equal(await store.consumeOnce({ ...challenge, consumedAtMs: Number.NaN }), false);
  assert.equal(await store.consumeOnce({ ...challenge, consumedAtMs: -1 }), false);
  assert.equal(queryCount, 0);
});
