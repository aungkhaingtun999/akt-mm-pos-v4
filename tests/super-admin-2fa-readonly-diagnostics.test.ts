import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

test('Super Admin recovery diagnostics require the configured recovery token', () => {
  const start = server.indexOf("app.post('/api/auth/super-admin/2fa/diagnostics'");
  const end = server.indexOf("\n  // Explicit, one-time Super Admin MFA recovery.", start + 1);
  assert.ok(start >= 0 && end > start);
  const route = server.slice(start, end);
  assert.ok(route.includes('SUPER_ADMIN_2FA_RECOVERY_TOKEN'));
  assert.ok(route.includes('verifySecretConstantTime(suppliedToken, configuredToken)'));
  assert.ok(route.includes('res.status(401)'));
});

test('Super Admin recovery diagnostics report only booleans and never mutate persistent state', () => {
  const start = server.indexOf("app.post('/api/auth/super-admin/2fa/diagnostics'");
  const end = server.indexOf("\n  // Explicit, one-time Super Admin MFA recovery.", start + 1);
  const route = server.slice(start, end);
  for (const field of [
    'recoveryTokenConfigured',
    'recoveryTokenMatches',
    'recoveryTokenUnused',
    'superAdminPasswordConfigured',
    'superAdminPasswordMatches',
    'superAdminTwoFactorEnabled',
    'encryptionKeyPresent',
  ]) assert.ok(route.includes(field));
  assert.ok(!route.includes('saveDb('));
  assert.ok(!route.includes('recordSuperAdminAudit('));
  assert.ok(!/superAdminTotpEnabled\\s*=(?!=)/.test(route));
  assert.ok(!/superAdminRecoveryTokenHash\\s*=(?!=)/.test(route));
  assert.ok(!route.includes('delete db.platformConfig.'));
  assert.ok(route.includes('readOnly: true'));
});
