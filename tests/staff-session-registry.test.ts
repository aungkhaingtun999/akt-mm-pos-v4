import assert from 'node:assert/strict';
import test from 'node:test';
import { StaffSessionRegistry } from '../server/staff-session-registry.ts';

const identity = {
  tenantId: 'tenant_a',
  userId: 'staff_a',
  sessionJti: 'session-jti-1234567890',
  issuedAt: Date.parse('2026-12-18T00:00:00.000Z'),
  expiresAt: Date.parse('2026-12-18T12:00:00.000Z'),
};

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('staff session registry acquires, validates, and revokes a tenant-scoped session via RPC', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    calls.push({ url, body });
    if (url.endsWith('/akt_mm_acquire_staff_session_result')) return response('acquired');
    if (url.endsWith('/akt_mm_get_active_staff_session_jti')) return response('session-jti-1234567890');
    if (url.endsWith('/akt_mm_takeover_staff_session')) return response(true);
    if (url.endsWith('/akt_mm_validate_staff_session')) return response(true);
    if (url.endsWith('/akt_mm_revoke_staff_session')) return response(true);
    if (url.endsWith('/akt_mm_revoke_staff_sessions_for_user')) return response(true);
    return response({ message: 'unexpected rpc' }, 404);
  };
  const registry = new StaffSessionRegistry({
    url: 'https://example.supabase.co',
    apiKey: 'sb_secret_test_only',
    fetcher,
  });

  assert.equal(await registry.acquire(identity), 'acquired');
  assert.equal(await registry.getActiveSessionJti('tenant_a', 'staff_a'), 'session-jti-1234567890');
  assert.equal(await registry.takeover(identity, 'session-jti-1234567890'), true);
  assert.equal(await registry.validate({ tenantId: identity.tenantId, sub: identity.userId, jti: identity.sessionJti }), true);
  assert.equal(await registry.revoke({ tenantId: identity.tenantId, sub: identity.userId, jti: identity.sessionJti }), true);
  assert.equal(await registry.revokeUser('tenant_a', 'staff_a'), true);
  assert.equal(calls.length, 6);
  assert.equal(calls[0].body.p_tenant_id, 'tenant_a');
  assert.equal(calls[0].body.p_user_id, 'staff_a');
  assert.equal(calls[0].body.p_session_jti, identity.sessionJti);
  assert.equal(calls[1].url.endsWith('/akt_mm_get_active_staff_session_jti'), true);
  assert.equal(calls[2].url.endsWith('/akt_mm_takeover_staff_session'), true);
  assert.equal(calls[2].body.p_expected_session_jti, 'session-jti-1234567890');
  assert.equal(calls[2].body.p_session_jti, identity.sessionJti);
  assert.equal(calls[3].body.p_tenant_id, 'tenant_a');
  assert.equal(calls[5].url.endsWith('/akt_mm_revoke_staff_sessions_for_user'), true);
  assert.equal(calls[5].body.p_tenant_id, 'tenant_a');
  assert.equal(calls[5].body.p_user_id, 'staff_a');
});

test('staff session registry fails closed on Supabase errors', async () => {
  const registry = new StaffSessionRegistry({
    url: 'https://example.supabase.co',
    apiKey: 'sb_secret_test_only',
    fetcher: async () => response({ message: 'migration missing' }, 404),
  });
  await assert.rejects(() => registry.acquire(identity), /HTTP 404/);
});

test('staff session registry refuses to validate or revoke incomplete identities', async () => {
  let calls = 0;
  const registry = new StaffSessionRegistry({
    url: 'https://example.supabase.co',
    apiKey: 'sb_secret_test_only',
    fetcher: async () => { calls += 1; return response(true); },
  });
  assert.equal(await registry.validate({ tenantId: undefined, sub: identity.userId, jti: identity.sessionJti }), false);
  assert.equal(await registry.revoke({ tenantId: identity.tenantId, sub: '', jti: identity.sessionJti }), false);
  assert.equal(calls, 0);
});


test('staff session registry refuses to revoke all sessions for an incomplete identity', async () => {
  let calls = 0;
  const registry = new StaffSessionRegistry({
    url: 'https://example.supabase.co',
    apiKey: 'sb_secret_test_only',
    fetcher: async () => { calls += 1; return response(true); },
  });
  assert.equal(await registry.revokeUser('', 'staff_a'), false);
  assert.equal(await registry.revokeUser('tenant_a', '  '), false);
  assert.equal(calls, 0);
});
