import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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
await writeFile(path.join(dataDir, 'kala-pos-db.json'), JSON.stringify(db), 'utf8');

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
  assert.equal((await initialBootstrap).status(), 200, 'Initial authenticated bootstrap must succeed.');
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
  assert.deepEqual(mutations, [], 'Offline fallback test must not perform POS mutations.');
  await page.unroute('**/api/bootstrap');
  await page.route('**/api/bootstrap', async (route) => {
    await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'session expired' }) });
  });
  await page.getByRole('button', { name: 'Refresh workspace' }).click();
  await page.locator('input[placeholder*="Sign-In ID"]').waitFor();
  assert.equal(await page.getByText(/Showing the last authenticated local snapshot/).count(), 0, 'A 401 must clear cached workspace data.');
  assert.deepEqual(mutations, [], 'Authentication rejection must not perform POS mutations.');
  assert.deepEqual(pageErrors, [], `Browser runtime errors: ${pageErrors.join('; ')}`);
  console.log('BOOTSTRAP OFFLINE FALLBACK BROWSER E2E PASS');
  console.log('Verified: authenticated 503 uses actor-scoped local snapshot; 401 clears session and cached UI; no POS mutations.');
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  await Promise.race([new Promise((resolve) => server.once('exit', resolve)), delay(5000)]);
  if (server.exitCode === null) server.kill('SIGKILL');
  await rm(dataDir, { recursive: true, force: true });
}
