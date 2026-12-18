import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createInitialDatabase } from '../server/seed.ts';
import { hashPassword } from '../server/auth.ts';
import { NeonStaffSessionRegistry } from '../server/neon-staff-session-registry.ts';

const PASSWORD = 'NeonRuntimeOnlyPassword#2026';

async function reservePort(): Promise<number> {
  const server = (await import('node:http')).createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

function decodeSession(token: string): { tenantId: string; sub: string; jti: string } {
  const segment = token.split('.')[0];
  assert.ok(segment, 'login response must contain a signed session payload');
  const payload = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as Record<string, unknown>;
  assert.equal(typeof payload.tenantId, 'string');
  assert.equal(typeof payload.sub, 'string');
  assert.equal(typeof payload.jti, 'string');
  return { tenantId: String(payload.tenantId), sub: String(payload.sub), jti: String(payload.jti) };
}

test('real app runtime enforces one active staff device through Neon staging', { timeout: 120000 }, async (t) => {
  const connectionString = process.env.NEON_DATABASE_URL?.trim() || '';
  assert.ok(connectionString, 'NEON_DATABASE_URL secret is required for this staging-only test');
  const parsed = new URL(connectionString);
  assert.ok(['postgres:', 'postgresql:'].includes(parsed.protocol), 'Neon URL must use PostgreSQL');
  assert.ok(parsed.hostname.toLowerCase().endsWith('.neon.tech'), 'Neon URL must target Neon');
  assert.equal(decodeURIComponent(parsed.username), 'akt_mm_session_runtime', 'must use least-privileged runtime role');
  assert.equal(decodeURIComponent(parsed.pathname.replace(/^\//, '')), 'akt_mm_staging', 'must target the akt_mm_staging database');

  const registry = new NeonStaffSessionRegistry({ connectionString });
  const suffix = randomUUID().replace(/-/g, '');
  const tenantId = 'pr77_neon_runtime_' + suffix;
  const userId = 'pr77_neon_staff_' + suffix;
  const email = 'pr77-neon-' + suffix + '@runtime.invalid';
  const root = await mkdtemp(path.join(os.tmpdir(), 'akt-neon-staff-session-'));
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir, { recursive: true });

  const db = createInitialDatabase();
  const tenant = db.tenants[0];
  assert.ok(tenant);
  tenant.id = tenantId;
  tenant.name = 'PR77 isolated Neon runtime test';
  const staff = db.staff.find((member) => member.id === 'stf_mm_cashier' && member.tenantId === 'ten_mingalar_mart');
  assert.ok(staff);
  staff.id = userId;
  staff.tenantId = tenantId;
  staff.email = email;
  staff.passwordHash = hashPassword(PASSWORD);
  staff.active = true;
  await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(db), 'utf8');

  const appPort = await reservePort();
  let child: ChildProcess | undefined;
  let acquiredTokens: string[] = [];
  t.after(async () => {
    for (const token of acquiredTokens) {
      try { await registry.revoke(decodeSession(token)); } catch { /* preserve the original test failure */ }
    }
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    await rm(root, { recursive: true, force: true });
  });

  child = spawn(process.execPath, ['--experimental-strip-types', 'server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AKT_MM_POS_TEST_MODE: '1',
      AKT_MM_POS_TEST_STAFF_SESSION_REGISTRY: '1',
      AKT_MM_POS_STAFF_SESSION_REGISTRY_PROVIDER: 'neon',
      AKT_MM_POS_DATA_DIR: dataDir,
      AKT_MM_POS_PORT: String(appPort),
      NEON_DATABASE_URL: connectionString,
      SESSION_SECRET: 'pr77-neon-runtime-test-secret-not-for-production',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let logs = '';
  child.stdout?.on('data', (chunk) => { logs += String(chunk); });
  child.stderr?.on('data', (chunk) => { logs += String(chunk); });
  const base = 'http://127.0.0.1:' + appPort;
  let ready = false;
  for (let attempt = 0; attempt < 160; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const response = await fetch(base + '/api/auth/status');
      if (response.ok) { ready = true; break; }
    } catch { /* server is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, 'Neon-backed test server did not become ready. Logs: ' + logs);

  async function login(extra: Record<string, unknown> = {}) {
    const response = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'staff', email, password: PASSWORD, ...extra }),
    });
    const raw = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw) as Record<string, unknown>; } catch { /* include raw status below */ }
    return { status: response.status, body };
  }

  async function logout(token: string) {
    const response = await fetch(base + '/api/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: '{}',
    });
    return response.status;
  }

  // Simultaneous app-level logins must resolve to exactly one winner against Neon.
  const simultaneous = await Promise.all([login(), login()]);
  const winners = simultaneous.filter((result) => result.status === 200);
  const blocked = simultaneous.filter((result) => result.status === 409);
  for (const result of winners) acquiredTokens.push(String(result.body.token));
  assert.equal(winners.length, 1, JSON.stringify(simultaneous.map((result) => ({ status: result.status, body: result.body }))));
  assert.equal(blocked.length, 1, JSON.stringify(simultaneous.map((result) => ({ status: result.status, body: result.body }))));
  assert.equal(blocked[0].body.code, 'STAFF_ALREADY_SIGNED_IN');
  const activeJti = blocked[0].body.activeSessionJti;
  assert.equal(typeof activeJti, 'string', 'conflict must return the opaque active-session identifier for CAS takeover');

  const firstToken = acquiredTokens[0];
  assert.ok(firstToken);
  const firstIdentity = decodeSession(firstToken);
  const activeApiResponse = await fetch(base + '/api/bootstrap', {
    headers: { authorization: 'Bearer ' + firstToken },
  });
  assert.equal(activeApiResponse.status, 200, 'the active Neon-backed session must access tenant APIs');

  // Explicit takeover revalidates the password and atomically replaces the exact session shown in the conflict.
  const takeover = await login({ takeoverConfirmed: true, takeoverExpectedSessionJti: activeJti });
  assert.equal(takeover.status, 200, JSON.stringify(takeover.body));
  const takeoverToken = String(takeover.body.token);
  acquiredTokens.push(takeoverToken);
  const takeoverIdentity = decodeSession(takeoverToken);
  assert.equal(await registry.validate(firstIdentity), false, 'the previous device must be invalid after takeover');
  assert.equal(await registry.validate(takeoverIdentity), true, 'the confirmed device must be active after takeover');

  const oldDeviceResponse = await fetch(base + '/api/bootstrap', {
    headers: { authorization: 'Bearer ' + firstToken },
  });
  assert.equal(oldDeviceResponse.status, 401, 'the previous device must be rejected on its next API request');
  const takeoverDeviceResponse = await fetch(base + '/api/bootstrap', {
    headers: { authorization: 'Bearer ' + takeoverToken },
  });
  assert.equal(takeoverDeviceResponse.status, 200, 'the confirmed device must access tenant APIs');

  // A concurrent/stale confirmation carrying the previous JTI must not displace the winner.
  const staleTakeover = await login({ takeoverConfirmed: true, takeoverExpectedSessionJti: activeJti });
  assert.equal(staleTakeover.status, 409, JSON.stringify(staleTakeover.body));
  assert.equal(staleTakeover.body.code, 'STAFF_SESSION_TAKEOVER_STALE');
  assert.equal(await registry.validate(takeoverIdentity), true, 'a stale takeover must not revoke the winning device');

  assert.equal(await logout(takeoverToken), 200);
  acquiredTokens = [];
  assert.equal(await registry.validate(takeoverIdentity), false, 'logout must revoke the takeover session');

  const afterLogout = await login();
  assert.equal(afterLogout.status, 200, JSON.stringify(afterLogout.body));
  const secondToken = String(afterLogout.body.token);
  acquiredTokens.push(secondToken);
  const identity = decodeSession(secondToken);
  assert.equal(await registry.validate(identity), true, 'newly acquired Neon session must validate');
  const secondApiResponse = await fetch(base + '/api/bootstrap', {
    headers: { authorization: 'Bearer ' + secondToken },
  });
  assert.equal(secondApiResponse.status, 200, 'the next device must access tenant APIs after the previous logout');
  assert.equal(await logout(secondToken), 200);
  acquiredTokens = [];
  assert.equal(await registry.validate(identity), false, 'logout must invalidate the Neon-backed token');
  const secondRevokedApiResponse = await fetch(base + '/api/bootstrap', {
    headers: { authorization: 'Bearer ' + secondToken },
  });
  assert.equal(secondRevokedApiResponse.status, 401, 'the second logged-out token must no longer access tenant APIs');
});
