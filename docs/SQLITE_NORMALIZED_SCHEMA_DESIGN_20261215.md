# Akt_MM Normalized SQLite Schema Design — 2026-12-15

## Status and scope

- Status: design only; no production database code or customer data changed.
- Parent: isolated SQLite POC branch, commit `3e62368f1faa6a34d88c41ae9b485bc2b6ca4db2`.
- This document defines a proposed local SQLite model for the current `PosDatabase` contract.
- It does not authorize wiring SQLite into `server.ts`, migrating a customer JSON database, or changing live Supabase state.
- The SQLite database is intended to become the local operational source of truth. GitHub stores source, migrations, tests, and synthetic fixtures only; never customer `.db` files.

## Verified current implementation

The reviewed `server.ts` currently:
- Uses `.data/kala-pos-db.json` as its local database file.
- Reads and normalizes that JSON in `ensureDb()`.
- Writes a complete JSON mirror in `writeLocalDatabaseMirror()`.
- Calls `scheduleSupabasePersistence()` after the local JSON write in `saveDb()`.
- During Supabase initialization, replaces the local JSON mirror with the loaded cloud snapshot when cloud state exists.

Therefore SQLite is not yet the active application database. The POC module remains isolated and is not imported by `server.ts`.

## Design principles

1. **Local commit first:** each accepted business mutation and its outbox operation must commit in one SQLite transaction before the API reports local success.
2. **No cloud dependency for local acceptance:** temporary Supabase outage must not undo a committed local sale, refund, stock movement, or payment.
3. **No blind snapshot overwrite:** startup must open and verify local SQLite first; unacknowledged outbox work must be reconciled before any cloud hydration or pull.
4. **Tenant ownership enforced twice:** application authorization plus SQLite composite foreign keys/unique constraints for tenant-owned records.
5. **Idempotent operations:** every cloud-bound mutation has a stable operation ID and canonical payload hash. Retries reuse the same operation ID.
6. **No last-write-wins for money/stock:** conflicts become visible, durable conflict records; never silently replace accepted local transactions.
7. **Sensitive local credentials stay local:** owner credentials, local authentication secrets, device-binding private material, and local recovery secrets must not be copied into cloud snapshots, outbox payloads, backups intended for platform upload, or bootstrap responses.
8. **Auditable migration:** retain source JSON unchanged until SQLite migration is verified and a restorable backup is confirmed.

## Proposed table map

All identifiers are stored as TEXT unless noted. All tenant-owned business tables include `tenant_id`, and use composite unique keys so child rows can reference a parent within the same tenant.

### Core business data

| Current `PosDatabase` collection/type | Proposed SQLite table(s) | Notes |
|---|---|---|
| `tenants: Tenant[]` | `tenants` | Tenant parent; unique `id`; business mode, plan assignment and lifecycle fields. |
| `products: Product[]` | `products`, `product_variants`, `product_modifier_groups`, `product_modifier_options` | Variants become rows; modifier groups/options become child rows. Product/variant option maps may remain canonical JSON initially. |
| `orders: Order[]` | `orders`, `order_items`, `order_item_modifiers`, `order_refunded_items` | Sale-time price, cost, pricing rule/version and payment snapshots are immutable order-line facts. |
| `customers: Customer[]` | `customers` | Tenant-scoped customer and credit balance projection. |
| `creditTransactions: CreditTransaction[]` | `credit_transactions` | Append-only financial ledger; reference order/customer with same-tenant foreign keys. |
| `itemLedger: ItemLedgerEntry[]` | `item_ledger` | Append-only stock ledger; no update/delete for posted rows except a separately audited correction/reversal. |
| `tables: RestaurantTable[]` | `restaurant_tables` | Tenant-scoped restaurant tables and active order reference. |
| `shifts: ShiftSession[]` | `shift_sessions` | Tenant-scoped cashier shift totals and close snapshot. |
| `staff: StaffMember[]` | `staff_members`, `staff_permissions` | Staff profile/role/active state. Permission flags may be normalized columns or a validated JSON object. Password hashes are excluded from cloud sync; owner credentials are kept in a separate local-only security store. |
| `inventoryApprovalRequests` | `inventory_approval_requests` | Maker/checker request, before snapshot and payload; approval attribution retained. |
| `pricingRules` | `pricing_rules` | Tenant-scoped, versioned, approved rules; unique tenant/rule/version identity. |
| `locations` | `branch_locations` | Tenant-scoped locations. |
| `expenses` | `expenses` | Tenant-scoped expense records. |
| `heldTickets` | `held_tickets`, `held_ticket_items`, `held_ticket_item_modifiers` | Held carts separated from completed orders. |
| `adminAuditLogs` | `admin_audit_logs` | Audit events; tenant nullable only for platform-level actions. Append-only. |
| `rentalInvoices` | `rental_invoices` | Tenant-scoped billing invoices; payment status and reference retained. |

### Platform/global and private records

| Current type/property | Proposed SQLite table(s) | Boundary |
|---|---|---|
| `planDefinitions` | `platform_plan_definitions` | Platform-global; not a tenant-owned child collection. Keep separate from tenant state sync. |
| `platformConfig` | `local_platform_settings`, `platform_public_settings` | Split public operational settings from sensitive authentication/TOTP/recovery secrets. Sensitive fields remain local-only and are never serialized to cloud. |
| `refundIdempotencyRecords` | `refund_idempotency_receipts` | Private server-side replay records with unique tenant + request ID and fingerprint conflict protection. Never included in user bootstrap payloads. |
| Device identity and sync state | `local_device_identity`, `sync_state` | Device binding and sync cursors are local/device-bound; no silent device key rotation. |
| POC outbox | `outbox_operations`, `device_sequences` | Retain durable operation identity, tenant/device binding, sequence, canonical payload/hash, state, attempts, receipt and conflict reason. |
| Schema migrations | `schema_migrations` | Local migration version and checksum; apply each migration transactionally where SQLite permits. |

## Important relational constraints

- Tenant-owned tables: `UNIQUE(tenant_id, id)` and composite foreign keys such as `(tenant_id, product_id)` to prevent cross-tenant references.
- `product_variants`: unique SKU/barcode policy must match existing business rules; do not assume global uniqueness until verified.
- `orders`: unique `(tenant_id, id)`; checkout request replay key unique within tenant when present.
- `order_items`: FK to `(tenant_id, order_id)`; retain immutable sale-time `unit_price`, `unit_cost`, pricing rule ID/version, quantity and totals.
- `credit_transactions` and `item_ledger`: append-only semantics; corrections are compensating entries, not destructive edits.
- `refund_idempotency_receipts`: unique `(tenant_id, request_id)`; same fingerprint replays the stored response, different fingerprint is rejected.
- `outbox_operations`: primary key `operation_id`; unique `(device_id, local_sequence)`; terminal states `acknowledged` and `conflict` cannot be silently reopened.
- All foreign keys enabled on every SQLite connection; add indexes for tenant-scoped list/filter and FK columns after route/query inventory.
- Avoid cascade deletes for financial, stock, audit, refund receipt, and outbox records. Use explicit domain deletion/retention rules.

## Data representation rules to finalize in implementation

- Money: store as signed 64-bit integer minor units at scale 100 (1 MMK = 100 stored units) and convert at API boundaries using decimal-safe arithmetic. Before migration, audit every monetary field and prove round-trip parity to the existing two-decimal half-up rule.
- Timestamps: store normalized UTC ISO-8601 text. Preserve original event time separately from local commit time where needed.
- Quantities: do not choose a universal integer scale until supported product units and fractional quantities are inventoried. Define per-unit precision and canonical conversion tests first.
- Structured snapshots (modifier selections, product options, approval payloads, before snapshots, and response snapshots) may initially be canonical JSON TEXT with schema/version validation. They must not be used as an excuse to keep core queryable entities embedded in one JSON blob.
- Never use SQLite REAL for money.

## Transaction boundaries

Each business command must perform the following atomically in one SQLite transaction:
1. Validate tenant/device/actor authorization and domain invariants.
2. Insert/update the normalized business rows and append any stock/credit/financial ledger rows.
3. Persist the idempotency receipt or request key required for replay.
4. Insert exactly one durable outbox operation containing only cloud-eligible data.
5. Commit.
6. Only after commit, return local acceptance to the caller.

The cloud worker separately claims pending outbox operations, submits them with operation ID + payload hash, and records a durable cloud receipt. A timeout after cloud acceptance must be safely retried with the same operation ID. A cloud conflict must remain visible and block unsafe dependent operations without discarding local committed data.

## Backup, restore and recovery gates

- Use a SQLite-consistent backup mechanism that includes committed WAL content; never copy only the main database file while WAL is active.
- Verify backup integrity, schema version, row counts/ledger balances, and outbox pending/conflict counts before declaring success.
- Restore into a separate staging path first; run integrity and business invariants before replacing the active database.
- Keep pre-migration JSON and verified backups immutable until the rollback window is explicitly closed.
- Test disk-full, process termination during commit, interrupted checkpoint/backup, corrupt database, lock contention, and restart with pending/in-flight outbox.
- Windows Installer and Portable ZIP must both resolve the same intended per-install data directory and preserve device-binding protections.

## Phased implementation plan

### Phase 0 — design and contract tests
- Complete collection/field inventory and tenant ownership map.
- Confirm exact Node runtime and `node:sqlite` API support for packaged Windows builds.
- Add schema DDL and migration checksum tests without wiring into live routes.
- Add money/quantity conversion parity tests and cross-tenant FK tests.

### Phase 1 — isolated SQLite adapter
- Build a typed repository/transaction adapter around a temporary database.
- Normalize core tables and seed synthetic fixtures.
- Test atomic state + outbox, duplicate operation rollback, close/reopen, integrity, backup/restore and migration rollback.
- Keep adapter out of `server.ts`.

### Phase 2 — route-by-route mutation integration
- Start with P0 checkout, refund, stock adjustment/ledger, customer credit and payment-related mutations.
- Then expenses, shift close, inventory approvals, invoice/payment verification and remaining persistent mutation routes.
- Remove read-side writes and ensure every mutation has a stable operation ID.
- No broad replacement of `ensureDb()`/`saveDb()` in one patch.

### Phase 3 — cloud ingestion and reconnect
- Add operation-receipt table and atomic cloud ingestion RPC/API.
- Bind each operation to tenant + authorized device.
- Apply each operation once; return the original receipt on replay.
- Reconcile pending operations before any cloud pull. No stale full-snapshot prune.

### Phase 4 — packaging and release qualification
- Run Windows Installer and Portable ZIP tests on the supported Node runtime.
- Test offline sale/refund/stock/payment through process restart and reconnect.
- Test ambiguous timeout, duplicate retry, stale device, tenant isolation, backup/restore and recovery.
- Promote only after all release gates pass and a verified customer migration/rollback procedure exists.

## Explicit non-actions

- No changes to `server.ts` or live route behavior.
- No migration of existing JSON customer databases.
- No production Supabase SQL/RPC or customer-row changes.
- No change to device binding, owner enrollment, credentials, or authorization.
- No merge, deployment, or release.
