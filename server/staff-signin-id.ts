/**
 * Structural helpers for the approved 10-character staff Sign-In ID format.
 *
 * Format: PPPDSSSSSC
 *   PPP = reviewed phonetic prefix (A-Z)
 *   D   = alphabetic discriminator (A-Z)
 *   SSSSS = globally allocated serial (00001-99999)
 *   C   = numeric check digit (algorithm NOT YET APPROVED)
 *
 * This module deliberately does not allocate serials or discriminators and
 * does not calculate or verify a check-digit algorithm.
 */
const SIGN_IN_ID_PATTERN = /^[A-Z]{4}[0-9]{6}$/u;
const PAYLOAD_PATTERN = /^[A-Z]{4}[0-9]{5}$/u;

/**
 * Compose the agreed structure using a check digit supplied by a separately
 * approved algorithm. No checksum is inferred or validated here.
 */
export function createStaffSignInId(
  phoneticPrefix: string,
  discriminator: string,
  serial: number | string,
  checkDigit: string,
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
  if (!/^[0-9]$/u.test(checkDigit)) {
    throw new TypeError('Check digit must be one numeric character; its algorithm is not yet approved.');
  }
  const payload = `${prefix}${distinguisher}${serialText.padStart(5, '0')}`;
  return `${payload}${checkDigit}`;
}

/** Normalize and validate structure only; checksum validation is intentionally deferred. */
export function normalizeStaffSignInId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return SIGN_IN_ID_PATTERN.test(normalized) ? normalized : null;
}

/** Validate the agreed 10-character structure only, not the unapproved checksum. */
export function isValidStaffSignInId(value: unknown): value is string {
  return normalizeStaffSignInId(value) !== null;
}
