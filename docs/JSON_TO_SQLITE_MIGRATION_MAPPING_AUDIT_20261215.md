# JSON to SQLite Migration Mapping Audit — 2026-12-15

## Scope and safety boundary

This is a source-to-schema mapping review for the proposed synthetic JSON-to-SQLite migration harness. It is not a migration implementation and does not read, modify, copy, or convert any customer database. The SQLite migrations remain isolated schema work; no runtime integration, Supabase SQL/RPC, deployment, or PR merge is performed by this audit.

Source reviewed on `feature/sqlite-core-schema-ddl-20261215`:
- `src/types/pos.ts`
- `server/seed.ts`
- `server/sqlite/migrations/0001_core_foundation.sql` through `0004_locations_and_plan_catalog.sql`
- Existing SQLite schema contract tests.

## Collection mapping

| PosDatabase collection / object | SQLite target | Mapping notes |
|---|---|---|
| `tenants` | `tenants` | Money fields require MMK-to-minor conversion; `taxRatePercent` maps to basis points. |
| `products` | `products` | Product modifiers are JSON; optional descriptive fields map to nullable columns. |
| `products[].variants` | `product_variants` | Price/cost to integer minor units; inventory and threshold quantities remain canonical decimal strings. |
| `orders` | `orders` | Order-level money fields to minor units; tenant/customer links must remain same-tenant. |
| `orders[].items` | `order_items` | Snapshot fields preserved; price, cost and total to minor units; quantity as canonical decimal string. |
| `orders[].items[].modifiers` | `order_item_modifiers` | One row per selected modifier; importer must preserve array order or explicitly document that order is not semantically significant. |
| `customers` | `customers` | Monetary balances/totals to minor units. |
| `creditTransactions` | `credit_transactions` | Append-only; amount and balance to minor units. |
| `itemLedger` | `item_ledger` | Append-only; quantities as canonical decimal strings; optional cost/price to minor units. |
| `tables` | `restaurant_tables` | Tenant-scoped; active order reference must resolve within tenant. |
| `shifts` | `shift_sessions` | Cash totals to minor units; cashier reference must resolve where supplied. |
| `staff` | `staff_members` + `staff_permissions` | Permissions decomposed into boolean columns. |
| staff `passwordHash` / `hasPassword` | `staff_local_credentials` | Local-only; explicitly excluded from cloud snapshots and outbox payloads. |
| `inventoryApprovalRequests` | `inventory_approval_requests` | Payload and before-snapshot stored as JSON; maker/checker references are tenant-scoped. |
| `pricingRules` | `pricing_rules` | Optional legacy collection defaults to empty; prices to minor units; quantities remain decimal strings. |
| `expenses` | `expenses` | Amount to minor units. |
| `heldTickets` | `held_tickets` | Cart items stored as JSON array; discount to minor units. |
| `adminAuditLogs` | `admin_audit_logs` | Append-only; platform-level actor may have no tenant. |
| `rentalInvoices` | `rental_invoices` | Amount to minor units; paid timestamp/status consistency enforced. |
| `locations` | `branch_locations` | Optional legacy collection defaults to empty; code unique per tenant. |
| `planDefinitions` | `platform_plan_definitions` | Global catalog, not tenant-scoped; fee to minor units. |
| `refundIdempotencyRecords` | `refund_idempotency_receipts` | Private receipt response JSON; never publish as tenant bootstrap data. |
| `platformConfig` | `local_platform_config` | Singleton local-only config; secrets/hashes must never enter cloud snapshots/outbox. |

## Blocking schema gaps to resolve before writing the importer

1. **Order refunded-item snapshots are not represented by the normalized order tables.** `Order.refundedItems` is optional and contains item-level quantities, amounts, and restock flags. The current `orders` table has refund summary fields but no `refunded_items_json` or normalized refund-item table. A JSON-to-SQLite import would silently lose this information unless the schema is extended or an explicit lossless representation is approved.
2. **Tenant plan/feature overrides are not represented.** `Tenant.customMaxProducts`, `Tenant.customMaxStaff`, `Tenant.featureFlags`, and bootstrap-only `Tenant.assignedPlan` do not have direct columns in `tenants`. Before import, define which are durable state and which are derived/bootstrap-only. Do not silently discard custom limits or feature flags.
3. **Money conversion must be specified and tested.** Schema comments define minor units as MMK × 100. The importer must reject non-finite, unsafe, or unsupported monetary values and must not use implicit floating-point rounding. It must define an exact decimal-to-integer conversion policy and fail on values that cannot be represented exactly under that policy.
4. **Seed data is not a complete production fixture.** `createInitialDatabase()` initializes representative tenants and collections, but optional collections and sensitive credentials may be absent. The harness must create synthetic records for optional branches rather than assume seed data covers every case.

## Required harness behavior

- Operate only on in-memory or uniquely named temporary SQLite databases and synthetic JSON fixtures.
- Never import the production `.data/kala-pos-db.json` or any customer database.
- Validate the complete source object before beginning writes.
- Use one SQLite transaction for the full import; injected failure must roll back every inserted row.
- Preserve tenant boundaries and reject missing/cross-tenant foreign-key references.
- Verify row counts and canonicalized round-trip content, with explicit allowlists for derived/defaulted fields.
- Verify re-running is rejected or safely idempotent without duplicate rows.
- Verify local-only staff credentials and platform secrets are absent from all cloud/export payloads.
- Verify the source fixture is byte-for-byte unchanged.
- Test malformed JSON, invalid enum values, fractional/unsafe money, invalid quantities, duplicate IDs, missing references, and rollback.
- Report every intentionally non-persisted/derived field; no silent field dropping.

## Decision gate

Do not implement the importer until gaps 1–3 have an explicit schema/mapping decision. The next safe action is a small additive schema proposal for the missing durable order refund-item snapshot and tenant override fields, followed by contract tests. Only then should the synthetic importer harness be authored.
