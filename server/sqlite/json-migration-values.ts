/**
 * Exact value conversions for the isolated JSON -> SQLite migration path.
 * No database access and no runtime/server integration.
 */

function decimalParts(value: number | string, field: string): { negative: boolean; whole: bigint; fraction: string } {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`);
  }
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`${field} must be a number or decimal string`);
  }
  const raw = String(value).trim();
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(raw);
  if (!match) throw new Error(`${field} must use plain decimal notation`);
  return { negative: match[1] === '-', whole: BigInt(match[2]), fraction: match[3] ?? '' };
}

/**
 * Convert MMK to integer minor units (MMK * 100), using decimal-string
 * arithmetic and round-half-up at the third fractional digit.
 */
export function mmkToMinorUnits(value: number | string, field = 'money'): number {
  const parts = decimalParts(value, field);
  const centsDigits = (parts.fraction + '00').slice(0, 2);
  const roundingDigit = parts.fraction[2] ?? '0';
  let absolute = parts.whole * 100n + BigInt(centsDigits || '0');
  if (roundingDigit >= '5') absolute += 1n;
  const signed = parts.negative ? -absolute : absolute;
  const result = Number(signed);
  if (!Number.isSafeInteger(result)) throw new Error(`${field} exceeds SQLite safe integer range`);
  return result;
}

/** Convert a percentage value to basis points without floating point arithmetic. */
export function percentToBasisPoints(value: number | string, field = 'taxRatePercent'): number {
  const parts = decimalParts(value, field);
  if (parts.fraction.length > 2 && /[1-9]/u.test(parts.fraction.slice(2))) {
    throw new Error(`${field} supports at most two decimal places`);
  }
  const hundredths = BigInt((parts.fraction + '00').slice(0, 2));
  const result = Number((parts.negative ? -1n : 1n) * (parts.whole * 100n + hundredths));
  if (!Number.isSafeInteger(result) || result < 0) throw new Error(`${field} is outside supported range`);
  return result;
}

/** Store quantities as canonical plain decimal text, never SQLite REAL. */
export function quantityToText(value: number | string, field = 'quantity'): string {
  const parts = decimalParts(value, field);
  let fraction = parts.fraction.replace(/0+$/u, '');
  const whole = parts.whole.toString();
  if (!fraction) return `${parts.negative && parts.whole !== 0n ? '-' : ''}${whole}`;
  return `${parts.negative ? '-' : ''}${whole}.${fraction}`;
}

/** JSON object/array persistence with a validation boundary. */
export function jsonColumn(value: unknown, field = 'json'): string {
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw new Error(`${field} is not JSON serializable`);
  }
  if (encoded === undefined) throw new Error(`${field} is not JSON serializable`);
  return encoded;
}
