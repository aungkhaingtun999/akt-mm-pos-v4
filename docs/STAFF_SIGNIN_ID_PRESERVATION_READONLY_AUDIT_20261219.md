# Staff Sign-In ID Preservation — Read-only Audit (2026-12-19)

## Scope and safety boundary

This audit is read-only. It did not modify Supabase, Neon, Render, Production data, GitHub `main`, employee records, passwords, transaction history, or audit history.

A dedicated feature branch was created from `main` for isolated work:

- Branch: `feature/staff-signin-id-preservation-20261219`
- Base commit: `e3ae3d9c01c2187b99f00d6e3b5c2cfe02ee4a3d`
- No PR, merge, deployment, or database migration has been performed.

No employee names, email addresses, password hashes, or other raw personal data are recorded in this document.

## Live Supabase baseline

Read-only project inspected: `Akt_MM_+959267772367` (`urhzylsheozwwgkzsknl`).

### Staff collection

- Staff rows: 13
- Unique staff row IDs: 13
- Duplicate internal IDs: 0
- Staff JSON `id` / table `id` mismatches: 0
- Staff JSON `tenantId` / table `tenant_id` mismatches: 0
- Active staff rows: 13
- Non-empty password hashes: 9
- Missing/empty password hashes: 4
- Missing staff names: 0
- Missing staff emails: 0

The four missing password hashes are not assumed to be corruption. Their account provisioning state must be reviewed without resetting or rewriting credentials.

### Identity collisions

- A normalized staff name occurs twice within one tenant.
- A normalized email occurs twice across two tenants.
- Current login source filters staff by normalized email and optionally by `storeId`; therefore email alone is not a safe global identity key.
- Sign-In ID assignment must bind by immutable internal `StaffMember.id` plus `tenantId`, never by display name or email.

### Transaction linkage

- Orders: 11
- Orders with `cashierId`: 7
- Existing cashier links resolving to a staff row with the same tenant: 7
- Orphan or cross-tenant cashier links: 0
- Orders without `cashierId`: 4

Existing cashier IDs must remain unchanged. The four historical orders without a cashier ID must remain unassigned; do not infer an actor from cashier name.

### Audit history

- Audit rows: 100
- Current audit actor fields include `actorName` and `actorRole`; no explicit `actorUserId`, `userId`, or `staffId` field was present in the inspected rows.
- 20 audit rows have actor names that match more than one staff record in the same tenant.

Historical audit rows must remain byte-for-byte / semantically unchanged. Do not backfill actor IDs by name. New audit events may include a stable internal actor ID additively, while retaining the existing actor display fields.

## Neon staging scope

The connected Neon project `akt-mm-pos-staging` contains the database `akt_mm_staging` with only:

- `akt_mm_active_staff_sessions`
- `akt_mm_staff_session_revocations`

Both tables currently contain zero rows. This staging database is a session-registry test database, not the source of the 13 employee records audited above. No Neon data was changed.

## Offline persistence architecture finding

The current `main` source still uses a local JSON database mirror (`.data/kala-pos-db.json`) and whole-state Supabase persistence. The normalized SQLite schema and outbox code found on earlier feature branches are isolated POC/design work and are not wired into the current `server.ts` runtime.

Consequently:
- Do not claim full application-wide SQLite offline-first behavior is currently active.
- The Sign-In ID feature must not silently wire the SQLite POC into production routes.
- Offline tests can verify deterministic ID persistence and outbox round-trip in isolated tests, but full offline runtime acceptance requires a separately approved SQLite integration phase.

## Required implementation invariants

1. Add an optional Sign-In ID field; never replace `StaffMember.id`.
2. Keep `tenantId`, roles, permissions, active state, `passwordHash`, and `createdAt` unchanged.
3. Never use name or email as the migration join key.
4. Never auto-assign an ID to ambiguous or malformed staff records.
5. Never backfill the four historical orders lacking `cashierId`.
6. Never rewrite historical audit rows; 20 rows are ambiguous by name.
7. New audit events should carry the immutable internal actor ID in addition to existing display fields.
8. Enforce uniqueness at the persistence boundary, not only in UI or in-memory validation.
9. Concurrent allocation must be atomic and safe across application instances and offline devices. A local process mutex alone is insufficient for multi-instance Render or multi-device offline use.
10. Do not store or transmit password hashes in ID mapping, audit reports, or outbox payloads.
11. Migration must be dry-run first, produce a per-staff mapping keyed by `tenantId + StaffMember.id`, and require a verified backup and explicit approval before any live data write.
12. No Supabase SQL, production migration, Render environment/deploy, merge, or release without separate approval.

## Open design gates before implementation

- Finalize the numeric check-digit algorithm (the approved shape is 4 letters + 5 serial digits + 1 numeric check digit).
- Decide serial allocation semantics. Because the four-letter prefix is name-derived and may collide, the complete ID must be globally unique; a five-digit global serial has a finite capacity of 99,999.
- Define safe serial leasing / reservation for multiple offline devices. Do not permit independent devices to allocate the same serial.
- Define how the three phonetic letters and discriminator are reviewed for Myanmar names; transliteration alone must not identify an employee.
- Resolve whether an employee with no password hash is pending setup or intentionally passwordless; do not reset credentials.

## Current result

Read-only audit completed with identified exceptions. No production data was changed. Implementation may proceed only on this isolated feature branch, with dry-run and synthetic fixtures first. Live employee migration remains blocked until all design gates and mapping review are approved.
