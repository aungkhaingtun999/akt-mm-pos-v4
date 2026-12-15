/**
 * Refund accounting compatibility helper.
 * New orders use their immutable sale-time cost; legacy orders fall back to current variant cost.
 */
export function resolveRefundUnitCostMmk(
  saleTimeUnitCostMmk: number | undefined,
  currentVariantCostMmk: number,
): number {
  const selected = saleTimeUnitCostMmk ?? currentVariantCostMmk;
  if (!Number.isFinite(selected) || selected < 0) {
    throw new Error('Refund unit cost must be a finite non-negative amount.');
  }
  return selected;
}
