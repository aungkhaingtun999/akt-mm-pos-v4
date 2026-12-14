import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  describeTenantChanges,
  getTenantConfirmationPhrase,
  isTenantConfirmationValid,
} from '../src/lib/tenant-confirmation.ts';
import type { Tenant } from '../src/types/pos.ts';

const tenant: Tenant = {
  id: 'ten_mingalar_mart',
  name: 'Mingalar Mart',
  city: 'Yangon · Sanchaung',
  ownerName: 'Kyaw Zin Htet',
  ownerEmail: 'owner@mingalarmart.mm',
  businessMode: 'retail',
  planTier: 'pro',
  status: 'active',
  expiresAt: '2027-01-07T00:00:00.000Z',
  monthlyFeeMmk: 75000,
  taxRatePercent: 5,
  receiptFooter: 'Thank you',
  salesChannelId: 'sc_01JMM_RETAIL',
  stockLocationId: 'sloc_01YGN_MAIN',
  staffCount: 3,
  createdAt: '2026-12-01T00:00:00.000Z',
};

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const superAdminView = read('../src/components/SuperAdminView.tsx');
const rentalAdminView = read('../src/components/RentalAdminApp.tsx');
const storeSettings = read('../src/components/StoreSettingsView.tsx');
const confirmDialog = read('../src/components/TenantChangeConfirmDialog.tsx');
const server = read('../server.ts');
const app = read('../src/App.tsx');

test('tenant confirmation requires exact SAVE or DELETE phrase', () => {
  assert.equal(getTenantConfirmationPhrase('SAVE', tenant.name), 'SAVE Mingalar Mart');
  assert.equal(getTenantConfirmationPhrase('DELETE', tenant.name), 'DELETE Mingalar Mart');
  assert.equal(isTenantConfirmationValid('SAVE Mingalar Mart', 'SAVE Mingalar Mart'), true);
  assert.equal(isTenantConfirmationValid('SAVE Mingalar Mart', 'SAVE Mingalar'), false);
  assert.equal(isTenantConfirmationValid('SAVE Mingalar Mart', 'save Mingalar Mart'), false);
  assert.equal(isTenantConfirmationValid('DELETE Mingalar Mart', 'DELETE Shwe Tea & Bistro'), false);
});

test('plan change summary explicitly shows old and new values', () => {
  const summary = describeTenantChanges(tenant, { planTier: 'enterprise' });
  assert.deepEqual(summary, [
    'Subscription Plan: Pro → Enterprise',
    'Monthly Fee: 75,000 Ks → 150,000 Ks',
  ]);
  assert.deepEqual(describeTenantChanges(tenant, { status: 'suspended' }), ['Status: Active → Suspended']);
  const renewal = describeTenantChanges({ ...tenant, status: 'suspended' }, { renewDays: 30 });
  assert.deepEqual(renewal, [
    'Renewal: extend by +30 days',
    'Status: Suspended → Active (renewal automatically reactivates the shop)',
  ]);
});

test('SaaS Tenants view stages changes and only commits after typed confirmation', () => {
  assert.match(superAdminView, /stageTenantUpdate\(t, \{ planTier:/u);
  assert.match(superAdminView, /Save Changes/u);
  assert.match(superAdminView, /Review Delete/u);
  assert.match(superAdminView, /handleConfirmTenantChange/u);
  assert.match(superAdminView, /<TenantChangeConfirmDialog/u);
  assert.doesNotMatch(superAdminView, /onChange=\{\(e\) =>\s*onUpdateTenantPlan\(/u);
  assert.match(superAdminView, /onDeleteTenant\(tenant\.id, confirmationText, reason\)/u);
});

test('Rental Control edits, deletes, plan, renew, status, modules and quotas require confirmation', () => {
  assert.match(rentalAdminView, /stageTenantUpdate\(t, \{ planTier:/u);
  assert.match(rentalAdminView, /stageTenantUpdate\(t, \{ renewDays: 7 \}\)/u);
  assert.match(rentalAdminView, /openUpdateConfirmation\(editingTenant,/u);
  assert.match(rentalAdminView, /openDeleteConfirmation\(editingTenant\)/u);
  assert.match(rentalAdminView, /Save Module Changes/u);
  assert.match(rentalAdminView, /openUpdateConfirmation\(selectedModuleTenant,/u);
  assert.match(rentalAdminView, /<TenantChangeConfirmDialog/u);
  assert.equal((rentalAdminView.match(/await onUpdateTenant\(/gu) || []).length, 1);
  assert.equal((rentalAdminView.match(/await onDeleteTenant\(/gu) || []).length, 1);
});

test('Store Settings asks only the App Owner for typed tenant confirmation', () => {
  assert.match(storeSettings, /if \(isApplicationOwner\)/u);
  assert.match(storeSettings, /<TenantChangeConfirmDialog/u);
  assert.match(storeSettings, /handleConfirmSettings/u);
  assert.match(app, /confirmationText\?: string/u);
  assert.match(server, /body\.taxRatePercent !== undefined/u);
  assert.match(server, /body\.receiptFooter !== undefined/u);
});

test('server requires exact confirmation and reason while retaining tenant history', () => {
  assert.match(server, /body\.confirmationText !== `SAVE \$\{tenant\.name\}`/u);
  assert.match(server, /body\.status !== undefined && body\.renewDays !== undefined/u);
  assert.match(server, /confirmationText !== `DELETE \$\{tenantToDelete\.name\}`/u);
  const deleteRoute = server.slice(server.indexOf("app.delete('/api/tenants/:id'"), server.indexOf('// Maker–Checker request lifecycle'));
  assert.match(deleteRoute, /archived\.status = 'suspended'/u);
  assert.match(deleteRoute, /Tenant Archived/u);
  assert.match(deleteRoute, /history retained/u);
  assert.doesNotMatch(deleteRoute, /db\.tenants\.splice|db\.orders\s*=|db\.rentalInvoices\s*=/u);
  assert.match(app, /body: JSON\.stringify\(\{ \.\.\.payload, confirmationText, reason \}\)/u);
  assert.match(app, /body: JSON\.stringify\(\{ confirmationText, reason \}\)/u);
});

test('confirmation dialog visibly requires the exact phrase before enabling save/delete', () => {
  assert.match(confirmDialog, /type the exact confirmation text/u);
  assert.match(confirmDialog, /disabled=\{!valid \|\| reason\.trim\(\)\.length < 10 \|\| busy\}/u);
  assert.match(confirmDialog, /Confirm &amp; Save Changes|Confirm & Save Changes/u);
  assert.match(confirmDialog, /Confirm Delete Tenant/u);
});
