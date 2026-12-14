import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('checkout route authorizes the requested tenant before idempotent replay lookup', async () => {
  const source = await readFile(new URL('../server.ts', import.meta.url), 'utf8');
  const routeStart = source.indexOf("app.post('/api/orders'");
  assert.notEqual(routeStart, -1, 'checkout route must exist');
  const route = source.slice(routeStart, source.indexOf("\n  app.", routeStart + 10) > -1
    ? source.indexOf("\n  app.", routeStart + 10)
    : undefined);

  const tenantLookup = route.indexOf("const tenant = db.tenants.find((t) => t.id === body.tenantId)");
  const accessCheck = route.indexOf("if (!assertTenantAccess(auth, tenant.id, res)) return;");
  const replayLookup = route.indexOf("resolveCheckoutReplay(db.orders, tenant.id, requestId, requestFingerprint)");

  assert.ok(tenantLookup >= 0, 'tenant must be resolved');
  assert.ok(accessCheck > tenantLookup, 'tenant access must be checked after tenant resolution');
  assert.ok(replayLookup > accessCheck, 'replay lookup must happen only after tenant authorization');
});
