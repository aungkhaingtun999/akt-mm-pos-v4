import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

function routeBody(route: string): string {
  const start = source.indexOf(route);
  assert.notEqual(start, -1, `Missing route ${route}`);
  const next = source.indexOf('  app.', start + route.length);
  return source.slice(start, next === -1 ? source.length : next);
}

const manualMutationRoutes = [
  "app.post('/api/products',",
  "app.post('/api/products/bulk',",
  "app.patch('/api/products/:id',",
  "app.delete('/api/products/:id',",
  "app.patch('/api/products/:id/stock',",
  "app.post('/api/products/:id/ledger',",
];

test('all six manual catalog and inventory mutation routes enforce Maker–Checker', () => {
  for (const route of manualMutationRoutes) {
    assert.match(routeBody(route), /rejectDirectCatalogMutation\(res,/u, `${route} is not protected`);
  }
});

test('normal POS sale and refund routes remain outside manual approval blocking', () => {
  assert.doesNotMatch(routeBody("app.post('/api/orders',"), /rejectDirectCatalogMutation/u);
  assert.doesNotMatch(routeBody("app.post('/api/orders/:id/refund',"), /rejectDirectCatalogMutation/u);
});
