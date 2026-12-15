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

function assertKnownKeys(value: unknown, path: string, allowed: readonly string[]): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new Error(`${path} contains unknown field(s): ${unknown.join(', ')}`);
}

function validateArray(
  value: unknown,
  path: string,
  allowed: readonly string[],
  nested?: (record: Record<string, unknown>, itemPath: string) => void,
): void {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array`);
  value.forEach((item, index) => {
    const itemPath = `${path}[${index}]`;
    assertKnownKeys(item, itemPath, allowed);
    nested?.(item, itemPath);
  });
}

function validateModifierArray(value: unknown, path: string): void {
  validateArray(value, path, ['groupName', 'optionLabel', 'extraMmk']);
}

function validateOrder(value: unknown, path: string): void {
  const keys = [
    'id','checkoutRequestId','checkoutRequestFingerprint','displayId','tenantId','salesChannelId',
    'cashierId','cashierName','shiftId','customerId','customerName','customerPhone','customerAddress',
    'businessMode','tableId','tableLabel','serviceType','kitchenStatus','status','paymentMethod',
    'paymentReferenceNo','cashTenderedMmk','changeMmk','splitCashMmk','splitDigitalMmk','upfrontPaidMmk',
    'creditDueMmk','subtotalMmk','discountMmk','taxMmk','totalMmk','refundedAmountMmk','refundedAt',
    'refundReason','refundSettlement','refundedBy','refundedItems','items','createdAt',
  ];
  assertKnownKeys(value, path, keys);
  validateArray(value.items, `${path}.items`, [
    'id','productId','variantId','title','variantTitle','sku','quantity','unitPriceMmk',
    'appliedPricingRuleId','appliedPricingRuleVersion','pricingSource','unitCostMmk','totalMmk','modifiers','note',
  ], (item, itemPath) => {
    if (item.modifiers !== undefined) validateModifierArray(item.modifiers, `${itemPath}.modifiers`);
  });
  if (value.refundedItems !== undefined) {
    validateArray(value.refundedItems, `${path}.refundedItems`, [
      'productId','variantId','title','variantTitle','quantity','amountMmk','restocked',
    ]);
  }
}

function validatePosDatabaseShape(source: unknown): asserts source is PosDatabase {
  const rootKeys = [
    'tenants','locations','planDefinitions','products','orders','tables','shifts','staff','customers',
    'creditTransactions','itemLedger','inventoryApprovalRequests','pricingRules','refundIdempotencyRecords',
    'expenses','heldTickets','adminAuditLogs','rentalInvoices','platformConfig',
  ];
  assertKnownKeys(source, 'PosDatabase', rootKeys);
  const root = source;

  validateArray(root.tenants, 'tenants', [
    'id','name','city','ownerName','ownerEmail','businessMode','planTier','assignedPlan','status','expiresAt',
    'monthlyFeeMmk','taxRatePercent','receiptFooter','salesChannelId','stockLocationId','staffCount',
    'customMaxProducts','customMaxStaff','featureFlags','createdAt',
  ], (tenant, path) => {
    if (tenant.featureFlags !== undefined) assertKnownKeys(tenant.featureFlags, `${path}.featureFlags`,
      ['retailMode','restaurantMode','fashionMode','receiptPrinting','staffRbac']);
    if (tenant.assignedPlan !== undefined) assertKnownKeys(tenant.assignedPlan, `${path}.assignedPlan`,
      ['tier','name','targetAudience','monthlyFeeMmk','maxProducts','maxStaff','maxLocations','offlineSync','isActive']);
  });
  validateArray(root.products, 'products', [
    'id','tenantId','title','handle','category','unit','supplier','batchNo','description','taxExempt',
    'thumbnailUrl','expiryDate','modifiers','variants','createdAt',
  ], (product, path) => {
    if (product.modifiers !== undefined) validateArray(product.modifiers, `${path}.modifiers`,
      ['id','name','required','options'], (group, groupPath) => {
        validateArray(group.options, `${groupPath}.options`, ['id','label','extraMmk']);
      });
    validateArray(product.variants, `${path}.variants`,
      ['id','title','sku','barcode','priceMmk','costMmk','inventoryQty','lowStockThreshold','options']);
    for (const [index, variant] of (product.variants as unknown[]).entries()) {
      const v = variant as Record<string, unknown>;
      if (v.options === null || typeof v.options !== 'object' || Array.isArray(v.options)) {
        throw new Error(`${path}.variants[${index}].options must be an object`);
      }
      for (const [key, optionValue] of Object.entries(v.options as Record<string, unknown>)) {
        if (typeof optionValue !== 'string') throw new Error(`${path}.variants[${index}].options.${key} must be a string`);
      }
    }
  });
  if (!Array.isArray(root.orders)) throw new Error('orders must be an array');
  root.orders.forEach((order, index) => validateOrder(order, `orders[${index}]`));
  validateArray(root.tables, 'tables', ['id','tenantId','label','seats','status','activeOrderId']);
  validateArray(root.shifts, 'shifts', [
    'id','tenantId','cashierId','cashierName','status','openedAt','closedAt','openingCashMmk','cashSalesMmk',
    'digitalSalesMmk','creditSalesMmk','refundCashMmk','creditCollectedCashMmk','expectedCashMmk',
    'actualCashMmk','varianceMmk','orderCount',
  ]);
  validateArray(root.staff, 'staff', [
    'id','tenantId','name','email','role','passwordHash','hasPassword','active','permissions','createdAt',
  ], (staff, path) => assertKnownKeys(staff.permissions, `${path}.permissions`, [
    'viewCostPrice','applyDiscount','processRefund','manageCatalog','requestCatalogChanges',
    'approveCatalogChanges','closeShift','editSettings',
  ]));
  validateArray(root.customers, 'customers', [
    'id','tenantId','name','phone','address','email','loyaltyPoints','totalSpentMmk','visitCount',
    'creditBalanceMmk','creditLimitMmk','notes','createdAt',
  ]);
  validateArray(root.creditTransactions, 'creditTransactions', [
    'id','tenantId','customerId','customerName','type','amountMmk','balanceAfterMmk','paymentChannel',
    'orderId','orderDisplayId','note','recordedBy','createdAt',
  ]);
  validateArray(root.itemLedger, 'itemLedger', [
    'id','tenantId','productId','productTitle','variantId','variantTitle','sku','type','qtyDelta',
    'balanceAfter','unitCostMmk','unitPriceMmk','referenceId','note','actorName','createdAt',
  ]);
  validateArray(root.inventoryApprovalRequests, 'inventoryApprovalRequests', [
    'id','tenantId','action','status','makerId','makerName','makerRole','summary','payload','beforeSnapshot',
    'createdAt','checkerId','checkerName','reviewedAt','reviewNote','appliedAt',
  ]);
  validateArray(root.pricingRules ?? [], 'pricingRules', [
    'id','tenantId','productId','variantId','kind','version','unitPriceMmk','minimumSellingPriceMmk',
    'customerId','minQuantity','status','effectiveFrom','effectiveTo','createdAt','updatedAt',
  ]);
  validateArray(root.expenses, 'expenses', [
    'id','tenantId','category','title','amountMmk','paidFromCashDrawer','recordedBy','createdAt',
  ]);
  validateArray(root.heldTickets, 'heldTickets', [
    'id','tenantId','label','customerName','customerPhone','tableId','serviceType','discountMmk','items','createdAt',
  ], (ticket, path) => validateArray(ticket.items, `${path}.items`, [
    'cartKey','productId','variantId','title','variantTitle','sku','unitPriceMmk','quantity','modifiers','note',
  ], (item, itemPath) => {
    if (item.modifiers !== undefined) validateModifierArray(item.modifiers, `${itemPath}.modifiers`);
  }));
  validateArray(root.adminAuditLogs, 'adminAuditLogs', [
    'id','actorName','actorRole','tenantId','tenantName','action','detail','createdAt',
  ]);
  validateArray(root.rentalInvoices, 'rentalInvoices', [
    'id','invoiceNumber','tenantId','tenantName','planTier','billingCycle','amountMmk','paymentChannel',
    'referenceNo','status','periodLabel','paidAt','createdAt',
  ]);
  validateArray(root.locations ?? [], 'locations', [
    'id','tenantId','name','code','address','phone','isActive','createdAt',
  ]);
  validateArray(root.planDefinitions ?? [], 'planDefinitions', [
    'tier','name','targetAudience','monthlyFeeMmk','maxProducts','maxStaff','maxLocations','offlineSync','isActive',
  ]);
  validateArray(root.refundIdempotencyRecords ?? [], 'refundIdempotencyRecords', [
    'tenantId','orderId','requestId','requestFingerprint','responseOrder','refundAmountMmk','createdAt',
  ], (receipt, path) => validateOrder(receipt.responseOrder, `${path}.responseOrder`));
  assertKnownKeys(root.platformConfig, 'platformConfig', [
    'defaultTrialDays','enforcePlanLimits','maintenanceReadOnly','superAdminPasswordHash',
    'superAdminPasswordConfigured','superAdminEnvControlled','superAdminName','superAdminTotpEnabled',
    'superAdminTotpSecretEncrypted','superAdminTotpSecretIv','superAdminTotpSecretAuthTag',
    'superAdminTotpLastCounter','superAdminRecoveryCodeHashes','broadcastNotice',
  ]);
}

/**
 * Test-only importer for synthetic fixtures. It is not wired into server.ts and
 * must not be used on customer JSON files. Local credentials/platform secrets are
 * stored only in their explicitly local-only tables.
 */
export function importSyntheticCoreFixture(db: SqliteDatabase, source: PosDatabase): void {
  if (!source || !Array.isArray(source.tenants) || !Array.isArray(source.products) ||
      !Array.isArray(source.customers) || !Array.isArray(source.orders)) {
    throw new Error('Synthetic fixture is missing one or more required core collections');
  }
  validatePosDatabaseShape(source);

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

    // Staff identity and permissions are local records. Password hashes are written
    // only to the explicitly local-only credential table; never to outbox/cloud data.
    const staffInsert = db.prepare(`
      INSERT INTO staff_members (id, tenant_id, name, email, role, active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const permissionInsert = db.prepare(`
      INSERT INTO staff_permissions (
        tenant_id, staff_id, view_cost_price, apply_discount, process_refund,
        manage_catalog, request_catalog_changes, approve_catalog_changes,
        close_shift, edit_settings
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const credentialInsert = db.prepare(`
      INSERT INTO staff_local_credentials (tenant_id, staff_id, password_hash, has_password, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const staff of source.staff) {
      staffInsert.run(staff.id, staff.tenantId, staff.name, staff.email, staff.role, Number(staff.active), staff.createdAt);
      permissionInsert.run(
        staff.tenantId, staff.id,
        Number(staff.permissions.viewCostPrice), Number(staff.permissions.applyDiscount),
        Number(staff.permissions.processRefund), Number(staff.permissions.manageCatalog),
        Number(staff.permissions.requestCatalogChanges ?? false),
        Number(staff.permissions.approveCatalogChanges ?? false),
        Number(staff.permissions.closeShift), Number(staff.permissions.editSettings),
      );
      credentialInsert.run(
        staff.tenantId, staff.id, staff.passwordHash ?? null,
        Number(staff.hasPassword ?? Boolean(staff.passwordHash)), staff.createdAt,
      );
    }

    const shiftInsert = db.prepare(`
      INSERT INTO shift_sessions (
        id, tenant_id, cashier_id, cashier_name, status, opened_at, closed_at,
        opening_cash_minor, cash_sales_minor, digital_sales_minor, credit_sales_minor,
        refund_cash_minor, credit_collected_cash_minor, expected_cash_minor,
        actual_cash_minor, variance_minor, order_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const shift of source.shifts) {
      shiftInsert.run(
        shift.id, shift.tenantId, shift.cashierId ?? null, shift.cashierName,
        shift.status, shift.openedAt, shift.closedAt ?? null,
        mmkToMinorUnits(shift.openingCashMmk, 'shift.openingCashMmk'),
        mmkToMinorUnits(shift.cashSalesMmk, 'shift.cashSalesMmk'),
        mmkToMinorUnits(shift.digitalSalesMmk, 'shift.digitalSalesMmk'),
        mmkToMinorUnits(shift.creditSalesMmk ?? 0, 'shift.creditSalesMmk'),
        mmkToMinorUnits(shift.refundCashMmk ?? 0, 'shift.refundCashMmk'),
        mmkToMinorUnits(shift.creditCollectedCashMmk ?? 0, 'shift.creditCollectedCashMmk'),
        mmkToMinorUnits(shift.expectedCashMmk, 'shift.expectedCashMmk'),
        shift.actualCashMmk === undefined ? null : mmkToMinorUnits(shift.actualCashMmk, 'shift.actualCashMmk'),
        shift.varianceMmk === undefined ? null : mmkToMinorUnits(shift.varianceMmk, 'shift.varianceMmk'),
        shift.orderCount,
      );
    }

    const tableInsert = db.prepare(`
      INSERT INTO restaurant_tables (id, tenant_id, label, seats, status, active_order_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const table of source.tables) {
      tableInsert.run(table.id, table.tenantId, table.label, table.seats, table.status, table.activeOrderId ?? null);
    }

    const creditInsert = db.prepare(`
      INSERT INTO credit_transactions (
        id, tenant_id, customer_id, customer_name_snapshot, transaction_type,
        amount_minor, balance_after_minor, payment_channel, order_id,
        order_display_id, note, recorded_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const tx of source.creditTransactions) {
      creditInsert.run(
        tx.id, tx.tenantId, tx.customerId, tx.customerName, tx.type,
        mmkToMinorUnits(tx.amountMmk, 'creditTransaction.amountMmk'),
        mmkToMinorUnits(tx.balanceAfterMmk, 'creditTransaction.balanceAfterMmk'),
        tx.paymentChannel ?? null, tx.orderId ?? null, tx.orderDisplayId ?? null,
        tx.note, tx.recordedBy, tx.createdAt,
      );
    }

    const ledgerInsert = db.prepare(`
      INSERT INTO item_ledger (
        id, tenant_id, product_id, product_title_snapshot, variant_id,
        variant_title_snapshot, sku_snapshot, entry_type, quantity_delta,
        balance_after, unit_cost_minor, unit_price_minor, reference_id,
        note, actor_name, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const entry of source.itemLedger) {
      ledgerInsert.run(
        entry.id, entry.tenantId, entry.productId, entry.productTitle,
        entry.variantId, entry.variantTitle, entry.sku, entry.type,
        quantityToText(entry.qtyDelta, 'itemLedger.qtyDelta'),
        quantityToText(entry.balanceAfter, 'itemLedger.balanceAfter'),
        entry.unitCostMmk === undefined ? null : mmkToMinorUnits(entry.unitCostMmk, 'itemLedger.unitCostMmk'),
        entry.unitPriceMmk === undefined ? null : mmkToMinorUnits(entry.unitPriceMmk, 'itemLedger.unitPriceMmk'),
        entry.referenceId ?? null, entry.note, entry.actorName, entry.createdAt,
      );
    }

    const approvalInsert = db.prepare(`
      INSERT INTO inventory_approval_requests (
        id, tenant_id, action, status, maker_id, maker_name, maker_role,
        summary, subject_key, payload_json, before_snapshot_json, created_at,
        checker_id, checker_name, reviewed_at, review_note, applied_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const request of source.inventoryApprovalRequests) {
      const subjectKey = typeof request.payload.productId === 'string'
        ? request.payload.productId
        : typeof request.payload.variantId === 'string'
          ? request.payload.variantId
          : request.id;
      approvalInsert.run(
        request.id, request.tenantId, request.action, request.status,
        request.makerId, request.makerName, request.makerRole, request.summary,
        subjectKey, jsonColumn(request.payload, 'approval.payload'),
        request.beforeSnapshot === undefined ? null : jsonColumn(request.beforeSnapshot, 'approval.beforeSnapshot'),
        request.createdAt, request.checkerId ?? null, request.checkerName ?? null,
        request.reviewedAt ?? null, request.reviewNote ?? null, request.appliedAt ?? null,
      );
    }

    const pricingInsert = db.prepare(`
      INSERT INTO pricing_rules (
        id, tenant_id, product_id, variant_id, kind, version, unit_price_minor,
        minimum_selling_price_minor, customer_id, min_quantity, status,
        effective_from, effective_to, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const rule of source.pricingRules ?? []) {
      pricingInsert.run(
        rule.id, rule.tenantId, rule.productId, rule.variantId, rule.kind, rule.version,
        rule.unitPriceMmk === undefined ? null : mmkToMinorUnits(rule.unitPriceMmk, 'pricingRule.unitPriceMmk'),
        rule.minimumSellingPriceMmk === undefined ? null : mmkToMinorUnits(rule.minimumSellingPriceMmk, 'pricingRule.minimumSellingPriceMmk'),
        rule.customerId ?? null,
        rule.minQuantity === undefined ? null : quantityToText(rule.minQuantity, 'pricingRule.minQuantity'),
        rule.status, rule.effectiveFrom ?? null, rule.effectiveTo ?? null,
        rule.createdAt, rule.updatedAt,
      );
    }

    const expenseInsert = db.prepare(`
      INSERT INTO expenses (id, tenant_id, category, title, amount_minor, paid_from_cash_drawer, recorded_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const expense of source.expenses) {
      expenseInsert.run(
        expense.id, expense.tenantId, expense.category, expense.title,
        mmkToMinorUnits(expense.amountMmk, 'expense.amountMmk'),
        Number(expense.paidFromCashDrawer), expense.recordedBy, expense.createdAt,
      );
    }

    const heldInsert = db.prepare(`
      INSERT INTO held_tickets (
        id, tenant_id, label, customer_name, customer_phone, table_id,
        service_type, discount_minor, items_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const held of source.heldTickets) {
      heldInsert.run(
        held.id, held.tenantId, held.label, held.customerName,
        held.customerPhone ?? null, held.tableId ?? null, held.serviceType ?? null,
        mmkToMinorUnits(held.discountMmk, 'heldTicket.discountMmk'),
        jsonColumn(held.items, 'heldTicket.items'), held.createdAt,
      );
    }

    const auditInsert = db.prepare(`
      INSERT INTO admin_audit_logs (id, actor_name, actor_role, tenant_id, tenant_name, action, detail, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const log of source.adminAuditLogs) {
      auditInsert.run(
        log.id, log.actorName, log.actorRole, log.tenantId ?? null,
        log.tenantName, log.action, log.detail, log.createdAt,
      );
    }

    const invoiceInsert = db.prepare(`
      INSERT INTO rental_invoices (
        id, tenant_id, invoice_number, tenant_name_snapshot, plan_tier,
        billing_cycle, amount_minor, payment_channel, reference_no, status,
        period_label, paid_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const invoice of source.rentalInvoices) {
      invoiceInsert.run(
        invoice.id, invoice.tenantId, invoice.invoiceNumber, invoice.tenantName,
        invoice.planTier, invoice.billingCycle,
        mmkToMinorUnits(invoice.amountMmk, 'rentalInvoice.amountMmk'),
        invoice.paymentChannel, invoice.referenceNo, invoice.status,
        invoice.periodLabel, invoice.paidAt ?? null, invoice.createdAt,
      );
    }

    const locationInsert = db.prepare(`
      INSERT INTO branch_locations (id, tenant_id, name, code, address, phone, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const location of source.locations ?? []) {
      locationInsert.run(
        location.id, location.tenantId, location.name, location.code,
        location.address ?? null, location.phone ?? null, Number(location.isActive), location.createdAt,
      );
    }

    const planInsert = db.prepare(`
      INSERT INTO platform_plan_definitions (
        tier, name, target_audience, monthly_fee_minor, max_products,
        max_staff, max_locations, offline_sync, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const plan of source.planDefinitions ?? []) {
      planInsert.run(
        plan.tier, plan.name, plan.targetAudience,
        mmkToMinorUnits(plan.monthlyFeeMmk, 'plan.monthlyFeeMmk'),
        plan.maxProducts, plan.maxStaff, plan.maxLocations,
        Number(plan.offlineSync), Number(plan.isActive ?? true),
      );
    }

    // This singleton is deliberately local-only. It may contain credentials,
    // encrypted TOTP material and recovery hashes; it must never be snapshotted
    // to cloud or placed in outbox payloads.
    const config = source.platformConfig;
    db.prepare(`
      INSERT INTO local_platform_config (
        singleton_id, default_trial_days, enforce_plan_limits, maintenance_read_only,
        super_admin_password_hash, super_admin_password_configured,
        super_admin_env_controlled, super_admin_name, super_admin_totp_enabled,
        super_admin_totp_secret_encrypted, super_admin_totp_secret_iv,
        super_admin_totp_secret_auth_tag, super_admin_totp_last_counter,
        super_admin_recovery_code_hashes_json, broadcast_notice
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      config.defaultTrialDays, Number(config.enforcePlanLimits), Number(config.maintenanceReadOnly),
      config.superAdminPasswordHash ?? null,
      config.superAdminPasswordConfigured === undefined ? null : Number(config.superAdminPasswordConfigured),
      config.superAdminEnvControlled === undefined ? null : Number(config.superAdminEnvControlled),
      config.superAdminName ?? null,
      config.superAdminTotpEnabled === undefined ? null : Number(config.superAdminTotpEnabled),
      config.superAdminTotpSecretEncrypted ?? null, config.superAdminTotpSecretIv ?? null,
      config.superAdminTotpSecretAuthTag ?? null, config.superAdminTotpLastCounter ?? null,
      config.superAdminRecoveryCodeHashes === undefined ? null : jsonColumn(config.superAdminRecoveryCodeHashes, 'platformConfig.recoveryCodeHashes'),
      config.broadcastNotice ?? null,
    );

    for (const receipt of source.refundIdempotencyRecords ?? []) {
      db.prepare(`
        INSERT INTO refund_idempotency_receipts (
          tenant_id, request_id, order_id, request_fingerprint,
          response_json, refund_amount_minor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        receipt.tenantId, receipt.requestId, receipt.orderId, receipt.requestFingerprint,
        jsonColumn(receipt.responseOrder, 'refundReceipt.responseOrder'),
        mmkToMinorUnits(receipt.refundAmountMmk, 'refundReceipt.refundAmountMmk'),
        receipt.createdAt,
      );
    }

    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve original failure */ }
    throw error;
  }
}
