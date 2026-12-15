# Local SQLite Driver Evaluation — 2026-12-15

## Current repository facts

- `package.json` currently has no SQLite driver dependency.
- The current server implementation uses a JSON file at `.data/kala-pos-db.json`; it is not SQLite.
- TypeScript uses `@types/node ^22.14.0`.
- Runtime target and packaging must be checked on the actual customer Windows Installer and Portable ZIP paths before selecting a driver.

## Candidate A — Node built-in `node:sqlite`

Advantages:
- No third-party native addon dependency.
- SQLite support is built into Node.
- `DatabaseSync` provides direct transaction control and a file-backed SQLite database.
- Avoids downloading or compiling a separate native SQLite package.

Risks / gates:
- Official Node documentation records `node:sqlite` as a release candidate beginning with Node v24.15.0; it remains a pre-stable API.
- All supported installed runtimes must be pinned to a tested Node release that includes the required API.
- The Node runtime bundled or required by both Windows Installer and Portable ZIP must match that minimum.
- `DatabaseSync` APIs are synchronous; transactions must remain short and must not perform network work while a SQLite transaction is open.
- Verify TypeScript declaration compatibility with the repository's current `@types/node` version and the exact runtime binary.

Official reference: https://nodejs.org/download/release/v24.20.0/docs/api/sqlite.html

## Candidate B — `better-sqlite3`

Advantages:
- Mature synchronous SQLite API and explicit transaction support.
- Widely used in Node applications.

Risks / gates:
- Native addon compatibility must be verified for every Windows architecture and Node ABI used by the installer/portable runtime.
- Build, packaging, antivirus scanning, and upgrade/rollback behavior need dedicated tests.
- A prebuilt binary must not be assumed available for every target.

## Candidate C — `sql.js` (WASM)

Advantages:
- Avoids native Node addon ABI issues.
- Can run in environments where native addons are difficult to package.

Risks / gates:
- Durable file persistence requires exporting the database image; do not treat in-memory state as committed.
- Whole-database export/write on each transaction may create avoidable I/O for larger databases.
- Crash durability, backup, restore, and multi-process locking need explicit validation.

## Decision

No driver is selected in this change. Do not add a runtime dependency or replace JSON persistence until the POC is run against the actual supported Windows runtime and packaging paths.

Preferred evaluation order:
1. Test built-in `node:sqlite` first because the target runtime is Node 24.x and this avoids a native addon dependency, but treat the release-candidate status as a production gate.
2. Compare `better-sqlite3` only if the built-in module's API stability, types, or packaging requirements are unacceptable.
3. Keep `sql.js` as a fallback only if native runtime support becomes a blocker and its durable export cost is acceptable.

## Required proof-of-concept gates

- Open/create DB under the exact app data directory without touching the existing JSON DB.
- Enable and verify foreign keys, WAL mode, and a deliberate synchronous durability setting.
- Commit state mutation + outbox row in one transaction; force an exception and prove both roll back.
- Kill the process after commit, restart, and verify the operation and outbox row survive.
- Verify concurrent requests are serialized safely and do not duplicate sequence numbers.
- Back up using SQLite's online backup mechanism or a safe checkpoint/close procedure; restore into a separate test path and verify integrity.
- Test disk-full, locked database, corrupted database, and permission failures without falling back to seed data.
- Run on every supported Windows architecture and on both Installer and Portable ZIP builds.
- Keep the existing JSON database untouched during the POC; migration must be a separate, reversible phase.

## Architecture requirement

SQLite is the local operational source of truth. Supabase is the remote synchronization target, not a prerequisite for accepting a locally committed sale. Each operation and its outbox receipt must be committed atomically in SQLite. Network I/O must happen after the local transaction commits.

No runtime code or dependencies were changed as part of this evaluation.
