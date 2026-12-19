import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  PostgresStaffOfflineSyncRepository,
  type StaffOfflinePgConnection,
  type StaffOfflinePgResult,
  type StaffOfflinePgTransactionProvider,
} from '../server/staff-signin-offline-postgres-repository.ts';
import type { StaffOfflineSyncRequest } from '../server/staff-signin-offline-sync.ts';

const fingerprint = 'a'.repeat(64);
const ciphertext = `v1.${'A'.repeat(16)}.${'B'.repeat(24)}.${'C'.repeat(22)}`;
const createdAtMs = 1_800_000_000_000;
const leasePayload = {
  version: 1 as const,
  leaseId: '123e4567-e89b-42d3-a456-426614174000',
  tenantId: 'tenant-test',
  deviceId: 'device-test',
  devicePublicKeyFingerprint: fingerprint,
  signingKeyFingerprint: 'b'.repeat(64),
  serialStart: 100,
  serialEnd: 110,
  issuedAtMs: 1_700_000_000_000,
  expiresAtMs: 1_900_000_000_000,
  formatVersion: 'staff-signin-id-10char-v1' as const,
  idempotencyKey: 'lease-issue-test',
};
const signature = 'S'.repeat(86);
const request: StaffOfflineSyncRequest = {
  requestId: 'request-001',
  reservationId: 'reservation-001',
  leaseId: leasePayload.leaseId,
  tenantId: leasePayload.tenantId,
  deviceId: leasePayload.deviceId,
  devicePublicKeyFingerprint: fingerprint,
  lease: { payload: leasePayload, signature },
  deviceProof: {
    payload: {
      version: 1,
      requestId: 'request-001',
      reservationId: 'reservation-001',
      leaseId: leasePayload.leaseId,
      tenantId: leasePayload.tenantId,
      deviceId: leasePayload.deviceId,
      devicePublicKeyFingerprint: fingerprint,
      serialNumber: 101,
      localStaffRef: 'local-staff-001',
      payloadSha256: createHash('sha256').update(ciphertext).digest('hex'),
      createdAtMs,
    },
    signature: 'P'.repeat(86),
  },
  serialNumber: 101,
  localStaffRef: 'local-staff-001',
  pendingStaffPayloadCiphertext: ciphertext,
  createdAtMs,
};

const leaseDigest = createHash('sha256').update(JSON.stringify([
  leasePayload.version, leasePayload.leaseId, leasePayload.tenantId,
  leasePayload.deviceId, leasePayload.devicePublicKeyFingerprint,
  leasePayload.signingKeyFingerprint, leasePayload.serialStart,
  leasePayload.serialEnd, leasePayload.issuedAtMs, leasePayload.expiresAtMs,
  leasePayload.formatVersion, leasePayload.idempotencyKey, signature,
])).digest('hex');
const payloadSha256 = createHash('sha256').update(ciphertext).digest('hex');

function receiptRow(overrides: Record<string, unknown> = {}) {
  return {
    receipt_id: 'receipt-001',
    tenant_id: request.tenantId,
    device_id: request.deviceId,
    request_id: request.requestId,
    reservation_id: request.reservationId,
    lease_id: request.leaseId,
    device_public_key_fingerprint: fingerprint,
    serial_number: request.serialNumber,
    local_staff_ref: request.localStaffRef,
    payload_ciphertext: ciphertext,
    payload_sha256: payloadSha256,
    device_proof_signature: request.deviceProof.signature,
    device_created_at: new Date(createdAtMs).toISOString(),
    ...overrides,
  };
}

class FakePgProvider implements StaffOfflinePgTransactionProvider {
  rolledBack = false;
  committed = false;
  mode: 'accept' | 'claim-conflict' | 'existing-exact' | 'existing-mismatch'
    | 'existing-exact-expired' | 'existing-exact-revoked'
    | 'lease-expired' | 'lease-revoked' | 'lease-unknown'
    | 'lease-time-mismatch' = 'accept';

  async transaction<T>(work: (connection: StaffOfflinePgConnection) => Promise<T>): Promise<T> {
    try {
      const value = await work({
        query: async <Row>(sql: string): Promise<StaffOfflinePgResult<Row>> => {
          if (sql.includes('FROM public.staff_signin_authoritative_leases')) {
            if (this.mode === 'lease-unknown') return { rows: [] };
            return { rows: [{
              lease_id: request.leaseId,
              tenant_id: request.tenantId,
              device_id: request.deviceId,
              device_public_key_fingerprint: fingerprint,
              serial_start: 100,
              serial_end: 110,
              issued_at: new Date(leasePayload.issuedAtMs + (this.mode === 'lease-time-mismatch' ? 1_000 : 0)).toISOString(),
              expires_at: new Date(leasePayload.expiresAtMs).toISOString(),
              signed_lease_sha256: leaseDigest,
              revoked_at: this.mode === 'lease-revoked' || this.mode === 'existing-exact-revoked'
                ? new Date().toISOString() : null,
              issued_at_valid: true,
              lease_current: this.mode !== 'lease-expired' && this.mode !== 'existing-exact-expired',
            }] as unknown as Row[] };
          }
          if (sql.includes('FROM public.staff_signin_offline_sync_receipts')) {
            if (this.mode === 'existing-exact' || this.mode === 'existing-exact-expired'
              || this.mode === 'existing-exact-revoked') {
              return { rows: [receiptRow() as unknown as Row] };
            }
            if (this.mode === 'existing-mismatch') {
              return { rows: [receiptRow({ payload_sha256: 'f'.repeat(64) }) as unknown as Row] };
            }
            return { rows: [] };
          }
          if (sql.includes('UPDATE public.staff_signin_global_serial_claims')) {
            return this.mode === 'claim-conflict'
              ? { rows: [] }
              : { rows: [{
                serial_number: request.serialNumber,
                claim_kind: 'offline_reservation',
                claim_ref: `offline:${request.reservationId}`,
                tenant_id: request.tenantId,
              } as unknown as Row] };
          }
          if (sql.includes('INSERT INTO public.staff_signin_offline_sync_receipts')) {
            return { rows: [{ receipt_id: 'receipt-new' } as unknown as Row] };
          }
          throw new Error(`Unexpected transaction SQL: ${sql}`);
        },
      });
      this.committed = true;
      return value;
    } catch (error) {
      this.rolledBack = true;
      throw error;
    }
  }

  async query<Row>(sql: string): Promise<StaffOfflinePgResult<Row>> {
    if (sql.includes('WHERE serial_number = $1')) {
      return this.mode === 'claim-conflict'
        ? { rows: [{ serial_number: request.serialNumber, claim_kind: 'online_staff', claim_ref: 'online:existing', tenant_id: request.tenantId } as unknown as Row] }
        : { rows: [] };
    }
    return { rows: [] };
  }
}

test('Postgres repository commits an accepted receipt after serial claim', async () => {
  const db = new FakePgProvider();
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, {
    status: 'accepted_for_review',
    receiptId: 'receipt-new',
    payloadSha256,
  });
  assert.equal(db.committed, true);
  assert.equal(db.rolledBack, false);
});

test('Postgres repository returns the original receipt for an exact retry', async () => {
  const db = new FakePgProvider();
  db.mode = 'existing-exact';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, {
    status: 'already_received',
    receiptId: 'receipt-001',
    payloadSha256,
  });
});

test('Postgres repository returns exact prior receipt after lease expiry', async () => {
  const db = new FakePgProvider();
  db.mode = 'existing-exact-expired';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, {
    status: 'already_received',
    receiptId: 'receipt-001',
    payloadSha256,
  });
});

test('Postgres repository returns exact prior receipt after lease revocation', async () => {
  const db = new FakePgProvider();
  db.mode = 'existing-exact-revoked';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, {
    status: 'already_received',
    receiptId: 'receipt-001',
    payloadSha256,
  });
});

test('Postgres repository quarantines changed payload for the same request ID', async () => {
  const db = new FakePgProvider();
  db.mode = 'existing-mismatch';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, {
    status: 'quarantined',
    reasonCode: 'REQUEST_ID_CONFLICT',
  });
});

test('Postgres repository rolls back when the global serial is already claimed', async () => {
  const db = new FakePgProvider();
  db.mode = 'claim-conflict';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, {
    status: 'quarantined',
    reasonCode: 'SERIAL_ALREADY_CLAIMED',
  });
  assert.equal(db.rolledBack, true);
  assert.equal(db.committed, false);
});

test('Postgres repository rejects a caller-supplied digest that differs from ciphertext', async () => {
  const db = new FakePgProvider();
  const repo = new PostgresStaffOfflineSyncRepository(db);
  await assert.rejects(
    () => repo.reconcile({ request, payloadSha256: 'f'.repeat(64) }),
    /digest does not match/,
  );
  assert.equal(db.committed, false);
});

test('Postgres repository rejects database lease timestamps that differ from the signed lease', async () => {
  const db = new FakePgProvider();
  db.mode = 'lease-time-mismatch';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'LEASE_INVALID' });
  assert.equal(db.committed, true);
});

test('Postgres repository quarantines an expired lease distinctly', async () => {
  const db = new FakePgProvider();
  db.mode = 'lease-expired';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'LEASE_EXPIRED' });
});

test('Postgres repository quarantines a revoked lease distinctly', async () => {
  const db = new FakePgProvider();
  db.mode = 'lease-revoked';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'LEASE_REVOKED' });
});

test('Postgres repository quarantines an unknown lease distinctly', async () => {
  const db = new FakePgProvider();
  db.mode = 'lease-unknown';
  const repo = new PostgresStaffOfflineSyncRepository(db);
  const result = await repo.reconcile({ request, payloadSha256 });
  assert.deepEqual(result, { status: 'quarantined', reasonCode: 'LEASE_UNKNOWN' });
});
