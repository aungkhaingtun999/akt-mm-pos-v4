import crypto from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_AAD = Buffer.from('Akt_MM_+959267772367:super-admin-totp:v1', 'utf8');

export interface EncryptedTotpSecret {
  ciphertext: string;
  iv: string;
  authTag: string;
}

export function generateTotpSecret(): string {
  return encodeBase32(crypto.randomBytes(20));
}

export function createTotpProvisioningUri(
  secret: string,
  accountName: string,
  issuer = 'Akt_MM_+959267772367',
): string {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const query = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

export function generateTotpCode(secret: string, nowMs = Date.now()): string {
  const counter = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  return calculateTotpCode(decodeBase32(secret), counter);
}

/**
 * Verify an RFC 6238 TOTP code using a one-step clock-skew window.
 * Returns the matched time counter so callers can persist replay protection.
 */
export function verifyTotpCode(
  secret: string,
  suppliedCode: string,
  nowMs = Date.now(),
): number | null {
  if (!/^\d{6}$/.test(suppliedCode)) return null;

  let key: Buffer;
  try {
    key = decodeBase32(secret);
  } catch {
    return null;
  }

  const currentCounter = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
  for (const offset of [0, -1, 1]) {
    const counter = currentCounter + offset;
    if (counter < 0) continue;
    const expected = Buffer.from(calculateTotpCode(key, counter), 'ascii');
    const actual = Buffer.from(suppliedCode, 'ascii');
    if (expected.length === actual.length && crypto.timingSafeEqual(expected, actual)) {
      return counter;
    }
  }
  return null;
}

export function parseTotpEncryptionKey(rawValue = process.env.SUPER_ADMIN_2FA_ENCRYPTION_KEY): Buffer | null {
  const value = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!value) return null;
  if (!/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('SUPER_ADMIN_2FA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 random bytes).');
  }
  return Buffer.from(value, 'hex');
}

export function encryptTotpSecret(secret: string, key: Buffer): EncryptedTotpSecret {
  if (key.length !== 32) throw new Error('TOTP encryption key must be 32 bytes.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(TOTP_AAD);
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final(),
  ]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  };
}

export function decryptTotpSecret(payload: EncryptedTotpSecret, key: Buffer): string {
  if (key.length !== 32) throw new Error('TOTP encryption key must be 32 bytes.');
  const iv = Buffer.from(payload.iv, 'base64');
  const authTag = Buffer.from(payload.authTag, 'base64');
  if (iv.length !== 12 || authTag.length !== 16 || !payload.ciphertext) {
    throw new Error('Stored Super Admin 2FA secret is invalid.');
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(TOTP_AAD);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}

export function generateRecoveryCodes(count = 10): string[] {
  if (!Number.isInteger(count) || count < 1 || count > 20) {
    throw new Error('Recovery code count must be between 1 and 20.');
  }
  return Array.from({ length: count }, () => {
    const raw = crypto.randomBytes(10).toString('hex').toUpperCase();
    return raw.match(/.{1,5}/g)!.join('-');
  });
}

export function normalizeRecoveryCode(value: string): string {
  return typeof value === 'string' ? value.replace(/[^a-fA-F0-9]/g, '').toUpperCase() : '';
}

export function hashRecoveryCode(value: string): string {
  const normalized = normalizeRecoveryCode(value);
  if (!/^[A-F0-9]{40}$/.test(normalized)) {
    throw new Error('Invalid recovery code format.');
  }
  return crypto.createHash('sha256').update(normalized, 'ascii').digest('hex');
}

export function verifyRecoveryCode(value: string, storedHash: string): boolean {
  const normalized = normalizeRecoveryCode(value);
  if (!/^[A-F0-9]{40}$/.test(normalized) || !/^[a-fA-F0-9]{64}$/.test(storedHash)) {
    return false;
  }
  const supplied = crypto.createHash('sha256').update(normalized, 'ascii').digest();
  const expected = Buffer.from(storedHash, 'hex');
  return crypto.timingSafeEqual(supplied, expected);
}

function encodeBase32(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function decodeBase32(input: string): Buffer {
  const normalized = input.toUpperCase().replace(/[\s=-]/g, '');
  if (!normalized || !/^[A-Z2-7]+$/.test(normalized)) {
    throw new Error('Invalid Base32 TOTP secret.');
  }
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of normalized) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

function calculateTotpCode(key: Buffer, counter: number): string {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % (10 ** TOTP_DIGITS)).padStart(TOTP_DIGITS, '0');
}
