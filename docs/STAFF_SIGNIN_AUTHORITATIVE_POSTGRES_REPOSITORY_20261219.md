# Authoritative PostgreSQL Offline Staff Sync Repository (2026-12-19)

## Status

Draft only, committed to `feature/staff-signin-id-preservation-20261219`.

- DDL: `db/staff-signin/004_offline_sync_receipts.sql`
- No SQL was executed against Neon, Supabase, Render, or production.
- No repository implementation, API route, app integration, login change, StaffMember creation, deployment, PR, or merge was made.
- No PostgreSQL concurrency test has been run.

## Data model

The draft defines:

1. `staff_signin_authoritative_leases`: the server-side lease registry used by reconciliation to re-check tenant, device, public-key fingerprint, signed lease digest, serial range, validity window and revocation.
2. `staff_signin_global_serial_claims`: the single shared serial namespace for BOTH online allocation and offline lease consumption. The serial number is the primary key; the claim reference is unique. The future online allocator must use this same table. A separate unique constraint on the receipt table alone would not protect against collisions with online allocations.
3. `staff_signin_offline_sync_receipts`: immutable evidence for accepted offline reservations. It stores the encrypted payload and SHA-256 digest, proof signature, request/reservation/lease/device bindings, serial, local staff reference, device timestamp and server receipt timestamp.

Receipt constraints cover:
- `(tenant_id, device_id, request_id)`
- globally unique `reservation_id`
- globally unique `serial_number`, with a foreign key to the shared serial claim
- `(tenant_id, local_staff_ref)`

The DDL intentionally does not define deployment-role grants. Least-privilege permissions and the sole repository write path must be designed against the actual role model before any migration is approved. Receipts are immutable; later review decisions belong in a separate permissioned workflow table.

## Required transaction behavior

The future repository must execute a single database transaction:

1. Lock and validate the authoritative lease row. Confirm tenant, device, fingerprint, serial range, signed-lease digest, validity window and non-revoked state. The service must also verify the server signature and registered device proof before repository entry.
2. Check the request idempotency key. An exact retry must match every immutable binding and payload digest and return the original receipt. Reuse of a request ID with different content is a conflict, not a retry.
3. Claim the serial in `staff_signin_global_serial_claims` using `offline_reservation` and a stable `offline:<reservation_id>` claim reference. Online allocation must claim from this same table using `online_staff`.
4. Insert the receipt. Unique constraints arbitrate concurrent request, reservation, serial and tenant/local-staff-reference races.
5. On a uniqueness conflict, classify it by reading the authoritative conflicting row. Exact same reservation/content returns the original receipt; any other claimant is quarantined. Never issue a replacement serial or recycle a claim.
6. Commit an `accepted_for_review` receipt only. Database/transport errors remain retryable and must not be reported as accepted.

A PostgreSQL implementation must use appropriate transaction isolation/locking and handle unique-violation races safely. An in-process mutex is not a correctness boundary.

## Important integration gates

- **Existing online allocator integration:** not implemented. The shared global serial-claim table only provides global uniqueness after every online and offline allocator uses it. Until then, the draft cannot guarantee global uniqueness across independent allocation paths.
- **Lease issuance integration:** the authoritative lease registry is a draft data model; the existing Ed25519 lease helper is not wired to persist/revoke leases.
- **Device key resolver:** still an interface. A real registered-device public-key store and revocation lifecycle are required.
- **Late sync / revocation policy:** unresolved. A signed lease proves authorization of a range, but a device timestamp is not trusted proof that a reservation happened before expiry. Define whether a lease revoked after disconnection may still reconcile, and the exact late-arrival policy.
- **Encryption:** the current service validates AES-GCM envelope shape and hashes ciphertext; it does not authenticate the tag or decrypt. A separately approved key service must authenticate/decrypt and validate plaintext before any StaffMember creation.
- **Review and activation:** a receipt does not create/activate StaffMember, set a password, alter internal staff IDs, orders, cashier IDs, audit history or session subjects.
- **Sign-In ID check digit:** the proposed MOD-10 algorithm remains pending explicit user confirmation. No production validation or allocation may depend on it yet.
- **SQLite:** local SQLite remains the operational source of truth. This PostgreSQL design is only the authoritative online reconciliation/serial coordination layer; app-side SQLite integration is not implemented.

## Verification state

- Static design review only.
- No SQL parser/database execution, PostgreSQL transaction/concurrency test, typecheck, build, or test suite execution is claimed.
- The previous 30 synthetic Sign-In ID / lease / challenge / offline-sync tests remain unexecuted in a checked-out environment.
