import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sql = readFileSync(new URL('../supabase/migrations/202612140001_akt_mm_database.sql', import.meta.url), 'utf8');

test('Supabase initial migration creates the complete Akt_MM storage schema', () => {
  const tables = [
    'akt_mm_schema_migrations', 'akt_mm_database_meta', 'akt_mm_tenants', 'akt_mm_products',
    'akt_mm_orders', 'akt_mm_tables', 'akt_mm_shifts', 'akt_mm_staff', 'akt_mm_customers',
    'akt_mm_credit_transactions', 'akt_mm_item_ledger', 'akt_mm_inventory_approval_requests',
    'akt_mm_expenses', 'akt_mm_held_tickets', 'akt_mm_admin_audit_logs',
    'akt_mm_rental_invoices', 'akt_mm_platform_config',
  ];
  for (const table of tables) {
    assert.ok(sql.includes(`create table if not exists public.${table} (`), `Missing ${table}`);
  }
  assert.ok(sql.includes('alter table public.%I enable row level security'));
  assert.ok(sql.includes('\nbegin;'));
  assert.ok(sql.trimEnd().endsWith('commit;'));
});

test('Supabase RPCs are server-only and use atomic revision-checked writes', () => {
  assert.ok(sql.includes('create or replace function public.akt_mm_load_state()'));
  assert.ok(sql.includes('create or replace function public.akt_mm_save_state('));
  assert.ok(sql.includes('security invoker'));
  assert.ok(sql.includes('for update'));
  assert.ok(sql.includes('AKT_MM_STATE_REVISION_CONFLICT'));
  assert.ok(sql.includes('revoke all on function public.akt_mm_load_state() from public, anon, authenticated'));
  assert.ok(sql.includes('revoke all on function public.akt_mm_save_state(jsonb, bigint) from public, anon, authenticated'));
  assert.ok(sql.includes('grant execute on function public.akt_mm_load_state() to service_role'));
  assert.ok(sql.includes('grant execute on function public.akt_mm_save_state(jsonb, bigint) to service_role'));
});

test('All application collections and application name are included in cloud state', () => {
  for (const collection of [
    'tenants', 'products', 'orders', 'tables', 'shifts', 'staff', 'customers',
    'creditTransactions', 'itemLedger', 'inventoryApprovalRequests', 'expenses',
    'heldTickets', 'adminAuditLogs', 'rentalInvoices',
  ]) {
    assert.ok(sql.includes(`'${collection}'`), `Missing collection ${collection}`);
  }
  assert.ok(sql.includes('app_name text not null'));
  assert.ok(sql.includes('appSettings'));
  assert.ok(sql.includes('alter table public.%I enable row level security'));
});


const roundTripSql = readFileSync(new URL('../supabase/migrations/202612150001_akt_mm_state_roundtrip.sql', import.meta.url), 'utf8');

test('round-trip migration persists all optional PosDatabase collections', () => {
  for (const table of [
    'akt_mm_locations', 'akt_mm_pricing_rules', 'akt_mm_plan_definitions', 'akt_mm_refund_receipts',
  ]) {
    assert.ok(roundTripSql.includes(`create table if not exists public.${table} (`), `Missing ${table}`);
  }
  for (const collection of ['locations', 'pricingRules', 'planDefinitions', 'refundIdempotencyRecords']) {
    assert.ok(roundTripSql.includes(`'${collection}'`), `Missing state collection ${collection}`);
  }
  assert.ok(roundTripSql.includes('primary key (tenant_id, request_id)'));
  assert.equal((roundTripSql.match(/create table if not exists public\./g) || []).length, 4,
    'Migration must create only the four missing collection tables');
  assert.ok(!roundTripSql.includes('create table if not exists public.akt_mm_schema_migrations'));
  assert.ok(roundTripSql.includes('create or replace function public.akt_mm_sync_collection'));
  assert.ok(roundTripSql.includes('create or replace function public.akt_mm_load_state'));
  assert.ok(roundTripSql.includes('create or replace function public.akt_mm_save_state'));
  assert.ok(roundTripSql.includes('AKT_MM_REFUND_IDEMPOTENCY_CONFLICT'));
  assert.ok(roundTripSql.includes('refund receipt must reference an order in the same tenant'));
  for (const optionalKey of ['locations', 'pricingRules', 'planDefinitions', 'refundIdempotencyRecords']) {
    assert.ok(roundTripSql.includes(`if p_state ? '${optionalKey}' then`),
      `Missing backward-compatible presence guard for ${optionalKey}`);
  }
  assert.ok(roundTripSql.includes('request_fingerprint is distinct from'));
  assert.ok(roundTripSql.includes('grant select, insert, update, delete on table public.%I to service_role'));
  assert.ok(roundTripSql.includes('revoke all on table public.%I from public, anon, authenticated'));
  assert.ok(roundTripSql.includes(`values ('202612150001')`));
  assert.ok(!roundTripSql.toLowerCase().includes('drop index'));
  assert.ok(roundTripSql.trimEnd().endsWith('commit;'));
});

test('round-trip migration keeps platform plan definitions separate from tenant-owned rows', () => {
  assert.ok(roundTripSql.includes('akt_mm_plan_definitions ('));
  assert.ok(roundTripSql.includes('tier text primary key'));
  assert.ok(!roundTripSql.includes("akt_mm_sync_collection('akt_mm_plan_definitions'"));
  assert.ok(!roundTripSql.includes("akt_mm_sync_collection('akt_mm_refund_receipts'"));
});
