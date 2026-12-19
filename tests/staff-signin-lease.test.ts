import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';

import {
  getStaffLeasePublicKeyFingerprint,
  signStaffSignInLease,
  verifyStaffSignInLease,
  signStaffDeviceProof,
  verifyStaffDeviceProof,
  verifyAndConsumeStaffDeviceProof,
  type StaffDeviceChallengeConsumption,
  type StaffDeviceChallengeStore,
  type StaffSignInLeasePayload,
  type StaffDeviceProofPayload,
} from '../server/staff-signin-lease.ts';

function makeLeasePayload(
  serverPublicKey: string,
  devicePublicKey: string,
  overrides: Partial<StaffSignInLeasePayload> = {},
): StaffSignInLeasePayload {
  return {
    version: 1,
    leaseId: '123e4567-e89b-42d3-a456-426614174000',
    tenantId: 'tenant-test-a',
    deviceId: 'device-installation-a',
    devicePublicKeyFingerprint: getStaffLeasePublicKeyFingerprint(devicePublicKey),
    signingKeyFingerprint: getStaffLeasePublicKeyFingerprint(serverPublicKey),
    serialStart: 1,
    serialEnd: 10,
    issuedAtMs: 1_800_000_000_000,
    expiresAtMs: 1_800_003_600_000,
    formatVersion: 'staff-signin-id-10char-v1',
    idempotencyKey: 'lease-request-test-001',
    ...overrides,
  };
}

function makeKeys() {
  const pair = generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function expectedFor(payload: StaffSignInLeasePayload) {
  return {
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  };
}

test('signs and verifies an Ed25519 device-bound lease', () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, serverKeys.privateKey);

  assert.equal(verifyStaffSignInLease(
    envelope, serverKeys.publicKey, expectedFor(payload), payload.issuedAtMs + 1,
  ), true);
});

test('rejects a modified lease payload or signature', () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, serverKeys.privateKey);

  assert.equal(verifyStaffSignInLease({
    ...envelope,
    payload: { ...envelope.payload, serialEnd: 11 },
  }, serverKeys.publicKey, expectedFor(payload), payload.issuedAtMs + 1), false);

  const changedSignature = envelope.signature.slice(0, -1)
    + (envelope.signature.endsWith('A') ? 'B' : 'A');
  assert.equal(verifyStaffSignInLease({
    ...envelope,
    signature: changedSignature,
  }, serverKeys.publicKey, expectedFor(payload), payload.issuedAtMs + 1), false);
});

test('rejects a different device, device key, or tenant', () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const otherDeviceKeys = makeKeys();
  const payload = makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, serverKeys.privateKey);

  assert.equal(verifyStaffSignInLease(envelope, serverKeys.publicKey, {
    ...expectedFor(payload), deviceId: 'another-device',
  }, payload.issuedAtMs + 1), false);
  assert.equal(verifyStaffSignInLease(envelope, serverKeys.publicKey, {
    ...expectedFor(payload), devicePublicKeyFingerprint: getStaffLeasePublicKeyFingerprint(otherDeviceKeys.publicKey),
  }, payload.issuedAtMs + 1), false);
  assert.equal(verifyStaffSignInLease(envelope, serverKeys.publicKey, {
    ...expectedFor(payload), tenantId: 'another-tenant',
  }, payload.issuedAtMs + 1), false);
});

test('rejects expired and not-yet-valid leases', () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, serverKeys.privateKey);

  assert.equal(verifyStaffSignInLease(
    envelope, serverKeys.publicKey, expectedFor(payload), payload.expiresAtMs,
  ), false);
  assert.equal(verifyStaffSignInLease(
    envelope, serverKeys.publicKey, expectedFor(payload), payload.issuedAtMs - 1,
  ), false);
});

test('rejects a lease verified with a different server public key', () => {
  const serverKeys = makeKeys();
  const otherServerKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, serverKeys.privateKey);

  assert.equal(verifyStaffSignInLease(
    envelope, otherServerKeys.publicKey, expectedFor(payload), payload.issuedAtMs + 1,
  ), false);
});

test('rejects malformed serial ranges and unsupported format versions before signing', () => {
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = (overrides: Partial<StaffSignInLeasePayload>) =>
    makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey, overrides);

  assert.throws(() => signStaffSignInLease(payload({ serialStart: 0 }), serverKeys.privateKey), /serial range/u);
  assert.throws(() => signStaffSignInLease(payload({ serialStart: 10, serialEnd: 9 }), serverKeys.privateKey), /serial range/u);
  assert.throws(() => signStaffSignInLease(payload({ serialEnd: 99_999 }), serverKeys.privateKey), /serial range/u);
  assert.throws(() => signStaffSignInLease(
    payload({ formatVersion: 'unknown' as StaffSignInLeasePayload['formatVersion'] }),
    serverKeys.privateKey,
  ), /format version/u);
});

test('rejects non-Ed25519 signing and verification keys', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaPrivate = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const rsaPublic = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const serverKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(serverKeys.publicKey, deviceKeys.publicKey);

  assert.throws(() => signStaffSignInLease(payload, rsaPrivate), /Ed25519/u);
  const valid = signStaffSignInLease(payload, serverKeys.privateKey);
  assert.equal(verifyStaffSignInLease(
    valid, rsaPublic, expectedFor(payload), payload.issuedAtMs + 1,
  ), false);
});


function makeDeviceProofPayload(publicKey: string, overrides: Partial<StaffDeviceProofPayload> = {}): StaffDeviceProofPayload {
  return {
    version: 1,
    challengeId: '123e4567-e89b-42d3-a456-426614174001',
    nonce: 'A'.repeat(43),
    leaseId: '123e4567-e89b-42d3-a456-426614174000',
    tenantId: 'tenant-test-a',
    deviceId: 'device-installation-a',
    requestId: 'staff-create-request-001',
    issuedAtMs: 1_800_000_000_000,
    expiresAtMs: 1_800_000_120_000,
    devicePublicKeyFingerprint: getStaffLeasePublicKeyFingerprint(publicKey),
    ...overrides,
  };
}

function expectedDeviceProof(payload: StaffDeviceProofPayload) {
  return {
    challengeId: payload.challengeId,
    nonce: payload.nonce,
    leaseId: payload.leaseId,
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    requestId: payload.requestId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  };
}

test('signs and verifies device proof-of-possession for a fresh challenge', () => {
  const deviceKeys = makeKeys();
  const payload = makeDeviceProofPayload(deviceKeys.publicKey);
  const proof = signStaffDeviceProof(payload, deviceKeys.privateKey);
  assert.equal(verifyStaffDeviceProof(
    proof, deviceKeys.publicKey, expectedDeviceProof(payload), payload.issuedAtMs + 1,
  ), true);
});

test('rejects device proof replay with a different challenge nonce or request ID', () => {
  const deviceKeys = makeKeys();
  const payload = makeDeviceProofPayload(deviceKeys.publicKey);
  const proof = signStaffDeviceProof(payload, deviceKeys.privateKey);

  assert.equal(verifyStaffDeviceProof(proof, deviceKeys.publicKey, {
    ...expectedDeviceProof(payload), nonce: 'B'.repeat(43),
  }, payload.issuedAtMs + 1), false);
  assert.equal(verifyStaffDeviceProof(proof, deviceKeys.publicKey, {
    ...expectedDeviceProof(payload), requestId: 'another-request',
  }, payload.issuedAtMs + 1), false);
});

test('rejects device proof signed by an unregistered device key or altered payload', () => {
  const deviceKeys = makeKeys();
  const otherDeviceKeys = makeKeys();
  const payload = makeDeviceProofPayload(deviceKeys.publicKey);
  const proof = signStaffDeviceProof(payload, deviceKeys.privateKey);

  assert.equal(verifyStaffDeviceProof(
    proof, otherDeviceKeys.publicKey, expectedDeviceProof(payload), payload.issuedAtMs + 1,
  ), false);
  assert.equal(verifyStaffDeviceProof({
    ...proof,
    payload: { ...proof.payload, tenantId: 'another-tenant' },
  }, deviceKeys.publicKey, expectedDeviceProof(payload), payload.issuedAtMs + 1), false);
});

test('rejects expired device proof and challenge windows longer than five minutes', () => {
  const deviceKeys = makeKeys();
  const payload = makeDeviceProofPayload(deviceKeys.publicKey);
  const proof = signStaffDeviceProof(payload, deviceKeys.privateKey);
  assert.equal(verifyStaffDeviceProof(
    proof, deviceKeys.publicKey, expectedDeviceProof(payload), payload.expiresAtMs,
  ), false);
  assert.throws(() => signStaffDeviceProof(
    makeDeviceProofPayload(deviceKeys.publicKey, { expiresAtMs: payload.issuedAtMs + 300_001 }),
    deviceKeys.privateKey,
  ), /validity interval/u);
});


class OneTimeChallengeStore implements StaffDeviceChallengeStore {
  private consumed = false;
  private readonly expected: Omit<StaffDeviceChallengeConsumption, 'consumedAtMs'>;

  constructor(expected: Omit<StaffDeviceChallengeConsumption, 'consumedAtMs'>) {
    this.expected = expected;
  }

  async consumeOnce(challenge: StaffDeviceChallengeConsumption): Promise<boolean> {
    const matches = Object.entries(this.expected).every(([key, value]) =>
      challenge[key as keyof StaffDeviceChallengeConsumption] === value);
    if (!matches || this.consumed) return false;
    this.consumed = true;
    return true;
  }
}

test('atomically consumes a valid device challenge only once under concurrent replay', async () => {
  const deviceKeys = makeKeys();
  const payload = makeDeviceProofPayload(deviceKeys.publicKey);
  const proof = signStaffDeviceProof(payload, deviceKeys.privateKey);
  const expected = {
    challengeId: payload.challengeId,
    nonce: payload.nonce,
    leaseId: payload.leaseId,
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    requestId: payload.requestId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  };
  const store = new OneTimeChallengeStore(expected);

  const results = await Promise.all([
    verifyAndConsumeStaffDeviceProof(proof, deviceKeys.publicKey, store, expected, payload.issuedAtMs + 1),
    verifyAndConsumeStaffDeviceProof(proof, deviceKeys.publicKey, store, expected, payload.issuedAtMs + 1),
  ]);

  assert.deepEqual(results.sort(), [false, true]);
});

test('does not consume a challenge when device proof verification fails', async () => {
  const deviceKeys = makeKeys();
  const otherDeviceKeys = makeKeys();
  const payload = makeDeviceProofPayload(deviceKeys.publicKey);
  const proof = signStaffDeviceProof(payload, deviceKeys.privateKey);
  const expected = {
    challengeId: payload.challengeId,
    nonce: payload.nonce,
    leaseId: payload.leaseId,
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    requestId: payload.requestId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  };
  let consumeCalls = 0;
  const store: StaffDeviceChallengeStore = {
    async consumeOnce() {
      consumeCalls += 1;
      return true;
    },
  };

  const result = await verifyAndConsumeStaffDeviceProof(
    proof, otherDeviceKeys.publicKey, store, expected, payload.issuedAtMs + 1,
  );
  assert.equal(result, false);
  assert.equal(consumeCalls, 0);
});
