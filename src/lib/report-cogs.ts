import type { ItemLedgerEntry } from '../types/pos.ts';

/**
 * Returns the weighted-average unit cost captured by sale ledger entries for
 * one order line identity. The order display ID is used because checkout
 * writes it as ItemLedgerEntry.referenceId.
 *
 * null means no trustworthy historical snapshot exists; callers may then use
 * an explicitly documented legacy fallback.
 */
export function getHistoricalUnitCostMmk(
  orderDisplayId: string,
  productId: string,
  variantId: string,
  ledger: ItemLedgerEntry[],
): number | null {
  if (!orderDisplayId || !productId || !variantId) return null;

  let quantity = 0;
  let extendedCost = 0;

  for (const entry of ledger) {
    if (
      entry.type !== 'sale' ||
      entry.referenceId !== orderDisplayId ||
      entry.productId !== productId ||
      entry.variantId !== variantId ||
      typeof entry.unitCostMmk !== 'number' ||
      !Number.isFinite(entry.unitCostMmk) ||
      entry.unitCostMmk < 0
    ) {
      continue;
    }

    const soldQuantity = Math.abs(entry.qtyDelta);
    if (!Number.isFinite(soldQuantity) || soldQuantity <= 0) continue;

    quantity += soldQuantity;
    extendedCost += soldQuantity * entry.unitCostMmk;
  }

  if (quantity === 0) return null;
  return Math.round(extendedCost / quantity);
}
