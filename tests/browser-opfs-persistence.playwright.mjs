import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('http://127.0.0.1:4173/tests/browser-opfs-persistence.html');
  await page.locator('#result[data-status="written"], #result[data-status="failed"]').waitFor({ timeout: 30000 });
  const firstStatus = await page.locator('#result').getAttribute('data-status');
  const firstMessage = await page.locator('#result').textContent();
  const firstDeviceId = await page.locator('#result').getAttribute('data-device-id');
  assert.equal(firstStatus, 'written', `Initial OPFS write failed: ${firstMessage}; page errors: ${errors.join('; ')}`);
  assert.match(firstDeviceId ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, 'IndexedDB device ID should be a UUID');

  await page.reload();
  await page.locator('#result[data-status="persisted"], #result[data-status="failed"]').waitFor({ timeout: 30000 });
  const finalStatus = await page.locator('#result').getAttribute('data-status');
  const finalMessage = await page.locator('#result').textContent();
  const reloadedDeviceId = await page.locator('#result').getAttribute('data-device-id');
  assert.equal(finalStatus, 'persisted', `OPFS reload persistence failed: ${finalMessage}; page errors: ${errors.join('; ')}`);
  assert.equal(reloadedDeviceId, firstDeviceId, 'IndexedDB device identity must survive a full page reload');
  assert.deepEqual(errors, [], 'Browser page should not report uncaught errors');

  await context.close();
  console.log('PASS: IndexedDB device identity survived concurrent creation and full page reload.');
  console.log('PASS: OPFS SQLite tenant/device data survived worker close and full page reload.');
} finally {
  await browser.close();
}
