import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const server = readFileSync(new URL('../server.ts', import.meta.url), 'utf8');

test('full restore preserves the currently active Super Admin credentials and MFA state', () => {
  const start = server.indexOf("app.post('/api/backup/restore'");
  const end = server.indexOf("\n  app.", start + 1);
  assert.ok(start >= 0);
  const route = server.slice(start, end === -1 ? undefined : end);
  const restore = route.indexOf('const restoredDatabase = backup.database as PosDatabase;');
  const preserve = route.indexOf('const currentSecurity = currentDb.platformConfig;');
  const write = route.indexOf('fs.writeFileSync(tempPath, JSON.stringify(backup.database, null, 2)');
  assert.ok(restore >= 0 && preserve > restore);
  assert.ok(write > preserve);
  for (const key of [
    'superAdminPasswordHash',
    'superAdminPasswordConfigured',
    'superAdminEnvControlled',
    'superAdminName',
    'superAdminTotpEnabled',
    'superAdminTotpSecretEncrypted',
    'superAdminTotpSecretIv',
    'superAdminTotpSecretAuthTag',
    'superAdminTotpLastCounter',
    'superAdminRecoveryCodeHashes',
    'superAdminRecoveryTokenHash',
  ]) {
    assert.ok(route.includes("'" + key + "'"), 'missing preserved security field: ' + key);
  }
  assert.ok(route.includes('restoredDatabase.platformConfig = restoredPlatformConfig;'));
});

test('restore still validates checksum and explicit confirmation before applying the restore', () => {
  const start = server.indexOf("app.post('/api/backup/restore'");
  const end = server.indexOf("\n  app.", start + 1);
  const route = server.slice(start, end === -1 ? undefined : end);
  assert.ok(route.indexOf('backup.sha256 !== digest') < route.indexOf('const restoredDatabase = backup.database as PosDatabase;'));
  assert.ok(route.includes("backup.confirmationText !== 'RESTORE FULL APPLICATION BACKUP'"));
  assert.ok(route.includes("backup.reason.trim().length < 10"));
});
