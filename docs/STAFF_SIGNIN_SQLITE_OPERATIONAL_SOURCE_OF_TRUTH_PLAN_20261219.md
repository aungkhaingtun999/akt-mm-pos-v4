# Staff Sign-In ID — SQLite Operational Source of Truth Plan

Date: 2026-12-19  
Repository: `aungkhaingtun999/akt-mm-pos-v4`  
Working branch: `feature/staff-signin-id-preservation-20261219`  
Status: **Architecture plan only — no runtime persistence changes authorized or applied**

## 1. Executive decision

The current application does **not** use SQLite as its operational database. The current runtime uses:

- `.data/kala-pos-db.json` (or `AKT_MM_POS_DATA_DIR`) as its local JSON database;
- `SupabaseStateStore` as a cloud snapshot store;
- `initializeSupabaseDatabase()` at startup, which loads cloud state and writes that state over the local JSON file when a cloud snapshot exists;
- `saveDb()`, which writes the local JSON mirror and then schedules a Supabase snapshot save.

Therefore, the current startup and persistence behavior conflicts with the intended Offline-First rule: **local SQLite must be the operational source of truth; Supabase must be coordination/sync infrastructure, not a source that silently overwrites local operational data.**

Do not switch the application to SQLite by changing only `ensureDb()` or `saveDb()`. The server currently has dozens of direct in-memory `PosDatabase` reads and mutations. A persistence cutover must preserve all route semantics, atomicity, audit behavior, and backup/recovery paths.

## 2. Verified current-state findings

| Area | Observed state | Consequence |
|---|---|---|
| Main POS state | `kala-pos-db.json` | JSON, not SQLite, is current local persistence |
| Startup | `initializeSupabaseDatabase()` calls `supabaseStore.load()` | Cloud snapshot can replace local JSON |
| Save path | `saveDb()` writes JSON then schedules cloud save | Cloud failure can block request responses; cloud is coupled to operational writes |
| Staff identity | `StaffMember` has id, tenantId, name, email, role, passwordHash, active, permissions, createdAt | No Sign-In ID field yet |
| Staff creation | `POST /api/staff` creates `stf_${Date.now()}`, hashes password, saves JSON/cloud | No authoritative serial allocation or offline-pending workflow |
| Staff login | `POST /api/auth/login` looks up email only | Sign-In ID login is not integrated |
| Login UI | `LoginScreen.tsx` submits email for staff; Super Admin has separate MFA flow | Keep the existing Super Admin / App Owner path untouched |
| Existing SQLite code | `server/sqlite-stock-store.ts` uses `node:sqlite` for isolated stock tables | This is not the app-wide POS database and is not imported by `server.ts` |
| Runtime | CI uses Node 24; package has no third-party SQLite dependency | Built-in `node:sqlite` is a possible implementation route, but runtime/hosting compatibility must be verified |

## 3. Non-negotiable safety invariants

1. Never delete, rename, or overwrite the only copy of the existing JSON database during migration.
2. Keep the JSON database and verified backups recoverable until cutover and rollback windows are formally closed.
3. Do not load a Supabase snapshot over an existing SQLite database at startup.
4. SQLite is authoritative for local Staff, Orders, Inventory, Shifts, Sessions, and Audit state.
5. Supabase coordinates globally unique Sign-In ID serial claims, approved prefix/discriminator mappings, device leases, and immutable offline-sync receipts. It must not replace local POS state.
6. A failed cloud sync must queue/retry safely; it must not silently discard a committed local transaction.
7. All local business mutations that require atomicity must use one SQLite connection and real SQLite transactions.
8. Preserve existing tenant isolation, authorization, maker-checker rules, audit trails, and idempotency.
9. Keep App Owner / Super Admin login and MFA separate from Staff login.
10. Existing email/password login remains supported. Sign-In ID is an alternative staff identifier only after its separate approval and test phase.
11. No serial reuse. An offline device can issue a Sign-In ID only from a valid, signed, device-bound, unexpired lease with an unused reserved serial.
12. Do not assume or enforce a check-digit algorithm until the user approves its exact formula.
13. No production migration, SQL/RPC execution, Render disk change, deployment, PR merge, or live authentication cutover without explicit approval.

## 4. Hosting gate — must be resolved before SQLite becomes authoritative

SQLite durability depends on the filesystem, not merely on using `node:sqlite`.

Before any cutover, inspect the actual Render service configuration and confirm:

- whether a persistent disk is attached;
- the exact mount path and whether `AKT_MM_POS_DATA_DIR` points inside it;
- whether the service runs more than one instance/replica;
- whether deploys, restarts, scale events, or region changes preserve that disk;
- whether backup export and restore are tested independently of the service disk.

If the service has no persistent disk, a SQLite file on the normal container filesystem is not an acceptable production source of truth. If multiple instances need to write concurrently, a single local SQLite file is not a shared multi-writer database. Do not silently fall back to Supabase snapshots and still call the design Offline-First.

## 5. Recommended migration sequence

### Phase A — contract and inventory (read-only)

- Enumerate every `ensureDb()`, `saveDb()`, `persistRestoredDatabase()`, backup/restore, import/export, and startup call site.
- Inventory all `PosDatabase` collections and every mutation path.
- Identify state that must remain local-only (password hashes, sessions, device private keys, pending encrypted reservations).
- Define a typed repository contract without changing production behavior.
- Decide whether the first SQLite cutover is the complete `PosDatabase` snapshot in a versioned payload table or normalized relational tables. Do not mix the two models accidentally.

### Phase B — isolated SQLite foundation

- Add a single lifecycle-managed SQLite connection owned by the server process.
- Enable and verify `PRAGMA foreign_keys = ON`, `journal_mode = WAL`, `busy_timeout`, and an explicit synchronous/durability policy.
- Create versioned schema migration metadata and checksums.
- Add an application-state schema with a versioned, validated payload as a compatibility bridge if full relational normalization is not yet ready.
- Add an append-only transactional outbox for cloud coordination events; do not store passwords, raw secrets, or device private keys in the outbox.
- Add tests for transaction rollback, process restart, corruption detection, backup consistency, idempotency, and concurrent requests.
- Keep this foundation unreferenced by live routes until tests pass.

### Phase C — safe JSON import rehearsal

- Open the JSON source read-only and validate its complete `PosDatabase` shape.
- Create a new SQLite database at a separate test path; never point the rehearsal at production `.data`.
- Import the complete state in one transaction with a recorded source SHA-256, schema version, import timestamp, and row/collection counts.
- Read the imported state back and compare canonicalized per-collection counts and hashes with the source.
- Test a second import and prove it is rejected or safely idempotent; it must not duplicate data.
- Verify password hashes and sensitive records are preserved byte-for-byte without printing them.
- Produce a restore rehearsal proving the original JSON source remains untouched.

### Phase D — repository adapter and parity

- Implement `loadState()`, `saveState()`, and transaction APIs against SQLite behind an adapter.
- Preserve the existing `PosDatabase` service contract initially to minimize route rewrites.
- Add a revision / optimistic concurrency guard inside SQLite for snapshot-style writes.
- Convert critical high-risk paths first: staff account changes, inventory movement, checkout, refund, shifts, audit.
- Do not allow an in-memory mutable snapshot to overwrite newer concurrent changes; use transaction boundaries and revision checks.
- Keep route-level tests and add adapter contract tests against both the old JSON test adapter and SQLite adapter.

### Phase E — explicit cutover (requires separate approval)

- Stop writes in a controlled maintenance window.
- Create and verify a fresh immutable JSON backup and SHA-256 manifest.
- Import final JSON state into SQLite and compare all collections.
- Start in SQLite-authoritative mode with Supabase snapshot loading disabled.
- Keep cloud snapshot export disabled for operational state until the new outbox/coordination design is tested.
- Run read-only smoke tests, then controlled write tests with a disposable tenant/database.
- Define rollback: stop writes, preserve the SQLite file, restore the verified JSON backup only if the rollback procedure proves no acknowledged writes will be lost.
- Do not deploy or cut over until hosting durability and rollback have been explicitly approved.

### Phase F — Supabase coordination only

- Remove full POS snapshot load/save from the normal operational write path after an approved transition.
- Use Supabase for authoritative global serial claims, prefix/discriminator approval, device lease issuance/revocation, and sync receipts.
- Use an outbox/inbox with stable request IDs, payload hashes, retries, and explicit reconciliation outcomes.
- Never release or reuse serials reserved by an offline lease, even if a lease is later revoked or unused.
- A sync receipt is evidence of an offline request; it does not by itself activate a staff account or alter historic order/cashier identities.

## 6. Staff Sign-In ID integration — after the storage foundation

### Staff model

Add optional, immutable identity fields only after the allocator contract is finalized:

- `signInId` (unique, normalized, 10 characters);
- `signInIdStatus` (for example pending_review / active / quarantined, with a reviewed state machine);
- allocator/lease provenance reference;
- issuance timestamp and format version.

Do not use Sign-In ID as the internal `StaffMember.id`. Existing order records, cashier IDs, audit subjects, and sessions continue to use the immutable internal staff ID.

### Online creation

- Authenticate and authorize the Store Owner / Super Admin as today.
- Allocate the global serial and discriminator through approved authoritative services.
- Bind the Sign-In ID permanently to the tenant and internal staff identity.
- Create the Staff record and audit event transactionally.
- Keep email login working.

### Offline creation

- Require a previously issued, signed, device-bound lease.
- Persist lease cursor and encrypted pending staff payload in one SQLite transaction.
- Never allocate locally from wall-clock time, randomness, or an uncoordinated counter.
- If lease missing, expired, revoked, exhausted, or device proof invalid, keep the registration pending and do not issue an active Sign-In ID.
- On sync, convert the exact pre-reserved global serial claim into a reservation receipt atomically; do not allocate a new serial during sync.
- Quarantine mismatched identity, request replay with changed payload, or invalid lease evidence for human review.

### Login

- Add a separate staff identifier field that accepts either email or Sign-In ID.
- Normalize Sign-In ID without assuming an unapproved checksum formula.
- Resolve the identifier within the selected tenant/store; reject ambiguous matches.
- Apply the same password verification, active-account check, lockout/rate-limit policy, session issuance, and audit behavior as email login.
- Keep the Super Admin name/password/MFA branch unchanged.
- Do not reveal whether an identifier exists in error messages.

## 7. Required test gates

| Gate | Minimum evidence |
|---|---|
| Schema | Fresh create, upgrade, checksum, foreign keys |
| Import | Full state parity, no source mutation, idempotent re-run |
| Durability | Restart and process-kill recovery; WAL checkpoint and backup restore |
| Concurrency | Parallel staff create/update and inventory writes; no lost updates |
| Transaction safety | Failure injection rolls back all related writes |
| Offline | Lease exhaustion, expiry, revocation, device mismatch, replay, clock rollback handling |
| Serial namespace | Online allocation cannot claim any offline-lease-reserved serial |
| Auth | Email compatibility, Sign-In ID alternative, tenant isolation, lockout, disabled account |
| Security | Password hashes never leave local operational store; no secrets in logs/outbox |
| Regression | Existing POS, sales, refunds, inventory, shifts, maker-checker and owner MFA suites |

## 8. Immediate next work item

The next safe implementation item is **a non-production SQLite state-store adapter and migration rehearsal tool**, not a live database switch.

It should accept explicit source and destination paths, refuse the production data directory by default, open the JSON source read-only, write only to a new isolated SQLite destination, produce a SHA-256 parity report, and leave the live server and Supabase configuration untouched.

No SQL/RPC has been run. No production files, Render settings, Supabase project, live login route, or main branch have been changed.
