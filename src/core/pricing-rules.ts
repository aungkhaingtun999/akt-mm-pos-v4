import type { PricingRule } from '../types/pos.ts';
import { calculateUnitPrice, type MoneyInput, type PricingResult } from './pricing.ts';

export interface PersistedPricingRequest {
  rules: readonly PricingRule[];
  tenantId: string;
  productId: string;
  variantId: string;
  customerId?: string;
  retailPriceMmk: MoneyInput;
  quantity: number;
  asOf: string;
}

function isEffective(rule: PricingRule, instant: number): boolean {
  const from = rule.effectiveFrom ? Date.parse(rule.effectiveFrom) : Number.NaN;
  const to = rule.effectiveTo ? Date.parse(rule.effectiveTo) : undefined;
  return Number.isFinite(from) && from <= instant &&
    (to === undefined || (Number.isFinite(to) && instant <= to));
}

function newest<T extends PricingRule>(rules: T[]): T | undefined {
  return rules.sort((a, b) =>
    Date.parse(b.effectiveFrom || '') - Date.parse(a.effectiveFrom || '') ||
    b.version - a.version ||
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt) ||
    a.id.localeCompare(b.id)
  )[0];
}

/**
 * Adapts persisted tenant-scoped approved rules to the pure pricing engine.
 * When multiple special/promotion rules overlap, the latest effective start wins;
 * wholesale tiers remain quantity-ranked by the shared pricing core.
 */
export function calculatePriceFromRules(request: PersistedPricingRequest): PricingResult {
  const instant = Date.parse(request.asOf);
  if (!Number.isFinite(instant)) throw new Error('asOf must be a valid date or ISO timestamp.');

  const matching = request.rules.filter((rule) =>
    rule.status === 'approved' &&
    rule.tenantId === request.tenantId &&
    rule.productId === request.productId &&
    rule.variantId === request.variantId &&
    isEffective(rule, instant)
  );

  const special = newest(matching.filter((rule) =>
    rule.kind === 'customer_special' && Boolean(request.customerId) && rule.customerId === request.customerId
  ));
  const promotion = newest(matching.filter((rule) => rule.kind === 'promotion'));
  const wholesale = matching.filter((rule) => rule.kind === 'wholesale' &&
    Number.isSafeInteger(rule.minQuantity) && (rule.minQuantity ?? 0) > 0
  );
  const minimum = matching
    .filter((rule) => rule.kind === 'minimum' && Number.isFinite(rule.minimumSellingPriceMmk))
    .reduce<number | undefined>((highest, rule) =>
      highest === undefined ? rule.minimumSellingPriceMmk : Math.max(highest, rule.minimumSellingPriceMmk!),
    undefined);

  return calculateUnitPrice({
    retailPriceMmk: request.retailPriceMmk,
    quantity: request.quantity,
    asOf: request.asOf,
    ...(special ? { customerSpecialPrice: {
      id: special.id, version: special.version, unitPriceMmk: special.unitPriceMmk!, status: 'approved' as const,
      effectiveFrom: special.effectiveFrom, effectiveTo: special.effectiveTo,
    } } : {}),
    ...(promotion ? { promotion: {
      id: promotion.id, version: promotion.version, unitPriceMmk: promotion.unitPriceMmk!, status: 'approved' as const,
      effectiveFrom: promotion.effectiveFrom!, effectiveTo: promotion.effectiveTo,
    } } : {}),
    ...(wholesale.length ? { wholesaleTiers: wholesale.map((rule) => ({
      id: rule.id, version: rule.version, minQuantity: rule.minQuantity!, unitPriceMmk: rule.unitPriceMmk!,
      status: 'approved' as const, effectiveFrom: rule.effectiveFrom, effectiveTo: rule.effectiveTo,
    })) } : {}),
    ...(minimum !== undefined ? { minimumSellingPriceMmk: minimum } : {}),
  });
}
