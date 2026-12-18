# Staff Sign-In ID — Signed Lease Prototype Status (2026-12-19)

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

## Neon child-branch read-only verification (2026-12-19)\n\n- 3 allocator tables and 2 allocator functions are present in the child branch.\n- Current test data: 105 leases and 4 assignments; allocator `next_serial` is 100000 (the serial namespace is exhausted in this test branch).\n- Read-only integrity checks: 0 overlapping lease ranges, 0 invalid ranges, 0 assignments without a matching tenant/device/range lease, 0 ID/serial-position mismatches, 0 duplicate tenant/staff assignments, and 0 duplicate request IDs.\n- The assignment function checks the 10-character shape and serial substring but does **not** verify the final MOD-10 check digit.\n- The lease reservation function serializes allocations with a row lock on the singleton allocator state and enforces idempotency by `(tenant_id, device_id, idempotency_key)`.\n- The database branch has already reached its serial-capacity boundary; do not use it for further reservation tests without an explicitly approved isolated reset or a fresh child branch. No reset was performed.\n\n## Signed lease contract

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

1. This is a utility prototype only. No HTTP API, database repository adapter, staff creation integration, login lookup, sync endpoint, or SQLite lease cursor has been implemented.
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
