# Legacy Stock to Local SQLite Migration Plan

Status: design only. No migration code, production data writes, SQL/RPC, startup wiring, or runtime cutover is included.

## 1. Verified current-state facts

- The operational database loaded by `server.ts` is currently `.data/kala-pos-db.json` (or the configured `AKT_MM_POS_DATA_DIR`).
- `ensureDb()` parses the JSON into `PosDatabase`; it may normalize missing collections and legacy fields, and writes the normalized JSON when dirty.
- `saveDb()` writes the local JSON mirror first using a temporary file and rename, then schedules a full-state Supabase save when configured.
- `SupabaseStateStore.save()` serializes writes and uses an expected revision. This is a cloud snapshot path, not a replacement for the local operational database.
- Current `ProductVariant.inventoryQty` is a single quantity on the product variant. It is not branch-scoped.
- Current `ItemLedgerEntry` has `tenantId`, product/variant identifiers and quantity delta/balance, but no `locationId`.
- Current `Order` has `tenantId` and `salesChannelId`, but no immutable `locationId`. Refund item records also have no location.
- Tenant records contain `stockLocationId`; the existing location helper can ensure a tenant has an active Main Branch.
- The SQLite stock store introduced in the feature work uses tenant/location/product/variant composite keys, immutable movements, request idempotency, and a batch idempotency receipt. The runtime bridge opens a separate `stock.sqlite` file but is not wired into production startup or routes.

## 2. Migration objective and non-goals

Objective: initialize branch-scoped SQLite balances from the current legacy variant balances exactly once, preserving tenant boundaries and providing a verifiable audit trail.

Non-goals for this migration:
- Do not replay historical `itemLedger` entries to calculate current stock.
- Do not guess historical branch locations for old ledger entries or orders.
- Do not change checkout, refund, CSV import, manual adjustment, approval, or product-edit routes in the same change.
- Do not remove or stop writing the JSON mirror or Supabase snapshot.
- Do not use cloud PostgreSQL as the sole operational stock source.
- Do not claim cross-device/distributed atomicity from a local SQLite transaction.

## 3. Source-of-truth rule for initial balances

For each existing product variant, the initial quantity candidate is its current `inventoryQty` in the loaded local JSON state. The destination location candidate is that tenant's verified `stockLocationId`, matched to an active location belonging to the same tenant.

A migration must fail closed if:
- a product tenant does not exist;
- a tenant has no valid, active Main Branch location;
- a variant identifier is duplicated within a tenant/product context;
- a quantity is not a non-negative safe integer;
- a destination branch balance already exists without a matching migration receipt;
- an existing migration receipt does not match the source fingerprint;
- source totals and destination totals do not reconcile.

Never overwrite an existing branch balance as part of a retry.

## 4. One-time migration protocol

1. **Preflight only:** load the current JSON state without changing it; validate tenant/product/variant relationships, location ownership, quantities, duplicate keys, and existing SQLite state.
2. **Verified backup:** create a byte-for-byte backup of the source JSON and record its SHA-256. Verify the backup hash before proceeding.
3. **Canonical source fingerprint:** build a deterministic sorted list of tenantId, locationId, productId, variantId, and quantity. Hash the canonical representation. Record source file hash separately from the logical fingerprint.
4. **Reconciliation report:** compute per-tenant and per-location counts and quantity totals. Report invalid and ambiguous rows; any invalid row blocks migration rather than being silently skipped.
5. **Atomic destination transaction:** in one SQLite write transaction, check a unique migration key/receipt; insert the initial balances and immutable `opening_stock` movements; record source fingerprint, source file hash, row count, totals, migration version, and completion timestamp. The receipt and all inserted rows must commit together.
6. **Retry behavior:** if the exact migration receipt and fingerprint already exist, return a verified no-op. If a receipt exists with a different fingerprint, or destination rows exist without the receipt, stop and require manual reconciliation. Never increment balances on retry.
7. **Postflight:** reopen SQLite, verify schema/integrity, verify receipt, compare every expected balance and total, verify opening movement counts, and emit a machine-readable report.
8. **Cutover remains separate:** only a later reviewed change may wire SQLite into stock mutation/read routes. Keep legacy `inventoryQty` read/write compatibility decisions explicit; do not silently maintain two competing stock balances.

## 5. Required migration receipt

Minimum receipt fields:
- `migration_key` (unique, stable, versioned)
- `migration_version`
- `source_file_sha256`
- `source_fingerprint_sha256`
- `tenant_count`, `location_count`, `variant_count`
- `total_quantity` and per-tenant/per-location reconciliation data
- `completed_at`
- `status` (only committed receipt means complete)

Receipt creation and all opening balances/movements must be in the same SQLite transaction.

## 6. Legacy history treatment

Legacy ledger rows without a location remain historical records. They must not be assigned to Main Branch without independent evidence. A new location-aware ledger can be populated only for new movements after a separately reviewed route cutover. Legacy orders without a location remain explicitly unknown; refund restoration must not infer a branch from the tenant's current default.

## 7. Cutover gates (separate future work)

Before any runtime route uses SQLite:
- establish immutable `Order.locationId` for new orders;
- define an explicit, audited policy for legacy orders with unknown location;
- route checkout through duplicate-line demand aggregation and one atomic stock batch;
- route refunds to the original order location with refund idempotency;
- route manual stock, approval, purchase/CSV inventory-in and other stock mutations through the same stock service;
- ensure catalog-only edits/imports never change stock;
- add concurrency and recovery tests, including process restart and duplicate requests;
- decide multi-device synchronization/conflict semantics. Local `BEGIN IMMEDIATE` protects one local SQLite file only.
- retain backups, static integrity verification, and an operator-readable preflight/postflight report.

## 8. Approval boundary

This document is a proposed plan only. It does not authorize migration execution, production writes, SQL/RPC, deployment, PR merge, or checkout/refund cutover. Each of those requires a separate review and explicit approval.
