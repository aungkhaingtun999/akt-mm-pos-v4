# Staff Sign-In Offline Sync Reconciliation (2026-12-19)

## Status

Draft protocol and repository contract added on `feature/staff-signin-id-preservation-20261219`:

- `server/staff-signin-offline-sync.ts`
- `tests/staff-signin-offline-sync.test.ts`
- `package.json` test command includes the new test file.

No HTTP route, PostgreSQL DDL, database repository, staff creation route, login lookup, Supabase/Neon/Render write, deployment, or merge was added.

## Reconciliation boundary

The device submits:
- stable request ID and reservation ID;
- exact lease ID and signed Ed25519 lease envelope;
- tenant/device/fingerprint binding;
- reserved serial;
- opaque encrypted pending-staff payload;
- local reservation timestamp.

The pure service:
1. validates required fields and ciphertext envelope shape;
2. verifies lease ID, tenant, device and device-key fingerprint match;
3. verifies the serial is inside the signed lease range;
4. verifies the reservation timestamp falls inside the lease's signed validity interval;
5. verifies the Ed25519 signature using the pinned server public key;
6. hashes the ciphertext and delegates the atomic idempotency/uniqueness decision to a repository.

The repository contract requires a single authoritative database transaction with unique constraints for request, reservation, global serial and tenant/local-staff reference. It must also verify that the lease exists in the authoritative lease registry and apply its revocation / late-sync policy. Exact retries return the original receipt; mismatched retries return a quarantine conflict. Do not implement this with a process-local map or mutex.

## Deliberately not creating a StaffMember

A valid reservation is only accepted as `accepted_for_review`. It does not:
- create or activate a StaffMember;
- change the immutable internal staff ID;
- accept or store a password hash;
- alter orders, cashier IDs, audit history or session subjects;
- generate the final 10-character Sign-In ID.

The payload must use the versioned AES-256-GCM envelope shape `v1.<12-byte nonce>.<ciphertext>.<16-byte tag>`. The current service validates only the envelope shape; it does not authenticate the GCM tag or decrypt it. The payload must be authenticated/decrypted only by a separately approved server-side key service. Staff account creation, password setup, human-reviewed phonetic prefix/discriminator, final ID composition, and activation require separate online approval. If a conflict is returned, the device item stays quarantined; never allocate a replacement serial or silently rewrite the local record.

## Security and trust limitations

- A device wall clock is not a trusted timestamp. The local clock guard detects ordinary rollback while its database is intact, but a modified clock or restored database can undermine it. The request timestamp check is therefore a policy check, not cryptographic proof of when the offline reservation occurred.
- A signed lease proves server authorization of a serial range, not that a particular serial was consumed before expiry. Stronger proof requires a trusted device monotonic counter / hardware-backed key policy or a deliberately chosen server reconciliation policy.
- Lease revocation cannot reach a disconnected device. The authoritative repository must check server-side lease status and apply a documented late-sync/revocation policy.
- Ciphertext is treated as an opaque, versioned AES-256-GCM envelope. This module checks its shape only; it does not authenticate the GCM tag, encrypt/decrypt, validate the plaintext schema, or manage encryption keys. The repository/decryption boundary must authenticate the tag before trusting any plaintext.
- The device proof binds request ID, reservation ID, lease, tenant, device fingerprint, serial, local staff reference, ciphertext digest and timestamp. The public key must come from the authoritative registered-device store, not from the request.
- No real PostgreSQL repository or registered-device resolver exists yet. All global uniqueness, revocation checks and idempotency guarantees depend on the future database transaction and constraints.

## Verification

- Eight synthetic contract tests were added for valid receipt delegation, serial range rejection, lease/device mismatch, forged device proof rejection, ciphertext substitution rejection, plaintext-like payload rejection, repository failure retry behavior, and idempotent receipt propagation.
- The test command was updated but has not been executed in a checked-out environment.
- Typecheck, full build, actual PostgreSQL concurrency, encrypted-payload round trip, and app integration are not verified.

## Next gates

1. Select and explicitly approve the authoritative allocator database/service.
2. Define device key storage and trusted-time / late-sync policy for Android and desktop.
3. Implement the repository with real unique constraints and transaction tests on a fresh disposable database.
4. Define an authorized human-review and online password-setup workflow before any StaffMember is created.
5. Confirm the exact check-digit algorithm before composing or enforcing final Sign-In IDs.
6. Only after explicit approval, plan routes and app integration. No current login or staff workflow is modified by this branch.
