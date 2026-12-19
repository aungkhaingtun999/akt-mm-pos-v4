import type {
  StaffDeviceChallengeConsumption,
  StaffDeviceChallengeStore,
} from './staff-signin-lease.ts';

export interface StaffChallengeQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
}

export interface StaffChallengeQueryable {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[],
  ): Promise<StaffChallengeQueryResult<Row>>;
}

/**
 * PostgreSQL implementation of the single-use challenge contract.
 *
 * The conditional UPDATE is the synchronization primitive: concurrent
 * consumers may race, but only one can transition consumed_at from NULL.
 * The expiry check uses the persisted expires_at value, not caller input.
 */
export class PostgresStaffDeviceChallengeStore implements StaffDeviceChallengeStore {
  private readonly database: StaffChallengeQueryable;

  constructor(database: StaffChallengeQueryable) {
    this.database = database;
  }

  async consumeOnce(challenge: StaffDeviceChallengeConsumption): Promise<boolean> {
    if (!Number.isSafeInteger(challenge.consumedAtMs) || challenge.consumedAtMs < 0) {
      return false;
    }

    const consumedAt = new Date(challenge.consumedAtMs);
    if (!Number.isFinite(consumedAt.getTime())) return false;

    const result = await this.database.query<{ challenge_id: string }>(
      `
        UPDATE staff_device_challenges
           SET consumed_at = $8::timestamptz
         WHERE challenge_id = $1::uuid
           AND nonce = $2
           AND lease_id = $3::uuid
           AND tenant_id = $4
           AND device_id = $5
           AND request_id = $6
           AND device_public_key_fingerprint = $7
           AND issued_at <= $8::timestamptz
           AND expires_at > $8::timestamptz
           AND consumed_at IS NULL
        RETURNING challenge_id
      `,
      [
        challenge.challengeId,
        challenge.nonce,
        challenge.leaseId,
        challenge.tenantId,
        challenge.deviceId,
        challenge.requestId,
        challenge.devicePublicKeyFingerprint,
        consumedAt.toISOString(),
      ],
    );

    return result.rows.length === 1;
  }
}
