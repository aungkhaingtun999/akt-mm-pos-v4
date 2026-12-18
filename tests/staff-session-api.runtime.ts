import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createInitialDatabase } from '../server/seed.ts';
import { hashPassword } from '../server/auth.ts';

const OWNER_PASSWORD = 'RuntimeOwnerPassword#2026';
const CASHIER_PASSWORD = 'RuntimeCashierPassword#2026';
const RESET_PASSWORD = 'RuntimeResetPassword#2026';
const DELETE_TEST_PASSWORD = 'RuntimeDeleteTestPassword#2026';

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as { port: number }).port;
}

async function reservePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

test('staff session API enforces one device and revokes sessions after password reset', { timeout: 90000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'akt-staff-session-api-'));
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  const db = createInitialDatabase();
  const owner = db.staff.find((member) => member.id === 'stf_mm_owner');
  const cashier = db.staff.find((member) => member.id === 'stf_mm_cashier');
  assert.ok(owner && cashier);
  const cashierTenantId = cashier.tenantId;
  const cashierUserId = cashier.id;
  owner.passwordHash = hashPassword(OWNER_PASSWORD);
  cashier.passwordHash = hashPassword(CASHIER_PASSWORD);
  const otherTenant = db.tenants.find((tenant) => tenant.id !== cashier.tenantId);
  assert.ok(otherTenant, 'runtime fixture needs a second tenant');
  // Deliberately simulate a duplicate staff ID in another tenant. Auth resolution
  // must bind the signed token to both user ID and tenant ID.
  db.staff.unshift({ ...cashier, tenantId: otherTenant.id, name: 'Cross-Tenant Shadow', email: 'cross-tenant-shadow@runtime.invalid' });
  db.staff.push({ ...cashier, id: 'stf_mm_delete_test', name: 'Runtime Delete Test', email: 'runtime-delete-test@mingalarmart.mm', passwordHash: hashPassword(DELETE_TEST_PASSWORD), active: true });
  await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(db), 'utf8');

  const active = new Map<string, { jti: string; expiresAt: number }>();
  let failRevokeUser = false;
  const revokedAt = new Map<string, number>();
  const registry = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
    const key = String(body.p_tenant_id) + '::' + String(body.p_user_id);
    const send = (value: unknown, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.url?.endsWith('/akt_mm_acquire_staff_session_result')) {
      const expiresAt = Date.parse(String(body.p_expires_at));
      const issuedAt = Date.parse(String(body.p_issued_at));
      const revoked = revokedAt.get(key);
      if (revoked !== undefined && issuedAt <= revoked + 5000) return send('recently_revoked');
      const existing = active.get(key);
      if (existing && existing.expiresAt > Date.now()) return send('already_active');
      active.set(key, { jti: String(body.p_session_jti), expiresAt });
      return send('acquired');
    }
    if (req.url?.endsWith('/akt_mm_get_active_staff_session_jti')) return send(active.get(key)?.jti || null);
    if (req.url?.endsWith('/akt_mm_takeover_staff_session')) {
      const existing = active.get(key);
      const expiresAt = Date.parse(String(body.p_expires_at));
      if (!existing || existing.expiresAt <= Date.now() || expiresAt <= Date.now() || existing.jti !== body.p_expected_session_jti) return send(false);
      active.set(key, { jti: String(body.p_session_jti), expiresAt });
      return send(true);
    }
    if (req.url?.endsWith('/akt_mm_validate_staff_session')) {
      const existing = active.get(key);
      return send(Boolean(existing && existing.jti === body.p_session_jti && existing.expiresAt > Date.now()));
    }
    if (req.url?.endsWith('/akt_mm_revoke_staff_session')) {
      const existing = active.get(key);
      if (existing?.jti === body.p_session_jti) active.delete(key);
      return send(true);
    }
    if (req.url?.endsWith('/akt_mm_revoke_staff_sessions_for_user')) {
      if (failRevokeUser) return send(false, 503);
      active.delete(key);
      revokedAt.set(key, Date.now());
      return send(true);
    }
    return send(false, 404);
  });
  const registryPort = await listen(registry);
  const appPort = await reservePort();
  let child: ChildProcess | undefined;
  t.after(async () => {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))]);
    }
    await new Promise<void>((resolve) => registry.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  });

  child = spawn(process.execPath, ['--experimental-strip-types', 'server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'test', AKT_MM_POS_TEST_MODE: '1',
      AKT_MM_POS_TEST_STAFF_SESSION_REGISTRY: '1', AKT_MM_POS_DATA_DIR: dataDir,
      AKT_MM_POS_PORT: String(appPort), SUPABASE_URL: 'http://127.0.0.1:' + registryPort,
      SUPABASE_SECRET_KEY: 'sb_secret_runtime_test_only',
      SESSION_SECRET: 'runtime-test-session-secret-not-for-production' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout?.on('data', (chunk) => { logs += String(chunk); });
  child.stderr?.on('data', (chunk) => { logs += String(chunk); });
  const base = 'http://127.0.0.1:' + appPort;
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (child.exitCode !== null) break;
    try { const response = await fetch(base + '/api/auth/status'); if (response.ok) { ready = true; break; } } catch { /* starting */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(ready, true, 'test server did not become ready. Logs: ' + logs);

  async function request(url: string, options: RequestInit = {}) {
    const response = await fetch(base + url, { ...options, headers: { 'content-type': 'application/json', ...(options.headers || {}) } });
    const raw = await response.text();
    let body: Record<string, unknown> = {};
    try { body = JSON.parse(raw) as Record<string, unknown>; } catch { /* empty */ }
    return { status: response.status, body };
  }
  async function login(email: string, password: string, takeoverConfirmed = false) {
    return request('/api/auth/login', { method: 'POST', body: JSON.stringify({ mode: 'staff', email, password, ...(takeoverConfirmed ? { takeoverConfirmed: true, takeoverExpectedSessionJti: active.get(cashierTenantId + '::' + cashierUserId)?.jti } : {}) }) });
  }

  const ownerLogin = await login('kyawzin@mingalarmart.mm', OWNER_PASSWORD);
  assert.equal(ownerLogin.status, 200, JSON.stringify(ownerLogin.body));
  const ownerToken = String(ownerLogin.body.token);
  const cashierLogin = await login('ayechan@mingalarmart.mm', CASHIER_PASSWORD);
  assert.equal(cashierLogin.status, 200, JSON.stringify(cashierLogin.body));
  const oldCashierToken = String(cashierLogin.body.token);
  const cashierBootstrap = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + oldCashierToken } });
  assert.equal(cashierBootstrap.status, 200, JSON.stringify(cashierBootstrap.body));
  assert.equal((cashierBootstrap.body.currentUser as Record<string, unknown>).tenantId, cashier.tenantId);
  assert.notEqual((cashierBootstrap.body.currentUser as Record<string, unknown>).name, 'Cross-Tenant Shadow');

  const secondDevice = await login('ayechan@mingalarmart.mm', CASHIER_PASSWORD);
  assert.equal(secondDevice.status, 409);
  assert.equal(secondDevice.body.code, 'STAFF_ALREADY_SIGNED_IN');

  const takeover = await login('ayechan@mingalarmart.mm', CASHIER_PASSWORD, true);
  assert.equal(takeover.status, 200, JSON.stringify(takeover.body));
  const takeoverToken = String(takeover.body.token);
  assert.notEqual(takeoverToken, oldCashierToken);
  const oldDeviceAfterTakeover = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + oldCashierToken } });
  assert.equal(oldDeviceAfterTakeover.status, 401);
  const newDeviceAfterTakeover = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + takeoverToken } });
  assert.equal(newDeviceAfterTakeover.status, 200);

  const logout = await request('/api/auth/logout', { method: 'POST', headers: { authorization: 'Bearer ' + takeoverToken }, body: '{}' });
  assert.equal(logout.status, 200);
  const afterLogout = await login('ayechan@mingalarmart.mm', CASHIER_PASSWORD);
  assert.equal(afterLogout.status, 200, JSON.stringify(afterLogout.body));
  const targetToken = String(afterLogout.body.token);

  const reset = await request('/api/staff/stf_mm_cashier', { method: 'PATCH', headers: { authorization: 'Bearer ' + ownerToken }, body: JSON.stringify({ password: RESET_PASSWORD }) });
  assert.equal(reset.status, 200, JSON.stringify(reset.body));
  const oldTokenAccess = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + targetToken } });
  assert.equal(oldTokenAccess.status, 401);
  const oldPassword = await login('ayechan@mingalarmart.mm', CASHIER_PASSWORD);
  assert.equal(oldPassword.status, 401);
  const immediateNewPassword = await login('ayechan@mingalarmart.mm', RESET_PASSWORD);
  assert.equal(immediateNewPassword.status, 409, JSON.stringify(immediateNewPassword.body));
  assert.equal(immediateNewPassword.body.code, 'STAFF_SESSION_RECENTLY_REVOKED');
  await new Promise((resolve) => setTimeout(resolve, 5100));
  const newPassword = await login('ayechan@mingalarmart.mm', RESET_PASSWORD);
  assert.equal(newPassword.status, 200, JSON.stringify(newPassword.body));

  const newToken = String(newPassword.body.token);
  failRevokeUser = true;
  const failedChange = await request('/api/staff/stf_mm_cashier', { method: 'PATCH', headers: { authorization: 'Bearer ' + ownerToken }, body: JSON.stringify({ password: 'RuntimeBlockedPassword#2026' }) });
  assert.equal(failedChange.status, 503);
  failRevokeUser = false;
  const stillAuthorized = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + newToken } });
  assert.equal(stillAuthorized.status, 200);
  const unchangedPassword = await login('ayechan@mingalarmart.mm', RESET_PASSWORD);
  assert.equal(unchangedPassword.status, 409);

  // Deactivation must fail closed when registry revocation fails, then revoke the
  // active session before the staff account is marked inactive.
  failRevokeUser = true;
  const beforeDeactivate = await request('/api/staff/stf_mm_cashier', {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: JSON.stringify({ active: false }),
  });
  assert.equal(beforeDeactivate.status, 503);
  const cashierStillActive = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + newToken } });
  assert.equal(cashierStillActive.status, 200);
  failRevokeUser = false;
  const deactivate = await request('/api/staff/stf_mm_cashier', {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: JSON.stringify({ active: false }),
  });
  assert.equal(deactivate.status, 200, JSON.stringify(deactivate.body));
  const deactivatedTokenAccess = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + newToken } });
  assert.equal(deactivatedTokenAccess.status, 401);
  const deactivatedLogin = await login('ayechan@mingalarmart.mm', RESET_PASSWORD);
  assert.equal(deactivatedLogin.status, 403);

  // DELETE is a soft-deactivation endpoint. Verify it also fails closed and
  // revokes the active device session before changing the staff record.
  const deleteTestLogin = await login('runtime-delete-test@mingalarmart.mm', DELETE_TEST_PASSWORD);
  assert.equal(deleteTestLogin.status, 200, JSON.stringify(deleteTestLogin.body));
  const deleteTestToken = String(deleteTestLogin.body.token);
  failRevokeUser = true;
  const failedDelete = await request('/api/staff/stf_mm_delete_test', {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: '{}',
  });
  assert.equal(failedDelete.status, 503);
  const deleteTargetStillActive = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + deleteTestToken } });
  assert.equal(deleteTargetStillActive.status, 200);
  failRevokeUser = false;
  const removeStaff = await request('/api/staff/stf_mm_delete_test', {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: '{}',
  });
  assert.equal(removeStaff.status, 200, JSON.stringify(removeStaff.body));
  assert.equal(removeStaff.body.deactivated, true);
  const removedTokenAccess = await request('/api/bootstrap', { headers: { authorization: 'Bearer ' + deleteTestToken } });
  assert.equal(removedTokenAccess.status, 401);
  const removedStaffLogin = await login('runtime-delete-test@mingalarmart.mm', DELETE_TEST_PASSWORD);
  assert.equal(removedStaffLogin.status, 403);

  // POS transaction safety across device takeover:
  // complete a checkout on Device A, take over on Device B, then verify
  // Device A cannot mutate while Device B can safely replay/refund once.
  const ownerStaff = db.staff.find((member) => member.id === 'stf_mm_owner');
  const ownerTenant = db.tenants.find((tenant) => tenant.id === ownerStaff?.tenantId);
  const saleProduct = db.products.find((product) => product.tenantId === ownerStaff?.tenantId && product.variants.some((variant) => variant.inventoryQty > 0));
  const saleVariant = saleProduct?.variants.find((variant) => variant.inventoryQty > 0);
  assert.ok(ownerStaff && ownerTenant && saleProduct && saleVariant, 'owner checkout fixture must have an in-stock product');
  const checkoutRequestId = 'd9000000-0000-4000-8000-000000000001';
  const checkoutPayload = {
    tenantId: ownerTenant.id,
    checkoutRequestId,
    customerName: 'Session Takeover Runtime Test',
    paymentMethod: 'cash',
    cashTenderedMmk: saleVariant.priceMmk,
    items: [{ productId: saleProduct.id, variantId: saleVariant.id, quantity: 1, modifiers: [] }],
  };
  const checkoutOnDeviceA = await request('/api/orders', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: JSON.stringify(checkoutPayload),
  });
  assert.equal(checkoutOnDeviceA.status, 201, JSON.stringify(checkoutOnDeviceA.body));
  const soldOrder = checkoutOnDeviceA.body.order as Record<string, any>;
  assert.ok(soldOrder?.id && soldOrder?.displayId, 'checkout must return a committed order');
  const checkoutDbAfterA = JSON.parse(await readFile(path.join(dataDir, 'kala-pos-db.json'), 'utf8')) as Record<string, any>;
  assert.equal(checkoutDbAfterA.orders.filter((order: any) => order.checkoutRequestId === checkoutRequestId).length, 1);

  const ownerConflict = await login('kyawzin@mingalarmart.mm', OWNER_PASSWORD);
  assert.equal(ownerConflict.status, 409, JSON.stringify(ownerConflict.body));
  assert.equal(ownerConflict.body.code, 'STAFF_ALREADY_SIGNED_IN');
  assert.equal(typeof ownerConflict.body.activeSessionJti, 'string');
  const ownerTakeoverResponse = await request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'staff',
      email: 'kyawzin@mingalarmart.mm',
      password: OWNER_PASSWORD,
      takeoverConfirmed: true,
      takeoverExpectedSessionJti: ownerConflict.body.activeSessionJti,
    }),
  });
  assert.equal(ownerTakeoverResponse.status, 200, JSON.stringify(ownerTakeoverResponse.body));
  const ownerDeviceBToken = String(ownerTakeoverResponse.body.token);

  const oldOwnerCannotCheckoutReplay = await request('/api/orders', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: JSON.stringify(checkoutPayload),
  });
  assert.equal(oldOwnerCannotCheckoutReplay.status, 401, 'Device A must not submit/replay checkout after takeover');
  const checkoutReplayOnDeviceB = await request('/api/orders', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ownerDeviceBToken },
    body: JSON.stringify(checkoutPayload),
  });
  assert.equal(checkoutReplayOnDeviceB.status, 200, JSON.stringify(checkoutReplayOnDeviceB.body));
  assert.equal(checkoutReplayOnDeviceB.body.idempotentReplay, true);
  assert.equal((checkoutReplayOnDeviceB.body.order as Record<string, unknown>).id, soldOrder.id);

  const refundKey = 'd9000000-0000-4000-8000-000000000002';
  const refundPayload = {
    action: 'refund',
    idempotencyKey: refundKey,
    reason: 'Device takeover refund runtime test',
    settlement: 'cash',
    restockItems: true,
    items: [{ orderLineId: soldOrder.items[0].id, productId: saleProduct.id, variantId: saleVariant.id, quantity: 1 }],
  };
  const refundOnDeviceB = await request('/api/orders/' + soldOrder.id + '/refund', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ownerDeviceBToken },
    body: JSON.stringify(refundPayload),
  });
  assert.equal(refundOnDeviceB.status, 200, JSON.stringify(refundOnDeviceB.body));
  assert.equal(refundOnDeviceB.body.replayed, false);

  const oldDeviceRefundAttempt = await request('/api/orders/' + soldOrder.id + '/refund', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ownerToken },
    body: JSON.stringify({ ...refundPayload, idempotencyKey: 'd9000000-0000-4000-8000-000000000003' }),
  });
  assert.equal(oldDeviceRefundAttempt.status, 401, 'Device A must not issue a second refund after takeover');

  const refundReplayOnDeviceB = await request('/api/orders/' + soldOrder.id + '/refund', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + ownerDeviceBToken },
    body: JSON.stringify(refundPayload),
  });
  assert.equal(refundReplayOnDeviceB.status, 200, JSON.stringify(refundReplayOnDeviceB.body));
  assert.equal(refundReplayOnDeviceB.body.replayed, true);

  const finalTransactionDb = JSON.parse(await readFile(path.join(dataDir, 'kala-pos-db.json'), 'utf8')) as Record<string, any>;
  const finalOrder = finalTransactionDb.orders.find((order: any) => order.id === soldOrder.id);
  assert.equal(finalTransactionDb.orders.filter((order: any) => order.checkoutRequestId === checkoutRequestId).length, 1);
  assert.equal(finalTransactionDb.refundIdempotencyRecords.filter((receipt: any) => receipt.orderId === soldOrder.id && receipt.requestId === refundKey).length, 1);
  assert.equal(finalOrder.refundedItems.length, 1);
  assert.equal(finalOrder.status, 'refunded');
  const finalVariant = finalTransactionDb.products.find((product: any) => product.id === saleProduct.id).variants
    .find((variant: any) => variant.id === saleVariant.id);
  assert.equal(finalVariant.inventoryQty, saleVariant.inventoryQty, 'refund must restore the one unit consumed by checkout exactly once');

});
