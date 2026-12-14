import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('tenant removal archives instead of deleting tenant or linked history', () => {
  const route = server.slice(server.indexOf("app.delete('/api/tenants/:id'"), server.indexOf('// Maker–Checker request lifecycle'));
  assert.match(route, /archived\.status = 'suspended'/);
  assert.match(route, /Tenant Archived/);
  assert.match(route, /history retained/);
  assert.doesNotMatch(route, /db\.tenants\.splice|db\.orders\s*=|db\.rentalInvoices\s*=/);
});

test('rental invoice creation requires and audits a reason', () => {
  const route = server.slice(server.indexOf("app.post('/api/rental-invoices'"), server.indexOf("app.patch('/api/rental-invoices/:id/verify'"));
  assert.match(route, /body\.reason/);
  assert.match(route, /length < 10/);
  assert.match(route, /Reason:/);
  assert.match(app, /Reason for recording this rental invoice/);
});

test('invoice verification requires reason and rejects duplicate verification', () => {
  const route = server.slice(server.indexOf("app.patch('/api/rental-invoices/:id/verify'"), server.indexOf("app.post('/api/platform/reset-demo'"));
  assert.match(route, /verifyBody\.reason/);
  assert.match(route, /inv\.status === 'paid'/);
  assert.match(route, /Reason:/);
  assert.match(app, /Reason for verifying this rental invoice/);
});

test('demo reset requires exact phrase and written reason while retaining audit logs', () => {
  const route = server.slice(server.indexOf("app.post('/api/platform/reset-demo'"), server.indexOf('// Source archives'));
  assert.match(route, /RESET DEMO DATABASE/);
  assert.match(route, /resetBody\.reason/);
  assert.match(route, /fresh\.adminAuditLogs = \[\.\.\.db\.adminAuditLogs\]/);
  assert.match(app, /RESET DEMO DATABASE/);
  assert.match(app, /Reason for resetting demo data/);
});
