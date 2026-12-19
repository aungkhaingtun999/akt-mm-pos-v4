import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PostgresStaffDeviceChallengeStore } from '../server/staff-device-challenge-postgres.ts';
import {
  PostgresStaffOfflineSyncRepository,
  type StaffOfflinePgConnection,
  type StaffOfflinePgResult,
  type StaffOfflinePgTransactionProvider,
} from '../server/staff-signin-offline-postgres-repository.ts';
import type { StaffOfflineSyncRequest } from '../server/staff-signin-offline-sync.ts';

interface PgQueryResult<Row> { rows: Row[]; rowCount: number | null }
interface PgClientLike {
  query<Row = Record<string, unknown>>(sql: string, values?: readonly unknown[]): Promise<PgQueryResult<Row>>;
  release(): void;
}
interface PgPoolLike {
  query<Row = Record<string, unknown>>(sql: string, values?: readonly unknown[]): Promise<PgQueryResult<Row>>;
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}
interface PgModule { Pool: new (options: { connectionString: string; max?: number }) => PgPoolLike }

class RealPostgresProvider implements StaffOfflinePgTransactionProvider {
  private readonly pool: PgPoolLike;

  constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  async query<Row>(sql: string, values?: readonly unknown[]): Promise<StaffOfflinePgResult<Row>> {
    const result = await this.pool.query<Row>(sql, values);
    return { rows: result.rows };
  }

  async transaction<T>(work: (connection: StaffOfflinePgConnection) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const value = await work({
        query: async <Row>(sql: string, values?: readonly unknown[]) => {
          const result = await client.query<Row>(sql, values);
          return { rows: result.rows };
        },
      });
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

function digestLease(request: StaffOfflineSyncRequest): string {
  const p = request.lease.payload;
  return createHash('sha256').update(JSON.stringify([
    p.version, p.leaseId, p.tenantId, p.deviceId,
    p.devicePublicKeyFingerprint, p.signingKeyFingerprint,
    p.serialStart, p.serialEnd, p.issuedAtMs, p.expiresAtMs,
    p.formatVersion, p.idempotencyKey, request.lease.signature,
  ])).digest('hex');
}

function makeRequest(input: {
  tenantId: string;
  deviceId: string;
  leaseId: string;
  serialNumber: number;
  requestId?: string;
  reservationId?: string;
  localStaffRef?: string;
  ciphertext?: string;
}): { request: StaffOfflineSyncRequest; payloadSha256: string } {
  const now = Date.now();
  const fingerprint = 'a'.repeat(64);
  const ciphertext = input.ciphertext
    ?? 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBB.CCCCCCCCCCCCCCCCCCCCCC';
  const leasePayload = {
    version: 1 as const,
    leaseId: input.leaseId,
    tenantId: input.tenantId,
    deviceId: input.deviceId,
    devicePublicKeyFingerprint: fingerprint,
    signingKeyFingerprint: 'b'.repeat(64),
    serialStart: 100,
    serialEnd: 110,
    issuedAtMs: now - 60_000,
    expiresAtMs: now + 3_600_000,
    formatVersion: 'staff-signin-id-10char-v1' as const,
    idempotencyKey: randomUUID(),
  };
  const requestId = input.requestId ?? randomUUID();
  const reservationId = input.reservationId ?? randomUUID();
  const localStaffRef = input.localStaffRef ?? randomUUID();
  const payloadSha256 = createHash('sha256').update(ciphertext, 'utf8').digest('hex');
  const request: StaffOfflineSyncRequest = {
    requestId,
    reservationId,
    leaseId: input.leaseId,
    tenantId: input.tenantId,
    deviceId: input.deviceId,
    devicePublicKeyFingerprint: fingerprint,
    lease: { payload: leasePayload, signature: 'S'.repeat(86) },
    deviceProof: {
      payload: {
        version: 1,
        requestId,
        reservationId,
        leaseId: input.leaseId,
        tenantId: input.tenantId,
        deviceId: input.deviceId,
        devicePublicKeyFingerprint: fingerprint,
        serialNumber: input.serialNumber,
        localStaffRef,
        payloadSha256,
        createdAtMs: now,
      },
      signature: 'P'.repeat(86),
    },
    serialNumber: input.serialNumber,
    localStaffRef,
    pendingStaffPayloadCiphertext: ciphertext,
    createdAtMs: now,
  };
  return { request, payloadSha256 };
}

const connectionString = process.env.DATABASE_URL;

test('real PostgreSQL 17: offline receipt concurrency and rollback', {
  skip: !connectionString,
}, async (t) => {
  const require = createRequire(import.meta.url);
  const { Pool } = require('pg') as PgModule;
  const pool = new Pool({ connectionString: connectionString!, max: 16 });
  const provider = new RealPostgresProvider(pool);
  const repository = new PostgresStaffOfflineSyncRepository(provider);

  try {
    const migration = await readFile(
      new URL('../db/staff-signin/004_offline_sync_receipts.sql', import.meta.url),
      'utf8',
    );
    await pool.query(migration);
    const challengeMigration = await readFile(
      new URL('../db/staff-signin/001_staff_device_challenges.sql', import.meta.url),
      'utf8',
    );
    await pool.query(challengeMigration);
    const challengeStore = new PostgresStaffDeviceChallengeStore(provider);

    async function seed(serialNumber: number) {
      const tenantId = `pg-it-${randomUUID()}`;
      const deviceId = `device-${randomUUID()}`;
      const leaseId = randomUUID();
      const item = makeRequest({ tenantId, deviceId, leaseId, serialNumber });
      const p = item.request.lease.payload;
      await pool.query(
        `INSERT INTO public.staff_signin_authoritative_leases
          (lease_id, tenant_id, device_id, device_public_key_fingerprint,
           serial_start, serial_end, issued_at, expires_at, signed_lease_sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [leaseId, tenantId, deviceId, item.request.devicePublicKeyFingerprint,
          p.serialStart, p.serialEnd, new Date(p.issuedAtMs).toISOString(),
          new Date(p.expiresAtMs).toISOString(), digestLease(item.request)],
      );
      await pool.query(
        `INSERT INTO public.staff_signin_global_serial_claims
          (serial_number, claim_kind, claim_ref, tenant_id)
         VALUES ($1,'offline_lease',$2,$3)`,
        [serialNumber, `lease:${leaseId}:${serialNumber}`, tenantId],
      );
      return item;
    }

    await t.test('same request submitted concurrently creates one receipt', async () => {
      const item = await seed(101);
      const results = await Promise.all(
        Array.from({ length: 12 }, () => repository.reconcile(item)),
      );
      assert.equal(results.filter((x) => x.status === 'accepted_for_review').length, 1);
      assert.equal(results.filter((x) => x.status === 'already_received').length, 11);
      const count = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.staff_signin_offline_sync_receipts WHERE request_id = $1',
        [item.request.requestId],
      );
      assert.equal(Number(count.rows[0]?.count), 1);
      const claim = await pool.query<{ claim_kind: string }>(
        'SELECT claim_kind FROM public.staff_signin_global_serial_claims WHERE serial_number = $1',
        [item.request.serialNumber],
      );
      assert.equal(claim.rows[0]?.claim_kind, 'offline_reservation');
    });

    await t.test('different requests cannot consume the same serial', async () => {
      const first = await seed(102);
      const secondRequest = makeRequest({
        tenantId: first.request.tenantId,
        deviceId: first.request.deviceId,
        leaseId: first.request.leaseId,
        serialNumber: 102,
      });
      secondRequest.request.lease = first.request.lease;
      const results = await Promise.all([
        repository.reconcile(first),
        repository.reconcile(secondRequest),
      ]);
      assert.equal(results.filter((x) => x.status === 'accepted_for_review').length, 1);
      assert.deepEqual(
        results.filter((x) => x.status === 'quarantined').map((x) => x.reasonCode),
        ['SERIAL_ALREADY_CLAIMED'],
      );
      const count = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.staff_signin_offline_sync_receipts WHERE serial_number = 102',
      );
      assert.equal(Number(count.rows[0]?.count), 1);
    });

    await t.test('same tenant staff reference cannot be attached to a second serial', async () => {
      const first = await seed(104);
      await pool.query(
        `INSERT INTO public.staff_signin_global_serial_claims
          (serial_number, claim_kind, claim_ref, tenant_id)
         VALUES (105,'offline_lease',$1,$2)`,
        [`lease:${first.request.leaseId}:105`, first.request.tenantId],
      );
      const second = makeRequest({
        tenantId: first.request.tenantId,
        deviceId: first.request.deviceId,
        leaseId: first.request.leaseId,
        serialNumber: 105,
      });
      second.request.lease = first.request.lease;
      second.request.localStaffRef = first.request.localStaffRef;
      second.request.deviceProof.payload.localStaffRef = first.request.localStaffRef;

      const accepted = await repository.reconcile(first);
      assert.equal(accepted.status, 'accepted_for_review');
      const conflict = await repository.reconcile(second);
      assert.deepEqual(conflict, {
        status: 'quarantined',
        reasonCode: 'STAFF_REFERENCE_CONFLICT',
      });

      const claim = await pool.query<{ claim_kind: string; claim_ref: string }>(
        'SELECT claim_kind, claim_ref FROM public.staff_signin_global_serial_claims WHERE serial_number = 105',
      );
      assert.equal(claim.rows[0]?.claim_kind, 'offline_lease');
      assert.equal(claim.rows[0]?.claim_ref, `lease:${first.request.leaseId}:105`);
      const receipts = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.staff_signin_offline_sync_receipts WHERE tenant_id = $1 AND local_staff_ref = $2',
        [first.request.tenantId, first.request.localStaffRef],
      );
      assert.equal(Number(receipts.rows[0]?.count), 1);
    });

    await t.test('device challenge is consumed exactly once under concurrent replay', async () => {
      const now = Date.now();
      const challengeId = randomUUID();
      const leaseId = randomUUID();
      const tenantId = `pg-challenge-${randomUUID()}`;
      const deviceId = `device-${randomUUID()}`;
      const requestId = randomUUID();
      const nonce = randomUUID().replace(/-/gu, '');
      await pool.query(
        `INSERT INTO public.staff_device_challenges
          (challenge_id, nonce, lease_id, tenant_id, device_id, device_public_key_fingerprint, request_id, issued_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [challengeId, nonce, leaseId, tenantId, deviceId, 'a'.repeat(64), requestId,
          new Date(now - 1_000).toISOString(), new Date(now + 60_000).toISOString()],
      );

      const consumption = {
        challengeId, nonce, leaseId, tenantId, deviceId, requestId,
        devicePublicKeyFingerprint: 'a'.repeat(64), consumedAtMs: now,
      };
      assert.equal(await challengeStore.consumeOnce({
        ...consumption,
        devicePublicKeyFingerprint: 'c'.repeat(64),
      }), false);
      const results = await Promise.all(
        Array.from({ length: 12 }, () => challengeStore.consumeOnce(consumption)),
      );
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(results.filter((value) => !value).length, 11);

      const persisted = await pool.query<{ consumed_at: string | null }>(
        'SELECT consumed_at::text AS consumed_at FROM public.staff_device_challenges WHERE challenge_id = $1',
        [challengeId],
      );
      assert.ok(persisted.rows[0]?.consumed_at);

      assert.equal(
        await challengeStore.consumeOnce({ ...consumption, requestId: randomUUID() }),
        false,
      );

      const expiredId = randomUUID();
      const expiredNow = Date.now();
      await pool.query(
        `INSERT INTO public.staff_device_challenges
          (challenge_id, nonce, lease_id, tenant_id, device_id, device_public_key_fingerprint, request_id, issued_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [expiredId, randomUUID().replace(/-/gu, ''), randomUUID(), tenantId, deviceId,
          'a'.repeat(64), randomUUID(), new Date(expiredNow - 120_000).toISOString(),
          new Date(expiredNow - 60_000).toISOString()],
      );
      const expired = await pool.query<{
        nonce: string; lease_id: string; tenant_id: string; device_id: string;
        device_public_key_fingerprint: string; request_id: string;
      }>(
        `SELECT nonce, lease_id, tenant_id, device_id, device_public_key_fingerprint, request_id
           FROM public.staff_device_challenges WHERE challenge_id = $1`,
        [expiredId],
      );
      const row = expired.rows[0]!;
      assert.equal(await challengeStore.consumeOnce({
        challengeId: expiredId,
        nonce: row.nonce,
        leaseId: row.lease_id,
        tenantId: row.tenant_id,
        deviceId: row.device_id,
        requestId: row.request_id,
        devicePublicKeyFingerprint: row.device_public_key_fingerprint,
        consumedAtMs: expiredNow,
      }), false);
    });

    await t.test('failed receipt insert rolls back the serial claim conversion', async () => {
      const invalid = makeRequest({
        tenantId: `pg-it-${randomUUID()}`,
        deviceId: `device-${randomUUID()}`,
        leaseId: randomUUID(),
        serialNumber: 103,
        ciphertext: 'invalid-ciphertext-envelope',
      });
      const p = invalid.request.lease.payload;
      await pool.query(
        `INSERT INTO public.staff_signin_authoritative_leases
          (lease_id, tenant_id, device_id, device_public_key_fingerprint,
           serial_start, serial_end, issued_at, expires_at, signed_lease_sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [invalid.request.leaseId, invalid.request.tenantId, invalid.request.deviceId,
          invalid.request.devicePublicKeyFingerprint, p.serialStart, p.serialEnd,
          new Date(p.issuedAtMs).toISOString(), new Date(p.expiresAtMs).toISOString(),
          digestLease(invalid.request)],
      );
      await pool.query(
        `INSERT INTO public.staff_signin_global_serial_claims
          (serial_number, claim_kind, claim_ref, tenant_id)
         VALUES (103,'offline_lease',$1,$2)`,
        [`lease:${invalid.request.leaseId}:103`, invalid.request.tenantId],
      );

      await assert.rejects(() => repository.reconcile(invalid));
      const claim = await pool.query<{ claim_kind: string; claim_ref: string }>(
        'SELECT claim_kind, claim_ref FROM public.staff_signin_global_serial_claims WHERE serial_number = 103',
      );
      assert.equal(claim.rows[0]?.claim_kind, 'offline_lease');
      assert.equal(claim.rows[0]?.claim_ref, `lease:${invalid.request.leaseId}:103`);
      const receipt = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.staff_signin_offline_sync_receipts WHERE request_id = $1',
        [invalid.request.requestId],
      );
      assert.equal(Number(receipt.rows[0]?.count), 0);
    });
  } finally {
    await pool.end();
  }
});
