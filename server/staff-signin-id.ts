/**
 * Pure helpers for the 10-character staff Sign-In ID.
 *
 * Format: PPPDSSSSSC
 *   PPP = reviewed phonetic prefix (A-Z)
 *   D   = alphabetic discriminator (A-Z)
 *   SSSSS = globally allocated serial (00001-99999)
 *   C   = MOD-10 check digit
 *
 * This module deliberately does not allocate serials or discriminators.
 * Allocation must be performed by an authoritative concurrency-safe service
 * and offline devices may use only previously issued, device-bound leases.
 */

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const SIGN_IN_ID_PATTERN = /^[A-Z]{4}[0-9]{6}$/u;
const PAYLOAD_PATTERN = /^[A-Z]{4}[0-9]{5}$/u;

function characterValue(character: string): number {
  if (character >= 'A' && character <= 'Z') {
    return character.charCodeAt(0) - 64;
  }
  if (character >= '0' && character <= '9') {
    return Number(character);
  }
  throw new TypeError('Sign-In ID payload must contain only A-Z and 0-9.');
}

/** Calculate the final numeric MOD-10 digit for a nine-character payload. */
export function calculateStaffSignInIdCheckDigit(payload: string): string {
  const normalized = payload.toUpperCase();
  if (!PAYLOAD_PATTERN.test(normalized)) {
    throw new TypeError('Sign-In ID payload must be exactly 9 characters: 4 letters followed by 5 digits.');
  }

  let weightedSum = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    const weight = index % 2 === 0 ? 2 : 1;
    weightedSum += characterValue(normalized[index]!) * weight;
  }

  return String((10 - (weightedSum % 10)) % 10);
}

/**
 * Compose a Sign-In ID from reviewed prefix/discriminator and an already
 * allocated serial. It does not allocate or reserve any identifier.
 */
export function createStaffSignInId(
  phoneticPrefix: string,
  discriminator: string,
  serial: number | string,
): string {
  const prefix = phoneticPrefix.toUpperCase();
  const distinguisher = discriminator.toUpperCase();
  if (!/^[A-Z]{3}$/u.test(prefix)) {
    throw new TypeError('Phonetic prefix must be exactly 3 letters A-Z.');
  }
  if (!/^[A-Z]$/u.test(distinguisher)) {
    throw new TypeError('Discriminator must be exactly 1 letter A-Z.');
  }

  const serialText = typeof serial === 'number'
    ? (Number.isSafeInteger(serial) ? String(serial) : '')
    : serial;
  if (!/^[0-9]{1,5}$/u.test(serialText)) {
    throw new TypeError('Serial must be a whole number from 1 to 99999.');
  }
  const serialNumber = Number(serialText);
  if (serialNumber < 1 || serialNumber > 99_999) {
    throw new RangeError('Serial must be from 1 to 99999; 00000 is reserved.');
  }

  const payload = `${prefix}${distinguisher}${serialText.padStart(5, '0')}`;
  return `${payload}${calculateStaffSignInIdCheckDigit(payload)}`;
}

/** Normalize and validate an ID. Returns null for malformed or bad-checksum input. */
export function normalizeStaffSignInId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  if (!SIGN_IN_ID_PATTERN.test(normalized)) return null;

  const payload = normalized.slice(0, 9);
  const suppliedCheckDigit = normalized.slice(9);
  return calculateStaffSignInIdCheckDigit(payload) === suppliedCheckDigit
    ? normalized
    : null;
}

/** Validate without throwing. */
export function isValidStaffSignInId(value: unknown): value is string {
  return normalizeStaffSignInId(value) !== null;
}

/** Exposed for UI validation lists; no allocator or identity semantics. */
export const STAFF_SIGN_IN_ID_ALPHABET = LETTERS;
