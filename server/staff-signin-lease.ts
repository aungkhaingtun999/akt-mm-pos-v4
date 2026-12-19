import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  KeyObject,
  type PrivateKeyInput,
} from 'node:crypto';

export interface StaffSignInLeasePayload {
  version: 1;
  leaseId: string;
  tenantId: string;
  deviceId: string;
  devicePublicKeyFingerprint: string;
  signingKeyFingerprint: string;
  serialStart: number;
  serialEnd: number;
  issuedAtMs: number;
  expiresAtMs: number;
  formatVersion: 'staff-signin-id-10char-v1';
  idempotencyKey: string;
}

export interface SignedStaffSignInLease {
  payload: StaffSignInLeasePayload;
  signature: string;
}

export type StaffLeaseKeyInput = string | Buffer | KeyObject;
export type StaffLeasePrivateKeyInput = string | Buffer | PrivateKeyInput;

const MAX_LEASE_SERIAL = 99_999;
const MAX_LEASE_SIZE = 1_000;
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function requiredText(value: unknown, field: string, maxLength = 256): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new TypeError(`Invalid lease ${field}.`);
  }
}

function validateLeasePayload(payload: StaffSignInLeasePayload): void {
  if (!payload || payload.version !== 1) throw new TypeError('Unsupported staff lease version.');
  if (!UUID_PATTERN.test(payload.leaseId)) throw new TypeError('Invalid lease leaseId.');
  requiredText(payload.tenantId, 'tenantId');
  requiredText(payload.deviceId, 'deviceId');
  requiredText(payload.idempotencyKey, 'idempotencyKey');
  if (!FINGERPRINT_PATTERN.test(payload.devicePublicKeyFingerprint)) {
    throw new TypeError('Invalid lease device public-key fingerprint.');
  }
  if (!FINGERPRINT_PATTERN.test(payload.signingKeyFingerprint)) {
    throw new TypeError('Invalid lease signing-key fingerprint.');
  }
  if (!Number.isSafeInteger(payload.serialStart) || !Number.isSafeInteger(payload.serialEnd)
    || payload.serialStart < 1 || payload.serialEnd > MAX_LEASE_SERIAL
    || payload.serialEnd < payload.serialStart
    || payload.serialEnd - payload.serialStart + 1 > MAX_LEASE_SIZE) {
    throw new RangeError('Invalid lease serial range.');
  }
  if (!Number.isSafeInteger(payload.issuedAtMs) || !Number.isSafeInteger(payload.expiresAtMs)
    || payload.issuedAtMs < 0 || payload.expiresAtMs <= payload.issuedAtMs) {
    throw new RangeError('Invalid lease validity interval.');
  }
  if (payload.formatVersion !== 'staff-signin-id-10char-v1') {
    throw new TypeError('Unsupported Sign-In ID format version.');
  }
}

function canonicalLeasePayload(payload: StaffSignInLeasePayload): Buffer {
  // Fixed-position array prevents property-order and extra-property ambiguity.
  return Buffer.from(JSON.stringify([
    payload.version,
    payload.leaseId,
    payload.tenantId,
    payload.deviceId,
    payload.devicePublicKeyFingerprint,
    payload.signingKeyFingerprint,
    payload.serialStart,
    payload.serialEnd,
    payload.issuedAtMs,
    payload.expiresAtMs,
    payload.formatVersion,
    payload.idempotencyKey,
  ]), 'utf8');
}

export function getStaffLeasePublicKeyFingerprint(publicKeyInput: StaffLeaseKeyInput): string {
  const publicKey = publicKeyInput instanceof KeyObject && publicKeyInput.type === 'public'
    ? publicKeyInput
    : createPublicKey(publicKeyInput);
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('Staff lease public key must use Ed25519.');
  }
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

/** Server-only operation: sign a validated lease using an Ed25519 private key. */
export function signStaffSignInLease(
  payload: StaffSignInLeasePayload,
  privateKeyInput: StaffLeasePrivateKeyInput,
): SignedStaffSignInLease {
  validateLeasePayload(payload);
  const privateKey = createPrivateKey(privateKeyInput);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('Staff lease signing key must use Ed25519.');
  }
  const signature = cryptoSign(null, canonicalLeasePayload(payload), privateKey).toString('base64url');
  return { payload: { ...payload }, signature };
}

/** Client-safe verification: caller supplies a pinned public key and expected device/tenant. */
export function verifyStaffSignInLease(
  envelope: SignedStaffSignInLease,
  publicKeyInput: StaffLeaseKeyInput,
  expected: { tenantId: string; deviceId: string; devicePublicKeyFingerprint: string },
  nowMs = Date.now(),
): boolean {
  try {
    if (!envelope || typeof envelope.signature !== 'string'
      || !/^[A-Za-z0-9_-]{80,100}$/u.test(envelope.signature)) return false;
    const payload = envelope.payload;
    validateLeasePayload(payload);
    if (payload.tenantId !== expected.tenantId || payload.deviceId !== expected.deviceId
      || payload.devicePublicKeyFingerprint !== expected.devicePublicKeyFingerprint) return false;
    if (!Number.isSafeInteger(nowMs) || nowMs < payload.issuedAtMs || nowMs >= payload.expiresAtMs) return false;

    const publicKey = createPublicKey(publicKeyInput);
    if (publicKey.asymmetricKeyType !== 'ed25519') return false;
    const fingerprint = getStaffLeasePublicKeyFingerprint(publicKey);
    if (fingerprint !== payload.signingKeyFingerprint) return false;

    const signature = Buffer.from(envelope.signature, 'base64url');
    if (signature.toString('base64url') !== envelope.signature) return false;
    return cryptoVerify(null, canonicalLeasePayload(payload), publicKey, signature);
  } catch {
    return false;
  }
}


export interface StaffDeviceProofPayload {
  version: 1;
  challengeId: string;
  nonce: string;
  leaseId: string;
  tenantId: string;
  deviceId: string;
  requestId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  devicePublicKeyFingerprint: string;
}

export interface SignedStaffDeviceProof {
  payload: StaffDeviceProofPayload;
  signature: string;
}

const MAX_DEVICE_PROOF_TTL_MS = 5 * 60 * 1000;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/u;

function validateDeviceProofPayload(payload: StaffDeviceProofPayload): void {
  if (!payload || payload.version !== 1) throw new TypeError('Unsupported device proof version.');
  if (!UUID_PATTERN.test(payload.challengeId) || !UUID_PATTERN.test(payload.leaseId)) {
    throw new TypeError('Invalid device proof challenge or lease ID.');
  }
  if (!NONCE_PATTERN.test(payload.nonce)) throw new TypeError('Invalid device proof nonce.');
  requiredText(payload.tenantId, 'tenantId');
  requiredText(payload.deviceId, 'deviceId');
  requiredText(payload.requestId, 'requestId');
  if (!FINGERPRINT_PATTERN.test(payload.devicePublicKeyFingerprint)) {
    throw new TypeError('Invalid device proof public-key fingerprint.');
  }
  if (!Number.isSafeInteger(payload.issuedAtMs) || !Number.isSafeInteger(payload.expiresAtMs)
    || payload.issuedAtMs < 0 || payload.expiresAtMs <= payload.issuedAtMs
    || payload.expiresAtMs - payload.issuedAtMs > MAX_DEVICE_PROOF_TTL_MS) {
    throw new RangeError('Invalid device proof validity interval.');
  }
}

function canonicalDeviceProofPayload(payload: StaffDeviceProofPayload): Buffer {
  return Buffer.from(JSON.stringify([
    payload.version,
    payload.challengeId,
    payload.nonce,
    payload.leaseId,
    payload.tenantId,
    payload.deviceId,
    payload.requestId,
    payload.issuedAtMs,
    payload.expiresAtMs,
    payload.devicePublicKeyFingerprint,
  ]), 'utf8');
}

/** Device-side operation: sign a fresh server challenge using the protected device private key. */
export function signStaffDeviceProof(
  payload: StaffDeviceProofPayload,
  devicePrivateKeyInput: StaffLeasePrivateKeyInput,
): SignedStaffDeviceProof {
  validateDeviceProofPayload(payload);
  const privateKey = createPrivateKey(devicePrivateKeyInput);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('Staff device proof key must use Ed25519.');
  }
  const signature = cryptoSign(null, canonicalDeviceProofPayload(payload), privateKey).toString('base64url');
  return { payload: { ...payload }, signature };
}

/** Server-side proof-of-possession verification against the registered device public key. */
export function verifyStaffDeviceProof(
  envelope: SignedStaffDeviceProof,
  devicePublicKeyInput: StaffLeaseKeyInput,
  expected: {
    challengeId: string;
    nonce: string;
    leaseId: string;
    tenantId: string;
    deviceId: string;
    requestId: string;
    devicePublicKeyFingerprint: string;
  },
  nowMs = Date.now(),
): boolean {
  try {
    if (!envelope || typeof envelope.signature !== 'string'
      || !/^[A-Za-z0-9_-]{80,100}$/u.test(envelope.signature)) return false;
    const payload = envelope.payload;
    validateDeviceProofPayload(payload);
    if (payload.challengeId !== expected.challengeId
      || payload.nonce !== expected.nonce
      || payload.leaseId !== expected.leaseId
      || payload.tenantId !== expected.tenantId
      || payload.deviceId !== expected.deviceId
      || payload.requestId !== expected.requestId
      || payload.devicePublicKeyFingerprint !== expected.devicePublicKeyFingerprint) return false;
    if (!Number.isSafeInteger(nowMs) || nowMs < payload.issuedAtMs || nowMs >= payload.expiresAtMs) return false;

    const publicKey = createPublicKey(devicePublicKeyInput);
    if (publicKey.asymmetricKeyType !== 'ed25519') return false;
    if (getStaffLeasePublicKeyFingerprint(publicKey) !== payload.devicePublicKeyFingerprint) return false;

    const signature = Buffer.from(envelope.signature, 'base64url');
    if (signature.toString('base64url') !== envelope.signature) return false;
    return cryptoVerify(null, canonicalDeviceProofPayload(payload), publicKey, signature);
  } catch {
    return false;
  }
}


export interface StaffDeviceChallengeConsumption {
  challengeId: string;
  nonce: string;
  leaseId: string;
  tenantId: string;
  deviceId: string;
  requestId: string;
  devicePublicKeyFingerprint: string;
  consumedAtMs: number;
}

/**
 * Storage adapter contract. consumeOnce MUST be one atomic database operation:
 * compare every supplied binding, require expiresAtMs > consumedAtMs,
 * require consumed_at IS NULL, then set consumed_at and return true.
 * A process-local Map is not a production implementation.
 */
export interface StaffDeviceChallengeStore {
  consumeOnce(challenge: StaffDeviceChallengeConsumption): Promise<boolean>;
}

/**
 * Verifies the device signature first, then atomically consumes the matching
 * persisted challenge. Concurrent replays must be rejected by the store's
 * single-use conditional update / transaction.
 */
export async function verifyAndConsumeStaffDeviceProof(
  envelope: SignedStaffDeviceProof,
  devicePublicKeyInput: StaffLeaseKeyInput,
  store: StaffDeviceChallengeStore,
  expected: Omit<StaffDeviceChallengeConsumption, 'consumedAtMs'>,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) return false;
  const valid = verifyStaffDeviceProof(envelope, devicePublicKeyInput, expected, nowMs);
  if (!valid) return false;
  try {
    return await store.consumeOnce({ ...expected, consumedAtMs: nowMs });
  } catch {
    return false;
  }
}


export interface StaffOfflineReservationProofPayload {
  version: 1;
  requestId: string;
  reservationId: string;
  leaseId: string;
  tenantId: string;
  deviceId: string;
  devicePublicKeyFingerprint: string;
  serialNumber: number;
  localStaffRef: string;
  payloadSha256: string;
  createdAtMs: number;
}

export interface SignedStaffOfflineReservationProof {
  payload: StaffOfflineReservationProofPayload;
  signature: string;
}

function canonicalOfflineReservationProof(payload: StaffOfflineReservationProofPayload): Buffer {
  return Buffer.from(JSON.stringify([
    payload.version,
    payload.requestId,
    payload.reservationId,
    payload.leaseId,
    payload.tenantId,
    payload.deviceId,
    payload.devicePublicKeyFingerprint,
    payload.serialNumber,
    payload.localStaffRef,
    payload.payloadSha256,
    payload.createdAtMs,
  ]), 'utf8');
}

/** Device signs the exact reservation and encrypted payload digest before sync. */
export function signStaffOfflineReservationProof(
  payload: StaffOfflineReservationProofPayload,
  devicePrivateKeyInput: StaffLeasePrivateKeyInput,
): SignedStaffOfflineReservationProof {
  if (!payload || payload.version !== 1
    || !FINGERPRINT_PATTERN.test(payload.devicePublicKeyFingerprint)
    || !FINGERPRINT_PATTERN.test(payload.payloadSha256)
    || !Number.isSafeInteger(payload.serialNumber)
    || payload.serialNumber < 1 || payload.serialNumber > MAX_LEASE_SERIAL
    || !Number.isSafeInteger(payload.createdAtMs) || payload.createdAtMs < 0) {
    throw new TypeError('Invalid offline reservation proof payload.');
  }
  for (const [field, value] of Object.entries({
    requestId: payload.requestId,
    reservationId: payload.reservationId,
    leaseId: payload.leaseId,
    tenantId: payload.tenantId,
    deviceId: payload.deviceId,
    localStaffRef: payload.localStaffRef,
  })) requiredText(value, field);
  const privateKey = createPrivateKey(devicePrivateKeyInput);
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('Offline reservation proof key must use Ed25519.');
  }
  return {
    payload: { ...payload },
    signature: cryptoSign(null, canonicalOfflineReservationProof(payload), privateKey).toString('base64url'),
  };
}

/** Server verifies a registered device key against every reservation binding. */
export function verifyStaffOfflineReservationProof(
  envelope: SignedStaffOfflineReservationProof,
  devicePublicKeyInput: StaffLeaseKeyInput,
  expected: StaffOfflineReservationProofPayload,
): boolean {
  try {
    if (!envelope || typeof envelope.signature !== 'string'
      || !/^[A-Za-z0-9_-]{80,100}$/u.test(envelope.signature)) return false;
    const payload = envelope.payload;
    if (!payload || payload.version !== 1) return false;
    if (JSON.stringify(canonicalOfflineReservationProof(payload)) !== JSON.stringify(canonicalOfflineReservationProof(expected))) {
      return false;
    }
    const publicKey = createPublicKey(devicePublicKeyInput);
    if (publicKey.asymmetricKeyType !== 'ed25519'
      || getStaffLeasePublicKeyFingerprint(publicKey) !== payload.devicePublicKeyFingerprint) return false;
    const signature = Buffer.from(envelope.signature, 'base64url');
    if (signature.toString('base64url') !== envelope.signature) return false;
    return cryptoVerify(null, canonicalOfflineReservationProof(payload), publicKey, signature);
  } catch {
    return false;
  }
}
