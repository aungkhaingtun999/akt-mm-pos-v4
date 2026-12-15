import type { PosDatabase } from '../../src/types/pos.ts';
import { jsonColumn, mmkToMinorUnits, percentToBasisPoints, quantityToText } from './json-migration-values.ts';

type SqliteDatabase = {
  exec(sql: string): void;
  prepare(sql: string): { run(...values: unknown[]): unknown };
};

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${field} must be a non-empty string`);
  return value;
}

/**
 * Test-only Stage 1 importer for synthetic fixtures.
 * Intentionally imports only tenants, products/variants, customers, orders/items/modifiers.
 * It is not wired into server.ts and must not be used on customer JSON files.
 */
export function importSyntheticCoreFixture(db: SqliteDatabase, source: PosDatabase): void {
  if (!source || !Array.isArray(source.tenants) || !Array.isArray(source.products) ||
      !Array.isArray(source.customers) || !Array.isArray(source.orders)) {
    throw new Error('Synthetic fixture is missing one or more required core collections');
  }

  const tenantInsert = db.prepare(`
    INSERT INTO tenants (
      id, name, city, owner_name, owner_email, business_mode, plan_tier, status,
      expires_at, monthly_fee_minor, tax_rate_basis_points, receipt_footer,
      sales_channel_id, stock_location_id, staff_count, created_at,
      custom_max_products, custom_max_staff, feature_flags_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const productInsert = db.prepare(`
    INSERT INTO products (
      id, tenant_id, title, handle, category, unit, supplier, batch_no,
      description, tax_exempt, thumbnail_url, expiry_date, modifiers_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const variantInsert = db.prepare(`
    INSERT INTO product_variants (
      id, tenant_id, product_id, title, sku, barcode, price_minor, cost_minor,
      inventory_qty, low_stock_threshold, options_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const customerInsert = db.prepare(`
    INSERT INTO customers (
      id, tenant_id, name, phone, address, email, loyalty_points,
      total_spent_minor, visit_count, credit_balance_minor, credit_limit_minor,
      notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const orderInsert = db.prepare(`
    INSERT INTO orders (
      id, tenant_id, checkout_request_id, checkout_request_fingerprint,
      display_id, sales_channel_id, cashier_id, cashier_name, shift_id,
      customer_id, customer_name, customer_phone, customer_address,
      business_mode, table_id, table_label, service_type, kitchen_status,
      status, payment_method, payment_reference_no, cash_tendered_minor,
      change_minor, split_cash_minor, split_digital_minor, upfront_paid_minor,
      credit_due_minor, subtotal_minor, discount_minor, tax_minor, total_minor,
      refunded_amount_minor, refunded_at, refund_reason, refund_settlement,
      refunded_by, refunded_items_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const itemInsert = db.prepare(`
    INSERT INTO order_items (
      id, tenant_id, order_id, product_id, variant_id, title_snapshot,
      variant_title_snapshot, sku_snapshot, quantity, unit_price_minor,
      applied_pricing_rule_id, applied_pricing_rule_version, pricing_source,
      unit_cost_minor, total_minor, note
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const modifierInsert = db.prepare(`
    INSERT INTO order_item_modifiers (
      id, tenant_id, order_item_id, group_name, option_label, extra_minor
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const tenant of source.tenants) {
      tenantInsert.run(
        requiredString(tenant.id, 'tenant.id'), requiredString(tenant.name, 'tenant.name'),
        tenant.city ?? '', tenant.ownerName ?? '', tenant.ownerEmail ?? '',
        tenant.businessMode, tenant.planTier, tenant.status, tenant.expiresAt,
        mmkToMinorUnits(tenant.monthlyFeeMmk, 'tenant.monthlyFeeMmk'),
        percentToBasisPoints(tenant.taxRatePercent, 'tenant.taxRatePercent'),
        tenant.receiptFooter ?? '', tenant.salesChannelId, tenant.stockLocationId,
        tenant.staffCount, tenant.createdAt,
        tenant.customMaxProducts ?? null, tenant.customMaxStaff ?? null,
        tenant.featureFlags === undefined ? null : jsonColumn(tenant.featureFlags, 'tenant.featureFlags'),
      );
    }

    for (const product of source.products) {
      productInsert.run(
        product.id, product.tenantId, product.title, product.handle, product.category,
        product.unit ?? null, product.supplier ?? null, product.batchNo ?? null,
        product.description ?? null,
        product.taxExempt === undefined ? null : Number(product.taxExempt),
        product.thumbnailUrl ?? null, product.expiryDate ?? null,
        jsonColumn(product.modifiers ?? [], 'product.modifiers'), product.createdAt,
      );
      for (const variant of product.variants) {
        variantInsert.run(
          variant.id, product.tenantId, product.id, variant.title, variant.sku,
          variant.barcode, mmkToMinorUnits(variant.priceMmk, 'variant.priceMmk'),
          mmkToMinorUnits(variant.costMmk, 'variant.costMmk'),
          quantityToText(variant.inventoryQty, 'variant.inventoryQty'),
          quantityToText(variant.lowStockThreshold, 'variant.lowStockThreshold'),
          jsonColumn(variant.options, 'variant.options'),
        );
      }
    }

    for (const customer of source.customers) {
      customerInsert.run(
        customer.id, customer.tenantId, customer.name, customer.phone,
        customer.address ?? null, customer.email ?? null, customer.loyaltyPoints,
        mmkToMinorUnits(customer.totalSpentMmk, 'customer.totalSpentMmk'),
        customer.visitCount, mmkToMinorUnits(customer.creditBalanceMmk, 'customer.creditBalanceMmk'),
        customer.creditLimitMmk === undefined ? null : mmkToMinorUnits(customer.creditLimitMmk, 'customer.creditLimitMmk'),
        customer.notes ?? null, customer.createdAt,
      );
    }

    for (const order of source.orders) {
      orderInsert.run(
        order.id, order.tenantId, order.checkoutRequestId ?? null,
        order.checkoutRequestFingerprint ?? null, order.displayId, order.salesChannelId,
        order.cashierId ?? null, order.cashierName ?? null, order.shiftId ?? null,
        order.customerId ?? null, order.customerName, order.customerPhone ?? null,
        order.customerAddress ?? null, order.businessMode, order.tableId ?? null,
        order.tableLabel ?? null, order.serviceType ?? null, order.kitchenStatus ?? null,
        order.status, order.paymentMethod, order.paymentReferenceNo ?? null,
        order.cashTenderedMmk === undefined ? null : mmkToMinorUnits(order.cashTenderedMmk, 'order.cashTenderedMmk'),
        order.changeMmk === undefined ? null : mmkToMinorUnits(order.changeMmk, 'order.changeMmk'),
        order.splitCashMmk === undefined ? null : mmkToMinorUnits(order.splitCashMmk, 'order.splitCashMmk'),
        order.splitDigitalMmk === undefined ? null : mmkToMinorUnits(order.splitDigitalMmk, 'order.splitDigitalMmk'),
        order.upfrontPaidMmk === undefined ? null : mmkToMinorUnits(order.upfrontPaidMmk, 'order.upfrontPaidMmk'),
        order.creditDueMmk === undefined ? null : mmkToMinorUnits(order.creditDueMmk, 'order.creditDueMmk'),
        mmkToMinorUnits(order.subtotalMmk, 'order.subtotalMmk'),
        mmkToMinorUnits(order.discountMmk, 'order.discountMmk'),
        mmkToMinorUnits(order.taxMmk, 'order.taxMmk'),
        mmkToMinorUnits(order.totalMmk, 'order.totalMmk'),
        mmkToMinorUnits(order.refundedAmountMmk ?? 0, 'order.refundedAmountMmk'),
        order.refundedAt ?? null, order.refundReason ?? null,
        order.refundSettlement ?? null, order.refundedBy ?? null,
        jsonColumn(order.refundedItems ?? [], 'order.refundedItems'), order.createdAt,
      );
      for (const item of order.items) {
        itemInsert.run(
          item.id, order.tenantId, order.id, item.productId, item.variantId,
          item.title, item.variantTitle, item.sku, quantityToText(item.quantity, 'order.item.quantity'),
          mmkToMinorUnits(item.unitPriceMmk, 'order.item.unitPriceMmk'),
          item.appliedPricingRuleId ?? null, item.appliedPricingRuleVersion ?? null,
          item.pricingSource ?? null,
          item.unitCostMmk === undefined ? null : mmkToMinorUnits(item.unitCostMmk, 'order.item.unitCostMmk'),
          mmkToMinorUnits(item.totalMmk, 'order.item.totalMmk'), item.note ?? null,
        );
        item.modifiers.forEach((modifier, index) => {
          modifierInsert.run(
            `${order.id}:${item.id}:${index}`, order.tenantId, item.id,
            modifier.groupName, modifier.optionLabel,
            mmkToMinorUnits(modifier.extraMmk, 'order.item.modifier.extraMmk'),
          );
        });
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve original failure */ }
    throw error;
  }
}
