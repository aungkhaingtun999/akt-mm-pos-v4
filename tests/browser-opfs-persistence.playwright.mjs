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
  assert.equal(firstStatus, 'written', `Initial OPFS write failed: ${firstMessage}; page errors: ${errors.join('; ')}`);

  await page.reload();
  await page.locator('#result[data-status="persisted"], #result[data-status="failed"]').waitFor({ timeout: 30000 });
  const finalStatus = await page.locator('#result').getAttribute('data-status');
  const finalMessage = await page.locator('#result').textContent();
  assert.equal(finalStatus, 'persisted', `OPFS reload persistence failed: ${finalMessage}; page errors: ${errors.join('; ')}`);
  assert.deepEqual(errors, [], 'Browser page should not report uncaught errors');

  await context.close();
  console.log('PASS: OPFS SQLite data survived worker close and full page reload.');
} finally {
  await browser.close();
}
