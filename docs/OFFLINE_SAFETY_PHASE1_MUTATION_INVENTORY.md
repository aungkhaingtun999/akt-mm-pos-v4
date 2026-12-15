# Offline Safety Phase 1 — Mutation Route Inventory

Date: 2026-12-15
Branch: `feature/offline-sync-safety-design-20261215`
Reviewed base: `9e3c63151d2ae2f2a832f19013deb20dd22fa2e5`

## Executive result

Phase 1 found two release-blocking persistence design gaps that must be resolved before enabling offline transactions:

1. The current Supabase full-state RPC schema does not persist all fields in `PosDatabase`.
2. Startup hydrates the local database mirror from the cloud snapshot without reconciling local changes that were written before a failed cloud save.

No runtime code or SQL was changed in this phase. No migration was applied.

## Current write path

- `saveDb(db)` calls `writeLocalDatabaseMirror(db)` first, then `scheduleSupabasePersistence(db)`.
- The local mirror is a JSON file written through a temporary file and rename; it is not SQLite in the current `server.ts` path.
- When Supabase is configured, the server schedules a full-state save through `SupabaseStateStore.save()`.
- The API response waits for the scheduled cloud write. A failed cloud write produces HTTP 503 and sets a process-level fail-closed latch.
- In production, Supabase is required by default unless `AKT_MM_POS_SUPABASE_REQUIRED=0`.
- During startup, a non-null cloud snapshot is written over the local mirror. No pending-local-work comparison is present in the inspected startup path.

## Mutation route inventory

The following route families contain `saveDb()` calls in `server.ts`. This is an inventory of persistence call sites, not a claim that every route is safe to run offline.

| Domain | Routes / operations | Outbox classification |
|---|---|---|
| Super Admin authentication and security | setup-super-admin; 2FA enroll confirm; 2FA verify audit; profile update; password change | Security/configuration event; do not blindly replay secrets or authentication sessions |
| Backup and restore | tenant backup restore; full backup restore | Restore boundary; requires exclusive mode, verified backup, and explicit reconciliation—not ordinary event replay |
| Subscription plans | create, update, deactivate plan | Platform control-plane configuration; cloud-authoritative policy |
| Tenant and branches | list locations may auto-create defaults; create/update location; create/update/archive tenant | Mixed platform provisioning and tenant configuration; separate authority and tenant guards |
| Inventory approvals | submit approval; approve/reject review | Business workflow events; approval decision must be auditable and idempotent |
| Catalog and stock | create product; bulk import; update/delete product; stock adjustment; item ledger entry | Operational/catalog events; stock and ledger changes must be atomic |
| Sales and refunds | create order/checkout; refund; order status update | Financially critical; immutable operation IDs and idempotent cloud receipts required |
| Tables and held tickets | table update/create/delete; held ticket create/delete | Operational state; can be synchronized with tenant-scoped conflict rules |
| Customers and credit | customer create/update/delete; credit repayment; credit balance adjustment | Financially critical for credit movements; immutable transaction receipts required |
| Expenses and shifts | expense create/delete; shift open/close | Financial/cash control events; preserve audit order and idempotency |
| Staff and platform policy | staff create/update/deactivate; platform settings update; demo reset | Security/control-plane changes; do not replay with ordinary POS outbox rules |
| Rental invoices | create invoice/renewal; verify invoice/renewal | Financial and subscription events; server-side idempotency required |

### Special persistence call sites

- `GET /api/tenants/:id/locations` may call `ensureTenantLocations()` and `saveDb()`. A GET request therefore may mutate persistent state.
- `POST /api/tenant-backup/restore` builds a new database and saves it.
- `POST /api/backup/restore` replaces the local database file, then calls `persistRestoredDatabase()`.
- `POST /api/platform/reset-demo` replaces the in-memory database with a fresh seeded state while preserving selected platform credentials/audit history.

## Critical finding A — Cloud schema omits PosDatabase collections

The current `PosDatabase` type includes optional fields:
- `locations`
- `planDefinitions`
- `pricingRules`
- `refundIdempotencyRecords`

The current migration's `akt_mm_load_state()` JSON payload and `akt_mm_save_state()` collection list include neither `locations`, `planDefinitions`, `pricingRules`, nor `refundIdempotencyRecords`.

Consequences:
- Branch locations can be absent from a cloud-loaded snapshot; `ensureTenantLocations()` may recreate default main locations, but additional branches may be lost.
- Custom plan definitions can fall back to the static catalog after cloud hydration.
- Tenant pricing rules can be absent after cloud hydration, changing effective prices/discount behavior until restored.
- Refund idempotency receipts are not preserved by the cloud snapshot, so the same refund request cannot reliably replay its original response after restart/reload. This undermines the intended refund retry contract even if order status guards prevent a second financial mutation.

This is a confirmed schema/model mismatch from the inspected `PosDatabase`, `server.ts`, `server/supabase-store.ts`, and migration. It must be addressed with a versioned migration and explicit round-trip tests before relying on cloud hydration. Do not patch live SQL from this finding without review and explicit approval.

## Critical finding B — Local writes can be overwritten at restart

Current order of operations:
1. Business mutation updates the in-memory `PosDatabase`.
2. `saveDb()` writes the complete local JSON mirror.
3. Supabase snapshot write is scheduled.
4. If the cloud write fails, the API returns 503 and the process blocks subsequent API requests.
5. On restart, if the cloud still returns its previous committed state, startup writes that cloud snapshot over the local JSON mirror.

Therefore, a local mutation may have been durably written but not cloud-committed; a subsequent restart can overwrite it with an older cloud snapshot. The current fail-closed latch prevents further writes during the process but does not reconcile the local/cloud divergence after restart.

## Critical finding C — Whole-snapshot pruning is unsafe for multi-device offline replay

The SQL RPC synchronizes complete collections and prunes cloud rows not present in the submitted snapshot, protected by one global expected revision. This prevents stale revision writes from succeeding, but it is not an operation-level offline sync protocol.

A device that has pending offline work must not submit its full stale local snapshot after reconnecting. Doing so could delete newer records or overwrite other device changes if the revision check is bypassed or incorrectly refreshed. A revision conflict must stop and enter reconciliation, not trigger a blind reload/retry of the local snapshot.

## Phase 1 disposition

<badge>Implementation blocked pending design</badge>

Do not yet:
- enable `AKT_MM_POS_SUPABASE_REQUIRED=0` as a production offline-mode switch;
- change startup to prefer local state without a reconciliation protocol;
- retry failed full-state snapshots automatically after a revision conflict;
- apply a migration or modify live Supabase data;
- describe the current build as fully offline-first.

## Required next implementation sequence

1. Define schema versioning and a round-trip contract for every persisted `PosDatabase` field. Decide explicitly which fields are cloud-persisted, local-only, or secret/private.
2. Add tests that fail if a field used by runtime is silently omitted from cloud load/save. Cover `locations`, `planDefinitions`, `pricingRules`, and server-side refund receipts.
3. Introduce a durable local commit + outbox boundary for financial/stock mutations.
4. Add server-side idempotent operation ingestion with operation ID + payload hash.
5. Implement reconnect replay and conflict review without full-snapshot overwrite.
6. Test restart, ambiguous cloud timeout, two-device revision conflict, backup/restore, and tenant isolation.

## Non-actions

- No production runtime code changed.
- No SQL/RPC executed and no migration applied.
- No cloud database or customer data accessed.
- PR #46 remains open/draft and untouched by this phase.
