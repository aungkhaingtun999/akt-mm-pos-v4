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
 * exposes the approved MOD-10 check-digit calculation and validation.
 */
const SIGN_IN_ID_PATTERN = /^[A-Z]{4}[0-9]{6}$/u;
const PAYLOAD_PATTERN = /^[A-Z]{4}[0-9]{5}$/u;

/**
 * Compose the agreed structure and calculate its approved MOD-10 digit.
 * If a caller supplies a digit for compatibility, it must match the calculation.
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

/** Normalize and validate the ten-character structure; use isStaffSignInCheckDigitValid for MOD-10 verification. */
export function normalizeStaffSignInId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return SIGN_IN_ID_PATTERN.test(normalized) ? normalized : null;
}

/** Validate the agreed 10-character structure only; this helper is retained for compatibility. */
export function isValidStaffSignInId(value: unknown): value is string {
  return normalizeStaffSignInId(value) !== null;
}


/**
 * Calculate the approved MOD-10 check digit for the first nine characters.
 * Letters A-Z map to 1-26; digits map to 0-9. Zero-based even positions
 * (human positions 1, 3, 5, 7, 9) are weighted by 2; odd positions by 1.
 * This is typo detection only, never an authentication factor.
 */
export function calculateStaffSignInCheckDigit(payload: string): string {
  const normalized = typeof payload === 'string' ? payload.toUpperCase() : '';
  if (!/^[A-Z]{4}[0-9]{5}$/u.test(normalized)) {
    throw new TypeError('Check-digit payload must be exactly 9 characters: 4 letters followed by 5 digits.');
  }

  let weightedSum = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index];
    const value = character >= 'A' && character <= 'Z'
      ? character.charCodeAt(0) - 64
      : Number(character);
    weightedSum += value * (index % 2 === 0 ? 2 : 1);
  }
  return String((10 - (weightedSum % 10)) % 10);
}

/** Compose a new ID using the approved check-digit algorithm. */
export function createStaffSignInIdWithCheckDigit(
  phoneticPrefix: string,
  discriminator: string,
  serial: number | string,
): string {
  const payload = createStaffSignInId(phoneticPrefix, discriminator, serial, '0').slice(0, 9);
  return `${payload}${calculateStaffSignInCheckDigit(payload)}`;
}

/** Verify the final digit without changing the legacy structural normalizer. */
export function isStaffSignInCheckDigitValid(value: unknown): value is string {
  const normalized = normalizeStaffSignInId(value);
  if (!normalized) return false;
  return calculateStaffSignInCheckDigit(normalized.slice(0, 9)) === normalized[9];
}
