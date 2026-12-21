import { randomInt } from 'node:crypto';
import { createStaffSignInId } from './staff-signin-id.ts';

export interface SignInIdAllocationMapping {
  signInId: string;
  status?: 'active' | 'revoked';
}

/**
 * Allocate a permanent 10-character Sign-In ID without asking the operator
 * to invent a phonetic prefix. The three-letter namespace is generated
 * securely; the serial is monotonic across the current mapping collection.
 */
export function allocateStaffSignInId(
  mappings: readonly SignInIdAllocationMapping[],
  randomIndex: (maxExclusive: number) => number = randomInt,
): string {
  const usedIds = new Set(mappings.map((mapping) => mapping.signInId.toUpperCase()));
  const serials = mappings
    .map((mapping) => Number(mapping.signInId.slice(4, 9)))
    .filter((serial) => Number.isSafeInteger(serial) && serial >= 1 && serial <= 99_999);
  const nextSerial = (serials.length ? Math.max(...serials) : 0) + 1;
  if (nextSerial > 99_999) {
    throw new RangeError('The five-digit Sign-In ID serial range is exhausted.');
  }

  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let attempt = 0; attempt < 2_000; attempt += 1) {
    const prefix = Array.from({ length: 3 }, () => alphabet[randomIndex(26)]).join('');
    const usedDiscriminators = new Set(
      mappings
        .filter((mapping) => mapping.signInId.slice(0, 3) === prefix)
        .map((mapping) => mapping.signInId[3]),
    );
    const discriminator = alphabet.split('').find((letter) => !usedDiscriminators.has(letter));
    if (!discriminator) continue;
    const candidate = createStaffSignInId(prefix, discriminator, nextSerial);
    if (!usedIds.has(candidate)) return candidate;
  }
  throw new Error('Unable to allocate a unique Sign-In ID. Retry the operation.');
}
