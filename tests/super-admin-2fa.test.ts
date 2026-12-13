import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTotpProvisioningUri,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpCode,
  hashRecoveryCode,
  generateTotpSecret,
  normalizeRecoveryCode,
  parseTotpEncryptionKey,
  verifyTotpCode,
  verifyRecoveryCode,
} from '../server/super-admin-2fa.ts';

test('generates a Base32 TOTP secret and a valid authenticator provisioning URI', () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/u);
  const uri = createTotpProvisioningUri(secret, 'Platform Owner');
  assert.match(uri, /^otpauth:\/\/totp\//u);
  assert.match(uri, /secret=/u);
  assert.match(uri, /issuer=Akt_MM_%2B959267772367/u);
});

test('accepts a current six-digit TOTP and rejects malformed or incorrect codes', () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;
  const code = generateTotpCode(secret, now);
  assert.equal(verifyTotpCode(secret, code, now), Math.floor(now / 30_000));
  assert.equal(verifyTotpCode(secret, '12A456', now), null);
  assert.equal(verifyTotpCode(secret, '000000', now), null);
});

test('accepts only the adjacent 30-second time window', () => {
  const secret = generateTotpSecret();
  const now = 1_800_000_000_000;
  const nextCode = generateTotpCode(secret, now + 30_000);
  assert.equal(verifyTotpCode(secret, nextCode, now), Math.floor(now / 30_000) + 1);
});

test('encrypts the TOTP secret with AES-256-GCM and rejects tampering or wrong keys', () => {
  const secret = generateTotpSecret();
  const key = Buffer.from('a'.repeat(64), 'hex');
  const wrongKey = Buffer.from('b'.repeat(64), 'hex');
  const encrypted = encryptTotpSecret(secret, key);
  assert.notEqual(encrypted.ciphertext, Buffer.from(secret).toString('base64'));
  assert.equal(decryptTotpSecret(encrypted, key), secret);
  assert.throws(() => decryptTotpSecret(encrypted, wrongKey));
  assert.throws(() => decryptTotpSecret({ ...encrypted, authTag: Buffer.alloc(16).toString('base64') }, key));
});

test('requires a 32-byte hexadecimal encryption key', () => {
  assert.equal(parseTotpEncryptionKey(''), null);
  assert.equal(parseTotpEncryptionKey('a'.repeat(64))?.length, 32);
  assert.throws(() => parseTotpEncryptionKey('too-short'), /64 hexadecimal characters/u);
});

test('matches RFC 6238 SHA-1 test vector at Unix time 59 seconds', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(generateTotpCode(secret, 59_000), '287082');
  assert.equal(verifyTotpCode(secret, '287082', 59_000), 1);
});

test('creates unique one-time recovery codes and normalizes separators', () => {
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) {
    assert.match(code, /^[A-F0-9]{5}(?:-[A-F0-9]{5}){7}$/u);
    assert.equal(normalizeRecoveryCode(code), code.replace(/-/g, ''));
  }
  assert.throws(() => generateRecoveryCodes(0), /between 1 and 20/u);
});

test('recovery codes are stored as one-way hashes and verify in constant time', () => {
  const code = generateRecoveryCodes(1)[0];
  const hash = hashRecoveryCode(code);
  assert.notEqual(hash, normalizeRecoveryCode(code));
  assert.equal(verifyRecoveryCode(code, hash), true);
  assert.equal(verifyRecoveryCode(code, '0'.repeat(64)), false);
  assert.equal(verifyRecoveryCode('not-a-code', hash), false);
});
