import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('http://127.0.0.1:4173/tests/browser-opfs-persistence.html');
  await page.locator('#result[data-status="written"]').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#result').textContent(), 'written');

  await page.reload();
  await page.locator('#result[data-status="persisted"], #result[data-status="failed"]').waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#result').getAttribute('data-status'), 'persisted');
  assert.equal(await page.locator('#result').textContent(), 'persisted');
  assert.deepEqual(errors, [], 'Browser page should not report uncaught errors');

  await context.close();
  console.log('PASS: OPFS SQLite data survived worker close and full page reload.');
} finally {
  await browser.close();
}
