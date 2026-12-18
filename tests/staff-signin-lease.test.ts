import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';

import {
  getStaffLeasePublicKeyFingerprint,
  signStaffSignInLease,
  verifyStaffSignInLease,
  type StaffSignInLeasePayload,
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

test('signs and verifies an Ed25519 device-bound lease', () => {
  const keys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(keys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, keys.privateKey);

  assert.equal(
    verifyStaffSignInLease(envelope, keys.publicKey, {
      tenantId: payload.tenantId,
      deviceId: payload.deviceId,
      devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
    }, payload.issuedAtMs + 1),
    true,
  );
});

test('rejects a modified lease payload or signature', () => {
  const keys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(keys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, keys.privateKey);

  assert.equal(verifyStaffSignInLease({
    ...envelope,
    payload: { ...envelope.payload, serialEnd: 11 },
  }, keys.publicKey, { tenantId: payload.tenantId, deviceId: payload.deviceId }, payload.issuedAtMs + 1), false);

  const changedSignature = envelope.signature.slice(0, -1)
    + (envelope.signature.endsWith('A') ? 'B' : 'A');
  assert.equal(verifyStaffSignInLease({
    ...envelope,
    signature: changedSignature,
  }, keys.publicKey, { tenantId: payload.tenantId, deviceId: payload.deviceId }, payload.issuedAtMs + 1), false);
});

test('rejects a different device or tenant', () => {
  const keys = makeKeys();
  const payload = makeLeasePayload(keys.publicKey);
  const envelope = signStaffSignInLease(payload, keys.privateKey);

  assert.equal(verifyStaffSignInLease(envelope, keys.publicKey, {
    tenantId: payload.tenantId,
    deviceId: 'another-device',
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  }, payload.issuedAtMs + 1), false);
  assert.equal(verifyStaffSignInLease(envelope, keys.publicKey, {
    tenantId: 'another-tenant',
    deviceId: payload.deviceId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  }, payload.issuedAtMs + 1), false);
});

test('rejects expired and not-yet-valid leases', () => {
  const keys = makeKeys();
  const payload = makeLeasePayload(keys.publicKey);
  const envelope = signStaffSignInLease(payload, keys.privateKey);
  const expected = { tenantId: payload.tenantId, deviceId: payload.deviceId };

  assert.equal(verifyStaffSignInLease(envelope, keys.publicKey, expected, payload.expiresAtMs), false);
  assert.equal(verifyStaffSignInLease(envelope, keys.publicKey, expected, payload.issuedAtMs - 1), false);
});

test('rejects a lease verified with a different public key', () => {
  const signingKeys = makeKeys();
  const otherKeys = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(signingKeys.publicKey, deviceKeys.publicKey);
  const envelope = signStaffSignInLease(payload, signingKeys.privateKey);

  assert.equal(verifyStaffSignInLease(envelope, otherKeys.publicKey, {
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  }, payload.issuedAtMs + 1), false);
});

test('rejects malformed serial ranges and unsupported format versions before signing', () => {
  const keys = makeKeys();
  assert.throws(() => signStaffSignInLease(
    makeLeasePayload(keys.publicKey, { serialStart: 0 }),
    keys.privateKey,
  ), /serial range/u);
  assert.throws(() => signStaffSignInLease(
    makeLeasePayload(keys.publicKey, { serialStart: 10, serialEnd: 9 }),
    keys.privateKey,
  ), /serial range/u);
  assert.throws(() => signStaffSignInLease(
    makeLeasePayload(keys.publicKey, { serialEnd: 99_999 }),
    keys.privateKey,
  ), /serial range/u);
  assert.throws(() => signStaffSignInLease(
    makeLeasePayload(keys.publicKey, { formatVersion: 'unknown' as StaffSignInLeasePayload['formatVersion'] }),
    keys.privateKey,
  ), /format version/u);
});

test('rejects non-Ed25519 signing and verification keys', () => {
  const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaPrivate = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const rsaPublic = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const ed = makeKeys();
  const deviceKeys = makeKeys();
  const payload = makeLeasePayload(ed.publicKey, deviceKeys.publicKey);

  assert.throws(() => signStaffSignInLease(payload, rsaPrivate), /Ed25519/u);
  const valid = signStaffSignInLease(payload, ed.privateKey);
  assert.equal(verifyStaffSignInLease(valid, rsaPublic, {
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    devicePublicKeyFingerprint: payload.devicePublicKeyFingerprint,
  }, payload.issuedAtMs + 1), false);
});
