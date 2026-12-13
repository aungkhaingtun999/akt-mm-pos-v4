import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import {
  decryptBackupText,
  encryptBackupText,
  ENCRYPTED_BACKUP_FORMAT,
  isEncryptedBackupEnvelope,
} from '../src/lib/backup-crypto.ts';

const cryptoProvider = webcrypto as unknown as Crypto;
const passphrase = 'Correct Horse Battery Staple 2026';
const sampleBackup = JSON.stringify({
  format: 'KALA_POS_BACKUP',
  version: 1,
  sha256: 'test-digest',
  database: {
    tenants: [{ id: 'tenant-test', name: 'Test Shop' }],
    products: [],
    orders: [],
    staff: [],
  },
});

test('encrypts and decrypts a backup using PBKDF2 and AES-256-GCM', async () => {
  const encryptedText = await encryptBackupText(
    sampleBackup,
    passphrase,
    cryptoProvider,
  );

  const envelope: unknown = JSON.parse(encryptedText);

  assert.equal(isEncryptedBackupEnvelope(envelope), true);

  if (!isEncryptedBackupEnvelope(envelope)) {
    throw new Error('Expected an encrypted backup envelope.');
  }

  assert.equal(envelope.format, ENCRYPTED_BACKUP_FORMAT);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.kdf, 'PBKDF2-HMAC-SHA256');
  assert.equal(envelope.iterations, 600_000);
  assert.equal(envelope.cipher, 'AES-256-GCM');

  assert.notEqual(encryptedText, sampleBackup);

  const decrypted = await decryptBackupText(
    encryptedText,
    passphrase,
    cryptoProvider,
  );

  assert.equal(decrypted, sampleBackup);
});

test('rejects an incorrect backup passphrase', async () => {
  const encryptedText = await encryptBackupText(
    sampleBackup,
    passphrase,
    cryptoProvider,
  );

  await assert.rejects(
    () => decryptBackupText(
      encryptedText,
      'A completely different passphrase',
      cryptoProvider,
    ),
    /Unable to decrypt backup/u,
  );
});

test('rejects tampered encrypted backup content', async () => {
  const encryptedText = await encryptBackupText(
    sampleBackup,
    passphrase,
    cryptoProvider,
  );

  const envelope = JSON.parse(encryptedText) as {
    ciphertext: string;
  };

  const first = envelope.ciphertext[0];
  envelope.ciphertext =
    (first === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1);

  await assert.rejects(
    () => decryptBackupText(
      JSON.stringify(envelope),
      passphrase,
      cryptoProvider,
    ),
  );
});

test('rejects invalid format and modified KDF parameters', async () => {
  const encryptedText = await encryptBackupText(
    sampleBackup,
    passphrase,
    cryptoProvider,
  );

  const envelope = JSON.parse(encryptedText);
  envelope.iterations = 1;

  assert.equal(isEncryptedBackupEnvelope(envelope), false);

  await assert.rejects(
    () => decryptBackupText(
      JSON.stringify(envelope),
      passphrase,
      cryptoProvider,
    ),
    /Unsupported or invalid/u,
  );
});

test('rejects weak or empty passphrases', async () => {
  await assert.rejects(
    () => encryptBackupText(sampleBackup, 'short', cryptoProvider),
    /at least 12 characters/u,
  );

  await assert.rejects(
    () => decryptBackupText('{}', 'short', cryptoProvider),
    /at least 12 characters/u,
  );
});


test('generates fresh salt and IV for every encrypted backup', async () => {
  const firstText = await encryptBackupText(
    sampleBackup,
    passphrase,
    cryptoProvider,
  );
  const secondText = await encryptBackupText(
    sampleBackup,
    passphrase,
    cryptoProvider,
  );

  const first = JSON.parse(firstText) as { salt: string; iv: string };
  const second = JSON.parse(secondText) as { salt: string; iv: string };

  assert.notEqual(first.salt, second.salt);
  assert.notEqual(first.iv, second.iv);
});