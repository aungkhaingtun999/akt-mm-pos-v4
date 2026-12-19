# Staff Sign-In ID — Clean-Slate SQLite Plan

Date: 2026-12-19  
Repository: `aungkhaingtun999/akt-mm-pos-v4`  
Working branch: `feature/staff-signin-id-preservation-20261219`  
Status: **Planning and isolated implementation only — no live persistence cutover**

## 1. User decision

The POS is still in the test stage. **Do not import, migrate, reconcile, or spend time validating old application database backups.** The new SQLite database will be initialized cleanly for the current test-stage application.

The only backup priority is preserving the **current state before further work**. This does not mean importing old application databases into the new SQLite database.

## 2. Current-state backups completed

### Source code
- Repository: `aungkhaingtun999/akt-mm-pos-v4`
- Preserved commit: `d611d9a8dfb7b0dcda098614e8afbadd9f12e164`
- Backup branch: `backup/staff-signin-preservation-20261219`
- Backup branch points to the preserved commit above.

### Neon staging database
- Project: `akt-mm-pos-staging`
- Project ID: `autumn-tree-18047789`
- Source branch: `main` (`br-little-bird-bixs9x31`)
- Manual snapshot: `akt-mm-staging-main-backup-20261219`
- Snapshot ID: `snap-dry-frog-bi97rgxy`
- Snapshot LSN: `0/1C08C60`
- Snapshot creation was confirmed by listing snapshots after creation.

No production database, Render service, or live authentication flow was changed. The snapshot has not been restored or promoted. No claim is made that an application-file backup or Render disk backup was created by these two actions.

## 3. Verified application architecture

The current runtime still uses:
- `.data/kala-pos-db.json` (or `AKT_MM_POS_DATA_DIR`) for local JSON state;
- `SupabaseStateStore` for cloud snapshot load/save;
- startup code that can load a cloud snapshot and write it over the local JSON mirror;
- `saveDb()` and many direct mutable `PosDatabase` call sites.

The existing `server/sqlite-stock-store.ts` is an isolated stock-table module. It is not the app-wide POS database and is not imported by `server.ts`. The package currently has no third-party SQLite dependency; Node 24 built-in `node:sqlite` is the candidate to evaluate.

Consequently, do not call the app Offline-First or SQLite-authoritative until the whole operational path has been moved and verified.

## 4. Clean-slate SQLite target

Create a fresh test-stage SQLite database from the current application schema and approved seed/bootstrap rules only.

- Do not read from, import from, merge with, or reconcile old JSON/SQLite application backups.
- Do not auto-load a Supabase operational snapshot into the new SQLite database.
- Do not silently copy legacy staff, orders, inventory, shifts, sessions, or audit data.
- Preserve the current source-code backup and Neon staging snapshot as recovery points, not as import sources.
- Make fresh database creation explicit and idempotent; refuse accidental overwrite of an existing database file.
- Keep the initial SQLite database isolated from live routes until schema, restart, transaction, backup/restore, and regression tests pass.
- Keep local SQLite as the intended operational source of truth. Supabase is for global coordination and synchronization, not a replacement operational snapshot.
- Store passwords and local session/security state only in the local operational store; never put secrets or password hashes in the sync outbox.

## 5. Implementation phases

### Phase A — SQLite runtime compatibility and design
1. Confirm the actual Node runtime supports `node:sqlite` in the target test/development environment.
2. Define one lifecycle-managed SQLite connection and explicit file path configuration.
3. Set and verify foreign keys, WAL mode, busy timeout, and a deliberate durability policy.
4. Define schema versioning and migration checksums.
5. Map the current `PosDatabase` collections to fresh relational tables or a versioned state payload. Choose one consistent initial model; do not create a half-migrated dual source of truth.
6. Keep this work isolated from production routes.

### Phase B — Fresh database bootstrap
1. Create an empty SQLite database at a new test-only path.
2. Apply schema migrations transactionally.
3. Insert only approved baseline/system seed data; no customer or historical database imports.
4. Verify schema version, indexes, constraints, foreign keys, and expected empty operational collections.
5. Refuse an existing destination unless an explicit, separately approved test reset procedure is used.

### Phase C — Repository adapter
1. Implement typed read/write/transaction APIs against SQLite.
2. Use real SQLite transactions for coupled business mutations.
3. Add revision checks or normalized transactional writes to prevent stale in-memory snapshots overwriting newer data.
4. Add an append-only transactional outbox for coordination events; exclude passwords, raw secrets, and device private keys.
5. Keep live routes unconnected until adapter contract tests pass.

### Phase D — Critical workflow implementation
Prioritize staff creation/authentication, inventory movements, checkout, refunds, shifts, audit, and maker-checker workflows. Preserve tenant isolation, permissions, idempotency, and rollback semantics. Keep App Owner / Super Admin login and MFA separate from Staff login.

### Phase E — hosting and durability gate
Before any production or hosted cutover, verify:
- Render persistent disk attachment and mount path;
- `AKT_MM_POS_DATA_DIR` points to the durable mount;
- single-instance versus multi-instance write topology;
- restart/deploy/scale durability;
- independent backup export and restore.

A single local SQLite file is not a shared multi-writer database. Without persistent storage, a container-local SQLite file is not an acceptable production source of truth.

### Phase F — explicit cutover (separate approval required)
No production cutover, Render disk changes, deployment, SQL/RPC, or live authentication integration without separate explicit approval. Before cutover, create a fresh backup of the then-current test/live state, verify it, and test restoration. The historical application backups remain excluded from the new database.

## 6. Staff Sign-In ID requirements retained

- 10 characters: 3 phonetic letters + 1 discriminator letter + 5-digit serial + 1 numeric check digit.
- Serial numbers are allocated by an authoritative allocator; never use local timestamps, randomness, or uncoordinated counters.
- Offline registration requires a previously issued signed, device-bound lease with unused reserved serials.
- Never reuse serials, including unused or revoked lease slots.
- The user has not approved the exact check-digit algorithm. Validate only the ID structure until that formula is explicitly approved.
- Sign-In ID must not replace the immutable internal StaffMember ID.
- Existing email/password login remains supported. Sign-In ID login is an alternative staff identifier only after separate integration approval.
- Do not change App Owner / Super Admin login or MFA while implementing Staff login.

## 7. Required test gates

| Gate | Minimum evidence |
|---|---|
| Fresh bootstrap | New empty DB, schema version, constraints and seed checks |
| Durability | Process restart, crash recovery, WAL checkpoint and restore rehearsal |
| Transaction safety | Failure injection proves all related writes roll back |
| Concurrency | Concurrent staff and inventory writes; no lost updates |
| Backup | SQLite online backup/export and restore to a separate test path |
| Offline | Lease exhaustion, expiry, revocation, device mismatch, replay and clock rollback |
| Serial namespace | Online allocator cannot claim a serial reserved by an offline lease |
| Auth | Email compatibility, Sign-In ID alternative, tenant isolation, lockout, disabled account |
| Security | No secrets/password hashes in logs or outbox |
| Regression | POS, sales, refunds, inventory, shifts, maker-checker and owner MFA suites |

## 8. Immediate next work item

Proceed with a **fresh, isolated SQLite bootstrap and schema foundation**. Do not build a JSON-to-SQLite legacy migration/rehearsal tool. First verify Node 24 SQLite runtime compatibility, then implement a new-file-only bootstrap module and focused tests. Keep it unreferenced by live server routes.

No SQL/RPC has been run. No production files, Render settings, live login route, or production database have been changed.
