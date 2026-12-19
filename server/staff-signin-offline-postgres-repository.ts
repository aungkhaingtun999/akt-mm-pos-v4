import { createHash } from 'node:crypto';
import type {
  StaffOfflineSyncDecision,
  StaffOfflineSyncRepository,
  StaffOfflineSyncRequest,
} from './staff-signin-offline-sync.ts';

export interface StaffOfflinePgResult<Row = Record<string, unknown>> {
  rows: Row[];
}

export interface StaffOfflinePgConnection {
  query<Row = Record<string, unknown>>(
    sql: string,
    values?: readonly unknown[],
  ): Promise<StaffOfflinePgResult<Row>>;
}

export interface StaffOfflinePgTransactionProvider extends StaffOfflinePgConnection {
  /**
   * Must use one real database connection and BEGIN/COMMIT/ROLLBACK.
   * Do not implement this with a process-local mutex or a sequence of REST calls.
   */
  transaction<T>(work: (connection: StaffOfflinePgConnection) => Promise<T>): Promise<T>;
}

interface LeaseRow {
  lease_id: string;
  tenant_id: string;
  device_id: string;
  device_public_key_fingerprint: string;
  serial_start: number;
  serial_end: number;
  issued_at: string | Date;
  expires_at: string | Date;
  signed_lease_sha256: string;
  revoked_at: string | Date | null;
  issued_at_valid: boolean;
  lease_current: boolean;
}

interface ReceiptRow {
  receipt_id: string;
  tenant_id: string;
  device_id: string;
  request_id: string;
  reservation_id: string;
  lease_id: string;
  device_public_key_fingerprint: string;
  serial_number: number;
  local_staff_ref: string;
  payload_ciphertext: string;
  payload_sha256: string;
  device_proof_signature: string;
  device_created_at: string | Date;
}

interface ClaimRow {
  serial_number: number;
  claim_kind: string;
  claim_ref: string;
  tenant_id: string;
}

class RollbackForConflict extends Error {
  constructor() {
    super('Offline staff sync conflict requires transaction rollback.');
    this.name = 'RollbackForConflict';
  }
}

function stableLeaseDigest(request: StaffOfflineSyncRequest): string {
  const p = request.lease.payload;
  // Must stay byte-for-byte aligned with the lease issuer's canonical
  // fixed-position payload encoding. Signature is included to bind the envelope.
  const canonical = JSON.stringify([
    p.version, p.leaseId, p.tenantId, p.deviceId,
    p.devicePublicKeyFingerprint, p.signingKeyFingerprint,
    p.serialStart, p.serialEnd, p.issuedAtMs, p.expiresAtMs,
    p.formatVersion, p.idempotencyKey, request.lease.signature,
  ]);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function asMillis(value: string | Date): number {
  const millis = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(millis) ? millis : Number.NaN;
}

function exactReceiptMatch(row: ReceiptRow, request: StaffOfflineSyncRequest, payloadSha256: string): boolean {
  return row.tenant_id === request.tenantId
    && row.device_id === request.deviceId
    && row.request_id === request.requestId
    && row.reservation_id === request.reservationId
    && row.lease_id === request.leaseId
    && row.device_public_key_fingerprint.trim() === request.devicePublicKeyFingerprint
    && Number(row.serial_number) === request.serialNumber
    && row.local_staff_ref === request.localStaffRef
    && row.payload_ciphertext === request.pendingStaffPayloadCiphertext
    && row.payload_sha256.trim() === payloadSha256
    && row.device_proof_signature === request.deviceProof.signature
    && asMillis(row.device_created_at) === request.createdAtMs;
}

/**
 * PostgreSQL repository for offline reservation receipts.
 *
 * This adapter is intentionally not wired into server.ts. The supplied
 * transaction provider must be backed by an approved PostgreSQL deployment
 * and must guarantee real BEGIN/COMMIT/ROLLBACK semantics.
 */
export class PostgresStaffOfflineSyncRepository implements StaffOfflineSyncRepository {
  private readonly database: StaffOfflinePgTransactionProvider;

  constructor(database: StaffOfflinePgTransactionProvider) {
    this.database = database;
  }

  async reconcile(input: {
    request: StaffOfflineSyncRequest;
    payloadSha256: string;
  }): Promise<StaffOfflineSyncDecision> {
    const { request, payloadSha256 } = input;
    const recomputedPayloadSha256 = createHash('sha256')
      .update(request.pendingStaffPayloadCiphertext, 'utf8')
      .digest('hex');
    if (recomputedPayloadSha256 !== payloadSha256) {
      throw new TypeError('Offline staff payload digest does not match the exact ciphertext.');
    }
    const proofSignature = request.deviceProof.signature;
    const leaseDigest = stableLeaseDigest(request);
    const deviceCreatedAt = new Date(request.createdAtMs).toISOString();

    try {
      return await this.database.transaction(async (tx) => {
        const leaseResult = await tx.query<LeaseRow>(
          `
            SELECT lease_id, tenant_id, device_id, device_public_key_fingerprint,
                   serial_start, serial_end, issued_at, expires_at,
                   signed_lease_sha256, revoked_at,
                   issued_at <= transaction_timestamp() AS issued_at_valid,
                   expires_at > transaction_timestamp() AS lease_current
              FROM public.staff_signin_authoritative_leases
             WHERE lease_id = $1
             FOR UPDATE
          `,
          [request.leaseId],
        );
        const lease = leaseResult.rows[0];
        if (!lease) {
          return { status: 'quarantined', reasonCode: 'LEASE_UNKNOWN' };
        }
        if (lease.tenant_id !== request.tenantId
          || lease.device_id !== request.deviceId
          || lease.device_public_key_fingerprint.trim() !== request.devicePublicKeyFingerprint
          || Number(lease.serial_start) !== request.lease.payload.serialStart
          || Number(lease.serial_end) !== request.lease.payload.serialEnd
          || asMillis(lease.issued_at) !== request.lease.payload.issuedAtMs
          || asMillis(lease.expires_at) !== request.lease.payload.expiresAtMs
          || lease.signed_lease_sha256.trim() !== leaseDigest) {
          return { status: 'quarantined', reasonCode: 'LEASE_INVALID' };
        }
        if (!lease.issued_at_valid) {
          return { status: 'quarantined', reasonCode: 'LEASE_INVALID' };
        }
        if (request.serialNumber < Number(lease.serial_start)
          || request.serialNumber > Number(lease.serial_end)) {
          return { status: 'quarantined', reasonCode: 'SERIAL_OUTSIDE_LEASE' };
        }

        // A receipt accepted while the lease was valid remains immutable
        // evidence. Exact retries may retrieve it after later expiry/revocation;
        // those lease states must still block any NEW receipt.
        const existing = await tx.query<ReceiptRow>(
          `
            SELECT receipt_id, tenant_id, device_id, request_id, reservation_id,
                   lease_id, device_public_key_fingerprint, serial_number,
                   local_staff_ref, payload_ciphertext, payload_sha256,
                   device_proof_signature, device_created_at
              FROM public.staff_signin_offline_sync_receipts
             WHERE tenant_id = $1 AND device_id = $2 AND request_id = $3
             FOR UPDATE
          `,
          [request.tenantId, request.deviceId, request.requestId],
        );
        if (existing.rows[0]) {
          const row = existing.rows[0];
          if (!exactReceiptMatch(row, request, payloadSha256)) {
            return { status: 'quarantined', reasonCode: 'REQUEST_ID_CONFLICT' };
          }
          return {
            status: 'already_received',
            receiptId: row.receipt_id,
            payloadSha256,
          };
        }

        if (lease.revoked_at !== null) {
          return { status: 'quarantined', reasonCode: 'LEASE_REVOKED' };
        }
        if (!lease.lease_current) {
          return { status: 'quarantined', reasonCode: 'LEASE_EXPIRED' };
        }

        // The lease issuer must pre-claim every serial in its range as
        // offline_lease in this same global namespace. Convert only the exact
        // pre-reserved slot; never allocate a new serial during sync.
        const claim = await tx.query<ClaimRow>(
          `
            UPDATE public.staff_signin_global_serial_claims
               SET claim_kind = 'offline_reservation',
                   claim_ref = $2
             WHERE serial_number = $1
               AND claim_kind = 'offline_lease'
               AND claim_ref = $3
               AND tenant_id = $4
            RETURNING serial_number, claim_kind, claim_ref, tenant_id
          `,
          [
            request.serialNumber,
            `offline:${request.reservationId}`,
            `lease:${request.leaseId}:${request.serialNumber}`,
            request.tenantId,
          ],
        );
        if (claim.rows.length !== 1) throw new RollbackForConflict();

        const inserted = await tx.query<{ receipt_id: string }>(
          `
            INSERT INTO public.staff_signin_offline_sync_receipts (
              tenant_id, device_id, request_id, reservation_id, lease_id,
              device_public_key_fingerprint, serial_number, local_staff_ref,
              payload_ciphertext, payload_sha256, device_proof_signature,
              device_created_at
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::timestamptz
            )
            ON CONFLICT DO NOTHING
            RETURNING receipt_id
          `,
          [
            request.tenantId, request.deviceId, request.requestId,
            request.reservationId, request.leaseId,
            request.devicePublicKeyFingerprint, request.serialNumber,
            request.localStaffRef, request.pendingStaffPayloadCiphertext,
            payloadSha256, proofSignature, deviceCreatedAt,
          ],
        );
        if (inserted.rows.length !== 1) throw new RollbackForConflict();

        return {
          status: 'accepted_for_review',
          receiptId: inserted.rows[0]!.receipt_id,
          payloadSha256,
        };
      });
    } catch (error) {
      if (!(error instanceof RollbackForConflict)) throw error;
      return this.classifyConflict(request, payloadSha256);
    }
  }

  private async classifyConflict(
    request: StaffOfflineSyncRequest,
    payloadSha256: string,
  ): Promise<StaffOfflineSyncDecision> {
    const byRequest = await this.database.query<ReceiptRow>(
      `
        SELECT receipt_id, tenant_id, device_id, request_id, reservation_id,
               lease_id, device_public_key_fingerprint, serial_number,
               local_staff_ref, payload_ciphertext, payload_sha256,
               device_proof_signature, device_created_at
          FROM public.staff_signin_offline_sync_receipts
         WHERE tenant_id = $1 AND device_id = $2 AND request_id = $3
      `,
      [request.tenantId, request.deviceId, request.requestId],
    );
    if (byRequest.rows[0]) {
      const row = byRequest.rows[0];
      return exactReceiptMatch(row, request, payloadSha256)
        ? { status: 'already_received', receiptId: row.receipt_id, payloadSha256 }
        : { status: 'quarantined', reasonCode: 'REQUEST_ID_CONFLICT' };
    }

    const byReservation = await this.database.query<{ receipt_id: string }>(
      'SELECT receipt_id FROM public.staff_signin_offline_sync_receipts WHERE reservation_id = $1',
      [request.reservationId],
    );
    if (byReservation.rows.length) {
      return { status: 'quarantined', reasonCode: 'RESERVATION_ID_CONFLICT' };
    }

    // Check tenant/staff binding before the generic serial-claim fallback.
    // After a failed INSERT, this request's own lease claim is expected to
    // remain present because the transaction rolled back; that is not proof
    // that another actor consumed the serial.
    const byStaff = await this.database.query<{ receipt_id: string }>(
      'SELECT receipt_id FROM public.staff_signin_offline_sync_receipts WHERE tenant_id = $1 AND local_staff_ref = $2',
      [request.tenantId, request.localStaffRef],
    );
    if (byStaff.rows.length) {
      return { status: 'quarantined', reasonCode: 'STAFF_REFERENCE_CONFLICT' };
    }

    const bySerial = await this.database.query<ClaimRow>(
      'SELECT serial_number, claim_kind, claim_ref, tenant_id FROM public.staff_signin_global_serial_claims WHERE serial_number = $1',
      [request.serialNumber],
    );
    if (bySerial.rows.length) {
      return { status: 'quarantined', reasonCode: 'SERIAL_ALREADY_CLAIMED' };
    }

    return { status: 'quarantined', reasonCode: 'RESERVATION_ID_CONFLICT' };
  }
}
