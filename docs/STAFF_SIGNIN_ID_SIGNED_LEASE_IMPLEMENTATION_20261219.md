# Staff Sign-In ID — Signed Lease Prototype Status (2026-12-19)

## Scope

This is an isolated prototype on `feature/staff-signin-id-preservation-20261219`. It does not change the application login flow, staff creation/update flow, existing staff IDs, orders, audit records, password hashes, session subjects, Production, Supabase, Render, or GitHub `main`.

A pre-existing Neon child branch named `staff-signin-id-allocator-test-20261219` (`br-steep-surf-bicbfh5e`) was inspected read-only. It is parented to staging `main`. Its `signin_id_allocator_test` schema contains `allocator_state`, `serial_leases`, `signin_assignments`, `reserve_serial_lease`, and `assign_from_lease`. The parent branch remains separate and was not modified by this work.

## Prototype files

- `server/staff-signin-id.ts`: pure 10-character ID composition and validation helpers.
- `server/staff-signin-lease.ts`: Ed25519 lease payload signing/verification, challenge proof, and device-signed offline reservation proof helpers.
- `server/staff-signin-offline-cursor.ts`: isolated SQLite offline serial cursor and encrypted pending-payload reservation adapter contract.
- `server/staff-signin-offline-sync.ts`: offline sync validation and repository reconciliation contract; no HTTP route or database repository is wired.
- `db/staff-signin/003_offline_lease_cursor_sqlite.sql`: local SQLite draft schema.
- `tests/staff-signin-offline-sync.test.ts`: seven synthetic sync contract tests.
- `tests/staff-signin-id.test.ts`: Sign-In ID helper tests (6 cases).
- `tests/staff-signin-lease.test.ts`: signed lease, device proof, and single-use challenge contract tests (13 cases).
- `package.json`: `npm run test:staff-signin` includes the ID, lease, PostgreSQL challenge adapter, and offline sync test files (30 test cases in total; command not yet run).
- `docs/STAFF_SIGNIN_ID_SERIAL_LEASE_DESIGN_20261219.md`: allocator and offline lease architecture.

## Neon child-branch read-only verification (2026-12-19)\n\n- 3 allocator tables and 2 allocator functions are present in the child branch.\n- Current test data: 105 leases and 4 assignments; allocator `next_serial` is 100000 (the serial namespace is exhausted in this test branch).\n- Read-only integrity checks: 0 overlapping lease ranges, 0 invalid ranges, 0 assignments without a matching tenant/device/range lease, 0 ID/serial-position mismatches, 0 duplicate tenant/staff assignments, and 0 duplicate request IDs.\n- The assignment function checks the 10-character shape and serial substring but does **not** verify the final MOD-10 check digit.\n- The lease reservation function serializes allocations with a row lock on the singleton allocator state and enforces idempotency by `(tenant_id, device_id, idempotency_key)`.\n- The database branch has already reached its serial-capacity boundary; do not use it for further reservation tests without an explicitly approved isolated reset or a fresh child branch. No reset was performed.\n\n## Allocator assignment-function review findings

The child-branch SQL was inspected, not modified. The current `assign_from_lease` function has several correctness gaps to fix before relying on it:

1. **Concurrent idempotent retry race:** it reads `request_id` before taking the lease row lock. Two concurrent copies of the same request can both observe no assignment; one succeeds and the other can fail on the unique constraint instead of returning `already_assigned`. Serialize the request ID before lookup (for example, a transaction-scoped advisory lock) or use a concurrency-safe insert/conflict/re-read pattern.
2. **Incomplete idempotency comparison:** an existing request is compared against tenant, device, staff, and Sign-In ID, but not the original `lease_id`. Reusing a request ID with a different lease should be rejected as a conflict.
3. **Null binding validation:** tenant ID, device ID, and Sign-In ID are not all required before the idempotency lookup. SQL three-valued logic can make a comparison with NULL evaluate to NULL and skip the conflict branch. Validate all required bindings before lookup.
4. **Check digit is not enforced:** the SQL checks only `^[A-Z]{4}[0-9]{6}# Staff Sign-In ID — Signed Lease Prototype Status (2026-12-19)

## Scope

This is an isolated prototype on `feature/staff-signin-id-preservation-20261219`. It does not change the application login flow, staff creation/update flow, existing staff IDs, orders, audit records, password hashes, session subjects, Production, Supabase, Render, or GitHub `main`.

A pre-existing Neon child branch named `staff-signin-id-allocator-test-20261219` (`br-steep-surf-bicbfh5e`) was inspected read-only. It is parented to staging `main`. Its `signin_id_allocator_test` schema contains `allocator_state`, `serial_leases`, `signin_assignments`, `reserve_serial_lease`, and `assign_from_lease`. The parent branch remains separate and was not modified by this work.

## Prototype files

- `server/staff-signin-id.ts`: pure 10-character ID composition and validation helpers.
- `server/staff-signin-lease.ts`: Ed25519 lease payload signing/verification and device proof-of-possession helpers.
- `tests/staff-signin-id.test.ts`: Sign-In ID helper tests (6 cases).
- `tests/staff-signin-lease.test.ts`: signed lease, device proof, and single-use challenge contract tests (13 cases).
- `package.json`: `npm run test:staff-signin` runs both test files under Node's TypeScript strip-types mode.
- `docs/STAFF_SIGNIN_ID_SERIAL_LEASE_DESIGN_20261219.md`: allocator and offline lease architecture.

## Neon child-branch read-only verification (2026-12-19)\n\n- 3 allocator tables and 2 allocator functions are present in the child branch.\n- Current test data: 105 leases and 4 assignments; allocator `next_serial` is 100000 (the serial namespace is exhausted in this test branch).\n- Read-only integrity checks: 0 overlapping lease ranges, 0 invalid ranges, 0 assignments without a matching tenant/device/range lease, 0 ID/serial-position mismatches, 0 duplicate tenant/staff assignments, and 0 duplicate request IDs.\n- The assignment function checks the 10-character shape and serial substring but does **not** verify the final MOD-10 check digit.\n- The lease reservation function serializes allocations with a row lock on the singleton allocator state and enforces idempotency by `(tenant_id, device_id, idempotency_key)`.\n- The database branch has already reached its serial-capacity boundary; do not use it for further reservation tests without an explicitly approved isolated reset or a fresh child branch. No reset was performed.\n\n and that characters 5–9 equal the lease serial. It does not verify character 10 against the MOD-10 algorithm. The algorithm remains a proposal pending explicit user confirmation.
5. **Discriminator registry is absent:** these three tables do not reserve a unique discriminator letter for each phonetic prefix. A separate concurrency-safe prefix/discriminator registry is required before production use.

These are code-review findings from the function definition, not claims that the race was reproduced under live concurrent load. Do not change the staging SQL function until the exact patch and child-branch-only target are approved.

## Child-branch assignment function patch and verification (2026-12-19)

The user explicitly authorized modifying only `signin_id_allocator_test.assign_from_lease` on Neon child branch `br-steep-surf-bicbfh5e`. The function was replaced in that child branch only.

Changes:
- Validate non-null/non-blank lease, tenant, device, staff, request, and Sign-In ID inputs before lookup.
- Validate binding lengths and the 10-character uppercase ID shape.
- Acquire a transaction-scoped advisory lock derived from the idempotency request ID before reading an existing assignment.
- Treat retries as idempotent only when tenant, device, staff, lease ID, and Sign-In ID all match.
- Reject a reused request ID bound to a different lease or other identity fields.
- Retain the per-lease row lock and serial-range check for distinct requests.

Verification on the child branch:
- Three simultaneous calls with the same request ID produced exactly one persisted assignment for serial 6.
- Three subsequent retries each returned `already_assigned` with the same serial and Sign-In ID.
- Reusing that request ID with a different lease was rejected as `request idempotency conflict`.
- A NULL tenant was rejected before lookup with the required-binding validation.
- Post-test checks: 5 assignments, 0 duplicate request IDs, 0 duplicate tenant/staff pairs, 0 overlapping lease ranges. The test branch allocator remains at its exhausted boundary (`next_serial=100000`).
- The staging parent `main` was re-inspected; its existing staff-session tables/functions remain and the allocator test schema is absent.

The test created one additional dummy assignment in the disposable child branch (serial 6). No production data was used. No reset or deletion was performed.

## Signed lease contract

The signed payload contains:
- schema version and lease UUID;
- tenant ID and device installation ID;
- device public-key SHA-256 fingerprint;
- server signing-key SHA-256 fingerprint;
- inclusive serial start/end;
- issue and expiry times;
- Sign-In ID format version;
- idempotency key.

The payload is serialized in a fixed field order before Ed25519 signing, avoiding JSON object-property ordering ambiguity. Verification checks the pinned server public key, tenant, device ID, expected device-key fingerprint, validity window, format version, serial range, and signature.

The server signing private key must remain server-side. Clients receive only the pinned server public key. The prototype also signs a fresh server challenge with the device Ed25519 key and verifies the proof against a registered device public key, binding challenge, nonce, lease, tenant, device, and request ID. Device private keys must be protected by platform secure storage.

## Important limitations — not production-ready

1. This is a utility prototype only. No HTTP API, authoritative database repository, registered-device public-key resolver, staff creation integration, login lookup, or production SQLite integration has been implemented. The offline cursor is an isolated adapter contract.
2. The utility includes an atomic single-use challenge-store contract and a verify-then-consume wrapper. A real PostgreSQL adapter with conditional update/transaction, server challenge issuance, device registration, protected-key generation/storage, recovery, and platform-specific keystore integration are not implemented. The in-memory test double is not production-safe. Do not claim clone resistance.
3. No server key rotation/key ID or revocation distribution protocol is implemented.
4. The ID helper currently contains a proposed MOD-10 check-digit implementation. The user approved the 10-character layout, but the exact check-digit algorithm still requires explicit confirmation before any database enforcement or production integration. The Neon assignment function currently validates only the 10-character shape and serial substring, not the check digit.
5. Neon child-branch integrity was inspected with read-only queries. The current database contents are consistent on the checked invariants, but no claim is made here that a fresh 100-client concurrency test was run during this turn. The GitHub unit-test command has been added but has not yet been executed in a checked-out build environment.
6. No CI result is claimed for this branch.

## Next isolated engineering steps

1. Run `npm run test:staff-signin` (19 test cases), then `npm run typecheck` and `npm run build` in a clean checkout of this feature branch.
2. Integrate the proof helper with a server-issued, single-use challenge store and registered device-key lifecycle; add OS-protected key adapters and reject devices that cannot protect the private key.
3. Add a server-side allocator repository interface and contract tests against PostgreSQL; keep Neon staging child as a disposable test target only.
4. Only after the allocator authority and key lifecycle are reviewed, design API endpoints for lease issuance and assignment sync.
5. Keep existing email login and internal `StaffMember.id` untouched until a separate integration plan and approval.
