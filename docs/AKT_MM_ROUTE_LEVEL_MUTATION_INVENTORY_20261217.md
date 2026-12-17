# Akt_MM Route-Level Mutation Inventory — 2026-12-17

Status: READ-ONLY SOURCE REVIEW. No code or production data changed.
Reviewed branch/ref: `main`
Reviewed `server.ts` SHA: `8e7729c3f4c5bed0f6ba7a797da967438e3be52a`

## 1. Scope and counting

A source scan found 50 textual occurrences of `saveDb(` in `server.ts`: one function definition and 49 call sites. Those 49 call sites map to the routes listed below. One endpoint (`POST /api/auth/change-password`) has two save paths for different account types. The inventory is a route-level locator, not a completed security certification: each handler's full authorization, tenant/branch scope, validation, audit, and concurrency behavior still requires dedicated review and tests.

## 2. Routes that persist main JSON state

### Authentication and account security
- `POST /api/auth/setup-super-admin`
- `POST /api/auth/super-admin/2fa/recover`
- `POST /api/auth/super-admin/2fa/enroll/confirm`
- `POST /api/auth/super-admin/2fa/verify`
- `POST /api/auth/update-super-admin-profile`
- `POST /api/auth/change-password` (two save branches: Super Admin and staff)

### Tenant, subscription, branch and platform administration
- `POST /api/plans`
- `PATCH /api/plans/:tier`
- `POST /api/plans/:tier/deactivate`
- `GET /api/tenants/:id/locations` (conditional save; see finding below)
- `POST /api/tenants/:id/locations`
- `PATCH /api/tenants/:id/locations/:locationId`
- `POST /api/tenants`
- `PATCH /api/tenants/:id`
- `DELETE /api/tenants/:id`
- `PATCH /api/platform`
- `POST /api/platform/reset-demo`

### Inventory, catalog and approvals
- `POST /api/inventory-approvals`
- `POST /api/inventory-approvals/:id/review`
- `POST /api/products`
- `POST /api/products/bulk`
- `PATCH /api/products/:id`
- `DELETE /api/products/:id`
- `PATCH /api/products/:id/stock`
- `POST /api/products/:id/ledger`

### Sales, refunds and front-of-house
- `POST /api/orders`
- `POST /api/orders/:id/refund`
- `PATCH /api/orders/:id/status`
- `PATCH /api/tables/:id`
- `POST /api/tables`
- `DELETE /api/tables/:id`
- `POST /api/held-tickets`
- `DELETE /api/held-tickets/:id`

### Customers, credit, expenses and shifts
- `POST /api/customers`
- `PATCH /api/customers/:id`
- `POST /api/customers/:id/credit` (two save paths)
- `DELETE /api/customers/:id`
- `POST /api/expenses`
- `DELETE /api/expenses/:id`
- `POST /api/shifts/open`
- `POST /api/shifts/:id/close`

### Staff and rental invoices
- `POST /api/staff`
- `PATCH /api/staff/:id`
- `DELETE /api/staff/:id`
- `POST /api/rental-invoices`
- `PATCH /api/rental-invoices/:id/verify`

### Restore
- `POST /api/tenant-backup/restore` calls `saveDb(nextDb)` after building a tenant-scoped restored state and a pre-restore safety file.
- `POST /api/backup/restore` uses `persistRestoredDatabase(ensureDb())`, not `saveDb`; it remains a separate direct filesystem replacement path and must be covered by the same future maintenance coordination contract.

## 3. Findings requiring follow-up

### F-01 — Read endpoint can write business state
`GET /api/tenants/:id/locations` calls `ensureTenantLocations(db, tenant.id)`; if that helper creates/reactivates a default Main Branch, the GET handler calls `saveDb(db)`. A read request can therefore mutate and persist tenant branch configuration. This may be intentional lazy initialization, but it is a hidden write path and needs an explicit decision before the future SQLite transaction boundary is designed.

### F-02 — Multiple distinct persistence paths
The runtime has ordinary `saveDb`, restored-state `persistRestoredDatabase`, direct app-settings writes, startup `ensureDb` creation/compatibility writes, Supabase startup hydration writes, and automatic backup writes. A future writer coordinator must cover all of them rather than only the POS order or stock APIs.

### F-03 — Route-level tenant/branch and permission audit remains incomplete
The route list alone does not prove that every mutation validates the active branch, prevents cross-tenant references, applies Maker–Checker correctly, or records an immutable audit event. These checks must be assessed per domain with focused tests; do not infer safety merely because a route calls `requireAuth` or `saveDb`.

### F-04 — Financial and inventory critical paths need priority
The next detailed review should start with:
1. `POST /api/orders` — checkout atomicity, stock decrement, payment split, cashier attribution, idempotency.
2. `POST /api/orders/:id/refund` — refund idempotency, reversal integrity, stock/cost restoration, authorization.
3. `PATCH /api/products/:id/stock`, `POST /api/products/:id/ledger`, and inventory approval review — immutable movement and Maker–Checker boundaries.
4. `POST /api/customers/:id/credit` and expense create/delete — ledger balance and audit integrity.
5. shift open/close — cashier ownership, duplicate open shifts, reconciliation.

This priority is a review order, not a claim that defects exist in every listed route.

## 4. Suggested review matrix for each mutation

For each handler, record:
- authenticated role and permission checks;
- tenant ownership check for every referenced object;
- active branch/location validation where applicable;
- Maker/Checker separation and approval snapshot/version checks;
- request idempotency and replay behavior;
- financial values and quantity precision;
- audit event content and immutability;
- atomicity across all affected records;
- failure behavior if local persistence succeeds but cloud persistence fails, or vice versa;
- concurrent request/process behavior.

## 5. Safe next step

Continue with a read-only, domain-focused audit of checkout and refund handlers first. Trace every mutated object and helper call, then map current tests to each invariant. Do not edit runtime code until the writer inventory and failure semantics are complete. Use synthetic test fixtures only.

## 6. Explicit non-actions

No SQL/RPC, Supabase writes, Render changes, customer data access, production restore, code edits to runtime, merge, or deployment were performed for this inventory.
