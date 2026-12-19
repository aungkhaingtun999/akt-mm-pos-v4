# Staff Sign-In Offline SQLite Lease Cursor (2026-12-19)

## Status and scope

Draft implementation on `feature/staff-signin-id-preservation-20261219`:

- `db/staff-signin/003_offline_lease_cursor_sqlite.sql`
- `server/staff-signin-offline-cursor.ts`

No SQLite database was opened or migrated. No SQLite driver was installed. No production, Neon, Supabase, Render, login, staff creation, `server.ts`, or main-branch changes were made.

## Allocation model

1. A server-issued Ed25519-signed lease is verified against a pinned server public key and the expected tenant, device, device-key fingerprint, validity window and format version before it is persisted.
2. Reinstalling identical signed bytes for the same lease ID is idempotent. Reusing that lease ID with different signed bytes is rejected.
3. Reservation uses a synchronous SQLite `BEGIN IMMEDIATE` transaction (the adapter contract matches the better-sqlite3 transaction shape; no dependency is added).
4. A persisted per-device maximum-observed wall-clock value rejects detected clock rollback.
5. A single conditional `UPDATE ... RETURNING` advances the cursor. The same transaction inserts the reservation. If insertion fails, the cursor update rolls back.
6. A unique request binding makes retries idempotent. A request ID reused for a different lease or local staff reference is rejected.
7. SQL prevents overlapping installed lease ranges and duplicate serial reservations within the local database.
8. Exhausted, revoked, missing, invalid, expired or device-mismatched leases fail closed. There is no local serial counter fallback, random serial, timestamp serial, wraparound or reuse.
9. Reservations remain `pending_sync` until a future server sync flow explicitly transitions them. This patch does not implement that sync flow.

## Crash/retry behavior

The caller supplies a stable `requestId`, `localStaffRef`, and an authenticated-encryption ciphertext for the pending staff payload. The cursor writes that ciphertext and the serial reservation in the same SQLite transaction. If the process crashes after commit but before receiving the response, it retries with the exact same request ID, lease ID, local staff reference and ciphertext to recover the same serial. The serial is never returned to the pool. Plaintext staff data must not be placed in this reservation column; encryption/decryption and key protection remain the caller's responsibility.

The reservation is a serial reservation only. It does not create a staff record, compose a Sign-In ID, or authenticate a staff member. Staff creation must remain pending until the final approved ID can be composed and server sync accepts the reservation.

## Important limitations / review gates

- The repository currently has no SQLite package in `package.json`, and the active app runtime has not been proven to expose the required SQLite transaction API. This is an adapter contract, not a wired production SQLite implementation.
- The SQL uses SQLite features including `UPSERT`, `RAISE(ABORT)` triggers and `UPDATE ... RETURNING`; confirm the actual embedded SQLite version supports them before integration.
- The clock guard catches ordinary backwards wall-clock changes while its database remains intact. Restoring an older SQLite backup can roll the cursor and clock guard backwards. Strong anti-rollback requires a hardware-backed monotonic counter or online reconciliation; SQLite alone cannot guarantee it.
- The local unique serial constraint protects one device database. Global uniqueness still depends on the authoritative server allocator issuing non-overlapping ranges across all devices and tenants.
- No sync endpoint, conflict quarantine processor, lease revocation delivery, secure device-key storage, whole-database SQLite encryption, or device backup anti-rollback mechanism is implemented here. The pending payload column expects authenticated ciphertext, but this module does not encrypt or decrypt it.
- The final 10-character ID is not composed here because the proposed MOD-10 check-digit algorithm has not been explicitly confirmed. No production validation should enforce it yet.
- The existing app's SQLite operational source-of-truth architecture still needs to be inspected and integrated separately. This draft does not claim the current deployed app is offline-first.

## Verification status

- GitHub file creation and fetch-back verification: completed for this branch.
- In-memory SQLite 3.46.1 schema/behavior check: all three tables and indexes created successfully; overlap trigger rejected intersecting ranges; cursor `UPDATE ... RETURNING` returned serial 1; encrypted payload reservation insert succeeded. This was a disposable in-memory check, not an app database migration.
- Typecheck/build/unit tests: not run.
- Real SQLite concurrency/crash/restart tests: outstanding.
- Do not apply this SQL to any shared or production database until separately reviewed and explicitly approved.
