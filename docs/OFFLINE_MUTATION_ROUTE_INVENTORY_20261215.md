# Offline Mutation Route Inventory — 2026-12-15

Source reviewed: `server.ts` on `feature/offline-sync-safety-design-20261215` (205,981 characters / 4,723 lines at review time).

## Current persistence path

1. `saveDb(db)` writes a complete JSON snapshot to `DB_FILE.tmp`.
2. The temporary file is parsed back as a JSON validity check.
3. `fs.renameSync(tempPath, DB_FILE)` replaces the local JSON database.
4. `scheduleSupabasePersistence(db)` sends a full snapshot to the Supabase state RPC.
5. For an HTTP request, the middleware holds the JSON response until the pending Supabase save resolves.
6. If the cloud write fails, the route returns `503 SUPABASE_PERSISTENCE_FAILED`, stores a process-level failure latch, and subsequent API requests return `503 SUPABASE_PERSISTENCE_BLOCKED` until restart.

**Important distinction:** a 503 after `saveDb` does not roll back the local JSON write. The local JSON file may already contain the transaction.

## Critical recovery hazard confirmed in source

At startup, `initializeSupabaseDatabase()` calls `supabaseStore.load()`. When the cloud has a state snapshot, the code writes that cloud state directly over the local JSON database using `writeLocalDatabaseMirror(loaded.state)`.

There is no inspected check for a local transaction that was written before a failed cloud save. Therefore this sequence is unsafe:

1. Business mutation changes memory.
2. `saveDb` commits the JSON mirror locally.
3. Supabase save fails; API returns 503 and latches the process.
4. Operator restarts the app.
5. Startup loads the older cloud snapshot and overwrites the newer local JSON mirror.

That can discard a transaction that had already reached local disk. A restart is not a safe recovery action until pending local work is detected and reconciled.

## Mutation route inventory

The following routes call `saveDb` or `persistRestoredDatabase`, or otherwise persist the app settings file and schedule cloud state persistence. Collection names are taken from the route implementation; routes may affect additional derived fields/audit logs beyond the primary collection.

| Route | Main collections / state | Existing request idempotency | Offline priority |
|---|---|---|---|
| `POST /api/auth/setup-super-admin` | platformConfig, adminAuditLogs | None | P2 |
| `POST /api/auth/super-admin/2fa/enroll/confirm` | platformConfig, adminAuditLogs | Challenge-bound, not a durable request key | P1 |
| `POST /api/auth/super-admin/2fa/verify` | platformConfig, adminAuditLogs | Challenge/recovery-code semantics | P1 |
| `POST /api/auth/update-super-admin-profile` | platformConfig, adminAuditLogs | None | P2 |
| `POST /api/auth/change-password` | staff / platformConfig, audit | None | P1 |
| `PUT /api/app-settings` | Separate app-settings JSON file; schedules cloud state save | None | P2 |
| `POST /api/tenant-backup/restore` | Tenant, products, staff, customers, orders, shifts, tables, expenses and other tenant backup collections | None | P1 — destructive restore |
| `POST /api/backup/restore` | Full PosDatabase snapshot and app settings | None | P0 — destructive full restore |
| `POST /api/plans` | planDefinitions, adminAuditLogs | None | P2 |
| `PATCH /api/plans/:tier` | planDefinitions, adminAuditLogs | None | P2 |
| `POST /api/plans/:tier/deactivate` | planDefinitions, tenants, adminAuditLogs | None | P1 |
| `GET /api/tenants/:id/locations` | May create defaults through ensureTenantLocations and save locations | Not applicable; GET can mutate | P2 — remove read-side write |
| `POST /api/tenants/:id/locations` | locations, adminAuditLogs | None | P1 |
| `PATCH /api/tenants/:id/locations/:locationId` | locations, adminAuditLogs | None | P1 |
| `POST /api/tenants` | tenants, locations, products, staff, tables, audit | None | P1 |
| `PATCH /api/tenants/:id` | tenants, tables, audit | None | P1 |
| `DELETE /api/tenants/:id` | tenants and tenant-owned cleanup / audit | None | P0 — destructive tenant operation |
| `POST /api/inventory-approvals` | inventoryApprovalRequests; request snapshots may reference products/pricingRules/customers | No durable operation key identified | P1 |
| `POST /api/inventory-approvals/:id/review` | inventoryApprovalRequests, products, pricingRules, itemLedger and audit depending on approval action | No durable operation key identified | P0 — inventory/pricing approval |
| `POST /api/products` | products, itemLedger / audit as applicable | None | P1 |
| `POST /api/products/bulk` | products, itemLedger, audit | None | P1 |
| `PATCH /api/products/:id` | products | None | P1 |
| `DELETE /api/products/:id` | products | None | P1 |
| `PATCH /api/products/:id/stock` | products, itemLedger / audit as applicable | None | P0 — stock mutation |
| `POST /api/products/:id/ledger` | products, itemLedger, audit | No durable operation key identified | P0 — stock ledger |
| `POST /api/orders` | orders, products, customers, creditTransactions, shifts, tables, itemLedger as applicable | **Yes:** checkoutRequestId replay/fingerprint; live unique index on tenant + checkoutRequestId | P0 — sale/payment |
| `POST /api/orders/:id/refund` | orders, products, itemLedger, shifts, customers, creditTransactions, refundIdempotencyRecords, audit | **Yes:** UUIDv4 idempotencyKey + request fingerprint | P0 — refund/stock/payment |
| `PATCH /api/orders/:id/status` | orders, tables, audit | None | P1 |
| `PATCH /api/tables/:id` | tables | None | P2 |
| `POST /api/tables` | tables | None | P2 |
| `DELETE /api/tables/:id` | tables | None | P2 |
| `POST /api/held-tickets` | heldTickets | None | P2 |
| `DELETE /api/held-tickets/:id` | heldTickets | None | P2 |
| `POST /api/customers` | customers, creditTransactions as applicable | None | P1 |
| `PATCH /api/customers/:id` | customers | None | P1 |
| `POST /api/customers/:id/credit` | customers, creditTransactions, shifts as applicable | None | P0 — customer balance/payment |
| `DELETE /api/customers/:id` | customers, creditTransactions | None | P1 — linked ledger cleanup |
| `POST /api/expenses` | expenses, shifts, audit | None | P0 — cash movement |
| `DELETE /api/expenses/:id` | expenses | None | P1 |
| `POST /api/shifts/open` | shifts | None | P1 |
| `POST /api/shifts/:id/close` | shifts | None | P1 — cash reconciliation |
| `POST /api/staff` | staff, tenants, audit | None | P1 |
| `PATCH /api/staff/:id` | staff, tenants, audit | None | P1 — access-control mutation |
| `DELETE /api/staff/:id` | staff, tenants, audit | None | P1 — access-control mutation |
| `PATCH /api/platform` | platformConfig, audit | None | P1 — platform policy |
| `POST /api/rental-invoices` | rentalInvoices, tenants, audit | None | P1 — billing |
| `PATCH /api/rental-invoices/:id/verify` | rentalInvoices, tenants, audit | None | P0 — payment verification / subscription renewal |
| `POST /api/platform/reset-demo` | Replaces operational demo state and writes audit | None | P0 — destructive reset |

## Idempotency findings

Only the two most financially sensitive endpoints currently expose durable request-level replay handling:

- Checkout: `checkoutRequestId`, tenant-scoped replay lookup/fingerprint, plus a live unique index on `akt_mm_orders(tenant_id, data->>'checkoutRequestId')`.
- Refund: UUIDv4 `idempotencyKey`, request fingerprint, and a persisted replay receipt.

No durable operation key was identified in the reviewed route code for stock ledger entries, manual stock adjustments, customer credit repayments/adjustments, expenses, shift opening/closing, inventory approval review, invoice verification, or backup restores. These must receive operation IDs in the future local outbox contract before offline retry is enabled.

## Phase 1 implementation order

1. **P0 financial/inventory mutations:** checkout, refund, stock adjustment, item ledger, credit, expense, shift close, invoice verification, inventory approval review.
2. **P1 business operations:** product/customer/staff/tenant/branch changes, shift open, order status, billing and restore workflows.
3. **P2 lower-risk state:** held tickets, tables, app settings, plan catalog reads/writes, auth audit and cosmetic settings.
4. Remove mutation from `GET /api/tenants/:id/locations`; default branch creation must be an explicit write path or a controlled migration.

## Required design boundary

Do not make the current JSON snapshot path “offline” by simply allowing 503 responses to become success. Before offline success is permitted:

- Local operational state must be a transactional SQLite source of truth (current inspected server path is JSON, not SQLite).
- Each business mutation must commit its state change and durable outbox operation atomically.
- Outbox operations need stable IDs, tenant/device binding, canonical payload hashes, sequence ordering, retry state, and cloud receipts.
- Cloud ingestion must be idempotent and atomic with its receipt.
- Restart must recover pending operations before any cloud hydration; cloud must never overwrite unacknowledged local work.
- Full-snapshot prune must not be used to replay stale offline device state.
- Device identity and existing device authorization/recovery gates must remain enforced.

## Review boundaries

- This is source inventory and design documentation only.
- No runtime code was changed by this inventory.
- No SQL/RPC was executed against Supabase.
- No customer row content was read or modified.
- Do not enable offline success or deploy until the P0 integration tests and restart/reconnect rehearsal pass.
