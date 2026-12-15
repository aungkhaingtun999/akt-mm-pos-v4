import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialDatabase } from '../server/seed.ts';
import { sanitizeDatabaseForUser } from '../server/auth.ts';

const TENANT_ID = 'ten_mingalar_mart';
const CASHIER_ID = 'stf_mm_cashier';
const OTHER_CASHIER_ID = 'stf_mm_other_cashier';

function fixtureDatabase() {
  const db = createInitialDatabase();
  const template = db.orders.find((order) => order.tenantId === TENANT_ID);
  assert.ok(template, 'seed must include a Mingalar Mart order');
  const now = new Date().toISOString();

  db.orders = [
    { ...template, id: 'e2e-own-order', displayId: 'E2E-OWN-CASHIER', cashierId: CASHIER_ID, cashierName: 'Aye Chan Moe', createdAt: now },
    { ...template, id: 'e2e-other-order', displayId: 'E2E-OTHER-CASHIER', cashierId: OTHER_CASHIER_ID, cashierName: 'Other Cashier', createdAt: now },
    { ...template, id: 'e2e-legacy-order', displayId: 'E2E-LEGACY-UNASSIGNED', cashierId: undefined, cashierName: 'Legacy Cashier', createdAt: now },
    { ...template, id: 'e2e-other-tenant-order', tenantId: 'ten_shwe_bistro', displayId: 'E2E-OTHER-TENANT', cashierId: CASHIER_ID, createdAt: now },
  ];

  db.shifts = [
    { id: 'e2e-own-shift', tenantId: TENANT_ID, cashierId: CASHIER_ID, cashierName: 'Aye Chan Moe', status: 'closed', openedAt: now, closedAt: now, openingCashMmk: 0, cashSalesMmk: 1000, digitalSalesMmk: 0, expectedCashMmk: 1000, actualCashMmk: 1000, orderCount: 1 },
    { id: 'e2e-other-shift', tenantId: TENANT_ID, cashierId: OTHER_CASHIER_ID, cashierName: 'Other Cashier', status: 'closed', openedAt: now, closedAt: now, openingCashMmk: 0, cashSalesMmk: 2000, digitalSalesMmk: 0, expectedCashMmk: 2000, actualCashMmk: 2000, orderCount: 1 },
    { id: 'e2e-legacy-shift', tenantId: TENANT_ID, cashierId: undefined, cashierName: 'Legacy Cashier', status: 'closed', openedAt: now, closedAt: now, openingCashMmk: 0, cashSalesMmk: 3000, digitalSalesMmk: 0, expectedCashMmk: 3000, actualCashMmk: 3000, orderCount: 1 },
  ];
  return db;
}

test('cashier bootstrap returns only orders and shifts assigned to the authenticated staff ID', () => {
  const db = fixtureDatabase();
  const clean = sanitizeDatabaseForUser(db, { id: CASHIER_ID, role: 'cashier', tenantId: TENANT_ID }, false);

  assert.deepEqual(clean.orders.map((order) => order.id), ['e2e-own-order']);
  assert.deepEqual(clean.shifts.map((shift) => shift.id), ['e2e-own-shift']);
});

test('cashier bootstrap fails closed for legacy orders and shifts without a matching staff ID', () => {
  const db = fixtureDatabase();
  const clean = sanitizeDatabaseForUser(db, { id: CASHIER_ID, role: 'cashier', tenantId: TENANT_ID }, false);

  assert.equal(clean.orders.some((order) => order.id === 'e2e-legacy-order'), false);
  assert.equal(clean.shifts.some((shift) => shift.id === 'e2e-legacy-shift'), false);
});

test('manager and store owner retain tenant-wide order and shift visibility', () => {
  const db = fixtureDatabase();
  for (const role of ['manager', 'store_owner'] as const) {
    const clean = sanitizeDatabaseForUser(db, { id: `staff-${role}`, role, tenantId: TENANT_ID }, false);
    assert.deepEqual(
      clean.orders.map((order) => order.id),
      ['e2e-own-order', 'e2e-other-order', 'e2e-legacy-order'],
    );
    assert.deepEqual(
      clean.shifts.map((shift) => shift.id),
      ['e2e-own-shift', 'e2e-other-shift', 'e2e-legacy-shift'],
    );
  }
});

test('cashier bootstrap remains tenant-scoped even when an order has the same cashier ID in another tenant', () => {
  const db = fixtureDatabase();
  const clean = sanitizeDatabaseForUser(db, { id: CASHIER_ID, role: 'cashier', tenantId: TENANT_ID }, false);
  assert.equal(clean.orders.some((order) => order.id === 'e2e-other-tenant-order'), false);
});
