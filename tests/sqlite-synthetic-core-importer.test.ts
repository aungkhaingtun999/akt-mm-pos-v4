import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { PosDatabase } from '../src/types/pos.ts';
import { importSyntheticCoreFixture } from '../server/sqlite/synthetic-core-importer.ts';

const migrationFiles = [
  '0001_core_foundation.sql',
  '0002_staff_shifts_approvals_pricing.sql',
  '0003_finance_audit_and_platform.sql',
  '0004_locations_and_plan_catalog.sql',
  '0005_json_migration_compatibility.sql',
];

function openDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  for (const name of migrationFiles) {
    db.exec(readFileSync(new URL(`../server/sqlite/migrations/${name}`, import.meta.url), 'utf8'));
  }
  return db;
}

function fixture(): PosDatabase {
  return {
    tenants: [{
      id: 't-A', name: 'Synthetic Shop', city: 'Lashio', ownerName: 'Owner',
      ownerEmail: 'owner@example.test', businessMode: 'retail', planTier: 'starter',
      status: 'active', expiresAt: '2027-12-31T00:00:00.000Z',
      monthlyFeeMmk: 35000, taxRatePercent: 5, receiptFooter: 'Thank you',
      salesChannelId: 'channel-A', stockLocationId: 'stock-A', staffCount: 1,
      customMaxProducts: 80, customMaxStaff: 4,
      featureFlags: { retailMode: true, restaurantMode: false, fashionMode: false, receiptPrinting: true, staffRbac: true },
      createdAt: '2026-12-15T00:00:00.000Z',
    }],
    products: [{
      id: 'p-A', tenantId: 't-A', title: 'Tea', handle: 'tea', category: 'Drink',
      modifiers: [{ id: 'g-A', name: 'Sugar', required: false, options: [{ id: 'o-A', label: 'Less', extraMmk: 100 }] }],
      variants: [{
        id: 'v-A', title: 'Bottle', sku: 'TEA-1', barcode: '123',
        priceMmk: 3200, costMmk: 2100, inventoryQty: 12.5, lowStockThreshold: 2,
        options: { size: '500ml' },
      }],
      createdAt: '2026-12-15T00:00:00.000Z',
    }],
    customers: [{
      id: 'c-A', tenantId: 't-A', name: 'Customer A', phone: '0912345678',
      loyaltyPoints: 10, totalSpentMmk: 10000, visitCount: 2,
      creditBalanceMmk: 500, creditLimitMmk: 2000,
      createdAt: '2026-12-15T00:00:00.000Z',
    }],
    orders: [{
      id: 'o-A', tenantId: 't-A', displayId: 'ORD-001', salesChannelId: 'channel-A',
      cashierId: 'staff-A', shiftId: 'shift-A', tableId: 'table-A',
      customerId: 'c-A', customerName: 'Customer A', businessMode: 'retail',
      status: 'partial_refund', paymentMethod: 'cash',
      subtotalMmk: 6400, discountMmk: 0, taxMmk: 320, totalMmk: 6720,
      refundedAmountMmk: 3200,
      refundedItems: [{ productId: 'p-A', variantId: 'v-A', title: 'Tea', variantTitle: 'Bottle', quantity: 1, amountMmk: 3200, restocked: true }],
      items: [{
        id: 'oi-A', productId: 'p-A', variantId: 'v-A', title: 'Tea',
        variantTitle: 'Bottle', sku: 'TEA-1', quantity: 2, unitPriceMmk: 3200,
        unitCostMmk: 2100, totalMmk: 6400,
        modifiers: [{ groupName: 'Sugar', optionLabel: 'Less', extraMmk: 100 }],
      }],
      createdAt: '2026-12-15T00:00:00.000Z',
    }],
    tables: [{ id: 'table-A', tenantId: 't-A', label: 'Table A', seats: 4, status: 'occupied', activeOrderId: 'o-A' }],
    shifts: [{
      id: 'shift-A', tenantId: 't-A', cashierId: 'staff-A', cashierName: 'Cashier',
      status: 'open', openedAt: '2026-12-15T01:00:00.000Z', openingCashMmk: 1000,
      cashSalesMmk: 3200, digitalSalesMmk: 0, expectedCashMmk: 4200, orderCount: 1,
    }],
    staff: [{
      id: 'staff-A', tenantId: 't-A', name: 'Synthetic Cashier', email: 'cashier@example.test',
      role: 'cashier', passwordHash: 'local-only-test-hash', hasPassword: true, active: true,
      permissions: {
        viewCostPrice: false, applyDiscount: false, processRefund: false, manageCatalog: false,
        requestCatalogChanges: true, approveCatalogChanges: false, closeShift: true, editSettings: false,
      },
      createdAt: '2026-12-15T00:00:00.000Z',
    }],
    creditTransactions: [{
      id: 'credit-A', tenantId: 't-A', customerId: 'c-A', customerName: 'Customer A',
      type: 'credit_sale', amountMmk: 500, balanceAfterMmk: 500, orderId: 'o-A',
      orderDisplayId: 'ORD-001', note: 'Synthetic credit', recordedBy: 'Owner',
      createdAt: '2026-12-15T02:00:00.000Z',
    }],
    itemLedger: [{
      id: 'ledger-A', tenantId: 't-A', productId: 'p-A', productTitle: 'Tea',
      variantId: 'v-A', variantTitle: 'Bottle', sku: 'TEA-1', type: 'opening_stock',
      qtyDelta: 12.5, balanceAfter: 12.5, unitCostMmk: 2100, unitPriceMmk: 3200,
      referenceId: 'OPEN', note: 'Synthetic opening', actorName: 'Owner',
      createdAt: '2026-12-15T00:00:00.000Z',
    }],
    inventoryApprovalRequests: [{
      id: 'approval-A', tenantId: 't-A', action: 'product_update', status: 'pending',
      makerId: 'staff-A', makerName: 'Synthetic Cashier', makerRole: 'cashier',
      summary: 'Update Tea', payload: { productId: 'p-A', title: 'Tea Updated' },
      createdAt: '2026-12-15T03:00:00.000Z',
    }],
    pricingRules: [{
      id: 'pricing-A', tenantId: 't-A', productId: 'p-A', variantId: 'v-A',
      kind: 'promotion', version: 1, unitPriceMmk: 3000, status: 'approved',
      createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    }],
    expenses: [{
      id: 'expense-A', tenantId: 't-A', category: 'utilities', title: 'Power',
      amountMmk: 250, paidFromCashDrawer: false, recordedBy: 'Owner',
      createdAt: '2026-12-15T04:00:00.000Z',
    }],
    heldTickets: [{
      id: 'held-A', tenantId: 't-A', label: 'Held Table', customerName: 'Customer A',
      tableId: 'table-A', serviceType: 'dine_in', discountMmk: 0, items: [],
      createdAt: '2026-12-15T05:00:00.000Z',
    }],
    adminAuditLogs: [{
      id: 'audit-A', actorName: 'Platform Admin', actorRole: 'super_admin',
      tenantId: 't-A', tenantName: 'Synthetic Shop', action: 'TEST', detail: 'Synthetic',
      createdAt: '2026-12-15T06:00:00.000Z',
    }],
    rentalInvoices: [{
      id: 'invoice-A', invoiceNumber: 'INV-A', tenantId: 't-A', tenantName: 'Synthetic Shop',
      planTier: 'starter', billingCycle: 'monthly', amountMmk: 35000,
      paymentChannel: 'kbzpay', referenceNo: 'SYNTHETIC', status: 'paid',
      periodLabel: 'Dec 2026', paidAt: '2026-12-15T07:00:00.000Z',
      createdAt: '2026-12-15T07:00:00.000Z',
    }],
    locations: [{
      id: 'location-A', tenantId: 't-A', name: 'Main', code: 'MAIN',
      isActive: true, createdAt: '2026-12-15T00:00:00.000Z',
    }],
    planDefinitions: [{
      tier: 'starter', name: 'Starter', targetAudience: 'Synthetic',
      monthlyFeeMmk: 35000, maxProducts: 50, maxStaff: 2, maxLocations: 1,
      offlineSync: false,
    }],
    refundIdempotencyRecords: [{
      tenantId: 't-A', orderId: 'o-A', requestId: 'refund-request-A',
      requestFingerprint: 'a'.repeat(64), responseOrder: {
        id: 'o-A', tenantId: 't-A', displayId: 'ORD-001', salesChannelId: 'channel-A',
        customerName: 'Customer A', businessMode: 'retail', status: 'partial_refund',
        paymentMethod: 'cash', subtotalMmk: 6400, discountMmk: 0, taxMmk: 320,
        totalMmk: 6720, items: [], createdAt: '2026-12-15T00:00:00.000Z',
      },
      refundAmountMmk: 3200, createdAt: '2026-12-15T08:00:00.000Z',
    }],
    platformConfig: {
      defaultTrialDays: 14, enforcePlanLimits: true, maintenanceReadOnly: false,
      superAdminPasswordHash: 'local-platform-hash',
      superAdminTotpSecretEncrypted: 'encrypted-local-secret',
      superAdminRecoveryCodeHashes: ['recovery-hash-local'],
    },
  } as PosDatabase;
}

test('synthetic core importer preserves core rows, money, quantities, flags and refund snapshots', () => {
  const db = openDb();
  try {
    const source = fixture();
    const before = JSON.stringify(source);
    importSyntheticCoreFixture(db, source);
    assert.equal(JSON.stringify(source), before, 'source fixture must remain unchanged');
    assert.equal((db.prepare('SELECT count(*) AS n FROM tenants').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM products').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM product_variants').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM customers').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM order_items').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM order_item_modifiers').get() as { n: number }).n, 1);
    const tenant = db.prepare('SELECT monthly_fee_minor, tax_rate_basis_points, custom_max_products, feature_flags_json FROM tenants WHERE id = ?').get('t-A') as Record<string, unknown>;
    assert.deepEqual({ ...tenant }, {
      monthly_fee_minor: 3500000, tax_rate_basis_points: 500,
      custom_max_products: 80,
      feature_flags_json: JSON.stringify({ retailMode: true, restaurantMode: false, fashionMode: false, receiptPrinting: true, staffRbac: true }),
    });
    const variant = db.prepare('SELECT price_minor, cost_minor, inventory_qty FROM product_variants WHERE id = ?').get('v-A') as Record<string, unknown>;
    assert.deepEqual({ ...variant }, { price_minor: 320000, cost_minor: 210000, inventory_qty: '12.5' });
    const order = db.prepare('SELECT total_minor, refunded_items_json FROM orders WHERE id = ?').get('o-A') as { total_minor: number; refunded_items_json: string };
    assert.equal(order.total_minor, 672000);
    assert.deepEqual(JSON.parse(order.refunded_items_json), source.orders[0].refundedItems);
    assert.equal((db.prepare('SELECT count(*) AS n FROM staff_members').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM staff_permissions').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT password_hash FROM staff_local_credentials WHERE staff_id = ?').get('staff-A') as { password_hash: string }).password_hash, 'local-only-test-hash');
    assert.equal((db.prepare('SELECT count(*) AS n FROM shift_sessions').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM restaurant_tables').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM credit_transactions').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM item_ledger').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM inventory_approval_requests').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM pricing_rules').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM expenses').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM held_tickets').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM admin_audit_logs').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM rental_invoices').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM branch_locations').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM platform_plan_definitions').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM refund_idempotency_receipts').get() as { n: number }).n, 1);
    const localConfig = db.prepare('SELECT super_admin_password_hash, super_admin_totp_secret_encrypted, super_admin_recovery_code_hashes_json FROM local_platform_config WHERE singleton_id = 1').get() as Record<string, unknown>;
    assert.equal(localConfig.super_admin_password_hash, 'local-platform-hash');
    assert.equal(localConfig.super_admin_totp_secret_encrypted, 'encrypted-local-secret');
    assert.equal(localConfig.super_admin_recovery_code_hashes_json, JSON.stringify(['recovery-hash-local']));
  } finally {
    db.close();
  }
});

test('synthetic core importer rolls back every row after a late FK failure', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.orders[0].items[0].variantId = 'missing-variant';
    assert.throws(() => importSyntheticCoreFixture(db, source), /FOREIGN KEY constraint failed/u);
    for (const table of ['tenants', 'products', 'product_variants', 'customers', 'orders', 'order_items', 'order_item_modifiers']) {
      assert.equal((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, 0, `${table} must roll back`);
    }
  } finally {
    db.close();
  }
});

test('synthetic core importer rejects duplicate re-import without creating duplicate rows', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);
    assert.throws(() => importSyntheticCoreFixture(db, source), /UNIQUE constraint failed/u);
    assert.equal((db.prepare('SELECT count(*) AS n FROM tenants').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM orders').get() as { n: number }).n, 1);
  } finally {
    db.close();
  }
});


test('synthetic importer rejects cross-tenant order staff, shift and table links atomically', () => {
  for (const mutation of [
    (source: PosDatabase) => { source.staff[0].tenantId = 't-B'; },
    (source: PosDatabase) => { source.shifts[0].tenantId = 't-B'; },
    (source: PosDatabase) => { source.tables![0].tenantId = 't-B'; },
  ]) {
    const db = openDb();
    try {
      const source = fixture();
      source.tenants.push({
        ...source.tenants[0], id: 't-B', name: 'Other Tenant',
        salesChannelId: 'channel-B', stockLocationId: 'stock-B',
      });
      mutation(source);
      assert.throws(() => importSyntheticCoreFixture(db, source), /FOREIGN KEY constraint failed/u);
      assert.equal((db.prepare('SELECT count(*) AS n FROM tenants').get() as { n: number }).n, 0,
        'failed cross-tenant import must roll back all tenant rows');
    } finally {
      db.close();
    }
  }
});


test('synthetic importer rejects unknown root and nested fields before opening a transaction', () => {
  for (const mutate of [
    (source: PosDatabase) => { (source as unknown as Record<string, unknown>).futureRootField = true; },
    (source: PosDatabase) => {
      (source.products[0].variants[0] as unknown as Record<string, unknown>).futureVariantField = 'must not be dropped';
    },
    (source: PosDatabase) => {
      (source.orders[0].items[0] as unknown as Record<string, unknown>).futureOrderItemField = 123;
    },
  ]) {
    const db = openDb();
    try {
      const source = fixture();
      mutate(source);
      assert.throws(() => importSyntheticCoreFixture(db, source), /unknown field/u);
      assert.equal((db.prepare('SELECT count(*) AS n FROM tenants').get() as { n: number }).n, 0,
        'unknown field rejection must happen before any insert');
    } finally {
      db.close();
    }
  }
});

test('synthetic importer allows documented dynamic maps and bootstrap-only assigned plan fields', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.products[0].variants[0].options = { size: '500ml', color: 'amber' };
    source.tenants[0].assignedPlan = {
      tier: 'starter', name: 'Starter', targetAudience: 'Bootstrap only',
      monthlyFeeMmk: 35000, maxProducts: 50, maxStaff: 2, maxLocations: 1, offlineSync: false,
    };
    source.inventoryApprovalRequests[0].payload.futureApprovalPayloadField = { allowed: true };
    assert.doesNotThrow(() => importSyntheticCoreFixture(db, source));
    assert.equal((db.prepare('SELECT count(*) AS n FROM tenants').get() as { n: number }).n, 1);
  } finally {
    db.close();
  }
});


test('synthetic importer verifies every collection row count and JSON snapshot round-trip', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);
    const expectedCounts: Record<string, number> = {
      tenants: source.tenants.length,
      products: source.products.length,
      product_variants: source.products.reduce((n, row) => n + row.variants.length, 0),
      customers: source.customers.length,
      orders: source.orders.length,
      order_items: source.orders.reduce((n, row) => n + row.items.length, 0),
      order_item_modifiers: source.orders.reduce((n, row) => n + row.items.reduce((m, item) => m + item.modifiers.length, 0), 0),
      staff_members: source.staff.length,
      staff_permissions: source.staff.length,
      staff_local_credentials: source.staff.length,
      shift_sessions: source.shifts.length,
      restaurant_tables: source.tables.length,
      credit_transactions: source.creditTransactions.length,
      item_ledger: source.itemLedger.length,
      inventory_approval_requests: source.inventoryApprovalRequests.length,
      pricing_rules: source.pricingRules?.length ?? 0,
      expenses: source.expenses.length,
      held_tickets: source.heldTickets.length,
      admin_audit_logs: source.adminAuditLogs.length,
      rental_invoices: source.rentalInvoices.length,
      branch_locations: source.locations?.length ?? 0,
      platform_plan_definitions: source.planDefinitions?.length ?? 0,
      refund_idempotency_receipts: source.refundIdempotencyRecords?.length ?? 0,
      local_platform_config: 1,
    };
    for (const [table, expected] of Object.entries(expectedCounts)) {
      const actual = (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
      assert.equal(actual, expected, `${table} row count must match its source collection`);
    }

    const product = db.prepare('SELECT modifiers_json FROM products WHERE id = ?').get('p-A') as { modifiers_json: string };
    assert.deepEqual(JSON.parse(product.modifiers_json), source.products[0].modifiers);
    const variant = db.prepare('SELECT options_json FROM product_variants WHERE id = ?').get('v-A') as { options_json: string };
    assert.deepEqual(JSON.parse(variant.options_json), source.products[0].variants[0].options);
    const approval = db.prepare('SELECT payload_json, before_snapshot_json FROM inventory_approval_requests WHERE id = ?').get('approval-A') as { payload_json: string; before_snapshot_json: string | null };
    assert.deepEqual(JSON.parse(approval.payload_json), source.inventoryApprovalRequests[0].payload);
    assert.equal(approval.before_snapshot_json, null);
    const held = db.prepare('SELECT items_json FROM held_tickets WHERE id = ?').get('held-A') as { items_json: string };
    assert.deepEqual(JSON.parse(held.items_json), source.heldTickets[0].items);
    const refund = db.prepare('SELECT response_json FROM refund_idempotency_receipts WHERE request_id = ?').get('refund-request-A') as { response_json: string };
    assert.deepEqual(JSON.parse(refund.response_json), source.refundIdempotencyRecords![0].responseOrder);

    const localCredential = db.prepare('SELECT password_hash FROM staff_local_credentials WHERE staff_id = ?').get('staff-A') as { password_hash: string };
    assert.equal(localCredential.password_hash, source.staff[0].passwordHash);
    const platformSecret = db.prepare('SELECT super_admin_password_hash, super_admin_totp_secret_encrypted FROM local_platform_config WHERE singleton_id = 1').get() as { super_admin_password_hash: string; super_admin_totp_secret_encrypted: string };
    assert.equal(platformSecret.super_admin_password_hash, source.platformConfig.superAdminPasswordHash);
    assert.equal(platformSecret.super_admin_totp_secret_encrypted, source.platformConfig.superAdminTotpSecretEncrypted);
    assert.equal(JSON.stringify(source), JSON.stringify(fixture()), 'verification must not mutate the source object');
  } finally {
    db.close();
  }
});


test('synthetic importer canonical relational projections match every source field in core tables', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);
    const tenant = source.tenants[0];
    assert.deepEqual(
      { ...{ ...db.prepare(`SELECT id,name,city,owner_name,owner_email,business_mode,plan_tier,status,expires_at,
        monthly_fee_minor,tax_rate_basis_points,receipt_footer,sales_channel_id,stock_location_id,
        staff_count,created_at,custom_max_products,custom_max_staff,feature_flags_json
        FROM tenants WHERE id=?`).get(tenant.id) as Record<string, unknown> } as Record<string, unknown> },
      {
        id: tenant.id, name: tenant.name, city: tenant.city, owner_name: tenant.ownerName,
        owner_email: tenant.ownerEmail, business_mode: tenant.businessMode, plan_tier: tenant.planTier,
        status: tenant.status, expires_at: tenant.expiresAt, monthly_fee_minor: 3500000,
        tax_rate_basis_points: 500, receipt_footer: tenant.receiptFooter,
        sales_channel_id: tenant.salesChannelId, stock_location_id: tenant.stockLocationId,
        staff_count: tenant.staffCount, created_at: tenant.createdAt,
        custom_max_products: tenant.customMaxProducts, custom_max_staff: tenant.customMaxStaff,
        feature_flags_json: JSON.stringify(tenant.featureFlags),
      },
    );

    const product = source.products[0];
    assert.deepEqual(
      { ...{ ...db.prepare(`SELECT id,tenant_id,title,handle,category,unit,supplier,batch_no,description,
        tax_exempt,thumbnail_url,expiry_date,modifiers_json,created_at,is_deleted
        FROM products WHERE id=?`).get(product.id) as Record<string, unknown> } as Record<string, unknown> },
      {
        id: product.id, tenant_id: product.tenantId, title: product.title, handle: product.handle,
        category: product.category, unit: null, supplier: null, batch_no: null, description: null,
        tax_exempt: null, thumbnail_url: null, expiry_date: null,
        modifiers_json: JSON.stringify(product.modifiers), created_at: product.createdAt, is_deleted: 0,
      },
    );

    const variant = product.variants[0];
    assert.deepEqual(
      { ...{ ...db.prepare(`SELECT id,tenant_id,product_id,title,sku,barcode,price_minor,cost_minor,
        inventory_qty,low_stock_threshold,options_json FROM product_variants WHERE id=?`).get(variant.id) as Record<string, unknown> } as Record<string, unknown> },
      {
        id: variant.id, tenant_id: product.tenantId, product_id: product.id, title: variant.title,
        sku: variant.sku, barcode: variant.barcode, price_minor: 320000, cost_minor: 210000,
        inventory_qty: '12.5', low_stock_threshold: '2', options_json: JSON.stringify(variant.options),
      },
    );

    const customer = source.customers[0];
    assert.deepEqual(
      { ...{ ...db.prepare(`SELECT id,tenant_id,name,phone,address,email,loyalty_points,total_spent_minor,
        visit_count,credit_balance_minor,credit_limit_minor,notes,created_at FROM customers WHERE id=?`).get(customer.id) as Record<string, unknown> } as Record<string, unknown> },
      {
        id: customer.id, tenant_id: customer.tenantId, name: customer.name, phone: customer.phone,
        address: null, email: null, loyalty_points: customer.loyaltyPoints, total_spent_minor: 1000000,
        visit_count: customer.visitCount, credit_balance_minor: 50000, credit_limit_minor: 200000,
        notes: null, created_at: customer.createdAt,
      },
    );

    const order = source.orders[0];
    assert.deepEqual(
      { ...{ ...db.prepare(`SELECT id,tenant_id,checkout_request_id,checkout_request_fingerprint,display_id,
        sales_channel_id,cashier_id,cashier_name,shift_id,customer_id,customer_name,customer_phone,
        customer_address,business_mode,table_id,table_label,service_type,kitchen_status,status,
        payment_method,payment_reference_no,cash_tendered_minor,change_minor,split_cash_minor,
        split_digital_minor,upfront_paid_minor,credit_due_minor,subtotal_minor,discount_minor,tax_minor,
        total_minor,refunded_amount_minor,refunded_at,refund_reason,refund_settlement,refunded_by,
        created_at,refunded_items_json FROM orders WHERE id=?`).get(order.id) as Record<string, unknown> } as Record<string, unknown> },
      {
        id: order.id, tenant_id: order.tenantId, checkout_request_id: null,
        checkout_request_fingerprint: null, display_id: order.displayId,
        sales_channel_id: order.salesChannelId, cashier_id: order.cashierId, cashier_name: null,
        shift_id: order.shiftId, customer_id: order.customerId, customer_name: order.customerName,
        customer_phone: null, customer_address: null, business_mode: order.businessMode,
        table_id: order.tableId, table_label: null, service_type: null, kitchen_status: null,
        status: order.status, payment_method: order.paymentMethod, payment_reference_no: null,
        cash_tendered_minor: null, change_minor: null, split_cash_minor: null,
        split_digital_minor: null, upfront_paid_minor: null, credit_due_minor: null,
        subtotal_minor: 640000, discount_minor: 0, tax_minor: 32000, total_minor: 672000,
        refunded_amount_minor: 320000, refunded_at: null, refund_reason: null,
        refund_settlement: null, refunded_by: null, created_at: order.createdAt,
        refunded_items_json: JSON.stringify(order.refundedItems),
      },
    );

    const item = order.items[0];
    assert.deepEqual(
      { ...{ ...db.prepare(`SELECT id,tenant_id,order_id,product_id,variant_id,title_snapshot,variant_title_snapshot,
        sku_snapshot,quantity,unit_price_minor,applied_pricing_rule_id,applied_pricing_rule_version,
        pricing_source,unit_cost_minor,total_minor,note FROM order_items WHERE id=?`).get(item.id) as Record<string, unknown> } as Record<string, unknown> },
      {
        id: item.id, tenant_id: order.tenantId, order_id: order.id, product_id: item.productId,
        variant_id: item.variantId, title_snapshot: item.title, variant_title_snapshot: item.variantTitle,
        sku_snapshot: item.sku, quantity: '2', unit_price_minor: 320000,
        applied_pricing_rule_id: null, applied_pricing_rule_version: null, pricing_source: null,
        unit_cost_minor: 210000, total_minor: 640000, note: null,
      },
    );
    assert.deepEqual(
      db.prepare('SELECT id,tenant_id,order_item_id,group_name,option_label,extra_minor FROM order_item_modifiers WHERE order_item_id=?').all(item.id).map((row) => ({ ...row })),
      [{
        id: `${order.id}:${item.id}:0`, tenant_id: order.tenantId, order_item_id: item.id,
        group_name: 'Sugar', option_label: 'Less', extra_minor: 10000,
      }],
    );
  } finally {
    db.close();
  }
});

test('synthetic importer canonical relational projections match staff, shifts, tables, credit and item ledger', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);

    const staff = source.staff[0];
    assert.deepEqual(
      db.prepare(`SELECT id,tenant_id,name,email,role,active,created_at FROM staff_members WHERE id=?`).get(staff.id)
        ? { ...(db.prepare(`SELECT id,tenant_id,name,email,role,active,created_at FROM staff_members WHERE id=?`).get(staff.id) as Record<string, unknown>) }
        : null,
      {
        id: staff.id, tenant_id: staff.tenantId, name: staff.name, email: staff.email,
        role: staff.role, active: 1, created_at: staff.createdAt,
      },
    );
    assert.deepEqual(
      { ...(db.prepare(`SELECT tenant_id,staff_id,view_cost_price,apply_discount,process_refund,manage_catalog,
        request_catalog_changes,approve_catalog_changes,close_shift,edit_settings
        FROM staff_permissions WHERE staff_id=?`).get(staff.id) as Record<string, unknown>) },
      {
        tenant_id: staff.tenantId, staff_id: staff.id, view_cost_price: 0, apply_discount: 0,
        process_refund: 0, manage_catalog: 0, request_catalog_changes: 1,
        approve_catalog_changes: 0, close_shift: 1, edit_settings: 0,
      },
    );
    assert.deepEqual(
      { ...(db.prepare(`SELECT tenant_id,staff_id,password_hash,has_password,updated_at
        FROM staff_local_credentials WHERE staff_id=?`).get(staff.id) as Record<string, unknown>) },
      {
        tenant_id: staff.tenantId, staff_id: staff.id, password_hash: staff.passwordHash,
        has_password: 1, updated_at: staff.createdAt,
      },
    );

    const shift = source.shifts[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,cashier_id,cashier_name,status,opened_at,closed_at,
        opening_cash_minor,cash_sales_minor,digital_sales_minor,credit_sales_minor,refund_cash_minor,
        credit_collected_cash_minor,expected_cash_minor,actual_cash_minor,variance_minor,order_count
        FROM shift_sessions WHERE id=?`).get(shift.id) as Record<string, unknown>) },
      {
        id: shift.id, tenant_id: shift.tenantId, cashier_id: shift.cashierId,
        cashier_name: shift.cashierName, status: shift.status, opened_at: shift.openedAt,
        closed_at: null, opening_cash_minor: 100000, cash_sales_minor: 320000,
        digital_sales_minor: 0, credit_sales_minor: 0, refund_cash_minor: 0,
        credit_collected_cash_minor: 0, expected_cash_minor: 420000,
        actual_cash_minor: null, variance_minor: null, order_count: shift.orderCount,
      },
    );

    const table = source.tables[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,label,seats,status,active_order_id
        FROM restaurant_tables WHERE id=?`).get(table.id) as Record<string, unknown>) },
      {
        id: table.id, tenant_id: table.tenantId, label: table.label, seats: table.seats,
        status: table.status, active_order_id: table.activeOrderId,
      },
    );

    const credit = source.creditTransactions[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,customer_id,customer_name_snapshot,transaction_type,
        amount_minor,balance_after_minor,payment_channel,order_id,order_display_id,note,recorded_by,created_at
        FROM credit_transactions WHERE id=?`).get(credit.id) as Record<string, unknown>) },
      {
        id: credit.id, tenant_id: credit.tenantId, customer_id: credit.customerId,
        customer_name_snapshot: credit.customerName, transaction_type: credit.type,
        amount_minor: 50000, balance_after_minor: 50000, payment_channel: null,
        order_id: credit.orderId, order_display_id: credit.orderDisplayId,
        note: credit.note, recorded_by: credit.recordedBy, created_at: credit.createdAt,
      },
    );

    const ledger = source.itemLedger[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,product_id,product_title_snapshot,variant_id,
        variant_title_snapshot,sku_snapshot,entry_type,quantity_delta,balance_after,
        unit_cost_minor,unit_price_minor,reference_id,note,actor_name,created_at
        FROM item_ledger WHERE id=?`).get(ledger.id) as Record<string, unknown>) },
      {
        id: ledger.id, tenant_id: ledger.tenantId, product_id: ledger.productId,
        product_title_snapshot: ledger.productTitle, variant_id: ledger.variantId,
        variant_title_snapshot: ledger.variantTitle, sku_snapshot: ledger.sku,
        entry_type: ledger.type, quantity_delta: '12.5', balance_after: '12.5',
        unit_cost_minor: 210000, unit_price_minor: 320000,
        reference_id: ledger.referenceId, note: ledger.note,
        actor_name: ledger.actorName, created_at: ledger.createdAt,
      },
    );
  } finally {
    db.close();
  }
});

test('synthetic importer canonical relational projections match approvals, pricing, expenses and held tickets', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);

    const approval = source.inventoryApprovalRequests[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,action,status,maker_id,maker_name,maker_role,summary,
        subject_key,payload_json,before_snapshot_json,created_at,checker_id,checker_name,
        reviewed_at,review_note,applied_at
        FROM inventory_approval_requests WHERE id=?`).get(approval.id) as Record<string, unknown>) },
      {
        id: approval.id, tenant_id: approval.tenantId, action: approval.action, status: approval.status,
        maker_id: approval.makerId, maker_name: approval.makerName, maker_role: approval.makerRole,
        summary: approval.summary, subject_key: 'p-A', payload_json: JSON.stringify(approval.payload),
        before_snapshot_json: null, created_at: approval.createdAt, checker_id: null,
        checker_name: null, reviewed_at: null, review_note: null, applied_at: null,
      },
    );

    const pricing = source.pricingRules![0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,product_id,variant_id,kind,version,unit_price_minor,
        minimum_selling_price_minor,customer_id,min_quantity,status,effective_from,effective_to,
        created_at,updated_at FROM pricing_rules WHERE id=?`).get(pricing.id) as Record<string, unknown>) },
      {
        id: pricing.id, tenant_id: pricing.tenantId, product_id: pricing.productId,
        variant_id: pricing.variantId, kind: pricing.kind, version: pricing.version,
        unit_price_minor: 300000, minimum_selling_price_minor: null, customer_id: null,
        min_quantity: null, status: pricing.status, effective_from: null, effective_to: null,
        created_at: pricing.createdAt, updated_at: pricing.updatedAt,
      },
    );

    const expense = source.expenses[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,category,title,amount_minor,paid_from_cash_drawer,
        recorded_by,created_at FROM expenses WHERE id=?`).get(expense.id) as Record<string, unknown>) },
      {
        id: expense.id, tenant_id: expense.tenantId, category: expense.category,
        title: expense.title, amount_minor: 25000, paid_from_cash_drawer: 0,
        recorded_by: expense.recordedBy, created_at: expense.createdAt,
      },
    );

    const held = source.heldTickets[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,label,customer_name,customer_phone,table_id,
        service_type,discount_minor,items_json,created_at FROM held_tickets WHERE id=?`).get(held.id) as Record<string, unknown>) },
      {
        id: held.id, tenant_id: held.tenantId, label: held.label,
        customer_name: held.customerName, customer_phone: null, table_id: held.tableId,
        service_type: held.serviceType, discount_minor: 0,
        items_json: JSON.stringify(held.items), created_at: held.createdAt,
      },
    );
    assert.deepEqual(JSON.parse((db.prepare('SELECT items_json FROM held_tickets WHERE id=?').get(held.id) as { items_json: string }).items_json), held.items);
  } finally {
    db.close();
  }
});

test('synthetic importer canonical relational projections match audit, invoices, locations and plan catalog', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);

    const audit = source.adminAuditLogs[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,actor_name,actor_role,tenant_id,tenant_name,action,detail,created_at
        FROM admin_audit_logs WHERE id=?`).get(audit.id) as Record<string, unknown>) },
      {
        id: audit.id, actor_name: audit.actorName, actor_role: audit.actorRole,
        tenant_id: audit.tenantId, tenant_name: audit.tenantName,
        action: audit.action, detail: audit.detail, created_at: audit.createdAt,
      },
    );

    const invoice = source.rentalInvoices[0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,invoice_number,tenant_name_snapshot,plan_tier,
        billing_cycle,amount_minor,payment_channel,reference_no,status,period_label,paid_at,created_at
        FROM rental_invoices WHERE id=?`).get(invoice.id) as Record<string, unknown>) },
      {
        id: invoice.id, tenant_id: invoice.tenantId, invoice_number: invoice.invoiceNumber,
        tenant_name_snapshot: invoice.tenantName, plan_tier: invoice.planTier,
        billing_cycle: invoice.billingCycle, amount_minor: 3500000,
        payment_channel: invoice.paymentChannel, reference_no: invoice.referenceNo,
        status: invoice.status, period_label: invoice.periodLabel,
        paid_at: invoice.paidAt, created_at: invoice.createdAt,
      },
    );

    const location = source.locations![0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT id,tenant_id,name,code,address,phone,is_active,created_at
        FROM branch_locations WHERE id=?`).get(location.id) as Record<string, unknown>) },
      {
        id: location.id, tenant_id: location.tenantId, name: location.name,
        code: location.code, address: null, phone: null, is_active: 1,
        created_at: location.createdAt,
      },
    );

    const plan = source.planDefinitions![0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT tier,name,target_audience,monthly_fee_minor,max_products,
        max_staff,max_locations,offline_sync,is_active
        FROM platform_plan_definitions WHERE tier=?`).get(plan.tier) as Record<string, unknown>) },
      {
        tier: plan.tier, name: plan.name, target_audience: plan.targetAudience,
        monthly_fee_minor: 3500000, max_products: plan.maxProducts,
        max_staff: plan.maxStaff, max_locations: plan.maxLocations,
        offline_sync: 0, is_active: 1,
      },
    );
  } finally {
    db.close();
  }
});

test('synthetic importer canonical relational projections match refund receipts and local platform config', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);

    const receipt = source.refundIdempotencyRecords![0];
    assert.deepEqual(
      { ...(db.prepare(`SELECT tenant_id,request_id,order_id,request_fingerprint,response_json,
        refund_amount_minor,created_at FROM refund_idempotency_receipts WHERE request_id=?`)
        .get(receipt.requestId) as Record<string, unknown>) },
      {
        tenant_id: receipt.tenantId, request_id: receipt.requestId, order_id: receipt.orderId,
        request_fingerprint: receipt.requestFingerprint,
        response_json: JSON.stringify(receipt.responseOrder),
        refund_amount_minor: 320000, created_at: receipt.createdAt,
      },
    );
    assert.deepEqual(
      JSON.parse((db.prepare('SELECT response_json FROM refund_idempotency_receipts WHERE request_id=?')
        .get(receipt.requestId) as { response_json: string }).response_json),
      receipt.responseOrder,
    );

    const config = source.platformConfig;
    assert.deepEqual(
      { ...(db.prepare(`SELECT singleton_id,default_trial_days,enforce_plan_limits,maintenance_read_only,
        super_admin_password_hash,super_admin_password_configured,super_admin_env_controlled,
        super_admin_name,super_admin_totp_enabled,super_admin_totp_secret_encrypted,
        super_admin_totp_secret_iv,super_admin_totp_secret_auth_tag,super_admin_totp_last_counter,
        super_admin_recovery_code_hashes_json,broadcast_notice
        FROM local_platform_config WHERE singleton_id=1`).get() as Record<string, unknown>) },
      {
        singleton_id: 1, default_trial_days: config.defaultTrialDays,
        enforce_plan_limits: 1, maintenance_read_only: 0,
        super_admin_password_hash: config.superAdminPasswordHash,
        super_admin_password_configured: null, super_admin_env_controlled: null,
        super_admin_name: null, super_admin_totp_enabled: null,
        super_admin_totp_secret_encrypted: config.superAdminTotpSecretEncrypted,
        super_admin_totp_secret_iv: null, super_admin_totp_secret_auth_tag: null,
        super_admin_totp_last_counter: null,
        super_admin_recovery_code_hashes_json: JSON.stringify(config.superAdminRecoveryCodeHashes),
        broadcast_notice: null,
      },
    );
    assert.equal(
      (db.prepare('SELECT super_admin_password_hash FROM local_platform_config WHERE singleton_id=1')
        .get() as { super_admin_password_hash: string }).super_admin_password_hash,
      config.superAdminPasswordHash,
      'platform credentials remain in the local-only config table',
    );
  } finally {
    db.close();
  }
});

function minorToMmk(value: number | null): number | undefined {
  return value === null ? undefined : value / 100;
}

function omitNull<T extends Record<string, unknown>>(value: T): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined));
}

/**
 * Independent test-only reconstruction for the core business collections.
 * It intentionally does not call importer helpers or read the source fixture.
 */
function reconstructCoreProjection(db: DatabaseSync): Record<string, unknown> {
  const all = (sql: string) => db.prepare(sql).all().map((row) => ({ ...(row as Record<string, unknown>) }));
  const tenants = all(`SELECT * FROM tenants ORDER BY id`).map((r) => ({
    id: r.id, name: r.name, city: r.city, ownerName: r.owner_name, ownerEmail: r.owner_email,
    businessMode: r.business_mode, planTier: r.plan_tier, status: r.status, expiresAt: r.expires_at,
    monthlyFeeMmk: minorToMmk(r.monthly_fee_minor as number)!,
    taxRatePercent: (r.tax_rate_basis_points as number) / 100,
    receiptFooter: r.receipt_footer, salesChannelId: r.sales_channel_id,
    stockLocationId: r.stock_location_id, staffCount: r.staff_count,
    ...((r.custom_max_products === null) ? {} : { customMaxProducts: r.custom_max_products }),
    ...((r.custom_max_staff === null) ? {} : { customMaxStaff: r.custom_max_staff }),
    ...((r.feature_flags_json === null) ? {} : { featureFlags: JSON.parse(r.feature_flags_json as string) }),
    createdAt: r.created_at,
  }));
  const products = all(`SELECT * FROM products ORDER BY id`).map((p) => ({
    id: p.id, tenantId: p.tenant_id, title: p.title, handle: p.handle, category: p.category,
    ...omitNull({ unit: p.unit, supplier: p.supplier, batchNo: p.batch_no, description: p.description,
      taxExempt: p.tax_exempt === null ? null : Boolean(p.tax_exempt),
      thumbnailUrl: p.thumbnail_url, expiryDate: p.expiry_date }),
    modifiers: JSON.parse(p.modifiers_json as string),
    variants: all(`SELECT * FROM product_variants WHERE product_id = '${String(p.id).replaceAll("'", "''")}' ORDER BY id`)
      .map((v) => ({
        id: v.id, title: v.title, sku: v.sku, barcode: v.barcode,
        priceMmk: (v.price_minor as number) / 100, costMmk: (v.cost_minor as number) / 100,
        inventoryQty: Number(v.inventory_qty), lowStockThreshold: Number(v.low_stock_threshold),
        options: JSON.parse(v.options_json as string),
      })),
    createdAt: p.created_at,
  }));
  const customers = all(`SELECT * FROM customers ORDER BY id`).map((c) => ({
    id: c.id, tenantId: c.tenant_id, name: c.name, phone: c.phone,
    ...omitNull({ address: c.address, email: c.email }),
    loyaltyPoints: c.loyalty_points, totalSpentMmk: (c.total_spent_minor as number) / 100,
    visitCount: c.visit_count, creditBalanceMmk: (c.credit_balance_minor as number) / 100,
    ...((c.credit_limit_minor === null) ? {} : { creditLimitMmk: (c.credit_limit_minor as number) / 100 }),
    ...omitNull({ notes: c.notes }), createdAt: c.created_at,
  }));
  const orders = all(`SELECT * FROM orders ORDER BY id`).map((o) => ({
    id: o.id,
    ...omitNull({ checkoutRequestId: o.checkout_request_id, checkoutRequestFingerprint: o.checkout_request_fingerprint }),
    displayId: o.display_id, tenantId: o.tenant_id, salesChannelId: o.sales_channel_id,
    ...omitNull({ cashierId: o.cashier_id, cashierName: o.cashier_name, shiftId: o.shift_id,
      customerId: o.customer_id, customerPhone: o.customer_phone, customerAddress: o.customer_address,
      tableId: o.table_id, tableLabel: o.table_label, serviceType: o.service_type,
      kitchenStatus: o.kitchen_status, paymentReferenceNo: o.payment_reference_no,
      cashTenderedMmk: minorToMmk(o.cash_tendered_minor as number | null),
      changeMmk: minorToMmk(o.change_minor as number | null),
      splitCashMmk: minorToMmk(o.split_cash_minor as number | null),
      splitDigitalMmk: minorToMmk(o.split_digital_minor as number | null),
      upfrontPaidMmk: minorToMmk(o.upfront_paid_minor as number | null),
      creditDueMmk: minorToMmk(o.credit_due_minor as number | null) }),
    customerName: o.customer_name, businessMode: o.business_mode, status: o.status,
    paymentMethod: o.payment_method,
    subtotalMmk: (o.subtotal_minor as number) / 100, discountMmk: (o.discount_minor as number) / 100,
    taxMmk: (o.tax_minor as number) / 100, totalMmk: (o.total_minor as number) / 100,
    ...((o.refunded_amount_minor as number) === 0 ? {} : { refundedAmountMmk: (o.refunded_amount_minor as number) / 100 }),
    ...omitNull({ refundedAt: o.refunded_at, refundReason: o.refund_reason,
      refundSettlement: o.refund_settlement, refundedBy: o.refunded_by }),
    refundedItems: JSON.parse(o.refunded_items_json as string),
    items: all(`SELECT * FROM order_items WHERE order_id = '${String(o.id).replaceAll("'", "''")}' ORDER BY id`)
      .map((item) => ({
        id: item.id, productId: item.product_id, variantId: item.variant_id,
        title: item.title_snapshot, variantTitle: item.variant_title_snapshot, sku: item.sku_snapshot,
        quantity: Number(item.quantity), unitPriceMmk: (item.unit_price_minor as number) / 100,
        ...omitNull({ appliedPricingRuleId: item.applied_pricing_rule_id,
          appliedPricingRuleVersion: item.applied_pricing_rule_version, pricingSource: item.pricing_source,
          unitCostMmk: minorToMmk(item.unit_cost_minor as number | null), note: item.note }),
        totalMmk: (item.total_minor as number) / 100,
        modifiers: all(`SELECT group_name,option_label,extra_minor FROM order_item_modifiers WHERE order_item_id = '${String(item.id).replaceAll("'", "''")}' ORDER BY id`)
          .map((m) => ({ groupName: m.group_name, optionLabel: m.option_label, extraMmk: (m.extra_minor as number) / 100 })),
      })),
    createdAt: o.created_at,
  }));
  return { tenants, products, customers, orders };
}

function expectedCoreProjection(source: PosDatabase): Record<string, unknown> {
  const compact = (value: Record<string, unknown>) => Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  );
  return {
    tenants: source.tenants.map((t) => compact({
      id: t.id, name: t.name, city: t.city ?? '', ownerName: t.ownerName ?? '',
      ownerEmail: t.ownerEmail ?? '', businessMode: t.businessMode, planTier: t.planTier,
      status: t.status, expiresAt: t.expiresAt, monthlyFeeMmk: t.monthlyFeeMmk,
      taxRatePercent: t.taxRatePercent, receiptFooter: t.receiptFooter ?? '',
      salesChannelId: t.salesChannelId, stockLocationId: t.stockLocationId,
      staffCount: t.staffCount, customMaxProducts: t.customMaxProducts,
      customMaxStaff: t.customMaxStaff, featureFlags: t.featureFlags, createdAt: t.createdAt,
    })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    products: source.products.map((p) => compact({
      id: p.id, tenantId: p.tenantId, title: p.title, handle: p.handle, category: p.category,
      unit: p.unit, supplier: p.supplier, batchNo: p.batchNo, description: p.description,
      taxExempt: p.taxExempt, thumbnailUrl: p.thumbnailUrl, expiryDate: p.expiryDate,
      modifiers: p.modifiers ?? [],
      variants: p.variants.map((v) => ({
        id: v.id, title: v.title, sku: v.sku, barcode: v.barcode,
        priceMmk: v.priceMmk, costMmk: v.costMmk, inventoryQty: v.inventoryQty,
        lowStockThreshold: v.lowStockThreshold, options: v.options,
      })).sort((a, b) => a.id.localeCompare(b.id)),
      createdAt: p.createdAt,
    })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    customers: source.customers.map((c) => compact({
      id: c.id, tenantId: c.tenantId, name: c.name, phone: c.phone, address: c.address,
      email: c.email, loyaltyPoints: c.loyaltyPoints, totalSpentMmk: c.totalSpentMmk,
      visitCount: c.visitCount, creditBalanceMmk: c.creditBalanceMmk,
      creditLimitMmk: c.creditLimitMmk, notes: c.notes, createdAt: c.createdAt,
    })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    orders: source.orders.map((o) => compact({
      id: o.id, checkoutRequestId: o.checkoutRequestId, checkoutRequestFingerprint: o.checkoutRequestFingerprint,
      displayId: o.displayId, tenantId: o.tenantId, salesChannelId: o.salesChannelId,
      cashierId: o.cashierId, cashierName: o.cashierName, shiftId: o.shiftId, customerId: o.customerId,
      customerName: o.customerName, customerPhone: o.customerPhone, customerAddress: o.customerAddress,
      businessMode: o.businessMode, tableId: o.tableId, tableLabel: o.tableLabel,
      serviceType: o.serviceType, kitchenStatus: o.kitchenStatus, status: o.status,
      paymentMethod: o.paymentMethod, paymentReferenceNo: o.paymentReferenceNo,
      cashTenderedMmk: o.cashTenderedMmk, changeMmk: o.changeMmk, splitCashMmk: o.splitCashMmk,
      splitDigitalMmk: o.splitDigitalMmk, upfrontPaidMmk: o.upfrontPaidMmk, creditDueMmk: o.creditDueMmk,
      subtotalMmk: o.subtotalMmk, discountMmk: o.discountMmk, taxMmk: o.taxMmk, totalMmk: o.totalMmk,
      refundedAmountMmk: o.refundedAmountMmk === undefined ? undefined : o.refundedAmountMmk,
      refundedAt: o.refundedAt, refundReason: o.refundReason, refundSettlement: o.refundSettlement,
      refundedBy: o.refundedBy, refundedItems: o.refundedItems ?? [],
      items: o.items.map((i) => compact({
        id: i.id, productId: i.productId, variantId: i.variantId, title: i.title,
        variantTitle: i.variantTitle, sku: i.sku, quantity: i.quantity, unitPriceMmk: i.unitPriceMmk,
        appliedPricingRuleId: i.appliedPricingRuleId, appliedPricingRuleVersion: i.appliedPricingRuleVersion,
        pricingSource: i.pricingSource, unitCostMmk: i.unitCostMmk, totalMmk: i.totalMmk,
        modifiers: i.modifiers.map((m) => ({ groupName: m.groupName, optionLabel: m.optionLabel, extraMmk: m.extraMmk })),
        note: i.note,
      })),
      createdAt: o.createdAt,
    })).sort((a, b) => String(a.id).localeCompare(String(b.id))),
  };
}

test('synthetic SQLite core rows reconstruct the canonical core PosDatabase projection', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);
    assert.deepEqual(reconstructCoreProjection(db), expectedCoreProjection(source));
  } finally {
    db.close();
  }
});

test('synthetic JSON source bytes and SHA-256 remain unchanged during SQLite import', () => {
  const directory = mkdtempSync(join(tmpdir(), 'akt-mm-sqlite-synthetic-'));
  const sourcePath = join(directory, 'synthetic-pos-database.json');
  try {
    const originalFixture = fixture();
    const originalBytes = Buffer.from(JSON.stringify(originalFixture), 'utf8');
    writeFileSync(sourcePath, originalBytes);
    const beforeBytes = readFileSync(sourcePath);
    const beforeHash = createHash('sha256').update(beforeBytes).digest('hex');

    const parsedFixture = JSON.parse(beforeBytes.toString('utf8')) as PosDatabase;
    const db = openDb();
    try {
      importSyntheticCoreFixture(db, parsedFixture);
    } finally {
      db.close();
    }

    const afterBytes = readFileSync(sourcePath);
    const afterHash = createHash('sha256').update(afterBytes).digest('hex');
    assert.equal(afterHash, beforeHash, 'synthetic source file SHA-256 must remain identical');
    assert.deepEqual(afterBytes, beforeBytes, 'synthetic source file bytes must remain identical');
    assert.equal(afterBytes.length, beforeBytes.length, 'synthetic source file byte length must remain identical');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('synthetic importer handles multiple records and optional-field edge cases across collections', () => {
  const db = openDb();
  try {
    const source = fixture();
    const baseStaff = source.staff[0];
    source.staff.push({
      ...baseStaff,
      id: 'staff-B',
      name: 'Inactive Manager',
      email: 'manager@example.test',
      role: 'manager',
      passwordHash: undefined,
      hasPassword: false,
      active: false,
      permissions: {
        viewCostPrice: true, applyDiscount: true, processRefund: true, manageCatalog: true,
        closeShift: false, editSettings: true,
      },
    });

    source.shifts.push({
      id: 'shift-B', tenantId: 't-A', cashierId: 'staff-B', cashierName: 'Inactive Manager',
      status: 'closed', openedAt: '2026-12-14T01:00:00.000Z', closedAt: '2026-12-14T09:00:00.000Z',
      openingCashMmk: 500, cashSalesMmk: 1000, digitalSalesMmk: 250, creditSalesMmk: 125,
      refundCashMmk: 50, creditCollectedCashMmk: 75, expectedCashMmk: 1700,
      actualCashMmk: 1650, varianceMmk: -50, orderCount: 3,
    });
    source.tables.push({
      id: 'table-B', tenantId: 't-A', label: 'Table B', seats: 2, status: 'available',
    });
    source.creditTransactions.push({
      id: 'credit-B', tenantId: 't-A', customerId: 'c-A', customerName: 'Customer A',
      type: 'repayment', amountMmk: 125, balanceAfterMmk: 375,
      paymentChannel: 'cash', note: 'Cash repayment', recordedBy: 'Manager',
      createdAt: '2026-12-15T02:30:00.000Z',
    });
    source.itemLedger.push({
      id: 'ledger-B', tenantId: 't-A', productId: 'p-A', productTitle: 'Tea',
      variantId: 'v-A', variantTitle: 'Bottle', sku: 'TEA-1', type: 'damage_out',
      qtyDelta: -0.25, balanceAfter: 12.25, referenceId: 'DAMAGE-1',
      note: 'Damaged stock', actorName: 'Manager', createdAt: '2026-12-15T00:30:00.000Z',
    });
    source.inventoryApprovalRequests.push({
      id: 'approval-B', tenantId: 't-A', action: 'pricing_rule_upsert', status: 'approved',
      makerId: 'staff-A', makerName: 'Synthetic Cashier', makerRole: 'cashier',
      summary: 'Approve pricing update', payload: { variantId: 'v-A', unitPriceMmk: 3100 },
      beforeSnapshot: { unitPriceMmk: 3200 }, createdAt: '2026-12-15T03:30:00.000Z',
      checkerId: 'staff-B', checkerName: 'Inactive Manager',
      reviewedAt: '2026-12-15T03:45:00.000Z', reviewNote: 'Checked',
      appliedAt: '2026-12-15T03:46:00.000Z',
    });
    source.pricingRules!.push({
      id: 'pricing-B', tenantId: 't-A', productId: 'p-A', variantId: 'v-A',
      kind: 'minimum', version: 2, minimumSellingPriceMmk: 2800,
      customerId: 'c-A', minQuantity: 2.5, status: 'pending',
      effectiveFrom: '2026-12-16T00:00:00.000Z',
      effectiveTo: '2026-12-31T23:59:59.000Z',
      createdAt: '2026-12-15T00:10:00.000Z', updatedAt: '2026-12-15T00:20:00.000Z',
    });
    source.expenses.push({
      id: 'expense-B', tenantId: 't-A', category: 'rent', title: 'Shop rent',
      amountMmk: 100000, paidFromCashDrawer: true, recordedBy: 'Owner',
      createdAt: '2026-12-15T04:30:00.000Z',
    });
    source.heldTickets.push({
      id: 'held-B', tenantId: 't-A', label: 'Walk-in', customerName: '',
      discountMmk: 12.5, items: [], createdAt: '2026-12-15T05:30:00.000Z',
    });
    source.adminAuditLogs.push({
      id: 'audit-B', actorName: 'Platform Admin', actorRole: 'super_admin',
      tenantName: '', action: 'GLOBAL_TEST', detail: '',
      createdAt: '2026-12-15T06:30:00.000Z',
    });
    source.rentalInvoices.push({
      id: 'invoice-B', invoiceNumber: 'INV-B', tenantId: 't-A', tenantName: 'Synthetic Shop',
      planTier: 'starter', billingCycle: 'yearly', amountMmk: 350000,
      paymentChannel: 'bank_transfer', referenceNo: '', status: 'pending',
      periodLabel: '2027', createdAt: '2026-12-15T07:30:00.000Z',
    });
    source.locations!.push({
      id: 'location-B', tenantId: 't-A', name: 'Closed Branch', code: 'BR2',
      address: 'No. 2 Road', phone: '0911111111', isActive: false,
      createdAt: '2026-12-15T00:10:00.000Z',
    });
    source.planDefinitions!.push({
      tier: 'pro', name: 'Pro', targetAudience: 'Growing stores',
      monthlyFeeMmk: 75000, maxProducts: 500, maxStaff: 10, maxLocations: 3,
      offlineSync: true, isActive: false,
    });
    source.refundIdempotencyRecords!.push({
      ...source.refundIdempotencyRecords![0],
      requestId: 'refund-request-B',
      requestFingerprint: 'b'.repeat(64),
      refundAmountMmk: 100,
      createdAt: '2026-12-15T08:30:00.000Z',
    });
    source.platformConfig = {
      ...source.platformConfig,
      superAdminPasswordConfigured: true,
      superAdminEnvControlled: false,
      superAdminName: 'Local Platform Admin',
      superAdminTotpEnabled: true,
      superAdminTotpSecretIv: 'iv-local',
      superAdminTotpSecretAuthTag: 'tag-local',
      superAdminTotpLastCounter: 12345,
      broadcastNotice: 'Synthetic notice',
    };

    importSyntheticCoreFixture(db, source);

    const count = (table: string) =>
      (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
    assert.equal(count('staff_members'), 2);
    assert.equal(count('staff_permissions'), 2);
    assert.equal(count('staff_local_credentials'), 2);
    assert.equal(count('shift_sessions'), 2);
    assert.equal(count('restaurant_tables'), 2);
    assert.equal(count('credit_transactions'), 2);
    assert.equal(count('item_ledger'), 2);
    assert.equal(count('inventory_approval_requests'), 2);
    assert.equal(count('pricing_rules'), 2);
    assert.equal(count('expenses'), 2);
    assert.equal(count('held_tickets'), 2);
    assert.equal(count('admin_audit_logs'), 2);
    assert.equal(count('rental_invoices'), 2);
    assert.equal(count('branch_locations'), 2);
    assert.equal(count('platform_plan_definitions'), 2);
    assert.equal(count('refund_idempotency_receipts'), 2);

    assert.deepEqual(
      { ...(db.prepare('SELECT role,active FROM staff_members WHERE id=?').get('staff-B') as Record<string, unknown>) },
      { role: 'manager', active: 0 },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT password_hash,has_password FROM staff_local_credentials WHERE staff_id=?').get('staff-B') as Record<string, unknown>) },
      { password_hash: null, has_password: 0 },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT closed_at,credit_sales_minor,refund_cash_minor,credit_collected_cash_minor,actual_cash_minor,variance_minor FROM shift_sessions WHERE id=?').get('shift-B') as Record<string, unknown>) },
      {
        closed_at: '2026-12-14T09:00:00.000Z', credit_sales_minor: 12500,
        refund_cash_minor: 5000, credit_collected_cash_minor: 7500,
        actual_cash_minor: 165000, variance_minor: -5000,
      },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT payment_channel,order_id,order_display_id,amount_minor,balance_after_minor FROM credit_transactions WHERE id=?').get('credit-B') as Record<string, unknown>) },
      { payment_channel: 'cash', order_id: null, order_display_id: null, amount_minor: 12500, balance_after_minor: 37500 },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT quantity_delta,balance_after,unit_cost_minor,unit_price_minor FROM item_ledger WHERE id=?').get('ledger-B') as Record<string, unknown>) },
      { quantity_delta: '-0.25', balance_after: '12.25', unit_cost_minor: null, unit_price_minor: null },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT subject_key,before_snapshot_json,checker_id,reviewed_at,review_note,applied_at FROM inventory_approval_requests WHERE id=?').get('approval-B') as Record<string, unknown>) },
      {
        subject_key: 'v-A', before_snapshot_json: JSON.stringify({ unitPriceMmk: 3200 }),
        checker_id: 'staff-B', reviewed_at: '2026-12-15T03:45:00.000Z',
        review_note: 'Checked', applied_at: '2026-12-15T03:46:00.000Z',
      },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT unit_price_minor,minimum_selling_price_minor,customer_id,min_quantity,effective_from,effective_to FROM pricing_rules WHERE id=?').get('pricing-B') as Record<string, unknown>) },
      {
        unit_price_minor: null, minimum_selling_price_minor: 280000,
        customer_id: 'c-A', min_quantity: '2.5',
        effective_from: '2026-12-16T00:00:00.000Z', effective_to: '2026-12-31T23:59:59.000Z',
      },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT amount_minor,paid_from_cash_drawer FROM expenses WHERE id=?').get('expense-B') as Record<string, unknown>) },
      { amount_minor: 10000000, paid_from_cash_drawer: 1 },
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT customer_phone,table_id,service_type,discount_minor FROM held_tickets WHERE id=?').get('held-B') as Record<string, unknown>) },
      { customer_phone: null, table_id: null, service_type: null, discount_minor: 1250 },
    );
    assert.equal(
      (db.prepare('SELECT tenant_id FROM admin_audit_logs WHERE id=?').get('audit-B') as { tenant_id: string | null }).tenant_id,
      null,
    );
    assert.equal(
      (db.prepare('SELECT paid_at FROM rental_invoices WHERE id=?').get('invoice-B') as { paid_at: string | null }).paid_at,
      null,
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT address,phone,is_active FROM branch_locations WHERE id=?').get('location-B') as Record<string, unknown>) },
      { address: 'No. 2 Road', phone: '0911111111', is_active: 0 },
    );
    assert.equal(
      (db.prepare('SELECT offline_sync,is_active FROM platform_plan_definitions WHERE tier=?').get('pro') as { offline_sync: number; is_active: number }).offline_sync,
      1,
    );
    assert.equal(
      (db.prepare('SELECT is_active FROM platform_plan_definitions WHERE tier=?').get('pro') as { is_active: number }).is_active,
      0,
    );
    assert.deepEqual(
      { ...(db.prepare('SELECT super_admin_password_configured,super_admin_env_controlled,super_admin_name,super_admin_totp_enabled,super_admin_totp_secret_iv,super_admin_totp_secret_auth_tag,super_admin_totp_last_counter,broadcast_notice FROM local_platform_config WHERE singleton_id=1').get() as Record<string, unknown>) },
      {
        super_admin_password_configured: 1, super_admin_env_controlled: 0,
        super_admin_name: 'Local Platform Admin', super_admin_totp_enabled: 1,
        super_admin_totp_secret_iv: 'iv-local', super_admin_totp_secret_auth_tag: 'tag-local',
        super_admin_totp_last_counter: 12345, broadcast_notice: 'Synthetic notice',
      },
    );
  } finally {
    db.close();
  }
});

test('synthetic SQLite reconstructs canonical staff, shift, table, credit and ledger projections', () => {
  const db = openDb();
  try {
    const source = fixture();
    importSyntheticCoreFixture(db, source);
    const rows = (sql: string) => db.prepare(sql).all().map((row) => ({ ...(row as Record<string, unknown>) }));

    const staff = rows(`SELECT id,tenant_id,name,email,role,active,created_at FROM staff_members ORDER BY id`)
      .map((r) => ({
        id: r.id, tenantId: r.tenant_id, name: r.name, email: r.email, role: r.role,
        active: Boolean(r.active), createdAt: r.created_at,
      }));
    assert.deepEqual(staff, source.staff.map((s) => ({
      id: s.id, tenantId: s.tenantId, name: s.name, email: s.email,
      role: s.role, active: s.active, createdAt: s.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const permissions = rows(`SELECT tenant_id,staff_id,view_cost_price,apply_discount,process_refund,
      manage_catalog,request_catalog_changes,approve_catalog_changes,close_shift,edit_settings
      FROM staff_permissions ORDER BY staff_id`).map((r) => ({
        tenantId: r.tenant_id, staffId: r.staff_id,
        viewCostPrice: Boolean(r.view_cost_price), applyDiscount: Boolean(r.apply_discount),
        processRefund: Boolean(r.process_refund), manageCatalog: Boolean(r.manage_catalog),
        requestCatalogChanges: Boolean(r.request_catalog_changes),
        approveCatalogChanges: Boolean(r.approve_catalog_changes),
        closeShift: Boolean(r.close_shift), editSettings: Boolean(r.edit_settings),
      }));
    assert.deepEqual(permissions, source.staff.map((s) => ({
      tenantId: s.tenantId, staffId: s.id,
      viewCostPrice: s.permissions.viewCostPrice, applyDiscount: s.permissions.applyDiscount,
      processRefund: s.permissions.processRefund, manageCatalog: s.permissions.manageCatalog,
      requestCatalogChanges: s.permissions.requestCatalogChanges ?? false,
      approveCatalogChanges: s.permissions.approveCatalogChanges ?? false,
      closeShift: s.permissions.closeShift, editSettings: s.permissions.editSettings,
    })).sort((a, b) => a.staffId.localeCompare(b.staffId)));

    const credentials = rows(`SELECT tenant_id,staff_id,password_hash,has_password,updated_at
      FROM staff_local_credentials ORDER BY staff_id`).map((r) => ({
        tenantId: r.tenant_id, staffId: r.staff_id, passwordHash: r.password_hash,
        hasPassword: Boolean(r.has_password), updatedAt: r.updated_at,
      }));
    assert.deepEqual(credentials, source.staff.map((s) => ({
      tenantId: s.tenantId, staffId: s.id, passwordHash: s.passwordHash ?? null,
      hasPassword: s.hasPassword ?? Boolean(s.passwordHash), updatedAt: s.createdAt,
    })).sort((a, b) => a.staffId.localeCompare(b.staffId)));

    const shifts = rows(`SELECT id,tenant_id,cashier_id,cashier_name,status,opened_at,closed_at,
      opening_cash_minor,cash_sales_minor,digital_sales_minor,credit_sales_minor,refund_cash_minor,
      credit_collected_cash_minor,expected_cash_minor,actual_cash_minor,variance_minor,order_count
      FROM shift_sessions ORDER BY id`).map((r) => ({
        id: r.id, tenantId: r.tenant_id, cashierId: r.cashier_id ?? undefined,
        cashierName: r.cashier_name, status: r.status, openedAt: r.opened_at,
        closedAt: r.closed_at ?? undefined,
        openingCashMmk: Number(r.opening_cash_minor) / 100,
        cashSalesMmk: Number(r.cash_sales_minor) / 100,
        digitalSalesMmk: Number(r.digital_sales_minor) / 100,
        creditSalesMmk: Number(r.credit_sales_minor) / 100,
        refundCashMmk: Number(r.refund_cash_minor) / 100,
        creditCollectedCashMmk: Number(r.credit_collected_cash_minor) / 100,
        expectedCashMmk: Number(r.expected_cash_minor) / 100,
        actualCashMmk: r.actual_cash_minor === null ? undefined : Number(r.actual_cash_minor) / 100,
        varianceMmk: r.variance_minor === null ? undefined : Number(r.variance_minor) / 100,
        orderCount: r.order_count,
      }));
    assert.deepEqual(shifts, source.shifts.map((s) => ({
      id: s.id, tenantId: s.tenantId, cashierId: s.cashierId, cashierName: s.cashierName,
      status: s.status, openedAt: s.openedAt, closedAt: s.closedAt,
      openingCashMmk: s.openingCashMmk, cashSalesMmk: s.cashSalesMmk,
      digitalSalesMmk: s.digitalSalesMmk, creditSalesMmk: s.creditSalesMmk ?? 0,
      refundCashMmk: s.refundCashMmk ?? 0, creditCollectedCashMmk: s.creditCollectedCashMmk ?? 0,
      expectedCashMmk: s.expectedCashMmk, actualCashMmk: s.actualCashMmk,
      varianceMmk: s.varianceMmk, orderCount: s.orderCount,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const tables = rows(`SELECT id,tenant_id,label,seats,status,active_order_id
      FROM restaurant_tables ORDER BY id`).map((r) => ({
        id: r.id, tenantId: r.tenant_id, label: r.label, seats: r.seats,
        status: r.status, activeOrderId: r.active_order_id ?? undefined,
      }));
    assert.deepEqual(tables, source.tables.map((t) => ({
      id: t.id, tenantId: t.tenantId, label: t.label, seats: t.seats,
      status: t.status, activeOrderId: t.activeOrderId,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const credits = rows(`SELECT id,tenant_id,customer_id,customer_name_snapshot,transaction_type,
      amount_minor,balance_after_minor,payment_channel,order_id,order_display_id,note,recorded_by,created_at
      FROM credit_transactions ORDER BY id`).map((r) => ({
        id: r.id, tenantId: r.tenant_id, customerId: r.customer_id,
        customerName: r.customer_name_snapshot, type: r.transaction_type,
        amountMmk: Number(r.amount_minor) / 100, balanceAfterMmk: Number(r.balance_after_minor) / 100,
        paymentChannel: r.payment_channel ?? undefined, orderId: r.order_id ?? undefined,
        orderDisplayId: r.order_display_id ?? undefined, note: r.note,
        recordedBy: r.recorded_by, createdAt: r.created_at,
      }));
    assert.deepEqual(credits, source.creditTransactions.map((c) => ({
      id: c.id, tenantId: c.tenantId, customerId: c.customerId, customerName: c.customerName,
      type: c.type, amountMmk: c.amountMmk, balanceAfterMmk: c.balanceAfterMmk,
      paymentChannel: c.paymentChannel, orderId: c.orderId, orderDisplayId: c.orderDisplayId,
      note: c.note, recordedBy: c.recordedBy, createdAt: c.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const ledger = rows(`SELECT id,tenant_id,product_id,product_title_snapshot,variant_id,
      variant_title_snapshot,sku_snapshot,entry_type,quantity_delta,balance_after,unit_cost_minor,
      unit_price_minor,reference_id,note,actor_name,created_at FROM item_ledger ORDER BY id`)
      .map((r) => ({
        id: r.id, tenantId: r.tenant_id, productId: r.product_id, productTitle: r.product_title_snapshot,
        variantId: r.variant_id, variantTitle: r.variant_title_snapshot, sku: r.sku_snapshot,
        type: r.entry_type, qtyDelta: Number(r.quantity_delta), balanceAfter: Number(r.balance_after),
        unitCostMmk: r.unit_cost_minor === null ? undefined : Number(r.unit_cost_minor) / 100,
        unitPriceMmk: r.unit_price_minor === null ? undefined : Number(r.unit_price_minor) / 100,
        referenceId: r.reference_id ?? undefined, note: r.note, actorName: r.actor_name,
        createdAt: r.created_at,
      }));
    assert.deepEqual(ledger, source.itemLedger.map((e) => ({
      id: e.id, tenantId: e.tenantId, productId: e.productId, productTitle: e.productTitle,
      variantId: e.variantId, variantTitle: e.variantTitle, sku: e.sku, type: e.type,
      qtyDelta: e.qtyDelta, balanceAfter: e.balanceAfter, unitCostMmk: e.unitCostMmk,
      unitPriceMmk: e.unitPriceMmk, referenceId: e.referenceId, note: e.note,
      actorName: e.actorName, createdAt: e.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id)));
  } finally {
    db.close();
  }
});

test('synthetic SQLite reconstructs canonical Maker-Checker approval and pricing-rule projections', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.inventoryApprovalRequests.push({
      id: 'approval-reviewed', tenantId: 't-A', action: 'pricing_rule_upsert',
      status: 'approved', makerId: 'staff-A', makerName: 'Synthetic Cashier',
      makerRole: 'cashier', summary: 'Apply approved price',
      payload: { variantId: 'v-A', unitPriceMmk: 3050, metadata: { source: 'synthetic' } },
      beforeSnapshot: { unitPriceMmk: 3200, revision: 1 },
      createdAt: '2026-12-15T09:00:00.000Z', checkerId: 'staff-B',
      checkerName: 'Synthetic Checker', reviewedAt: '2026-12-15T09:05:00.000Z',
      reviewNote: 'Approved after review', appliedAt: '2026-12-15T09:06:00.000Z',
    });
    source.staff.push({
      id: 'staff-B', tenantId: 't-A', name: 'Synthetic Checker', email: 'checker@example.test',
      role: 'manager', active: true, hasPassword: false,
      permissions: {
        viewCostPrice: true, applyDiscount: true, processRefund: true, manageCatalog: true,
        requestCatalogChanges: false, approveCatalogChanges: true,
        closeShift: true, editSettings: false,
      },
      createdAt: '2026-12-15T08:00:00.000Z',
    });
    source.pricingRules!.push(
      {
        id: 'pricing-customer', tenantId: 't-A', productId: 'p-A', variantId: 'v-A',
        kind: 'customer_special', version: 3, unitPriceMmk: 2999.995,
        customerId: 'c-A', minQuantity: 1.25, status: 'approved',
        effectiveFrom: '2026-12-15T00:00:00.000Z',
        effectiveTo: '2026-12-20T23:59:59.000Z',
        createdAt: '2026-12-14T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
      },
      {
        id: 'pricing-wholesale', tenantId: 't-A', productId: 'p-A', variantId: 'v-A',
        kind: 'wholesale', version: 2, unitPriceMmk: 2750,
        minQuantity: 6, status: 'rejected',
        createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-14T00:00:00.000Z',
      },
    );
    importSyntheticCoreFixture(db, source);

    const approvalRows = db.prepare(`SELECT id,tenant_id,action,status,maker_id,maker_name,maker_role,
      summary,subject_key,payload_json,before_snapshot_json,created_at,checker_id,checker_name,
      reviewed_at,review_note,applied_at
      FROM inventory_approval_requests ORDER BY id`).all().map((raw) => {
        const r = { ...(raw as Record<string, unknown>) };
        return {
          id: r.id, tenantId: r.tenant_id, action: r.action, status: r.status,
          makerId: r.maker_id, makerName: r.maker_name, makerRole: r.maker_role,
          summary: r.summary, subjectKey: r.subject_key,
          payload: JSON.parse(r.payload_json as string),
          beforeSnapshot: r.before_snapshot_json === null ? undefined : JSON.parse(r.before_snapshot_json as string),
          createdAt: r.created_at, checkerId: r.checker_id ?? undefined,
          checkerName: r.checker_name ?? undefined, reviewedAt: r.reviewed_at ?? undefined,
          reviewNote: r.review_note ?? undefined, appliedAt: r.applied_at ?? undefined,
        };
      });
    const expectedApprovals = source.inventoryApprovalRequests.map((a) => ({
      id: a.id, tenantId: a.tenantId, action: a.action, status: a.status,
      makerId: a.makerId, makerName: a.makerName, makerRole: a.makerRole,
      summary: a.summary,
      subjectKey: typeof a.payload.productId === 'string' ? a.payload.productId
        : typeof a.payload.variantId === 'string' ? a.payload.variantId : a.id,
      payload: a.payload, beforeSnapshot: a.beforeSnapshot,
      createdAt: a.createdAt, checkerId: a.checkerId, checkerName: a.checkerName,
      reviewedAt: a.reviewedAt, reviewNote: a.reviewNote, appliedAt: a.appliedAt,
    })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(approvalRows, expectedApprovals);

    const pricingRows = db.prepare(`SELECT id,tenant_id,product_id,variant_id,kind,version,
      unit_price_minor,minimum_selling_price_minor,customer_id,min_quantity,status,
      effective_from,effective_to,created_at,updated_at
      FROM pricing_rules ORDER BY id`).all().map((raw) => {
        const r = { ...(raw as Record<string, unknown>) };
        return {
          id: r.id, tenantId: r.tenant_id, productId: r.product_id, variantId: r.variant_id,
          kind: r.kind, version: r.version,
          unitPriceMmk: r.unit_price_minor === null ? undefined : Number(r.unit_price_minor) / 100,
          minimumSellingPriceMmk: r.minimum_selling_price_minor === null
            ? undefined : Number(r.minimum_selling_price_minor) / 100,
          customerId: r.customer_id ?? undefined,
          minQuantity: r.min_quantity === null ? undefined : Number(r.min_quantity),
          status: r.status, effectiveFrom: r.effective_from ?? undefined,
          effectiveTo: r.effective_to ?? undefined, createdAt: r.created_at, updatedAt: r.updated_at,
        };
      });
    const expectedPricing = source.pricingRules!.map((p) => ({
      id: p.id, tenantId: p.tenantId, productId: p.productId, variantId: p.variantId,
      kind: p.kind, version: p.version, unitPriceMmk: p.unitPriceMmk === undefined
        ? undefined : Math.round(p.unitPriceMmk * 100) / 100,
      minimumSellingPriceMmk: p.minimumSellingPriceMmk,
      customerId: p.customerId, minQuantity: p.minQuantity,
      status: p.status, effectiveFrom: p.effectiveFrom, effectiveTo: p.effectiveTo,
      createdAt: p.createdAt, updatedAt: p.updatedAt,
    })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(pricingRows, expectedPricing);
  } finally {
    db.close();
  }
});

test('synthetic SQLite reconstructs canonical expense and held-ticket projections', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.heldTickets.push({
      id: 'held-with-cart', tenantId: 't-A', label: 'Takeaway order',
      customerName: 'Customer A', customerPhone: '0912345678',
      serviceType: 'takeaway', discountMmk: 25.75,
      items: [{
        cartKey: 'cart-A', productId: 'p-A', variantId: 'v-A',
        title: 'Tea', variantTitle: 'Bottle', sku: 'TEA-1',
        unitPriceMmk: 3200, quantity: 1.5,
        modifiers: [{ groupName: 'Sugar', optionLabel: 'Less', extraMmk: 100 }],
        note: 'No ice',
      }],
      createdAt: '2026-12-15T10:00:00.000Z',
    });
    source.expenses.push({
      id: 'expense-rounded', tenantId: 't-A', category: 'other',
      title: 'Small adjustment', amountMmk: 0.005,
      paidFromCashDrawer: true, recordedBy: 'Manager',
      createdAt: '2026-12-15T10:10:00.000Z',
    });
    importSyntheticCoreFixture(db, source);

    const expenses = db.prepare(`SELECT id,tenant_id,category,title,amount_minor,
      paid_from_cash_drawer,recorded_by,created_at FROM expenses ORDER BY id`)
      .all().map((raw) => {
        const r = { ...(raw as Record<string, unknown>) };
        return {
          id: r.id, tenantId: r.tenant_id, category: r.category, title: r.title,
          amountMmk: Number(r.amount_minor) / 100,
          paidFromCashDrawer: Boolean(r.paid_from_cash_drawer),
          recordedBy: r.recorded_by, createdAt: r.created_at,
        };
      });
    const expectedExpenses = source.expenses.map((e) => ({
      id: e.id, tenantId: e.tenantId, category: e.category, title: e.title,
      amountMmk: Math.round(Number(String(e.amountMmk)) * 100) / 100,
      paidFromCashDrawer: e.paidFromCashDrawer, recordedBy: e.recordedBy,
      createdAt: e.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(expenses, expectedExpenses);

    const heldTickets = db.prepare(`SELECT id,tenant_id,label,customer_name,customer_phone,
      table_id,service_type,discount_minor,items_json,created_at
      FROM held_tickets ORDER BY id`).all().map((raw) => {
        const r = { ...(raw as Record<string, unknown>) };
        return {
          id: r.id, tenantId: r.tenant_id, label: r.label, customerName: r.customer_name,
          customerPhone: r.customer_phone ?? undefined, tableId: r.table_id ?? undefined,
          serviceType: r.service_type ?? undefined, discountMmk: Number(r.discount_minor) / 100,
          items: JSON.parse(r.items_json as string), createdAt: r.created_at,
        };
      });
    const expectedHeld = source.heldTickets.map((h) => ({
      id: h.id, tenantId: h.tenantId, label: h.label, customerName: h.customerName,
      customerPhone: h.customerPhone, tableId: h.tableId, serviceType: h.serviceType,
      discountMmk: Math.round(Number(String(h.discountMmk)) * 100) / 100,
      items: h.items, createdAt: h.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(heldTickets, expectedHeld);
  } finally {
    db.close();
  }
});

test('synthetic SQLite reconstructs canonical audit, invoice, location, plan, refund and local-config projections', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.adminAuditLogs.push({
      id: 'audit-global', actorName: 'Platform Admin', actorRole: 'super_admin',
      tenantName: '', action: 'GLOBAL_MAINTENANCE', detail: 'No tenant scope',
      createdAt: '2026-12-15T11:00:00.000Z',
    });
    source.rentalInvoices.push({
      id: 'invoice-pending', invoiceNumber: 'INV-PENDING', tenantId: 't-A',
      tenantName: 'Synthetic Shop', planTier: 'pro', billingCycle: 'yearly',
      amountMmk: 89999.995, paymentChannel: 'wavepay', referenceNo: '',
      status: 'pending', periodLabel: '2027', createdAt: '2026-12-15T11:10:00.000Z',
    });
    source.locations!.push({
      id: 'location-secondary', tenantId: 't-A', name: 'Secondary',
      code: 'SECONDARY', isActive: false, createdAt: '2026-12-15T11:20:00.000Z',
    });
    source.planDefinitions!.push({
      tier: 'enterprise', name: 'Enterprise', targetAudience: 'Large operators',
      monthlyFeeMmk: 150000, maxProducts: 10000, maxStaff: 100,
      maxLocations: 25, offlineSync: true,
    });
    source.refundIdempotencyRecords!.push({
      tenantId: 't-A', orderId: 'o-A', requestId: 'refund-request-extra',
      requestFingerprint: 'c'.repeat(64),
      responseOrder: {
        id: 'o-A', tenantId: 't-A', displayId: 'ORD-001', salesChannelId: 'channel-A',
        customerName: 'Customer A', businessMode: 'retail', status: 'refunded',
        paymentMethod: 'cash', subtotalMmk: 6400, discountMmk: 0, taxMmk: 320,
        totalMmk: 6720, refundedAmountMmk: 6720, items: [], createdAt: '2026-12-15T00:00:00.000Z',
      },
      refundAmountMmk: 0.005, createdAt: '2026-12-15T11:30:00.000Z',
    });
    source.platformConfig = {
      defaultTrialDays: 21, enforcePlanLimits: false, maintenanceReadOnly: true,
      superAdminPasswordHash: 'local-platform-hash-2',
      superAdminPasswordConfigured: true, superAdminEnvControlled: false,
      superAdminName: 'Local Root', superAdminTotpEnabled: true,
      superAdminTotpSecretEncrypted: 'encrypted-secret-2',
      superAdminTotpSecretIv: 'iv-2', superAdminTotpSecretAuthTag: 'tag-2',
      superAdminTotpLastCounter: 9876,
      superAdminRecoveryCodeHashes: ['recovery-2a', 'recovery-2b'],
      broadcastNotice: 'Local-only synthetic message',
    };
    importSyntheticCoreFixture(db, source);

    const all = (sql: string) => db.prepare(sql).all().map((raw) => ({ ...(raw as Record<string, unknown>) }));
    const audit = all(`SELECT id,actor_name,actor_role,tenant_id,tenant_name,action,detail,created_at
      FROM admin_audit_logs ORDER BY id`).map((r) => ({
        id: r.id, actorName: r.actor_name, actorRole: r.actor_role,
        tenantId: r.tenant_id ?? undefined, tenantName: r.tenant_name,
        action: r.action, detail: r.detail, createdAt: r.created_at,
      }));
    assert.deepEqual(audit, source.adminAuditLogs.map((a) => ({
      id: a.id, actorName: a.actorName, actorRole: a.actorRole, tenantId: a.tenantId,
      tenantName: a.tenantName, action: a.action, detail: a.detail, createdAt: a.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const invoices = all(`SELECT id,tenant_id,invoice_number,tenant_name_snapshot,plan_tier,
      billing_cycle,amount_minor,payment_channel,reference_no,status,period_label,paid_at,created_at
      FROM rental_invoices ORDER BY id`).map((r) => ({
        id: r.id, tenantId: r.tenant_id, invoiceNumber: r.invoice_number,
        tenantName: r.tenant_name_snapshot, planTier: r.plan_tier,
        billingCycle: r.billing_cycle, amountMmk: Number(r.amount_minor) / 100,
        paymentChannel: r.payment_channel, referenceNo: r.reference_no, status: r.status,
        periodLabel: r.period_label, paidAt: r.paid_at ?? undefined, createdAt: r.created_at,
      }));
    assert.deepEqual(invoices, source.rentalInvoices.map((i) => ({
      id: i.id, tenantId: i.tenantId, invoiceNumber: i.invoiceNumber,
      tenantName: i.tenantName, planTier: i.planTier, billingCycle: i.billingCycle,
      amountMmk: Math.round(Number(String(i.amountMmk)) * 100) / 100,
      paymentChannel: i.paymentChannel, referenceNo: i.referenceNo, status: i.status,
      periodLabel: i.periodLabel, paidAt: i.paidAt, createdAt: i.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const locations = all(`SELECT id,tenant_id,name,code,address,phone,is_active,created_at
      FROM branch_locations ORDER BY id`).map((r) => ({
        id: r.id, tenantId: r.tenant_id, name: r.name, code: r.code,
        address: r.address ?? undefined, phone: r.phone ?? undefined,
        isActive: Boolean(r.is_active), createdAt: r.created_at,
      }));
    assert.deepEqual(locations, source.locations!.map((l) => ({
      id: l.id, tenantId: l.tenantId, name: l.name, code: l.code,
      address: l.address, phone: l.phone, isActive: l.isActive, createdAt: l.createdAt,
    })).sort((a, b) => a.id.localeCompare(b.id)));

    const plans = all(`SELECT tier,name,target_audience,monthly_fee_minor,max_products,
      max_staff,max_locations,offline_sync,is_active
      FROM platform_plan_definitions ORDER BY tier`).map((r) => ({
        tier: r.tier, name: r.name, targetAudience: r.target_audience,
        monthlyFeeMmk: Number(r.monthly_fee_minor) / 100,
        maxProducts: r.max_products, maxStaff: r.max_staff, maxLocations: r.max_locations,
        offlineSync: Boolean(r.offline_sync), isActive: Boolean(r.is_active),
      }));
    assert.deepEqual(plans, source.planDefinitions!.map((p) => ({
      tier: p.tier, name: p.name, targetAudience: p.targetAudience,
      monthlyFeeMmk: p.monthlyFeeMmk, maxProducts: p.maxProducts,
      maxStaff: p.maxStaff, maxLocations: p.maxLocations,
      offlineSync: p.offlineSync, isActive: p.isActive ?? true,
    })).sort((a, b) => a.tier.localeCompare(b.tier)));

    const receipts = all(`SELECT tenant_id,order_id,request_id,request_fingerprint,response_json,
      refund_amount_minor,created_at FROM refund_idempotency_receipts ORDER BY request_id`)
      .map((r) => ({
        tenantId: r.tenant_id, orderId: r.order_id, requestId: r.request_id,
        requestFingerprint: r.request_fingerprint,
        responseOrder: JSON.parse(r.response_json as string),
        refundAmountMmk: Number(r.refund_amount_minor) / 100, createdAt: r.created_at,
      }));
    assert.deepEqual(receipts, source.refundIdempotencyRecords!.map((x) => ({
      tenantId: x.tenantId, orderId: x.orderId, requestId: x.requestId,
      requestFingerprint: x.requestFingerprint, responseOrder: x.responseOrder,
      refundAmountMmk: Math.round(Number(String(x.refundAmountMmk)) * 100) / 100,
      createdAt: x.createdAt,
    })).sort((a, b) => a.requestId.localeCompare(b.requestId)));

    const configRow = db.prepare(`SELECT default_trial_days,enforce_plan_limits,maintenance_read_only,
      super_admin_password_hash,super_admin_password_configured,super_admin_env_controlled,
      super_admin_name,super_admin_totp_enabled,super_admin_totp_secret_encrypted,
      super_admin_totp_secret_iv,super_admin_totp_secret_auth_tag,super_admin_totp_last_counter,
      super_admin_recovery_code_hashes_json,broadcast_notice
      FROM local_platform_config WHERE singleton_id=1`).get() as Record<string, unknown>;
    const reconstructedConfig = {
      defaultTrialDays: configRow.default_trial_days,
      enforcePlanLimits: Boolean(configRow.enforce_plan_limits),
      maintenanceReadOnly: Boolean(configRow.maintenance_read_only),
      superAdminPasswordHash: configRow.super_admin_password_hash ?? undefined,
      superAdminPasswordConfigured: configRow.super_admin_password_configured === null
        ? undefined : Boolean(configRow.super_admin_password_configured),
      superAdminEnvControlled: configRow.super_admin_env_controlled === null
        ? undefined : Boolean(configRow.super_admin_env_controlled),
      superAdminName: configRow.super_admin_name ?? undefined,
      superAdminTotpEnabled: configRow.super_admin_totp_enabled === null
        ? undefined : Boolean(configRow.super_admin_totp_enabled),
      superAdminTotpSecretEncrypted: configRow.super_admin_totp_secret_encrypted ?? undefined,
      superAdminTotpSecretIv: configRow.super_admin_totp_secret_iv ?? undefined,
      superAdminTotpSecretAuthTag: configRow.super_admin_totp_secret_auth_tag ?? undefined,
      superAdminTotpLastCounter: configRow.super_admin_totp_last_counter ?? undefined,
      superAdminRecoveryCodeHashes: configRow.super_admin_recovery_code_hashes_json === null
        ? undefined : JSON.parse(configRow.super_admin_recovery_code_hashes_json as string),
      broadcastNotice: configRow.broadcast_notice ?? undefined,
    };
    assert.deepEqual(reconstructedConfig, source.platformConfig);
  } finally {
    db.close();
  }
});


test('synthetic importer isolates two tenants across core relational records', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.tenants.push({
      ...source.tenants[0], id: 't-B', name: 'Second Synthetic Shop',
      ownerEmail: 'owner-b@example.test', salesChannelId: 'channel-B', stockLocationId: 'stock-B',
    });
    source.products.push({
      ...source.products[0], id: 'p-B', tenantId: 't-B', title: 'Coffee', handle: 'coffee',
      variants: [{ ...source.products[0].variants[0], id: 'v-B', sku: 'COF-1' }],
    });
    source.customers.push({
      ...source.customers[0], id: 'c-B', tenantId: 't-B', name: 'Customer B',
      phone: '0999999999',
    });
    source.staff.push({
      ...source.staff[0], id: 'staff-B', tenantId: 't-B',
      name: 'Second Cashier', email: 'cashier-b@example.test',
    });
    source.shifts.push({
      ...source.shifts[0], id: 'shift-B', tenantId: 't-B', cashierId: 'staff-B',
    });
    source.tables!.push({
      ...source.tables![0], id: 'table-B', tenantId: 't-B', label: 'Table B',
      activeOrderId: 'o-B',
    });
    source.orders.push({
      ...source.orders[0], id: 'o-B', tenantId: 't-B', displayId: 'ORD-B-001',
      salesChannelId: 'channel-B', cashierId: 'staff-B', shiftId: 'shift-B',
      tableId: 'table-B', customerId: 'c-B', customerName: 'Customer B',
      items: [{
        ...source.orders[0].items[0], id: 'oi-B', productId: 'p-B', variantId: 'v-B',
        title: 'Coffee', variantTitle: 'Bottle', sku: 'COF-1',
      }],
    });

    importSyntheticCoreFixture(db, source);
    assert.deepEqual(
      db.prepare('SELECT id, tenant_id FROM products ORDER BY id').all().map((row) => ({ ...(row as Record<string, unknown>) })),
      [{ id: 'p-A', tenant_id: 't-A' }, { id: 'p-B', tenant_id: 't-B' }],
    );
    assert.deepEqual(
      db.prepare('SELECT id, tenant_id, customer_id, cashier_id, shift_id, table_id FROM orders ORDER BY id').all().map((row) => ({ ...(row as Record<string, unknown>) })),
      [
        { id: 'o-A', tenant_id: 't-A', customer_id: 'c-A', cashier_id: 'staff-A', shift_id: 'shift-A', table_id: 'table-A' },
        { id: 'o-B', tenant_id: 't-B', customer_id: 'c-B', cashier_id: 'staff-B', shift_id: 'shift-B', table_id: 'table-B' },
      ],
    );
    assert.equal((db.prepare('SELECT count(*) AS n FROM order_items WHERE tenant_id = ?').get('t-A') as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT count(*) AS n FROM order_items WHERE tenant_id = ?').get('t-B') as { n: number }).n, 1);
  } finally {
    db.close();
  }
});

test('synthetic importer rejects duplicate primary IDs and rolls back the entire import', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.products.push({ ...source.products[0], tenantId: 't-A', title: 'Duplicate ID product' });
    assert.throws(() => importSyntheticCoreFixture(db, source), /UNIQUE constraint failed/u);
    for (const table of ['tenants', 'products', 'product_variants', 'customers', 'orders']) {
      assert.equal((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, 0,
        `${table} must be empty after duplicate-ID rollback`);
    }
  } finally {
    db.close();
  }
});

test('synthetic importer rejects invalid money notation, unsafe money range and invalid quantities atomically', () => {
  const mutations: Array<(source: PosDatabase) => void> = [
    (source) => { source.products[0].variants[0].priceMmk = '1e3' as unknown as number; },
    (source) => { source.products[0].variants[0].priceMmk = '90071992547409.92' as unknown as number; },
    (source) => { source.products[0].variants[0].inventoryQty = '1e2' as unknown as number; },
    (source) => { source.orders[0].items[0].quantity = '1.2.3' as unknown as number; },
  ];
  for (const mutate of mutations) {
    const db = openDb();
    try {
      const source = fixture();
      mutate(source);
      assert.throws(() => importSyntheticCoreFixture(db, source));
      assert.equal((db.prepare('SELECT count(*) AS n FROM tenants').get() as { n: number }).n, 0,
        'invalid numeric input must not leave partial rows');
    } finally {
      db.close();
    }
  }
});

test('synthetic importer accepts absent optional legacy collections and null optional collections as empty', () => {
  const db = openDb();
  try {
    const source = fixture();
    source.pricingRules = undefined;
    source.locations = undefined;
    source.planDefinitions = undefined;
    source.refundIdempotencyRecords = undefined;
    delete (source.staff[0] as unknown as Record<string, unknown>).passwordHash;
    delete (source.staff[0] as unknown as Record<string, unknown>).hasPassword;
    importSyntheticCoreFixture(db, source);
    for (const table of ['pricing_rules', 'branch_locations', 'platform_plan_definitions', 'refund_idempotency_receipts']) {
      assert.equal((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, 0);
    }
    const credential = db.prepare('SELECT password_hash, has_password FROM staff_local_credentials WHERE staff_id = ?')
      .get('staff-A') as { password_hash: string | null; has_password: number };
    assert.equal(credential.password_hash, null);
    assert.equal(credential.has_password, 0);
  } finally {
    db.close();
  }
});

test('synthetic importer handles explicit null optional collections as legacy-empty values', () => {
  const db = openDb();
  try {
    const source = fixture() as PosDatabase & Record<string, unknown>;
    source.pricingRules = null as unknown as PosDatabase['pricingRules'];
    source.locations = null as unknown as PosDatabase['locations'];
    source.planDefinitions = null as unknown as PosDatabase['planDefinitions'];
    source.refundIdempotencyRecords = null as unknown as PosDatabase['refundIdempotencyRecords'];
    importSyntheticCoreFixture(db, source);
    for (const table of ['pricing_rules', 'branch_locations', 'platform_plan_definitions', 'refund_idempotency_receipts']) {
      assert.equal((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, 0);
    }
  } finally {
    db.close();
  }
});
