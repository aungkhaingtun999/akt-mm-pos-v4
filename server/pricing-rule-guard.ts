import type { PricingRule, PricingRuleKind } from '../src/types/pos.ts';

export interface PricingRuleDraft {
  ruleId: string;
  version: number;
  kind: PricingRuleKind;
  productId: string;
  variantId: string;
  unitPriceMmk?: number;
  minimumSellingPriceMmk?: number;
  minQuantity?: number;
  customerId?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
}

export function validatePricingRuleVersion(existing: PricingRule | undefined, ruleId: string, version: number): string | null {
  if (!ruleId.trim() || !Number.isSafeInteger(version) || version < 1) return 'A stable ruleId and positive integer version are required.';
  if (existing ? version !== existing.version + 1 : version !== 1) return 'Pricing rule version is stale or does not start at version 1.';
  return null;
}

export function validatePricingRuleIdentity(existing: PricingRule | undefined, draft: Pick<PricingRuleDraft, 'productId' | 'variantId' | 'kind' | 'customerId' | 'minQuantity'>): string | null {
  if (existing && (
    existing.productId !== draft.productId ||
    existing.variantId !== draft.variantId ||
    existing.kind !== draft.kind ||
    (existing.kind === 'customer_special' && existing.customerId !== draft.customerId) ||
    (existing.kind === 'wholesale' && existing.minQuantity !== draft.minQuantity)
  )) {
    return 'Pricing rule identity fields cannot change across versions.';
  }
  return null;
}

export function validatePricingRuleDraft(draft: PricingRuleDraft): string | null {
  if (!['customer_special', 'promotion', 'wholesale', 'minimum'].includes(draft.kind)) return 'Unsupported pricing rule kind.';
  const from = draft.effectiveFrom ? Date.parse(draft.effectiveFrom) : Number.NaN;
  const to = draft.effectiveTo ? Date.parse(draft.effectiveTo) : undefined;
  if (!Number.isFinite(from) || (to !== undefined && (!Number.isFinite(to) || to < from))) return 'Pricing rule effective dates are invalid.';
  if (draft.kind === 'minimum') {
    if (!Number.isFinite(draft.minimumSellingPriceMmk) || (draft.minimumSellingPriceMmk ?? -1) < 0) return 'Pricing rule price must be a valid non-negative amount.';
  } else if (!Number.isFinite(draft.unitPriceMmk) || (draft.unitPriceMmk ?? 0) <= 0) {
    return 'Pricing rule price must be a valid non-negative amount.';
  }
  if (draft.kind === 'wholesale' && (!Number.isSafeInteger(draft.minQuantity) || (draft.minQuantity ?? 0) < 1)) return 'Wholesale minimum quantity must be a positive integer.';
  if (draft.kind === 'customer_special' && !draft.customerId?.trim()) return 'Customer special price requires a customerId.';
  return null;
}
