# POS Runtime Persistence Cutover — Read-only Architecture Audit

Date: 2026-12-19
Repository: `aungkhaingtun999/akt-mm-pos-v4`
Branch: `feature/staff-signin-id-preservation-20261219`
Scope: source inspection only. No runtime, database, environment, or deployment changes.

## Executive finding

The current application is **not yet SQLite-operational-source-of-truth / Offline-First**. The new SQLite foundation and versioned snapshot adapter are isolated prototypes and are not imported by `server.ts`.

Do not connect the current SQLite snapshot adapter to the runtime as a quick persistence swap. It stores the entire `PosDatabase` as one JSON payload and does not provide normalized domain tables, row-level transactional invariants, or an implemented synchronization outbox.

## Verified current runtime behavior

Source inspected: `server.ts` on this branch (read-only).

1. Runtime data directory is selected from `AKT_MM_POS_DATA_DIR` or defaults to `.data`.
2. The active local operational file is `kala-pos-db.json`.
3. `ensureDb()` reads and normalizes the legacy JSON database, and can write normalized content back to the same JSON path.
4. `writeLocalDatabaseMirror()` writes the entire in-memory `PosDatabase` to a temporary JSON file and renames it over the active JSON file.
5. `saveDb()` writes the local JSON mirror and then schedules a Supabase whole-state snapshot save.
6. `initializeSupabaseDatabase()` loads the Supabase state at startup. If a state exists, it writes that cloud state into the local JSON mirror and returns.
7. Startup calls `initializeSupabaseDatabase()` before `ensureDb()`. Therefore, when a cloud snapshot exists, it is currently used to overwrite the local JSON mirror before the app starts serving requests.
8. If Supabase is empty, bootstrap behavior depends on `AKT_MM_POS_SUPABASE_BOOTSTRAP` (`local` or `seed`); this is existing behavior and must not be used to import legacy data into the new clean SQLite database.

Counts from a static scan of the current `server.ts` source:
- `saveDb(` occurrences: 51 total, including the function declaration (50 call sites).
- Direct `db.<collection>.(push|unshift|splice|pop|shift)(...)` occurrences: 44.
- The source also contains many object/field mutations that are not captured by this simple count.

These counts indicate that replacing only `saveDb()` or changing a startup flag is insufficient. Mutation boundaries and transaction grouping must be mapped before a runtime adapter can safely replace JSON persistence.

## Current SQLite prototype boundaries

### `server/pos-sqlite-foundation.ts`
- Creates a new SQLite file only at a separate, explicitly supplied path.
- Refuses the configured application data directory, production `.data`, existing files, and legacy JSON filenames.
- Uses Node 24 `node:sqlite`, WAL, synchronous FULL, foreign keys and busy timeout.
- Creates metadata, one `pos_state` row and an `operational_outbox` table.
- Does not create POS domain tables or connect to the app runtime.

### `server/pos-sqlite-state-store.ts`
- Saves the complete existing `PosDatabase` as one versioned JSON payload in `pos_state`.
- Uses revision checks and an immediate transaction to prevent stale snapshot overwrites.
- It is a transitional snapshot adapter only, not normalized relational storage.
- It currently does not emit transactional business events to `operational_outbox`.

### Staff offline cursor
- Uses a separate SQLite schema for signed offline serial leases and encrypted pending reservations.
- It is not imported into `server.ts`, and does not create a StaffMember or authenticate a staff account.
- It reserves numeric serials only. Final 10-character ID composition remains gated on explicit approval of the check-digit formula.

## Blocking design decisions before runtime integration

1. **Fresh database bootstrap:** use a new test-only SQLite path and create an empty schema. Do not read, import, reconcile, or seed from old JSON/SQLite application backups or Supabase operational snapshots.
2. **Domain schema:** map the live `PosDatabase` entities to relational tables and define primary keys, tenant-scoped uniqueness, foreign keys, indexes, and delete/update rules. Avoid using a single whole-state JSON payload as the final operational store.
3. **Transaction boundaries:** group each business action (checkout, refund, inventory receipt/adjustment, shift open/close, maker-checker approval, staff create/update) into atomic transactions. Inventory and financial ledger writes must commit or roll back together.
4. **Mutation migration:** replace direct in-memory mutations with explicit repository/service operations. A write-through JSON mirror is not an acceptable dual-write safety mechanism.
5. **Sync design:** write outbox events in the same SQLite transaction as the business mutation. Add idempotent delivery, server receipts, retry/backoff, conflict quarantine, and payload allowlists. Never sync password hashes, tokens, secrets, or device private keys.
6. **Startup authority:** the SQLite database must be authoritative. Supabase must never overwrite it at startup. Cloud bootstrap/import must be disabled for the clean-slate database.
7. **Multi-process / hosting:** confirm persistent disk, single-writer topology, backup/restore, restart durability and deployment behavior before any hosted use. WAL does not make a SQLite file safe as a multi-instance shared database.
8. **Authentication separation:** preserve immutable internal staff IDs, existing user IDs, password hashes, sessions, and audit history. Staff Sign-In ID remains an additional identifier; App Owner and Super Admin login/MFA remain separate.
9. **Cutover controls:** isolate the new runtime behind test-only configuration; require fresh verified backups and a separate explicit approval before any live data path, Render environment, deployment, or production change.

## Recommended next implementation sequence

1. Build and test normalized SQLite domain schema in a new isolated test-only database path.
2. Add repository interfaces and contract tests without changing `server.ts`.
3. Migrate one vertical workflow at a time, beginning with a low-risk read path, then staff identity, inventory, checkout, refund and shifts with transaction-level tests.
4. Add a transactional outbox only after business writes are transactional.
5. Add a test-only runtime entry point and prove restart, rollback, concurrent requests, offline operation, sync replay, and backup restore.
6. Only after all gates pass, prepare a separate cutover proposal. No live cutover is authorized by this audit.

## Safety status

- No SQL/RPC executed.
- No Neon, Supabase, Render, production database, or environment variables modified.
- No current JSON/SQLite backup read into or copied to a new database.
- No staff login, internal user ID, password hash, session, or audit data changed.
- No PR, merge, or deployment performed.
