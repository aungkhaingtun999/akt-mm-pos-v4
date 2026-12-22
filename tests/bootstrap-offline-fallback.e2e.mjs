import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { hashPassword } from '../server/auth.ts';
import { createInitialDatabase } from '../server/seed.ts';
import { createStaffSignInId } from '../server/staff-signin-id.ts';

const port = 3321;
const baseUrl = `http://127.0.0.1:${port}`;
const password = 'Offline-Fallback-E2E-2026!';
const cashierId = 'stf_mm_cashier';
const tenantId = 'ten_mingalar_mart';
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'akt-mm-bootstrap-fallback-'));
const db = createInitialDatabase();
const cashier = db.staff.find((member) => member.id === cashierId);
assert.ok(cashier, 'Expected seeded cashier.');
cashier.passwordHash = hashPassword(password);
const signInId = createStaffSignInId('AYE', 'F', 21);
db.staffSignInIdentities = [{
  signInId, tenantId, staffId: cashierId, status: 'active', formatVersion: 1,
  assignedAt: '2026-12-22T00:00:00.000Z',
}];
db.platformConfig.superAdminPasswordHash = hashPassword('Test-Only-SuperAdmin-2026!');
const dbFile = path.join(dataDir, 'kala-pos-db.json');
await writeFile(dbFile, JSON.stringify(db), 'utf8');

const env = {
  ...process.env, NODE_ENV: 'development', AKT_MM_POS_TEST_MODE: '1',
  AKT_MM_POS_DATA_DIR: dataDir, AKT_MM_POS_PORT: String(port),
  AKT_MM_POS_SUPABASE_REQUIRED: '0', SUPABASE_URL: '', SUPABASE_SECRET_KEY: '',
  SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_KEY: '',
  SESSION_SECRET: 'isolated-bootstrap-fallback-session-secret-2026',
};
const server = spawn(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server.ts'], {
  cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '';
server.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });
let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Isolated server exited early.\n${serverOutput}`);
    try { if ((await fetch(`${baseUrl}/api/auth/status`)).ok) { ready = true; break; } } catch {}
    await delay(500);
  }
  assert.equal(ready, true, `Isolated server did not become ready.\n${serverOutput}`);
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const pageErrors = [];
  const mutations = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (request.method() !== 'GET' && /\/api\/(orders|held-tickets|tables|customers|inventory-approvals)/.test(request.url())) mutations.push(request.url());
  });
  await page.goto(baseUrl, { waitUntil: 'commit' });
  await page.locator('input[placeholder*="Sign-In ID"]').waitFor();
  await page.locator('input[placeholder*="Sign-In ID"]').fill(signInId);
  await page.locator('input[type="password"]').fill(password);
  const initialBootstrap = page.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Continue' }).click();
  const initialBootstrapResponse = await initialBootstrap;
  assert.equal(initialBootstrapResponse.status(), 200, 'Initial authenticated bootstrap must succeed.');
  const initialBootstrapData = await initialBootstrapResponse.json();
  await page.getByText('Latest authenticated bootstrap snapshot saved.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Refresh workspace' }).waitFor();

  let intercepted = 0;
  await page.route('**/api/bootstrap', async (route) => {
    intercepted += 1;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'test unavailable' }) });
  });
  await page.getByRole('button', { name: 'Refresh workspace' }).click();
  await page.getByText(/Showing the last authenticated local snapshot; server connection is unavailable\. POS changes still require server connectivity\./).waitFor();
  assert.equal(intercepted, 1, 'The controlled 503 bootstrap request should be intercepted once.');
  assert.equal(await page.locator('input[placeholder*="Sign-In ID"]').count(), 0, 'A 503 must not sign the authenticated user out.');
  assert.deepEqual(mutations, [], 'A bootstrap 503 must not perform a POS mutation.');

  // Exercise the real POS checkout path while the authenticated session is alive,
  // but abort the order request to simulate a dropped connection at checkout.
  const offlineProduct = initialBootstrapData.products.find((product) =>
    product.tenantId === tenantId && product.variants[0]?.inventoryQty > 0 && product.variants[0]?.priceMmk > 0
  );
  assert.ok(offlineProduct, 'Expected an in-stock product for the offline checkout browser test.');
  await page.getByPlaceholder('Search item name or SKU...').fill(offlineProduct.title);
  await page.getByRole('button').filter({ hasText: offlineProduct.title }).first().click();
  await page.getByText(offlineProduct.title, { exact: true }).last().waitFor({ state: 'visible' });
  let abortedOrderRequests = 0;
  await page.route('**/api/orders', async (route) => {
    abortedOrderRequests += 1;
    await route.abort('failed');
  });
  const offlineOrderRequest = page.waitForRequest((request) =>
    request.url().endsWith('/api/orders') && request.method() === 'POST'
  );
  await page.getByRole('button', { name: 'Complete Sale', exact: true }).click();
  await offlineOrderRequest;
  await page.getByText(/PENDING SYNC — Checkout/).waitFor({ timeout: 15000 });
  const pendingNotice = await page.getByText(/PENDING SYNC — Checkout/).textContent();
  const checkoutRequestId = pendingNotice?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i)?.[0];
  assert.ok(checkoutRequestId, 'Pending checkout feedback must expose its stable checkout request ID.');
  const pendingPanel = page.getByRole('region', { name: 'Pending offline checkouts' });
  await pendingPanel.getByText(checkoutRequestId, { exact: true }).waitFor();
  await pendingPanel.getByText('NOT SERVER ORDERS', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Order .* completed\./).count(), 0, 'A locally queued checkout must not show completed-order feedback.');
  assert.ok(abortedOrderRequests >= 1, 'The deliberately dropped checkout request must be observed.');
  assert.equal(mutations.length, abortedOrderRequests, 'Every attempted mutation before reconnect must be an intercepted /api/orders retry.');
  console.log('E2E: POS network-loss checkout was saved locally as Pending Sync without a completed receipt.');

  // Auth is intentionally memory-only. Reload requires a fresh online login,
  // after which the same OPFS pending checkout must still be visible.
  await page.unroute('**/api/orders');
  // Hold the first authenticated reconnect with a deterministic conflict so
  // the pending intent can be checked across the following 401 transition.
  await page.route('**/api/orders', async (route) => {
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Test-only stock conflict; intent must remain pending.' }),
    });
  });
  await page.unroute('**/api/bootstrap');
  await page.reload({ waitUntil: 'commit' });
  await page.locator('input[placeholder*="Sign-In ID"]').waitFor();
  await page.locator('input[placeholder*="Sign-In ID"]').fill(signInId);
  await page.locator('input[type="password"]').fill(password);
  const reauthenticatedBootstrap = page.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Continue' }).click();
  assert.equal((await reauthenticatedBootstrap).status(), 200, 'Online re-authentication after reload must succeed.');
  const reloadedPendingPanel = page.getByRole('region', { name: 'Pending offline checkouts' });
  await reloadedPendingPanel.getByText(checkoutRequestId, { exact: true }).waitFor({ timeout: 15000 });
  const heldConflictResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/orders') && response.request().method() === 'POST');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const heldConflictResponse = await heldConflictResponsePromise;
  assert.equal(heldConflictResponse.status(), 409, 'A server conflict must leave the original local intent pending.');
  await reloadedPendingPanel.getByText(/Needs review · HTTP 409/).waitFor();
  console.log('E2E: pending checkout survived reload; reconnect conflict was retained for cashier review.');

  // A 401 must still clear the session and cached workspace; it must not trigger
  // another order mutation or erase the durable local pending intent.
  await page.route('**/api/bootstrap', async (route) => {
    await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'session expired' }) });
  });
  const mutationCountBefore401 = mutations.length;
  await page.getByRole('button', { name: 'Refresh workspace' }).click();
  await page.locator('input[placeholder*="Sign-In ID"]').waitFor();
  assert.equal(await page.getByText(/Showing the last authenticated local snapshot/).count(), 0, 'A 401 must clear cached workspace data.');
  assert.equal(mutations.length, mutationCountBefore401, 'A 401 must not trigger another POS mutation.');

  // Re-authenticate after the 401 and allow the automatic retry to reach the server.
  await page.unroute('**/api/orders');
  await page.unroute('**/api/bootstrap');
  await page.locator('input[placeholder*="Sign-In ID"]').fill(signInId);
  await page.locator('input[type="password"]').fill(password);
  const post401Bootstrap = page.waitForResponse((response) =>
    response.url().endsWith('/api/bootstrap') && response.request().method() === 'GET');
  await page.getByRole('button', { name: 'Continue' }).click();
  assert.equal((await post401Bootstrap).status(), 200, 'Fresh login after a 401 should succeed.');
  const post401PendingPanel = page.getByRole('region', { name: 'Pending offline checkouts' });
  await post401PendingPanel.getByText(checkoutRequestId, { exact: true }).waitFor({ timeout: 15000 });
  const automaticSyncResponsePromise = page.waitForResponse((response) =>
    response.url().endsWith('/api/orders') && response.request().method() === 'POST');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));

  // Automatic reconnect replay uses the existing server checkout validator.
  // The server must create one canonical Order and return a receipt.
  const beforeServerSyncDb = JSON.parse(await readFile(dbFile, 'utf8'));
  const beforeServerSyncOrders = beforeServerSyncDb.orders.length;
  const beforeServerSyncProduct = beforeServerSyncDb.products.find((product) => product.id === offlineProduct.id);
  assert.ok(beforeServerSyncProduct, 'Offline checkout product must exist in the server database before sync.');
  const beforeServerSyncVariant = beforeServerSyncProduct.variants.find((variant) => variant.id === offlineProduct.variants[0].id);
  assert.ok(beforeServerSyncVariant, 'Offline checkout variant must exist in the server database before sync.');
  const beforeServerSyncStock = beforeServerSyncVariant.inventoryQty;
  const beforeServerSyncSaleLedger = beforeServerSyncDb.itemLedger.filter((entry) =>
    entry.productId === offlineProduct.id && entry.variantId === offlineProduct.variants[0].id && entry.type === 'sale'
  ).length;
  // The app automatically retries the durable intent after authenticated reconnection.
  const syncResponse = await automaticSyncResponsePromise;
  assert.equal(syncResponse.status(), 201, 'First server replay must create a validated Order.');
  const syncBody = await syncResponse.json();
  assert.equal(syncBody.order?.checkoutRequestId, checkoutRequestId);
  assert.deepEqual(syncBody.syncReceipt, {
    eventId: checkoutRequestId, tenantId, acceptedRevision: 1,
  }, 'Server must return a matching revision-1 create receipt.');
  await page.getByRole('region', { name: 'Pending offline checkouts' }).waitFor({ state: 'detached' });
  const afterServerSyncDb = JSON.parse(await readFile(dbFile, 'utf8'));
  assert.equal(afterServerSyncDb.orders.length, beforeServerSyncOrders + 1);
  assert.equal(afterServerSyncDb.orders.filter((order) => order.checkoutRequestId === checkoutRequestId).length, 1);
  const afterServerSyncProduct = afterServerSyncDb.products.find((product) => product.id === offlineProduct.id);
  assert.ok(afterServerSyncProduct, 'Offline checkout product must remain in the server database after sync.');
  const afterServerSyncVariant = afterServerSyncProduct.variants.find((variant) => variant.id === offlineProduct.variants[0].id);
  assert.ok(afterServerSyncVariant, 'Offline checkout variant must remain in the server database after sync.');
  assert.equal(afterServerSyncVariant.inventoryQty, beforeServerSyncStock - 1, 'Server sync must deduct stock exactly once.');
  assert.equal(afterServerSyncDb.itemLedger.filter((entry) =>
    entry.productId === offlineProduct.id && entry.variantId === offlineProduct.variants[0].id && entry.type === 'sale'
  ).length, beforeServerSyncSaleLedger + 1, 'Server sync must write one sale ledger entry.');
  console.log('E2E: automatic reconnect sync created one server Order, acknowledged local outbox, and deducted stock once.');

  assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);
  console.log('BOOTSTRAP OFFLINE FALLBACK AND POS OFFLINE CHECKOUT BROWSER E2E PASS');
  console.log('Verified: 503 uses actor-scoped snapshot; network-loss checkout queues locally; OPFS pending intent survives reload and 401 re-authentication; automatic reconnect sync creates one Order and one stock/ledger mutation.');
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => server.once('exit', resolve)), delay(5000)]);
  if (server.exitCode === null) server.kill('SIGKILL');
  await rm(dataDir, { recursive: true, force: true });
}
