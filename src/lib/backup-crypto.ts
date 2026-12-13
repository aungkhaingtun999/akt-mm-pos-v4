export const ENCRYPTED_BACKUP_FORMAT = 'AKT_MM_ENCRYPTED_BACKUP';
const ENCRYPTED_BACKUP_VERSION = 1;
const PBKDF2_ITERATIONS = 600_000;
const BACKUP_AAD = new TextEncoder().encode('AKT_MM_ENCRYPTED_BACKUP|v1');

export interface EncryptedBackupEnvelope {
  format: typeof ENCRYPTED_BACKUP_FORMAT;
  version: 1;
  kdf: 'PBKDF2-HMAC-SHA256';
  iterations: number;
  cipher: 'AES-256-GCM';
  salt: string;
  iv: string;
  ciphertext: string;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }

  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)
  ) {
    throw new Error('Encrypted backup contains invalid Base64 data.');
  }

  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new Error('Encrypted backup contains invalid Base64 data.');
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }

  if (bytesToBase64(bytes) !== value) {
    throw new Error('Encrypted backup contains non-canonical Base64 data.');
  }

  return bytes;
}

function validatePassphrase(passphrase: string): void {
  if (typeof passphrase !== 'string' || passphrase.length < 12) {
    throw new Error('Backup passphrase must contain at least 12 characters.');
  }

  if (passphrase.length > 256) {
    throw new Error('Backup passphrase must contain 256 characters or fewer.');
  }
}

function getCrypto(provider: Crypto): Crypto {
  if (!provider?.subtle || typeof provider.getRandomValues !== 'function') {
    throw new Error('Secure browser cryptography is unavailable.');
  }
  return provider;
}

async function deriveEncryptionKey(
  passphrase: string,
  salt: Uint8Array,
  provider: Crypto,
): Promise<CryptoKey> {
  const material = await provider.subtle.importKey(
    'raw',
    toArrayBuffer(new TextEncoder().encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return provider.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: toArrayBuffer(salt),
      iterations: PBKDF2_ITERATIONS,
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isEncryptedBackupEnvelope(
  value: unknown,
): value is EncryptedBackupEnvelope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const envelope = value as Record<string, unknown>;

  return (
    envelope.format === ENCRYPTED_BACKUP_FORMAT &&
    envelope.version === ENCRYPTED_BACKUP_VERSION &&
    envelope.kdf === 'PBKDF2-HMAC-SHA256' &&
    envelope.iterations === PBKDF2_ITERATIONS &&
    envelope.cipher === 'AES-256-GCM' &&
    typeof envelope.salt === 'string' &&
    typeof envelope.iv === 'string' &&
    typeof envelope.ciphertext === 'string'
  );
}

export async function encryptBackupText(
  plaintext: string,
  passphrase: string,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<string> {
  validatePassphrase(passphrase);

  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new Error('Backup content is empty.');
  }

  const provider = getCrypto(cryptoProvider);
  const salt = provider.getRandomValues(new Uint8Array(16));
  const iv = provider.getRandomValues(new Uint8Array(12));
  const key = await deriveEncryptionKey(passphrase, salt, provider);
  const plaintextBytes = new TextEncoder().encode(plaintext);

  const encrypted = await provider.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(BACKUP_AAD),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintextBytes),
  );

  const envelope: EncryptedBackupEnvelope = {
    format: ENCRYPTED_BACKUP_FORMAT,
    version: ENCRYPTED_BACKUP_VERSION,
    kdf: 'PBKDF2-HMAC-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-256-GCM',
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };

  return JSON.stringify(envelope, null, 2);
}

export async function decryptBackupText(
  encryptedText: string,
  passphrase: string,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<string> {
  validatePassphrase(passphrase);

  let parsed: unknown;
  try {
    parsed = JSON.parse(encryptedText);
  } catch {
    throw new Error('Encrypted backup is not valid JSON.');
  }

  if (!isEncryptedBackupEnvelope(parsed)) {
    throw new Error('Unsupported or invalid encrypted backup format.');
  }

  const salt = base64ToBytes(parsed.salt);
  const iv = base64ToBytes(parsed.iv);
  const ciphertext = base64ToBytes(parsed.ciphertext);

  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) {
    throw new Error('Encrypted backup has invalid cryptographic fields.');
  }

  const provider = getCrypto(cryptoProvider);
  const key = await deriveEncryptionKey(passphrase, salt, provider);

  try {
    const decrypted = await provider.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(BACKUP_AAD),
        tagLength: 128,
      },
      key,
      toArrayBuffer(ciphertext),
    );

    return new TextDecoder('utf-8', { fatal: true }).decode(decrypted);
  } catch {
    throw new Error('Unable to decrypt backup. The passphrase may be wrong or the file may be damaged.');
  }
}
