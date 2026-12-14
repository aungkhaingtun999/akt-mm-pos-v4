import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../server/auth.ts', import.meta.url), 'utf8');
const ui = readFileSync(new URL('../src/components/SuperAdminView.tsx', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('plan catalog endpoints are restricted to Super Admin and require reason plus exact confirmation', () => {
  const routes = server.slice(server.indexOf("app.get('/api/plans'"), server.indexOf("app.post('/api/tenants'"));
  assert.match(routes, /auth\.role !== 'super_admin'/);
  assert.match(routes, /CREATE PLAN \$\{tier\.toUpperCase\(\)\}/);
  assert.match(routes, /SAVE PLAN \$\{tier\.toUpperCase\(\)\}/);
  assert.match(routes, /reason\.length < 10/);
  assert.match(routes, /reason\.length > 500/);
  assert.match(routes, /Subscription Plan Created/);
  assert.match(routes, /Subscription Plan Updated/);
  assert.match(routes, /app\.post\('\/api\/plans\/:tier\/deactivate'/);
  assert.match(routes, /DEACTIVATE PLAN/);
  assert.match(routes, /Subscription Plan Deactivated/);
  assert.match(routes, /assignedTenantCount/);
  assert.match(routes, /At least one active subscription plan must remain available/);
});

test('plan catalog is persisted and backward compatible with built-in plans', () => {
  assert.match(server, /planDefinitions: Array\.isArray\(parsed\.planDefinitions\) \? parsed\.planDefinitions : Object\.values\(PLAN_CATALOG\)/);
  assert.match(server, /function getPlanCatalog\(db: PosDatabase\)/);
  assert.match(server, /db\.planDefinitions = \[\.\.\.Object\.values\(getPlanCatalog\(db\)\), plan\]/);
  assert.match(server, /db\.planDefinitions = Object\.values\(\{ \.\.\.catalog, \[tier\]: next \}\)/);
});

test('tenant provisioning, plan changes, product import, and staff limits use dynamic plan definitions', () => {
  assert.doesNotMatch(server, /PLAN_CATALOG\[tenant\.planTier\]/);
  assert.match(server, /getPlanCatalog\(db\)\[tenant\.planTier\]/);
  assert.match(server, /getPlanCatalog\(db\)\[body\.planTier\]/);
  assert.match(server, /A deactivated plan cannot be newly assigned/);
  assert.match(server, /Choose an active subscription plan/);
});

test('only Super Admin bootstrap receives the full plan catalog', () => {
  const sanitizer = auth.slice(auth.indexOf('export function sanitizeDatabaseForUser'));
  assert.match(sanitizer, /if \(auth\.role === 'super_admin'\)/);
  assert.match(sanitizer, /\.\.\.db/);
  assert.match(sanitizer, /assignedPlan: planForTenant\(tenant\)/);
  assert.match(sanitizer, /planForTenant = \(tenant: PosDatabase/);
  assert.doesNotMatch(sanitizer.slice(sanitizer.indexOf('const tid =')), /planDefinitions/);
});

test('Super Admin can edit plans with exact confirmation and tenant custom plan fee lookup is safe', () => {
  assert.match(ui, /onUpdatePlan\(editingPlanTier, planDraft, reason, planConfirmation\.trim\(\)\)/);
  assert.match(ui, /plans\.find\(\(p\) => p\.tier === pendingPayload\.planTier\)/);
  assert.match(ui, /setEditingPlanTier\(null\)/);
  assert.match(ui, /DEACTIVATE PLAN/);
  assert.match(ui, /planConfirmation\.trim\(\)/);
  assert.match(ui, /plan\.isActive !== false/);
  assert.match(app, /onUpdatePlan=\{handleUpdatePlan\}/);
});

test('plan update API validates optional field types and numeric bounds before mutation', () => {
  const updateRoute = server.slice(server.indexOf("app.patch('/api/plans/:tier'"), server.indexOf("app.post('/api/plans/:tier/deactivate'"));
  assert.match(updateRoute, /typeof body\.name !== 'string'/);
  assert.match(updateRoute, /typeof body\.targetAudience !== 'string'/);
  assert.match(updateRoute, /typeof body\.offlineSync !== 'boolean'/);
  assert.match(updateRoute, /Number\.isSafeInteger\(value\)/);
  assert.match(updateRoute, /A valid plan update object is required/);
});
