import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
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
  const publicKey = createPublicKey(publicKeyInput);
  if (publicKey.asymmetricKeyType !== 'ed25519') {
    throw new TypeError('Staff lease public key must use Ed25519.');
  }
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

/** Server-only operation: sign a validated lease using an Ed25519 private key. */
export function signStaffSignInLease(
  payload: StaffSignInLeasePayload,
  privateKeyInput: StaffLeaseKeyInput,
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
