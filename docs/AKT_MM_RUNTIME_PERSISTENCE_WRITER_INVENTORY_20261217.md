# Akt_MM Runtime Persistence and Writer Architecture Inventory — 2026-12-17

Status: READ-ONLY SOURCE REVIEW — NO RUNTIME CHANGES

Repository: `aungkhaingtun999/akt-mm-pos-v4`
Reviewed ref: `main`
Primary source: `server.ts`
Supporting sources:
- `package.json`
- `server/supabase-store.ts`
- `server/sqlite-stock-store.ts`

Source SHAs reviewed:
- `server.ts`: `8e7729c3f4c5bed0f6ba7a797da967438e3be52a`
- `package.json`: `e6abd536fba45bc350f2ffa21d3a75c2ffba0bb5`
- `server/supabase-store.ts`: `c93d21acf5e661584d7bee6ccd3faec2c78e8f27`
- `server/sqlite-stock-store.ts`: `eb21c72f0f9abdaa90caca6db71489935c04f799`

## 1. Executive finding

The reviewed `main` runtime is still JSON-file-backed for the main POS state. It is not yet an SQLite operational runtime.

The primary live state path in `server.ts` is:
- `.data/kala-pos-db.json` (path derived from `DATA_DIR`);
- `app-settings.json` for app name;
- `backups/` for JSON backups.

The `server/sqlite-stock-store.ts` file is an isolated SQLite stock-store foundation. Its own comments say it does not import legacy JSON balances or switch application routes. It is not evidence that the whole POS runtime has migrated to SQLite.

## 2. Runtime path and configuration

In `server.ts`:
- `PRODUCTION_DATA_DIR` resolves to `.data`.
- `DATA_DIR` can be overridden by `AKT_MM_POS_DATA_DIR`; in test mode the default is `.data-mc10-test`.
- Test mode checks that its data directory is outside production `.data`.
- Main database filename remains `kala-pos-db.json`.
- App settings are in `app-settings.json`.
- Backup directory is `backups`.
- Automatic backup retention is 30 files; the backup interval constant is 24 hours.
- `package.json` starts the service with `tsx server.ts`; build is Vite frontend build and typecheck is `tsc --noEmit`.

## 3. Main JSON read/write entry points

### Read / hydrate
`ensureDb()`:
- creates `DATA_DIR` if absent;
- creates a seeded JSON DB if the DB file does not exist;
- reads the JSON file and parses it;
- applies compatibility/default-field transformations;
- if marked dirty, writes the transformed DB directly with `writeFileSync(DB_FILE, ...)`;
- on parse/read failure, attempts to copy the original to a timestamped `.corrupt-...` path and throws rather than silently replacing it with seed data.

This is an important existing data-protection behavior. However, the dirty migration write is a direct file write, not part of a cross-process maintenance gate or durable journal protocol.

### Main save
`writeLocalDatabaseMirror(db)`:
- creates the data directory;
- writes serialized JSON to a fixed `${DB_FILE}.tmp` path using `writeFileSync`;
- parses the temporary file as a syntax check;
- renames the temporary file to the live DB path.

`saveDb(db)` calls the local mirror writer first, then schedules Supabase persistence.

This is an atomic-replacement style pattern at the application level, but the inspected code does not establish cross-process serialization, exclusive temporary-file creation, fsync/directory durability, collision handling, or crash-recovery journaling.

### Other local writes
The reviewed source includes direct writes for:
- first-time seeded database creation;
- compatibility migration of the JSON DB in `ensureDb()`;
- app settings through a fixed `app-settings.json.tmp` then rename;
- automatic JSON backup temp write and rename;
- tenant restore safety backup temp write and rename;
- full restore safety copy, restore temp write, and rename;
- corruption quarantine copy.

The current save path therefore has more than one writer entry point; a future maintenance gate must cover startup hydration/migration, ordinary request writes, restore endpoints, backup jobs, settings, and all helper processes.

## 4. Supabase synchronization and data ownership risk

`initializeSupabaseDatabase()` runs during startup before the HTTP listener accepts requests.

When Supabase is configured and `supabaseStore.load()` returns a state, the code calls:
- `writeLocalDatabaseMirror(loaded.state)`;
- `writeAppSettings(loaded.appName)`.

Therefore, in the current `main` source, a loaded cloud snapshot is written into the local JSON operational file during startup. This behavior conflicts with the intended future invariant that newer committed local business data must not be overwritten by a cloud snapshot. It must be redesigned and tested before claiming the intended offline-first ownership model is implemented.

When the cloud has no state, bootstrap is permitted only when `AKT_MM_POS_SUPABASE_BOOTSTRAP` is explicitly `local` or `seed`. The local mode requires an existing DB file; seed mode creates initial data.

### Supabase store behavior
`server/supabase-store.ts`:
- exposes `load()` and `save()` via RPCs `akt_mm_load_state` and `akt_mm_save_state`;
- keeps an in-memory revision counter;
- serializes writes through an in-process Promise queue;
- sends expected revision to the save RPC;
- enters fail-closed state after a write failure until service restart/reload.

This queue is per Node process instance. It does not coordinate multiple Render instances/processes or local application processes by itself. The database revision check may provide a separate cloud concurrency guard, but does not serialize local JSON file writes.

## 5. SQLite stock foundation boundary

`server/sqlite-stock-store.ts`:
- defines SQLite tables for branch stock balances, stock movements, and idempotency receipts;
- applies stock delta in a `BEGIN IMMEDIATE` transaction;
- commits balance, immutable movement, and idempotency receipt together;
- requires callers to validate authenticated tenant/location/product ownership.

The file's own documentation explicitly describes this as an additive schema foundation that does not import legacy JSON balances or switch application routes. It is not a general POS database connection manager, process-wide maintenance gate, backup/restore system, or whole-app SQLite migration.

## 6. Background work and process lifecycle

The reviewed `server.ts` starts automatic backup after the HTTP listener begins accepting requests:
- performs an initial automatic backup;
- schedules another check with `setInterval` every hour;
- `runAutomaticBackup()` itself skips creating a backup if the latest is newer than the 24-hour interval;
- removes automatic backups beyond the retention count of 30.

The source review found one `setInterval` call in `server.ts`. It did not identify a database-writer queue or a shared maintenance coordinator around the timer and request handlers.

The reviewed end of `startServer()` awaits Supabase initialization, calls `ensureDb()`, then listens. The inspected startup tail did not show a coordinated shutdown/drain handler for the HTTP server, database writers, backup timer, or Supabase pending writes. A complete lifecycle review should inspect the rest of the current process/runtime and deployment behavior before designing shutdown semantics.

## 7. Restore endpoints observed

### Tenant-scoped restore
The tenant restore handler:
- builds a new in-memory DB snapshot;
- creates a tenant-scoped pre-restore safety JSON file;
- replaces tenant-scoped collections in the in-memory state;
- records audit;
- calls `saveDb(nextDb)`.

It does not use the future restore journal or a cross-process maintenance gate in the reviewed code.

### Full application restore
`POST /api/backup/restore`:
- requires Super Admin and exact typed confirmation text;
- requires a reason;
- validates backup format/version, required collections, and SHA-256;
- preserves current Super Admin security fields when preparing restored platform configuration;
- copies the current DB file to a pre-restore safety file;
- writes a fixed `.restore.tmp` file, parses it, and renames it over the live JSON DB;
- writes app settings if supplied;
- calls `persistRestoredDatabase(ensureDb())`.

The handler contains useful authorization and validation checks, but the inspected sequence does not establish exclusive maintenance ownership, stop concurrent writers, durable journal states, post-promotion semantic reconciliation, or rollback if a later step fails. The safety copy is a direct file copy; this inventory does not prove it is a transactionally consistent snapshot if another process is writing.

This is a source observation, not a recommendation to run or modify the endpoint. Do not test it against production/customer data as part of this review.

## 8. Writer inventory — preliminary

Potential mutation sources identified:
1. Request handlers calling `saveDb(db)` (50 textual occurrences in the reviewed `server.ts`, including the function definition; exact call sites should be mechanically enumerated in a dedicated follow-up).
2. Direct startup creation/migration writes in `ensureDb()`.
3. Startup cloud hydration writes in `initializeSupabaseDatabase()`.
4. Tenant restore and full restore endpoints.
5. App settings writes.
6. Automatic backup timer and initial backup.
7. Any future worker/process or deployment replica sharing the same `DATA_DIR`.

The count is a text-search count, not a count of distinct API routes or proof every route has been exhaustively classified. Route-level inventory remains pending.

## 9. Readiness gaps revealed by the inventory

### P0 — Cloud hydration can replace local JSON state
Current startup loads cloud state and writes it to local JSON. This must be resolved before offline-first local ownership can be claimed and before SQLite migration is integrated.

### P0 — No unified writer/maintenance gate visible in reviewed paths
The current main JSON writer, direct startup writes, restore endpoints, settings, and automatic backup do not visibly share one maintenance gate. A future SQLite gate must not be designed only around stock-store calls.

### P0 — Restore has no durable external journal in the reviewed runtime
The existing restore route is not the proposed crash-recoverable restore engine. It has no persisted state machine or startup reconciliation.

### P1 — Fixed temp names and concurrent writers
The main JSON mirror and settings use fixed temp paths. Concurrent processes or overlapping operations may contend for the same temporary path. The inspected code does not show an exclusive per-attempt temp allocation or process-level file coordination.

### P1 — Backup and restore lifecycle
The automatic backup timer, request handlers, restore operations, and process shutdown need a coordinated quiescence contract. Current source does not show one.

### P1 — Cloud write queue is process-local
Supabase's Promise queue serializes writes within one store instance only. Multi-process and multi-instance behavior requires independent database-side concurrency guarantees and local coordination.

## 10. Safe next steps

1. Create a route-level, read-only inventory of every `saveDb` call and the handler's authorization/tenant/branch scope.
2. Inventory all direct filesystem writes and all paths that call `ensureDb()` in a mutation context.
3. Review Render deployment topology and whether more than one process/instance can share or mutate the same logical state. Do not change production settings.
4. Define the future writer coordinator boundary only after the full route and background-job inventory is complete.
5. Separately design a safe change to cloud startup hydration so cloud state cannot blindly overwrite newer local business data.
6. Keep all implementation work on isolated branches with synthetic fixtures; no runtime changes in this inventory.

## 11. Explicit non-actions

This review did not:
- edit `server.ts` or any runtime source;
- call Supabase RPCs or run SQL;
- access or change Render environment variables or production data;
- run backup/restore against a real database;
- change customer records;
- merge or deploy;
- create paid resources.

The source snapshot reviewed is `main` at the SHAs listed above. A future review must re-fetch source if `main` changes.
