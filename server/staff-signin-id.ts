/**
 * Staff Sign-In ID helpers.
 *
 * Format: PPPDSSSSSC
 *   PPP = reviewed phonetic prefix (A-Z)
 *   D   = alphabetic discriminator (A-Z)
 *   SSSSS = globally allocated serial (00001-99999)
 *   C   = approved MOD-10 check digit
 *
 * This module calculates and validates identifiers; serial allocation and
 * discriminator assignment belong to separate authoritative services.
 */
const SIGN_IN_ID_PATTERN = /^[A-Z]{4}[0-9]{6}$/u;
const PAYLOAD_PATTERN = /^[A-Z]{4}[0-9]{5}$/u;

/** Calculate the approved MOD-10 digit for a nine-character payload. */
export function calculateStaffSignInCheckDigit(payload: string): string {
  const normalized = typeof payload === 'string' ? payload.toUpperCase() : '';
  if (!PAYLOAD_PATTERN.test(normalized)) {
    throw new TypeError('Check-digit payload must be exactly 9 characters: 4 letters followed by 5 digits.');
  }

  let weightedSum = 0;
  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index]!;
    const value = character >= 'A' && character <= 'Z'
      ? character.charCodeAt(0) - 64
      : Number(character);
    weightedSum += value * (index % 2 === 0 ? 2 : 1);
  }
  return String((10 - (weightedSum % 10)) % 10);
}

/**
 * Compose an ID and calculate its check digit. An optional supplied digit is
 * accepted only for compatibility and must exactly match the calculation.
 */
export function createStaffSignInId(
  phoneticPrefix: string,
  discriminator: string,
  serial: number | string,
  suppliedCheckDigit?: string,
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
  const checkDigit = calculateStaffSignInCheckDigit(payload);
  if (suppliedCheckDigit !== undefined && !/^[0-9]$/u.test(suppliedCheckDigit)) {
    throw new TypeError('Supplied check digit must be one numeric character.');
  }
  if (suppliedCheckDigit !== undefined && suppliedCheckDigit !== checkDigit) {
    throw new RangeError('Supplied check digit does not match the approved MOD-10 calculation.');
  }
  return `${payload}${checkDigit}`;
}

/** Normalize and validate the ten-character structure. */
export function normalizeStaffSignInId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return SIGN_IN_ID_PATTERN.test(normalized) ? normalized : null;
}

/** Structural-only compatibility helper; use checksum validation for login/assignment. */
export function isValidStaffSignInId(value: unknown): value is string {
  return normalizeStaffSignInId(value) !== null;
}

/** Alias retained for callers that prefer an explicit generation name. */
export function createStaffSignInIdWithCheckDigit(
  phoneticPrefix: string,
  discriminator: string,
  serial: number | string,
): string {
  return createStaffSignInId(phoneticPrefix, discriminator, serial);
}

/** Verify the final digit using the approved MOD-10 calculation. */
export function isStaffSignInCheckDigitValid(value: unknown): value is string {
  const normalized = normalizeStaffSignInId(value);
  if (!normalized) return false;
  return calculateStaffSignInCheckDigit(normalized.slice(0, 9)) === normalized[9];
}
