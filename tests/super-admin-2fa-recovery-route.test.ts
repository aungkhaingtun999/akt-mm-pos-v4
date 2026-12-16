import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');
const types = readFileSync(new URL('../src/types/pos.ts', import.meta.url), 'utf8');

test('Super Admin MFA recovery requires password, one-time environment token, and exact confirmation', () => {
  const start = server.indexOf("app.post('/api/auth/super-admin/2fa/recover'");
  const end = server.indexOf("\n  // Confirm a first-time", start + 1);
  assert.ok(start >= 0 && end > start);
  const route = server.slice(start, end);
  assert.ok(route.includes('SUPER_ADMIN_2FA_RECOVERY_TOKEN'));
  assert.ok(route.includes('Buffer.byteLength(configuredToken, \'utf8\') < 32'));
  assert.ok(route.includes('verifySecretConstantTime(suppliedToken, configuredToken)'));
  assert.ok(route.includes('verifyPassword(suppliedPassword, db.platformConfig?.superAdminPasswordHash)'));
  assert.ok(route.includes("body.confirmationText !== 'RESET SUPER ADMIN 2FA'"));
  assert.ok(route.includes('db.platformConfig.superAdminTotpEnabled !== true'));
});

test('Super Admin MFA recovery persists one-time token consumption and invalidates only MFA state', () => {
  const start = server.indexOf("app.post('/api/auth/super-admin/2fa/recover'");
  const end = server.indexOf("\n  // Confirm a first-time", start + 1);
  const route = server.slice(start, end);
  assert.ok(route.includes('superAdminRecoveryTokenHash = tokenHash'));
  assert.ok(route.includes('!verifySecretConstantTime(tokenHash, db.platformConfig.superAdminRecoveryTokenHash)'));
  for (const key of [
    'superAdminTotpSecretEncrypted',
    'superAdminTotpSecretIv',
    'superAdminTotpSecretAuthTag',
    'superAdminTotpLastCounter',
    'superAdminRecoveryCodeHashes',
  ]) assert.ok(route.includes('delete db.platformConfig.' + key));
  assert.ok(!route.includes('delete db.platformConfig.superAdminPasswordHash'));
  assert.ok(route.includes('saveDb(db)'));
  assert.ok(!route.includes('signSessionToken('));
  assert.ok(route.includes('recordSuperAdminAudit('));
});

test('PlatformConfig stores only the hash of the last consumed recovery token', () => {
  assert.ok(types.includes('superAdminRecoveryTokenHash?: string'));
});
