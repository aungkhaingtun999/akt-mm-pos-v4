import { createHash } from 'node:crypto';
import {
  verifyStaffSignInLease,
  type SignedStaffSignInLease,
  type SignedStaffOfflineReservationProof,
  verifyStaffOfflineReservationProof,
} from './staff-signin-lease.ts';

export interface StaffOfflineSyncRequest {
  requestId: string;
  reservationId: string;
  leaseId: string;
  tenantId: string;
  deviceId: string;
  devicePublicKeyFingerprint: string;
  lease: SignedStaffSignInLease;
  deviceProof: SignedStaffOfflineReservationProof;
  serialNumber: number;
  localStaffRef: string;
  /** Authenticated ciphertext only; plaintext staff data and password hashes are forbidden. */
  pendingStaffPayloadCiphertext: string;
  createdAtMs: number;
}

export type StaffOfflineSyncDecision =
  | { status: 'accepted_for_review'; receiptId: string; payloadSha256: string }
  | { status: 'already_received'; receiptId: string; payloadSha256: string }
  | { status: 'quarantined'; reasonCode: StaffOfflineSyncQuarantineCode };

export type StaffOfflineSyncQuarantineCode =
  | 'REQUEST_ID_CONFLICT'
  | 'RESERVATION_ID_CONFLICT'
  | 'LEASE_INVALID'
  | 'LEASE_UNKNOWN'
  | 'LEASE_EXPIRED'
  | 'LEASE_REVOKED'
  | 'SERIAL_OUTSIDE_LEASE'
  | 'DEVICE_BINDING_MISMATCH'
  | 'STAFF_REFERENCE_CONFLICT'
  | 'PAYLOAD_INVALID'
  | 'SERIAL_ALREADY_CLAIMED';

export interface StaffOfflineDeviceKeyResolver {
  /** Return only the currently registered public key for this exact device binding. */
  resolve(input: { tenantId: string; deviceId: string; fingerprint: string }): Promise<string | Buffer | null>;
}

export interface StaffOfflineSyncRepository {
  /**
   * Must be one server-side transaction / serializable operation:
   * - verify known, non-revoked lease and its tenant/device/fingerprint/range;
   * - insert or compare unique (tenant_id, device_id, request_id);
   * - insert or compare unique reservation_id and global serial_number;
   * - bind (tenant_id, local_staff_ref) to this exact reservation;
   * - persist only the ciphertext and immutable receipt;
   * - return the same receipt on an exact retry, otherwise a conflict code.
   *
   * The database must enforce unique constraints. An in-process mutex is not enough.
   */
  reconcile(input: {
    request: StaffOfflineSyncRequest;
    payloadSha256: string;
  }): Promise<StaffOfflineSyncDecision>;
}

const MAX_CIPHERTEXT_LENGTH = 64 * 1024;

function nonEmpty(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}

function isCiphertext(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 32 || value.length > MAX_CIPHERTEXT_LENGTH) return false;
  // Versioned AES-256-GCM envelope: v1.<12-byte nonce>.<ciphertext>.<16-byte tag>.
  // Nonce is 16 base64url chars; 128-bit tag is 22 base64url chars.
  return /^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/u.test(value);
}

function validateRequest(request: StaffOfflineSyncRequest): StaffOfflineSyncQuarantineCode | null {
  if (!nonEmpty(request.requestId) || !nonEmpty(request.reservationId)
    || !nonEmpty(request.leaseId) || !nonEmpty(request.tenantId) || !nonEmpty(request.deviceId)
    || !nonEmpty(request.localStaffRef) || !/^[a-f0-9]{64}$/u.test(request.devicePublicKeyFingerprint)
    || !isCiphertext(request.pendingStaffPayloadCiphertext)
    || !Number.isSafeInteger(request.createdAtMs) || request.createdAtMs < 0) {
    return 'PAYLOAD_INVALID';
  }
  if (!Number.isSafeInteger(request.serialNumber)
    || request.serialNumber < 1 || request.serialNumber > 99_999) {
    return 'SERIAL_OUTSIDE_LEASE';
  }
  const payload = request.lease?.payload;
  if (!payload || payload.leaseId !== request.leaseId
    || payload.tenantId !== request.tenantId || payload.deviceId !== request.deviceId
    || payload.devicePublicKeyFingerprint !== request.devicePublicKeyFingerprint) {
    return 'DEVICE_BINDING_MISMATCH';
  }
  if (request.serialNumber < payload.serialStart || request.serialNumber > payload.serialEnd) {
    return 'SERIAL_OUTSIDE_LEASE';
  }
  // The signed lease's issuance window must include the reservation time.
  if (request.createdAtMs < payload.issuedAtMs || request.createdAtMs >= payload.expiresAtMs) {
    return 'LEASE_INVALID';
  }
  return null;
}

/**
 * Reconciles a device reservation into an authoritative server receipt.
 * This intentionally does NOT create a StaffMember, activate an account,
 * accept a password, or compose the final Sign-In ID. Those steps require
 * separate online approval and the final check-digit decision.
 */
export async function reconcileOfflineStaffReservation(
  request: StaffOfflineSyncRequest,
  pinnedServerPublicKey: string | Buffer,
  repository: StaffOfflineSyncRepository,
  deviceKeys: StaffOfflineDeviceKeyResolver,
): Promise<StaffOfflineSyncDecision> {
  const invalid = validateRequest(request);
  if (invalid) return { status: 'quarantined', reasonCode: invalid };

  if (!verifyStaffSignInLease(
    request.lease,
    pinnedServerPublicKey,
    {
      tenantId: request.tenantId,
      deviceId: request.deviceId,
      devicePublicKeyFingerprint: request.devicePublicKeyFingerprint,
    },
    request.createdAtMs,
  )) {
    return { status: 'quarantined', reasonCode: 'LEASE_INVALID' };
  }

  const payloadSha256 = createHash('sha256')
    .update(request.pendingStaffPayloadCiphertext, 'utf8')
    .digest('hex');

  let registeredDeviceKey: string | Buffer | null;
  try {
    registeredDeviceKey = await deviceKeys.resolve({
      tenantId: request.tenantId,
      deviceId: request.deviceId,
      fingerprint: request.devicePublicKeyFingerprint,
    });
  } catch {
    throw new Error('Offline staff sync could not verify the registered device; retry with the same request and reservation IDs.');
  }
  if (!registeredDeviceKey) {
    return { status: 'quarantined', reasonCode: 'DEVICE_BINDING_MISMATCH' };
  }
  const proofExpected = {
    version: 1 as const,
    requestId: request.requestId,
    reservationId: request.reservationId,
    leaseId: request.leaseId,
    tenantId: request.tenantId,
    deviceId: request.deviceId,
    devicePublicKeyFingerprint: request.devicePublicKeyFingerprint,
    serialNumber: request.serialNumber,
    localStaffRef: request.localStaffRef,
    payloadSha256,
    createdAtMs: request.createdAtMs,
  };
  if (!verifyStaffOfflineReservationProof(request.deviceProof, registeredDeviceKey, proofExpected)) {
    return { status: 'quarantined', reasonCode: 'DEVICE_BINDING_MISMATCH' };
  }

  try {
    return await repository.reconcile({ request, payloadSha256 });
  } catch {
    // Transport/database errors are retryable and must not be misreported as
    // successful receipt or as a permanent identity conflict.
    throw new Error('Offline staff sync could not be confirmed; retry with the same request and reservation IDs.');
  }
}
