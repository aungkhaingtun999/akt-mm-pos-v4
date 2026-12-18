import assert from 'node:assert/strict';
import test from 'node:test';
import { NeonStaffSessionRegistry } from '../server/neon-staff-session-registry.ts';

const identity = {
  tenantId: 'tenant_neon_test',
  userId: 'staff_neon_test',
  sessionJti: 'neon-session-jti-00000001',
  issuedAt: Date.parse('2026-12-18T05:00:00.000Z'),
  expiresAt: Date.parse('2026-12-18T17:00:00.000Z'),
};

test('Neon registry delegates acquire, active-session lookup, takeover, validate, revoke, and revoke-user to parameterized SQL operations', async () => {
  const calls: Array<{ operation: string; args: readonly unknown[] }> = [];
  const registry = new NeonStaffSessionRegistry({
    connectionString: 'postgresql://akt_mm_session_runtime:test@ep-test.ap-southeast-1.aws.neon.tech/akt_mm_staging?sslmode=require',
    rpcRunner: async (operation, args) => {
      calls.push({ operation, args });
      if (operation === 'acquire') return 'acquired';
      if (operation === 'getActiveSessionJti') return 'neon-session-jti-00000001';
      return true;
    },
  });

  assert.equal(await registry.acquire(identity), 'acquired');
  assert.equal(await registry.getActiveSessionJti(identity.tenantId, identity.userId), identity.sessionJti);
  assert.equal(await registry.takeover(identity, identity.sessionJti), true);
  assert.equal(await registry.validate({ tenantId: identity.tenantId, sub: identity.userId, jti: identity.sessionJti }), true);
  assert.equal(await registry.revoke({ tenantId: identity.tenantId, sub: identity.userId, jti: identity.sessionJti }), true);
  assert.equal(await registry.revokeUser(identity.tenantId, identity.userId), true);

  assert.deepEqual(calls.map((call) => call.operation), ['acquire', 'getActiveSessionJti', 'takeover', 'validate', 'revoke', 'revokeUser']);
  assert.deepEqual(calls[0].args, [
    identity.tenantId,
    identity.userId,
    identity.sessionJti,
    '2026-12-18T05:00:00.000Z',
    '2026-12-18T17:00:00.000Z',
  ]);
  assert.deepEqual(calls[1].args, [identity.tenantId, identity.userId]);
  assert.deepEqual(calls[2].args, [identity.tenantId, identity.userId, identity.sessionJti, identity.sessionJti, '2026-12-18T05:00:00.000Z', '2026-12-18T17:00:00.000Z']);
  assert.deepEqual(calls[5].args, [identity.tenantId, identity.userId]);
});

test('Neon registry fails closed for incomplete identities and false RPC results', async () => {
  let calls = 0;
  const registry = new NeonStaffSessionRegistry({
    connectionString: 'postgresql://akt_mm_session_runtime:test@ep-test.ap-southeast-1.aws.neon.tech/akt_mm_staging?sslmode=require',
    rpcRunner: async (operation) => {
      calls += 1;
      return operation === 'acquire' ? 'already_active' : false;
    },
  });

  assert.equal(await registry.validate({ tenantId: undefined, sub: identity.userId, jti: identity.sessionJti }), false);
  assert.equal(await registry.revoke({ tenantId: identity.tenantId, sub: '', jti: identity.sessionJti }), false);
  assert.equal(await registry.revokeUser('', identity.userId), false);
  assert.equal(await registry.acquire({ ...identity, sessionJti: 'short' }), 'invalid');
  assert.equal(calls, 0);

  assert.equal(await registry.acquire(identity), 'already_active');
  assert.equal(calls, 1);
});

test('Neon registry rejects non-Neon and non-PostgreSQL connection URLs', () => {
  assert.throws(
    () => new NeonStaffSessionRegistry({
      connectionString: 'https://example.com/database',
      rpcRunner: async () => true,
    }),
    /PostgreSQL connection URL hosted by Neon/,
  );
  assert.throws(
    () => new NeonStaffSessionRegistry({
      connectionString: 'postgresql://user:pass@db.example.com/database',
      rpcRunner: async () => true,
    }),
    /PostgreSQL connection URL hosted by Neon/,
  );
  assert.throws(
    () => new NeonStaffSessionRegistry({
      connectionString: 'postgresql://akt_mm_staging_owner:pass@ep-test.ap-southeast-1.aws.neon.tech/akt_mm_staging',
      rpcRunner: async () => true,
    }),
    /least-privileged akt_mm_session_runtime role/,
  );
});
