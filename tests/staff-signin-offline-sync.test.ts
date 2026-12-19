import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync } from 'node:crypto';

import {
  getStaffLeasePublicKeyFingerprint,
  signStaffSignInLease,
  type StaffSignInLeasePayload,
  signStaffOfflineReservationProof,
} from '../server/staff-signin-lease.ts';
import {
  reconcileOfflineStaffReservation,
  type StaffOfflineSyncDecision,
  type StaffOfflineSyncRepository,
  type StaffOfflineSyncRequest,
  type StaffOfflineDeviceKeyResolver,
} from '../server/staff-signin-offline-sync.ts';

function makeKeys() {
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function makeRequest(serverKeys: ReturnType<typeof makeKeys>, deviceKeys: ReturnType<typeof makeKeys>) {
  const deviceFingerprint = getStaffLeasePublicKeyFingerprint(deviceKeys.publicKey);
  const payload: StaffSignInLeasePayload = {
    version: 1,
    leaseId: '123e4567-e89b-42d3-a456-426614174000',
    tenantId: 'tenant-test-a',
    deviceId: 'device-test-a',
    devicePublicKeyFingerprint: deviceFingerprint,
    signingKeyFingerprint: getStaffLeasePublicKeyFingerprint(serverKeys.publicKey),
    serialStart: 11,
    serialEnd: 20,
    issuedAtMs: 1_800_000_000_000,
    expiresAtMs: 1_800_003_600_000,
    formatVersion: 'staff-signin-id-10char-v1',
    idempotencyKey: 'lease-request-test-a',
  };
  const lease = signStaffSignInLease(payload, serverKeys.privateKey);
  const pendingStaffPayloadCiphertext = `v1.${'A'.repeat(16)}.${'B'.repeat(64)}.${'C'.repeat(22)}`;
  const createdAtMs = payload.issuedAtMs + 10_000;
  const request: StaffOfflineSyncRequest = {
    requestId: 'offline-create-request-001',
    reservationId: 'reservation-test-001',
    leaseId: payload.leaseId,
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    devicePublicKeyFingerprint: deviceFingerprint,
    lease,
    deviceProof: signStaffOfflineReservationProof({
      version: 1,
      requestId: 'offline-create-request-001',
      reservationId: 'reservation-test-001',
      leaseId: payload.leaseId,
      tenantId: payload.tenantId,
      deviceId: payload.deviceId,
      devicePublicKeyFingerprint: deviceFingerprint,
      serialNumber: 11,
      localStaffRef: 'local-staff-test-001',
      payloadSha256: createHash('sha256').update(pendingStaffPayloadCiphertext).digest('hex'),
      createdAtMs,
    }, deviceKeys.privateKey),
    serialNumber: 11,
    localStaffRef: 'local-staff-test-001',
    pendingStaffPayloadCiphertext,
    createdAtMs,
  };
  return request;
}

function resolverFor(deviceKeys: ReturnType<typeof makeKeys>): StaffOfflineDeviceKeyResolver {
  return { async resolve() { return deviceKeys.publicKey; } };
}

class RecordingRepository implements StaffOfflineSyncRepository {
  calls = 0;
  result: StaffOfflineSyncDecision = {
    status: 'accepted_for_review',
    receiptId: 'receipt-test-001',
    payloadSha256: 'f'.repeat(64),
  };

  async reconcile(input: Parameters<StaffOfflineSyncRepository['reconcile']>[0]) {
    this.calls += 1;
    assert.equal(input.request.requestId, 'offline-create-request-001');
    assert.equal(input.payloadSha256.length, 64);
    return this.result;
  }
}

test('accepts a valid device-bound lease reservation for server-side review', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const request = makeRequest(serverKeys, deviceKeys);
  const repository = new RecordingRepository();

  const result = await reconcileOfflineStaffReservation(request, serverKeys.publicKey, repository, resolverFor(deviceKeys));
  assert.equal(result.status, 'accepted_for_review');
  assert.equal(repository.calls, 1);
});

test('rejects serials outside the signed lease before repository writes', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const request = { ...makeRequest(serverKeys, deviceKeys), serialNumber: 21 };
  const repository = new RecordingRepository();

  const result = await reconcileOfflineStaffReservation(request, serverKeys.publicKey, repository, resolverFor(deviceKeys));
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'SERIAL_OUTSIDE_LEASE' });
  assert.equal(repository.calls, 0);
});

test('rejects a different lease ID or device binding before repository writes', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const original = makeRequest(serverKeys, deviceKeys);
  const repository = new RecordingRepository();

  const wrongLease = await reconcileOfflineStaffReservation(
    { ...original, leaseId: '123e4567-e89b-42d3-a456-426614174099' },
    serverKeys.publicKey,
    repository,
    resolverFor(deviceKeys),
  );
  assert.deepEqual(wrongLease, { status: 'quarantined', reasonCode: 'DEVICE_BINDING_MISMATCH' });

  const wrongDevice = await reconcileOfflineStaffReservation(
    { ...original, deviceId: 'other-device' },
    serverKeys.publicKey,
    repository,
    resolverFor(deviceKeys),
  );
  assert.deepEqual(wrongDevice, { status: 'quarantined', reasonCode: 'DEVICE_BINDING_MISMATCH' });
  assert.equal(repository.calls, 0);
});

test('rejects a forged device reservation signature before repository writes', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const original = makeRequest(serverKeys, deviceKeys);
  const request = {
    ...original,
    deviceProof: { ...original.deviceProof, signature: 'A'.repeat(86) },
  };
  const repository = new RecordingRepository();

  const result = await reconcileOfflineStaffReservation(
    request, serverKeys.publicKey, repository, resolverFor(deviceKeys),
  );
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'DEVICE_BINDING_MISMATCH' });
  assert.equal(repository.calls, 0);
});

test('rejects ciphertext substitution after the device signed its reservation', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const original = makeRequest(serverKeys, deviceKeys);
  const request = {
    ...original,
    pendingStaffPayloadCiphertext: `v1.${'D'.repeat(16)}.${'E'.repeat(64)}.${'F'.repeat(22)}`,
  };
  const repository = new RecordingRepository();

  const result = await reconcileOfflineStaffReservation(
    request, serverKeys.publicKey, repository, resolverFor(deviceKeys),
  );
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'DEVICE_BINDING_MISMATCH' });
  assert.equal(repository.calls, 0);
});

test('rejects plaintext-like or malformed pending payloads', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const request = { ...makeRequest(serverKeys, deviceKeys), pendingStaffPayloadCiphertext: '{"name":"test"}' };
  const repository = new RecordingRepository();

  const result = await reconcileOfflineStaffReservation(request, serverKeys.publicKey, repository, resolverFor(deviceKeys));
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'PAYLOAD_INVALID' });
  assert.equal(repository.calls, 0);
});

test('does not claim sync success when the authoritative repository is unavailable', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const request = makeRequest(serverKeys, deviceKeys);
  const repository: StaffOfflineSyncRepository = {
    async reconcile() { throw new Error('database unavailable'); },
  };

  await assert.rejects(
    reconcileOfflineStaffReservation(request, serverKeys.publicKey, repository, resolverFor(deviceKeys)),
    /retry with the same request and reservation IDs/u,
  );
});

test('returns an idempotent receipt supplied by the authoritative repository', async () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const request = makeRequest(serverKeys, deviceKeys);
  const repository = new RecordingRepository();
  repository.result = {
    status: 'already_received',
    receiptId: 'receipt-test-existing',
    payloadSha256: 'a'.repeat(64),
  };

  const result = await reconcileOfflineStaffReservation(request, serverKeys.publicKey, repository, resolverFor(deviceKeys));
  assert.deepEqual(result, repository.result);
});
