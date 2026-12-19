# Staff Sign-In ID — Implementation Design (2026-12-19)

Status: Approved MOD-10 calculation/generation/verification implemented and covered by tests. Checksum enforcement is wired into the isolated login resolvers, SQLite test-stage assignment/outbox services, and Supabase snapshot validation. Admin assignment API/UI and authoritative serial allocator/lease runtime remain unimplemented. No live data, credentials, production database, or deployment changed.

## Scope and invariants

Introduce a human-readable 10-character staff Sign-In ID as an additional login identifier. It must resolve to the existing immutable pair `(tenantId, StaffMember.id)`.

The following are immutable and must not be rewritten by this feature:
- `StaffMember.id` and `tenantId`
- Existing `Order.cashierId` / `cashierName` values and transaction history
- Existing audit rows and their actor display fields
- Existing `passwordHash` values and password verification behavior
- Existing session subject identity (`AuthUser.id` / token `sub`)

No name-based matching, bulk identity replacement, password reset, or historical backfill is permitted.

## Confirmed current-main behavior

1. `StaffMember` currently has `id`, `tenantId`, `name`, `email`, `role`, optional `passwordHash`, `active`, permissions, and `createdAt`; it has no Sign-In ID field.
2. `POST /api/auth/login` currently accepts staff email and password, filters staff by normalized email and optional `storeId`, verifies the existing password hash, then creates `AuthUser.id = matched.id` and signs the session with that same ID.
3. Session tokens use the staff ID as `sub`. That is the correct stable identity and must remain unchanged when Sign-In ID login is added.
4. Staff creation currently submits `tenantId`, name, email, role, and password. Staff update targets the existing staff ID.
5. `Order.cashierId` is optional and stores the existing staff ID. It must never be replaced by the new human-readable Sign-In ID.
6. The current CI workflow push allow-list does not include this feature branch. Its `pull_request` trigger targets PRs into `main`; therefore do not claim branch-push CI will run unless workflow triggers are deliberately updated or a PR is opened.

## Proposed identifier shape

Total length: 10 uppercase alphanumeric characters:
- Positions 1–3: reviewed phonetic initials derived from the staff name.
- Position 4: alphabetic discriminator to distinguish colliding phonetic prefixes.
- Positions 5–9: five-digit serial, zero-padded.
- Position 10: one numeric check digit.

The first four letters are a readable label, not an identity key. Myanmar-name transliteration is ambiguous, so the three-letter phonetic prefix must be reviewed by an authorized human. Never derive a record match from the name or prefix.

## Decisions still required before generator implementation

### Approved check digit — 2026-12-19
The user approved the MOD-10 weighted checksum. Map `A`–`Z` to `1`–`26` and digits to their numeric values; multiply positions 1, 3, 5, 7, and 9 by 2, and positions 2, 4, 6, and 8 by 1; the final digit is `(10 - (weightedSum mod 10)) mod 10`. This detects some common typing errors only; it is not an authentication factor or security control. Pure calculation, generation, and verification helpers are implemented on the isolated feature branch. Existing structural normalization remains backward-compatible; new issuance paths must explicitly require checksum validity.

### Serial allocation
Recommended safe policy: a globally unique serial namespace (00001–99999) with an authoritative allocator and durable device leases/ranges for offline staff creation. The allocator must be concurrency-safe across multiple Render instances and devices; an in-process counter or timestamp is insufficient.

- Online issuance: reserve serial atomically at the authoritative allocator.
- Offline issuance: use only an unused serial from a previously issued, device-bound lease.
- No valid lease / exhausted lease: do not mint a final ID offline; leave the staff creation pending until a lease is available.
- Never recycle an issued serial, including after staff deactivation or failed onboarding.
- Enforce a database-level uniqueness constraint for the full Sign-In ID and a uniqueness constraint for the serial.
- Tenant scoping is still applied after identifier lookup; a global unique identifier avoids cross-tenant ambiguity.

### Discriminator allocation
Assign the fourth letter through a deterministic, collision-aware allocation process within the three-letter prefix group. If all alphabetic discriminators are exhausted, stop and require a new reviewed prefix; never silently duplicate an ID.

## Serial allocator and offline lease design

See [STAFF_SIGNIN_ID_SERIAL_LEASE_DESIGN_20261219.md](./STAFF_SIGNIN_ID_SERIAL_LEASE_DESIGN_20261219.md) for the dedicated PostgreSQL allocator, device-bound lease protocol, security limitations, and real-PostgreSQL concurrency/offline acceptance tests. This is design-only; the current POS JSON snapshot RPC and inspected Neon staging database are not approved allocator targets.

## Safe implementation sequence

1. Implement and test the approved pure format/normalization/check-digit helpers and enforce checksum validation at login resolution, test-stage assignment/outbox, and cloud snapshot validation (implemented on the isolated branch; latest CI validation pending).
2. Review and approve the allocator database/service and device-key security model before writing DDL or runtime allocation code.
3. Add an optional `signInId?: string` field to the type and persistence model only after allocator design approval. Missing values remain valid for legacy records.
4. Add a separate lookup path that accepts either email or Sign-In ID. Resolve exactly one active staff record; reject ambiguous matches and checksum-invalid IDs. Keep the email path backward compatible. Feature-branch resolver wiring exists; route-level integration tests remain required.
5. After lookup, verify the same existing `passwordHash`; construct `AuthUser.id` from the matched `StaffMember.id`, never from Sign-In ID.
6. Add staff creation and administrative display/assignment in a separate workflow. Do not silently regenerate an assigned ID when name changes.
7. Build a dry-run mapping report keyed only by `(tenantId, StaffMember.id)`; do not infer mappings by duplicate names or email.
8. Add preservation regression tests for staff IDs, password hashes, order cashier links, historical audit rows, and session token subject IDs.
9. Test offline lease exhaustion, duplicate serial races, retry/idempotency, device isolation, and sync conflicts before enabling offline issuance.
10. Run CI, regression, and offline-sync tests on this isolated branch. Only after review and explicit approval may a migration or deployment be considered.

## Explicitly out of scope

- Updating Supabase, Neon, Render, production, environment variables, or live staff records
- Changing the existing login email flow or resetting passwords before the new path is verified
- Rewriting transaction history, audit history, cashier IDs, or session subjects
- Merging divergent SQLite/offline prototype branches into main
- Treating a passing pure utility test as proof of full offline application readiness

## Audit exceptions requiring separate review

- Four active staff records were observed without a non-empty password hash. Do not auto-provision or reset them.
- Four historical orders have no cashier ID. Do not infer or backfill the actor.
- Twenty audit records have actor names matching multiple staff records within a tenant. Do not map these by name.
