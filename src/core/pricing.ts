/**
 * Shared, deterministic pricing core.
 *
 * Pure TypeScript only: safe to reuse in browser, server, and future offline runtime.
 * Monetary inputs are parsed as decimal values and rounded half-up to 2 places.
 */

export type MoneyInput = number | string;
export type PricingSource = 'customer_special' | 'promotion' | 'wholesale' | 'retail';

export interface WholesalePriceTier {
  id: string;
  version: number;
  minQuantity: number;
  unitPriceMmk: MoneyInput;
  status: 'pending' | 'approved' | 'rejected';
  effectiveFrom?: string;
  effectiveTo?: string;
}

export interface CustomerSpecialPrice {
  id: string;
  version: number;
  unitPriceMmk: MoneyInput;
  status: 'pending' | 'approved' | 'rejected';
  effectiveFrom?: string;
  effectiveTo?: string;
}

export interface PromotionPrice {
  id: string;
  version: number;
  unitPriceMmk: MoneyInput;
  status: 'pending' | 'approved' | 'rejected';
  effectiveFrom: string;
  effectiveTo?: string;
}

export interface PricingInput {
  retailPriceMmk: MoneyInput;
  quantity: number;
  asOf: string;
  customerSpecialPrice?: CustomerSpecialPrice;
  promotion?: PromotionPrice;
  wholesaleTiers?: WholesalePriceTier[];
  minimumSellingPriceMmk?: MoneyInput;
}

export interface PricingResult {
  unitPriceMmk: number;
  /** Effective approved floor used to guard cart-level discounts. */
  minimumSellingPriceMmk?: number;
  source: PricingSource;
  appliedRuleId?: string;
  appliedRuleVersion?: number;
  quantity: number;
}

function toMinorUnits(value: MoneyInput, field: string): bigint {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite monetary value.`);
  }
  const raw = String(value).trim();
  const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) throw new Error(`${field} must be a valid monetary value.`);

  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2];
  const fraction = match[3] ?? '';
  const exponent = Number(match[4] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
    throw new Error(`${field} has an unsupported decimal exponent.`);
  }

  const digits = BigInt((whole + fraction).replace(/^0+(?=\d)/, ''));
  const decimalPlaces = fraction.length - exponent;
  const shift = 2 - decimalPlaces;
  let minor: bigint;
  if (shift >= 0) {
    minor = digits * (10n ** BigInt(shift));
  } else {
    const divisor = 10n ** BigInt(-shift);
    const quotient = digits / divisor;
    const remainder = digits % divisor;
    minor = quotient + (remainder * 2n >= divisor ? 1n : 0n);
  }
  return sign * minor;
}

function fromMinorUnits(value: bigint): number {
  const result = Number(value) / 100;
  if (!Number.isFinite(result)) throw new Error('Calculated price exceeds supported numeric range.');
  return result;
}

function isEffective(asOf: string, from?: string, to?: string): boolean {
  const instant = Date.parse(asOf);
  if (!Number.isFinite(instant)) throw new Error('asOf must be a valid date or ISO timestamp.');
  const start = from === undefined ? undefined : Date.parse(from);
  const end = to === undefined ? undefined : Date.parse(to);
  if (start !== undefined && !Number.isFinite(start)) throw new Error('Pricing rule effectiveFrom must be a valid date or ISO timestamp.');
  if (end !== undefined && !Number.isFinite(end)) throw new Error('Pricing rule effectiveTo must be a valid date or ISO timestamp.');
  if (start !== undefined && end !== undefined && end < start) throw new Error('Pricing rule effectiveTo cannot be earlier than effectiveFrom.');
  if (start !== undefined && instant < start) return false;
  if (end !== undefined && instant > end) return false;
  return true;
}

function assertQuantity(quantity: number): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new Error('Quantity must be a positive safe integer.');
  }
}

export function calculateUnitPrice(input: PricingInput): PricingResult {
  assertQuantity(input.quantity);
  if (!input.asOf || Number.isNaN(Date.parse(input.asOf))) {
    throw new Error('asOf must be a valid date or ISO timestamp.');
  }

  const retail = toMinorUnits(input.retailPriceMmk, 'retailPriceMmk');
  if (retail < 0n) throw new Error('Retail price cannot be negative.');

  let selected = retail;
  let source: PricingSource = 'retail';
  let appliedRuleId: string | undefined;
  let appliedRuleVersion: number | undefined;
  let minimum: bigint | undefined;

  const special = input.customerSpecialPrice;
  if (special?.status === 'approved' && isEffective(input.asOf, special.effectiveFrom, special.effectiveTo)) {
    selected = toMinorUnits(special.unitPriceMmk, 'customerSpecialPrice.unitPriceMmk');
    source = 'customer_special';
    appliedRuleId = special.id;
    appliedRuleVersion = special.version;
  } else {
    const promotion = input.promotion;
    if (promotion?.status === 'approved' && isEffective(input.asOf, promotion.effectiveFrom, promotion.effectiveTo)) {
      selected = toMinorUnits(promotion.unitPriceMmk, 'promotion.unitPriceMmk');
      source = 'promotion';
      appliedRuleId = promotion.id;
      appliedRuleVersion = promotion.version;
    } else {
      const eligible = (input.wholesaleTiers ?? [])
        .filter((tier) => tier.status === 'approved' &&
          Number.isSafeInteger(tier.minQuantity) && tier.minQuantity > 0 &&
          input.quantity >= tier.minQuantity &&
          isEffective(input.asOf, tier.effectiveFrom, tier.effectiveTo))
        .sort((a, b) => b.minQuantity - a.minQuantity);

      if (eligible.length) {
        const tier = eligible[0];
        selected = toMinorUnits(tier.unitPriceMmk, 'wholesaleTier.unitPriceMmk');
        source = 'wholesale';
        appliedRuleId = tier.id;
        appliedRuleVersion = tier.version;
      }
    }
  }

  if (selected < 0n) throw new Error('Selected selling price cannot be negative.');
  if (input.minimumSellingPriceMmk !== undefined) {
    minimum = toMinorUnits(input.minimumSellingPriceMmk, 'minimumSellingPriceMmk');
    if (minimum < 0n) throw new Error('Minimum selling price cannot be negative.');
    if (selected < minimum) throw new Error('Selected price is below the minimum selling price.');
  }

  return {
    unitPriceMmk: fromMinorUnits(selected),
    ...(minimum !== undefined ? { minimumSellingPriceMmk: fromMinorUnits(minimum) } : {}),
    source,
    ...(appliedRuleId ? { appliedRuleId, appliedRuleVersion } : {}),
    quantity: input.quantity,
  };
}

/** Convert a monetary input to MMK precision using ROUND_HALF_UP semantics. */
export function roundMmk(value: MoneyInput): number {
  return fromMinorUnits(toMinorUnits(value, 'value'));
}

/** Minimum selling price required to achieve a true gross margin percentage. */
export function minimumPriceForGrossMargin(costMmk: MoneyInput, grossMarginPct: number): number {
  if (!Number.isFinite(grossMarginPct) || grossMarginPct < 0 || grossMarginPct >= 100) {
    throw new Error('Gross margin must be at least 0 and less than 100 percent.');
  }
  const cost = Number(costMmk);
  if (!Number.isFinite(cost) || cost < 0) throw new Error('Cost must be a finite non-negative amount.');
  return roundMmk(cost / (1 - grossMarginPct / 100));
}
