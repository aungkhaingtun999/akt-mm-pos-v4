import {
  verifyStaffSignInLease,
  type SignedStaffSignInLease,
} from './staff-signin-lease.ts';

export interface StaffSignInSqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): { changes: number | bigint };
}

/**
 * Minimal synchronous SQLite surface shared by Node 24 node:sqlite and
 * compatible drivers. Transactions are explicit so BEGIN IMMEDIATE semantics
 * do not depend on a driver-specific transaction() helper.
 */
export interface StaffSignInSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): StaffSignInSqliteStatement;
}

function withImmediateTransaction<T>(db: StaffSignInSqliteDatabase, work: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = work();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK;'); } catch { /* preserve the original error */ }
    throw error;
  }
}

export interface OfflineCursorDevice {
  tenantId: string;
  deviceId: string;
  devicePublicKeyFingerprint: string;
}

export interface OfflineReservationInput extends OfflineCursorDevice {
  leaseId: string;
  requestId: string;
  localStaffRef: string;
  /** Opaque authenticated ciphertext for the pending staff draft; never plaintext PII. */
  pendingStaffPayloadCiphertext: string;
  reservationId: string;
  nowMs?: number;
}

export interface OfflineSerialReservation {
  reservationId: string;
  leaseId: string;
  requestId: string;
  localStaffRef: string;
  serialNumber: number;
  state: 'pending_sync';
  createdAtMs: number;
}

interface StoredLease {
  lease_id: string;
  tenant_id: string;
  device_id: string;
  device_public_key_fingerprint: string;
  signed_envelope_json: string;
  serial_start: number;
  serial_end: number;
  next_serial: number;
  state: 'active' | 'exhausted' | 'revoked';
}

function required(value: string, field: string): void {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 256) {
    throw new TypeError(`Invalid ${field}.`);
  }
}

function assertDevice(device: OfflineCursorDevice): void {
  required(device.tenantId, 'tenantId');
  required(device.deviceId, 'deviceId');
  if (!/^[a-f0-9]{64}$/u.test(device.devicePublicKeyFingerprint)) {
    throw new TypeError('Invalid device public-key fingerprint.');
  }
}

/**
 * Installs a server-signed lease only after signature, tenant, device,
 * fingerprint and validity checks pass. Re-installing identical bytes is
 * idempotent; replacing an existing lease ID with different bytes is rejected.
 */
export function installVerifiedOfflineStaffLease(
  db: StaffSignInSqliteDatabase,
  envelope: SignedStaffSignInLease,
  publicKey: string | Buffer,
  device: OfflineCursorDevice,
  installedAtMs = Date.now(),
): void {
  assertDevice(device);
  if (!Number.isSafeInteger(installedAtMs) || installedAtMs < 0
    || !verifyStaffSignInLease(envelope, publicKey, device, installedAtMs)) {
    throw new Error('Offline lease signature, device binding, or validity check failed.');
  }

  const payload = envelope.payload;
  const encoded = JSON.stringify(envelope);
  withImmediateTransaction(db, () => {
    const existing = db.prepare(
      'SELECT signed_envelope_json FROM staff_signin_offline_leases WHERE lease_id = ?',
    ).get(payload.leaseId);
    if (existing) {
      if (existing.signed_envelope_json !== encoded) {
        throw new Error('Lease ID already exists with different signed content.');
      }
      return;
    }
    db.prepare(`
      INSERT INTO staff_signin_offline_leases (
        lease_id, tenant_id, device_id, device_public_key_fingerprint,
        signed_envelope_json, serial_start, serial_end, next_serial,
        issued_at_ms, expires_at_ms, installed_at_ms, state
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')
    `).run(
      payload.leaseId, payload.tenantId, payload.deviceId,
      payload.devicePublicKeyFingerprint, encoded, payload.serialStart,
      payload.serialEnd, payload.serialStart, payload.issuedAtMs,
      payload.expiresAtMs, installedAtMs,
    );
  });
}

/**
 * Reserves exactly one serial in a synchronous BEGIN IMMEDIATE transaction.
 * The encrypted pending staff payload is committed in the same transaction as
 * the reservation. If a crash follows commit, retry the exact request bindings
 * and ciphertext to recover the same reservation; no serial is reallocated.
 *
 * This method reserves the numeric serial only. It deliberately does not
 * compose the final 10-character ID because the check-digit rule is awaiting
 * explicit confirmation.
 */
export function reserveOfflineStaffSerial(
  db: StaffSignInSqliteDatabase,
  input: OfflineReservationInput,
  pinnedServerPublicKey: string | Buffer,
): OfflineSerialReservation {
  assertDevice(input);
  required(input.leaseId, 'leaseId');
  required(input.requestId, 'requestId');
  required(input.localStaffRef, 'localStaffRef');
  required(input.pendingStaffPayloadCiphertext, 'pendingStaffPayloadCiphertext');
  if (!/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/u.test(input.pendingStaffPayloadCiphertext)) {
    throw new TypeError('Pending staff payload must be a versioned AES-GCM ciphertext envelope.');
  }
  required(input.reservationId, 'reservationId');
  const nowMs = input.nowMs ?? Date.now();
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new TypeError('Invalid local time.');

  return withImmediateTransaction(db, () => {
    // Recover an exact committed request before enforcing the clock guard: this
    // path allocates no new serial and must remain usable after clock rollback.
    const prior = db.prepare(`
      SELECT reservation_id, lease_id, request_id, local_staff_ref,
             serial_number, state, created_at_ms, pending_staff_payload_ciphertext
      FROM staff_signin_offline_reservations
      WHERE tenant_id = ? AND device_id = ? AND request_id = ?
    `).get(input.tenantId, input.deviceId, input.requestId);
    if (prior) {
      if (prior.reservation_id !== input.reservationId || prior.lease_id !== input.leaseId
        || prior.local_staff_ref !== input.localStaffRef
        || prior.pending_staff_payload_ciphertext !== input.pendingStaffPayloadCiphertext) {
        throw new Error('Offline reservation request ID is already bound to different data.');
      }
      if (prior.state !== 'pending_sync') {
        throw new Error(`Offline reservation is not pending sync (state: ${String(prior.state)}).`);
      }
      return {
        reservationId: String(prior.reservation_id),
        leaseId: String(prior.lease_id),
        requestId: String(prior.request_id),
        localStaffRef: String(prior.local_staff_ref),
        serialNumber: Number(prior.serial_number),
        state: 'pending_sync' as const,
        createdAtMs: Number(prior.created_at_ms),
      };
    }

    const clock = db.prepare(`
      SELECT max_observed_at_ms FROM staff_signin_device_clock_guard
      WHERE tenant_id = ? AND device_id = ?
    `).get(input.tenantId, input.deviceId);
    if (clock && nowMs < Number(clock.max_observed_at_ms)) {
      throw new Error('Device clock moved backwards; offline Sign-In ID allocation is paused.');
    }
    db.prepare(`
      INSERT INTO staff_signin_device_clock_guard (tenant_id, device_id, max_observed_at_ms)
      VALUES (?, ?, ?)
      ON CONFLICT (tenant_id, device_id) DO UPDATE
      SET max_observed_at_ms = MAX(max_observed_at_ms, excluded.max_observed_at_ms)
    `).run(input.tenantId, input.deviceId, nowMs);

    const lease = db.prepare(`
      SELECT lease_id, tenant_id, device_id, device_public_key_fingerprint,
             signed_envelope_json, serial_start, serial_end, next_serial, state
      FROM staff_signin_offline_leases WHERE lease_id = ?
    `).get(input.leaseId) as unknown as StoredLease | undefined;
    if (!lease || lease.tenant_id !== input.tenantId || lease.device_id !== input.deviceId
      || lease.device_public_key_fingerprint !== input.devicePublicKeyFingerprint
      || lease.state !== 'active') {
      throw new Error('No active offline lease is bound to this tenant and device.');
    }

    let envelope: SignedStaffSignInLease;
    try {
      envelope = JSON.parse(lease.signed_envelope_json) as SignedStaffSignInLease;
    } catch {
      throw new Error('Stored offline lease envelope is corrupt.');
    }
    if (!verifyStaffSignInLease(envelope, pinnedServerPublicKey, input, nowMs)) {
      throw new Error('Stored offline lease failed signature, binding, or expiry verification.');
    }

    const allocated = db.prepare(`
      UPDATE staff_signin_offline_leases
      SET next_serial = next_serial + 1,
          state = CASE WHEN next_serial = serial_end THEN 'exhausted' ELSE state END
      WHERE lease_id = ? AND state = 'active' AND next_serial <= serial_end
      RETURNING next_serial - 1 AS serial_number
    `).get(input.leaseId);
    if (!allocated) throw new Error('Offline lease serial range is exhausted.');

    const serialNumber = Number(allocated.serial_number);
    db.prepare(`
      INSERT INTO staff_signin_offline_reservations (
        reservation_id, tenant_id, device_id, lease_id, request_id,
        local_staff_ref, pending_staff_payload_ciphertext, serial_number, state, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_sync', ?)
    `).run(
      input.reservationId, input.tenantId, input.deviceId, input.leaseId,
      input.requestId, input.localStaffRef, input.pendingStaffPayloadCiphertext, serialNumber, nowMs,
    );

    return {
      reservationId: input.reservationId,
      leaseId: input.leaseId,
      requestId: input.requestId,
      localStaffRef: input.localStaffRef,
      serialNumber,
      state: 'pending_sync' as const,
      createdAtMs: nowMs,
    };
  });
}
