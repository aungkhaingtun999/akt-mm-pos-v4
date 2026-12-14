import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  new URL('../supabase/migrations/202612140002_checkout_request_unique.sql', import.meta.url),
  'utf8',
);

test('checkout request uniqueness is enforced per tenant in PostgreSQL', () => {
  assert.match(migration, /create unique index if not exists akt_mm_orders_tenant_checkout_request_uidx/u);
  assert.match(migration, /on public\.akt_mm_orders \(tenant_id, \(data->>'checkoutRequestId'\)\)/u);
  assert.match(migration, /where nullif\(data->>'checkoutRequestId', ''\) is not null/u);
});

test('migration refuses to install over duplicate historical request keys', () => {
  assert.match(migration, /group by tenant_id, data->>'checkoutRequestId'/u);
  assert.match(migration, /having count\(\*\) > 1/u);
  assert.match(migration, /Resolve duplicates before applying this migration/u);
});

test('legacy orders without request IDs remain outside the unique index', () => {
  assert.match(migration, /where nullif\(data->>'checkoutRequestId', ''\) is not null/u);
});
