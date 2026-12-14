import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const serverSource = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

const customerMutationRoutes = [
  "app.post('/api/inventory-approvals',",
  "app.post('/api/inventory-approvals/:id/review',",
  "app.post('/api/products',",
  "app.post('/api/products/bulk',",
  "app.patch('/api/products/:id',",
  "app.delete('/api/products/:id',",
  "app.patch('/api/products/:id/stock',",
  "app.post('/api/products/:id/ledger',",
  "app.post('/api/orders',",
  "app.post('/api/orders/:id/refund',",
  "app.patch('/api/orders/:id/status',",
  "app.patch('/api/tables/:id',",
  "app.post('/api/tables',",
  "app.delete('/api/tables/:id',",
  "app.post('/api/held-tickets',",
  "app.delete('/api/held-tickets/:id',",
  "app.post('/api/customers',",
  "app.patch('/api/customers/:id',",
  "app.post('/api/customers/:id/credit',",
  "app.delete('/api/customers/:id',",
  "app.post('/api/expenses',",
  "app.delete('/api/expenses/:id',",
  "app.post('/api/shifts/open',",
  "app.post('/api/shifts/:id/close',",
];

test('every customer operational mutation route blocks Platform Owner after authentication', () => {
  for (const route of customerMutationRoutes) {
    const start = serverSource.indexOf(route);
    assert.notEqual(start, -1, `route must exist: ${route}`);
    const nextRoute = serverSource.indexOf("\n  app.", start + route.length);
    const block = serverSource.slice(start, nextRoute === -1 ? start + 3000 : nextRoute);
    const authIndex = block.indexOf("if (!auth) return;");
    const guardIndex = block.indexOf("if (!assertCustomerStoreOperator(auth, res)) return;");
    assert.notEqual(authIndex, -1, `authentication must exist: ${route}`);
    assert.ok(guardIndex > authIndex, `Platform Owner guard must follow authentication: ${route}`);
  }
});

test('Platform Owner guard returns a stable forbidden response', () => {
  assert.match(serverSource, /code: 'PLATFORM_OWNER_STORE_OPERATION_BLOCKED'/);
  assert.match(serverSource, /res\.status\(403\)\.json\(/);
});
