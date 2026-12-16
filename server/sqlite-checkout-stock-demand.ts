export interface StockDemandLine {
  tenantId: string;
  locationId: string;
  productId: string;
  variantId: string;
  quantity: number;
}

export interface AggregatedStockDemand {
  tenantId: string;
  locationId: string;
  productId: string;
  variantId: string;
  quantity: number;
}

/**
 * Builds a deterministic stock-demand plan for a checkout cart.
 *
 * Duplicate cart lines are combined by tenant + location + product + variant
 * before any stock availability check is performed. This function is pure:
 * it does not read or mutate stock and does not replace a transactional
 * deduction. The caller must still validate the aggregate plan and apply all
 * movements in one database transaction.
 */
export function aggregateStockDemand(
  lines: readonly StockDemandLine[],
): AggregatedStockDemand[] {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('At least one stock demand line is required.');
  }

  const totals = new Map<string, AggregatedStockDemand>();

  for (const line of lines) {
    for (const [value, label] of [
      [line?.tenantId, 'Tenant ID'],
      [line?.locationId, 'Location ID'],
      [line?.productId, 'Product ID'],
      [line?.variantId, 'Variant ID'],
    ] as const) {
      if (typeof value !== 'string' || !value.trim() || value.length > 160) {
        throw new Error(`${label} is required and must be at most 160 characters.`);
      }
    }

    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new Error('Stock demand quantity must be a positive safe integer.');
    }

    const key = JSON.stringify([
      line.tenantId,
      line.locationId,
      line.productId,
      line.variantId,
    ]);
    const existing = totals.get(key);
    const quantity = (existing?.quantity ?? 0) + line.quantity;
    if (!Number.isSafeInteger(quantity)) {
      throw new Error('Aggregated stock demand exceeds the safe integer range.');
    }

    if (existing) {
      existing.quantity = quantity;
    } else {
      totals.set(key, {
        tenantId: line.tenantId,
        locationId: line.locationId,
        productId: line.productId,
        variantId: line.variantId,
        quantity,
      });
    }
  }

  return [...totals.values()];
}
