import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import {
  getStaffLeasePublicKeyFingerprint,
  signStaffSignInLease,
  type StaffSignInLeasePayload,
} from '../server/staff-signin-lease.ts';
import {
  installVerifiedOfflineStaffLease,
  reserveOfflineStaffSerial,
  type StaffSignInSqliteDatabase,
} from '../server/staff-signin-offline-cursor.ts';

const SCHEMA = fs.readFileSync(
  new URL('../db/staff-signin/003_offline_lease_cursor_sqlite.sql', import.meta.url),
  'utf8',
);
const NOW = 1_800_000_000_000;
const CIPHERTEXT = `v1.${'A'.repeat(16)}.${'B'.repeat(32)}.${'C'.repeat(22)}`;

function fixture(serialStart = 11, serialEnd = 20) {
  const serverPair = generateKeyPairSync('ed25519');
  const devicePair = generateKeyPairSync('ed25519');
  const serverPrivateKey = serverPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const serverPublicKey = serverPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const devicePublicKey = devicePair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const deviceFingerprint = getStaffLeasePublicKeyFingerprint(devicePublicKey);
  const payload: StaffSignInLeasePayload = {
    version: 1,
    leaseId: '123e4567-e89b-42d3-a456-426614174000',
    tenantId: 'tenant-test',
    deviceId: 'device-test',
    devicePublicKeyFingerprint: deviceFingerprint,
    signingKeyFingerprint: getStaffLeasePublicKeyFingerprint(serverPublicKey),
    serialStart,
    serialEnd,
    issuedAtMs: NOW - 1_000,
    expiresAtMs: NOW + 60_000,
    formatVersion: 'staff-signin-id-10char-v1',
    idempotencyKey: 'lease-issue-request-001',
  };
  const envelope = signStaffSignInLease(payload, serverPrivateKey);
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const adapter = db as unknown as StaffSignInSqliteDatabase;
  const device = {
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    devicePublicKeyFingerprint: deviceFingerprint,
  };
  installVerifiedOfflineStaffLease(adapter, envelope, serverPublicKey, device, NOW);
  return { db, adapter, serverPublicKey, device, leaseId: payload.leaseId };
}

function reservation(
  fixtureData: ReturnType<typeof fixture>,
  overrides: Partial<Parameters<typeof reserveOfflineStaffSerial>[1]> = {},
) {
  return {
    ...fixtureData.device,
    leaseId: fixtureData.leaseId,
    requestId: 'request-001',
    localStaffRef: 'local-staff-001',
    pendingStaffPayloadCiphertext: CIPHERTEXT,
    reservationId: 'reservation-001',
    nowMs: NOW + 1_000,
    ...overrides,
  };
}

test('offline cursor uses node:sqlite BEGIN IMMEDIATE and returns the same serial on exact retry', () => {
  const f = fixture();
  try {
    const input = reservation(f);
    const first = reserveOfflineStaffSerial(f.adapter, input, f.serverPublicKey);
    const retry = reserveOfflineStaffSerial(f.adapter, input, f.serverPublicKey);
    assert.equal(first.serialNumber, 11);
    assert.deepEqual(retry, first);
    assert.equal(Number(f.db.prepare('SELECT COUNT(*) AS count FROM staff_signin_offline_reservations').get()?.count), 1);
    assert.equal(Number(f.db.prepare('SELECT next_serial FROM staff_signin_offline_leases').get()?.next_serial), 12);
  } finally {
    f.db.close();
  }
});

test('offline cursor recovers an exact committed retry after device clock rollback but blocks new allocation', () => {
  const f = fixture();
  try {
    const input = reservation(f, { nowMs: NOW + 2_000 });
    const first = reserveOfflineStaffSerial(f.adapter, input, f.serverPublicKey);
    const retry = reserveOfflineStaffSerial(f.adapter, {
      ...input,
      nowMs: NOW + 1_000,
    }, f.serverPublicKey);
    assert.deepEqual(retry, first);

    assert.throws(
      () => reserveOfflineStaffSerial(f.adapter, reservation(f, {
        requestId: 'request-after-clock-rollback',
        reservationId: 'reservation-after-clock-rollback',
        localStaffRef: 'local-staff-after-clock-rollback',
        nowMs: NOW + 1_000,
      }), f.serverPublicKey),
      /Device clock moved backwards/u,
    );
    assert.equal(Number(f.db.prepare('SELECT next_serial FROM staff_signin_offline_leases').get()?.next_serial), 12);
    assert.equal(Number(f.db.prepare('SELECT COUNT(*) AS count FROM staff_signin_offline_reservations').get()?.count), 1);
    assert.equal(
      Number(f.db.prepare('SELECT max_observed_at_ms FROM staff_signin_device_clock_guard').get()?.max_observed_at_ms),
      NOW + 2_000,
    );
  } finally {
    f.db.close();
  }
});

test('offline cursor rolls back serial advancement when reservation insert fails', () => {
  const f = fixture();
  try {
    reserveOfflineStaffSerial(f.adapter, reservation(f), f.serverPublicKey);
    assert.throws(
      () => reserveOfflineStaffSerial(f.adapter, reservation(f, {
        requestId: 'request-002',
        localStaffRef: 'local-staff-002',
      }), f.serverPublicKey),
      /UNIQUE constraint failed/u,
    );
    assert.equal(Number(f.db.prepare('SELECT next_serial FROM staff_signin_offline_leases').get()?.next_serial), 12);
    assert.equal(Number(f.db.prepare('SELECT COUNT(*) AS count FROM staff_signin_offline_reservations').get()?.count), 1);
  } finally {
    f.db.close();
  }
});

test('offline cursor refuses a request ID rebound to a different reservation ID', () => {
  const f = fixture();
  try {
    reserveOfflineStaffSerial(f.adapter, reservation(f), f.serverPublicKey);
    assert.throws(
      () => reserveOfflineStaffSerial(f.adapter, reservation(f, {
        reservationId: 'reservation-different',
      }), f.serverPublicKey),
      /already bound to different data/u,
    );
    assert.equal(Number(f.db.prepare('SELECT next_serial FROM staff_signin_offline_leases').get()?.next_serial), 12);
    assert.equal(Number(f.db.prepare('SELECT COUNT(*) AS count FROM staff_signin_offline_reservations').get()?.count), 1);
  } finally {
    f.db.close();
  }
});

test('offline cursor refuses a request ID rebound to different ciphertext', () => {
  const f = fixture();
  try {
    reserveOfflineStaffSerial(f.adapter, reservation(f), f.serverPublicKey);
    assert.throws(
      () => reserveOfflineStaffSerial(f.adapter, reservation(f, {
        pendingStaffPayloadCiphertext: `v1.${'D'.repeat(16)}.${'E'.repeat(32)}.${'F'.repeat(22)}`,
      }), f.serverPublicKey),
      /already bound to different data/u,
    );
    assert.equal(Number(f.db.prepare('SELECT next_serial FROM staff_signin_offline_leases').get()?.next_serial), 12);
  } finally {
    f.db.close();
  }
});

test('offline cursor fails closed after the signed serial range is exhausted', () => {
  const f = fixture(11, 11);
  try {
    const first = reserveOfflineStaffSerial(f.adapter, reservation(f), f.serverPublicKey);
    assert.equal(first.serialNumber, 11);
    assert.throws(
      () => reserveOfflineStaffSerial(f.adapter, reservation(f, {
        requestId: 'request-002',
        reservationId: 'reservation-002',
        localStaffRef: 'local-staff-002',
      }), f.serverPublicKey),
      /No active offline lease|exhausted/u,
    );
    const lease = f.db.prepare('SELECT next_serial, state FROM staff_signin_offline_leases').get();
    assert.equal(Number(lease?.next_serial), 12);
    assert.equal(lease?.state, 'exhausted');
  } finally {
    f.db.close();
  }
});
