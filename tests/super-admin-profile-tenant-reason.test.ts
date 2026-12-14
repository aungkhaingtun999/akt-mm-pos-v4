import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const confirmDialog = readFileSync(new URL('../src/components/TenantChangeConfirmDialog.tsx', import.meta.url), 'utf8');

test('Super Admin profile rename requires authenticated Super Admin and current password', () => {
  const route = server.slice(server.indexOf("app.post('/api/auth/update-super-admin-profile'"), server.indexOf("app.post('/api/auth/change-password'"));
  assert.match(route, /requireAuth/);
  assert.match(route, /auth\.role !== 'super_admin'/);
  assert.match(route, /verifySecretConstantTime|verifyPassword/);
  assert.match(route, /superAdminName = name/);
  assert.match(route, /invalidateSubjectSessions\('super_admin'\)/);
  assert.match(route, /Super Admin Profile Renamed/);
});

test('cross-tenant Super Admin tenant updates require a written reason and audit it', () => {
  const route = server.slice(server.indexOf("app.patch('/api/tenants/:id'"), server.indexOf("app.delete('/api/tenants/:id'"));
  assert.match(route, /body\.reason/);
  assert.match(route, /length < 10/);
  assert.match(route, /Cross-Tenant Administration/);
  assert.match(route, /Reason:/);
});

test('tenant deletion requires and records a written reason', () => {
  const route = server.slice(server.indexOf("app.delete('/api/tenants/:id'"), server.indexOf('// Maker–Checker request lifecycle'));
  assert.match(route, /deleteBody\.reason/);
  assert.match(route, /length < 10/);
  assert.match(route, /Reason:/);
});

test('tenant confirmation UI blocks submission without a reason', () => {
  assert.match(confirmDialog, /Mandatory reason/);
  assert.match(confirmDialog, /minLength=\{10\}/);
  assert.match(confirmDialog, /reason\.trim\(\)\.length < 10/);
});

test('App Owner can rename profile without changing password or 2FA', () => {
  assert.match(app, /update-super-admin-profile/);
  assert.match(app, /currentPassword: profilePassword/);
  assert.match(app, /setAuthUser\(json\.user\)/);
  assert.match(app, /Change App Owner Name/);
});
