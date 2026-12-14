import assert from 'node:assert/strict';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Server as HttpServer } from 'node:http';
import {
  decryptBackupText,
  encryptBackupText,
  isEncryptedBackupEnvelope,
} from '../src/lib/backup-crypto.ts';

test('isolated full backup and restore preserves business data and app settings', async (t) => {
  const testCryptoProvider = webcrypto as unknown as Crypto;

  const envKeys = [
    'NODE_ENV',
    'AKT_MM_POS_TEST_MODE',
    'AKT_MM_POS_DATA_DIR',
    'AKT_MM_POS_PORT',
    'SESSION_SECRET',
    'SUPER_ADMIN_SETUP_TOKEN',
    'SUPER_ADMIN_2FA_ENCRYPTION_KEY',
  ];

  const previousEnv = new Map(
    envKeys.map((key) => [key, process.env[key]]),
  );

  const dataDir = await mkdtemp(
    path.join(os.tmpdir(), 'akt-mm-backup-restore-'),
  );

  const externalBackupDir = await mkdtemp(
    path.join(os.tmpdir(), 'akt-mm-external-backup-'),
  );

  let httpServer: HttpServer | undefined;

  t.after(async () => {
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) => {
        const closingServer = httpServer!;
        closingServer.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        closingServer.closeAllConnections();
      });
    }

    await rm(dataDir, { recursive: true, force: true });
    await rm(externalBackupDir, { recursive: true, force: true });

    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  // Select an available loopback port without using the production port.
  const probe = createTcpServer();

  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => resolve());
  });

  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;

  await new Promise<void>((resolve, reject) => {
    probe.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  // All configuration below is limited to this test process.
  process.env.NODE_ENV = 'production';
  process.env.AKT_MM_POS_TEST_MODE = '1';
  process.env.AKT_MM_POS_DATA_DIR = dataDir;
  process.env.AKT_MM_POS_PORT = String(port);
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  process.env.SUPER_ADMIN_SETUP_TOKEN = randomBytes(32).toString('hex');
  process.env.SUPER_ADMIN_2FA_ENCRYPTION_KEY = randomBytes(32).toString('hex');

  const { startServer } = await import('../server.ts');
  const { generateTotpCode } = await import('../server/super-admin-2fa.ts');

  httpServer = await startServer();

  if (!httpServer.listening) {
    await new Promise<void>((resolve, reject) => {
      httpServer!.once('listening', resolve);
      httpServer!.once('error', reject);
    });
  }

  const serverAddress = httpServer.address();
  assert.ok(serverAddress && typeof serverAddress !== 'string');

  const baseUrl = `http://127.0.0.1:${serverAddress.port}`;

  const callApi = async (
    method: string,
    route: string,
    body?: unknown,
    token?: string,
  ) => {
    const headers: Record<string, string> = {};

    if (body !== undefined) headers['content-type'] = 'application/json';
    if (token) headers.authorization = `Bearer ${token}`;

    return fetch(`${baseUrl}${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  };

  const unauthenticated = await callApi('GET', '/api/backup');
  assert.equal(unauthenticated.status, 401, 'Backup must reject unauthenticated access');

  // First-run Super Admin setup using isolated test-only credentials.
  const setupResponse = await callApi('POST', '/api/auth/setup-super-admin', {
    name: 'Temporary Test Admin',
    password: 'TestOnly!Passphrase2026',
    setupToken: process.env.SUPER_ADMIN_SETUP_TOKEN,
  });

  assert.equal(setupResponse.status, 201);
  const setup = await setupResponse.json() as {
    challengeId: string;
    secret: string;
  };

  assert.ok(setup.challengeId);
  assert.ok(setup.secret);

  // Complete the real TOTP enrollment flow.
  const code = generateTotpCode(setup.secret);

  const confirmResponse = await callApi(
    'POST',
    '/api/auth/super-admin/2fa/enroll/confirm',
    { challengeId: setup.challengeId, code },
  );

  assert.equal(confirmResponse.status, 200);

  const confirmation = await confirmResponse.json() as {
    recoveryCodes: string[];
    receiptId: string;
  };

  assert.equal(confirmation.recoveryCodes.length, 10);
  assert.ok(confirmation.receiptId);

  const completeResponse = await callApi(
    'POST',
    '/api/auth/super-admin/2fa/enroll/complete',
    { receiptId: confirmation.receiptId },
  );

  assert.equal(completeResponse.status, 200);

  const session = await completeResponse.json() as { token: string };
  assert.ok(session.token);

  // Export a complete authenticated backup.
  const backupResponse = await callApi('GET', '/api/backup', undefined, session.token);
  assert.equal(backupResponse.status, 200);

  const backupText = await backupResponse.text();
  const backup = JSON.parse(backupText) as {
    format: string;
    version: number;
    appName: string;
    sha256: string;
    database: Record<string, any>;
  };

  assert.equal(backup.format, 'KALA_POS_BACKUP');
  assert.equal(backup.version, 1);
  assert.equal(backup.appName, 'Akt_MM_+959267772367');

  assert.ok(Array.isArray(backup.database.tenants));
  assert.ok(Array.isArray(backup.database.products));
  assert.ok(Array.isArray(backup.database.orders));
  assert.ok(Array.isArray(backup.database.staff));
  assert.ok(backup.database.tenants.length > 0);

  const calculatedDigest = createHash('sha256')
    .update(JSON.stringify(backup.database, null, 2), 'utf-8')
    .digest('hex');

  assert.equal(backup.sha256, calculatedDigest);

  // Simulate browser-side encryption and a separately stored external backup.
  const backupPassphrase = 'Integration Test Backup Passphrase 2026';
  const encryptedBackupText = await encryptBackupText(
    backupText,
    backupPassphrase,
    testCryptoProvider,
  );

  const externalBackupFile = path.join(
    externalBackupDir,
    'akt-mm-pos-full-backup.enc.json',
  );

  await writeFile(externalBackupFile, encryptedBackupText, 'utf-8');

  // Read the encrypted file back from a directory separate from server data.
  const downloadedEncryptedText = await readFile(externalBackupFile, 'utf-8');
  const encryptedEnvelope: unknown = JSON.parse(downloadedEncryptedText);

  assert.ok(isEncryptedBackupEnvelope(encryptedEnvelope));
  assert.equal(encryptedEnvelope.format, 'AKT_MM_ENCRYPTED_BACKUP');
  assert.equal(
    downloadedEncryptedText.includes('"format": "KALA_POS_BACKUP"'),
    false,
  );

  // Wrong passphrase must never produce a restorable backup.
  await assert.rejects(
    () => decryptBackupText(
      downloadedEncryptedText,
      'Wrong Integration Test Passphrase 2026',
      testCryptoProvider,
    ),
    /Unable to decrypt backup/u,
  );

  // Correct passphrase recovers the exact original server backup payload.
  const decryptedBackupText = await decryptBackupText(
    downloadedEncryptedText,
    backupPassphrase,
    testCryptoProvider,
  );

  assert.equal(decryptedBackupText, backupText);

  const restoredBackup = JSON.parse(decryptedBackupText) as typeof backup;

  const dbFile = path.join(dataDir, 'kala-pos-db.json');
  const settingsFile = path.join(dataDir, 'app-settings.json');

  // A modified checksum must be rejected without creating a restore copy.
  const invalidRestore = await callApi(
    'POST',
    '/api/backup/restore',
    { ...backup, sha256: '0'.repeat(64), reason: 'Integration test invalid checksum rejection', confirmationText: 'RESTORE FULL APPLICATION BACKUP' },
    session.token,
  );

  assert.equal(invalidRestore.status, 400);

  // Change only the isolated test app setting.
  const settingChange = await callApi(
    'PUT',
    '/api/app-settings',
    { appName: 'TEMPORARY-RESTORE-TEST' },
    session.token,
  );

  assert.equal(settingChange.status, 200);

  // Simulate post-backup business data changes in the isolated test database.
  const currentDb = JSON.parse(await readFile(dbFile, 'utf-8'));
  const originalTenantName = backup.database.tenants[0].name;

  currentDb.tenants[0].name = `${originalTenantName} [TEST MUTATION]`;

  await writeFile(dbFile, JSON.stringify(currentDb, null, 2), 'utf-8');

  const changedSettings = JSON.parse(await readFile(settingsFile, 'utf-8'));
  assert.equal(changedSettings.appName, 'TEMPORARY-RESTORE-TEST');

  // Restore the verified original backup.
  const restoreResponse = await callApi(
    'POST',
    '/api/backup/restore',
    { ...restoredBackup, reason: 'Integration test verified full backup restore', confirmationText: 'RESTORE FULL APPLICATION BACKUP' },
    session.token,
  );

  const restoreText = await restoreResponse.text();
  assert.equal(restoreResponse.status, 200, restoreText);

  const restoreResult = JSON.parse(restoreText) as {
    ok: boolean;
    safetyBackup: string;
  };

  assert.equal(restoreResult.ok, true);
  assert.ok(restoreResult.safetyBackup.startsWith('pre-restore-'));

  // Verify business data and application settings were restored.
  const restoredDb = JSON.parse(await readFile(dbFile, 'utf-8'));
  assert.equal(restoredDb.tenants[0].name, originalTenantName);

  const restoredSettings = JSON.parse(await readFile(settingsFile, 'utf-8'));
  assert.equal(restoredSettings.appName, backup.appName);

  // Verify the pre-restore safety copy contains the modified database.
  const safetyPath = path.join(dataDir, restoreResult.safetyBackup);
  const safetyDb = JSON.parse(await readFile(safetyPath, 'utf-8'));

  assert.equal(
    safetyDb.tenants[0].name,
    `${originalTenantName} [TEST MUTATION]`,
  );

  const files = await readdir(dataDir);
  assert.ok(files.includes('kala-pos-db.json'));
  assert.ok(files.includes('app-settings.json'));
  assert.ok(files.includes(restoreResult.safetyBackup));

  console.log('PASS: Isolated Super Admin 2FA setup and session.');
  console.log('PASS: Authenticated Full Backup and SHA-256 verification.');
  console.log('PASS: Encrypt -> external file -> decrypt roundtrip.');
  console.log('PASS: Wrong passphrase rejected before restore.');
  console.log('PASS: Invalid checksum rejected.');
  console.log('PASS: Business data restored from verified backup.');
  console.log('PASS: App Name restored.');
  console.log('PASS: Pre-restore safety copy preserved.');
  console.log('PASS: All test data remained in the isolated temporary directory.');
});
