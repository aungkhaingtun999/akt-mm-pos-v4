# One-time Legacy Stock SQLite Migration Executor

Status: isolated implementation proposal. This module is not wired into application startup, customer routes, checkout, refund, or an operator UI.

## What it does

`migrateLegacyStockToSqlite()` accepts an already-loaded legacy `PosDatabase`, an already-open local SQLite `DatabaseSync`, the SHA-256 of the independently verified source backup/file, and a completion timestamp.

Before opening a write transaction it:
- re-runs `buildLegacyStockPreflightReport()` against the supplied in-memory source;
- requires `READY_FOR_REVIEW`, zero blockers, and every source variant validated;
- re-derives tenant/location/product/variant/quantity rows and reconciles row count and total quantity with the preflight report;
- validates the source file digest and timestamp.

Inside one `BEGIN IMMEDIATE` transaction it:
- creates one singleton `legacy_stock_migration_receipt` guard;
- refuses a second, different migration source;
- refuses any existing balance or movement for a source key when no matching receipt exists;
- inserts one branch balance per source variant (including zero balances);
- inserts immutable `opening_stock` movements for positive opening quantities (zero quantities cannot be movements because the stock ledger requires a non-zero delta);
- inserts the receipt in the same transaction as the balances and movements.

An exact retry (same migration version, source-file SHA-256, and logical fingerprint) returns the stored receipt with `replayed: true`. A different source is rejected. A partial failure rolls back every inserted balance, movement, and receipt.

## Important source-backup contract

This function does **not** read, copy, or verify the legacy JSON file. Before any real invocation, a separate operator workflow must:
1. stop or otherwise safely quiesce writes to the source database;
2. create a byte-for-byte backup of the selected JSON file;
3. independently verify the backup SHA-256 equals the source file SHA-256;
4. load the exact same source snapshot into `PosDatabase`;
5. pass that verified digest to this function.

The function records the supplied digest but cannot prove that the caller performed the backup. Do not call it on customer data until that backup-and-quiescence workflow exists and has been reviewed.

## Current safety boundary

- The module has no filesystem access and does not modify the source JSON.
- No `server.ts` startup or route wiring.
- No checkout/refund/stock mutation route changes.
- No Supabase/cloud PostgreSQL writes, SQL/RPC, deployment, or production activation.
- The SQLite transaction protects one local database file only; it is not distributed multi-device coordination.
- The helper creates the receipt table on the supplied SQLite connection. Use a disposable test database for tests.
- A successful synthetic test is not evidence that a real customer source has passed preflight or that a real backup has been verified.

## Verification

Run the focused test with the repository's Node test setup:

```powershell
node --experimental-strip-types --test tests/legacy-stock-migration.test.ts
```

Then run the normal typecheck, production build, and full test suite in CI. Do not merge or activate this PR without separate explicit approval.
