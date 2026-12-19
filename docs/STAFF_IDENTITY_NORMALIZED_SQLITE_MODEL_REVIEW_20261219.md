# Staff Identity Preservation — Normalized SQLite Data Model Review
Date: 2026-12-19
Branch: feature/staff-signin-id-preservation-20261219
Status: DESIGN ONLY — NOT A MIGRATION; NOT APPROVED FOR LIVE APPLICATION

## 1. Purpose and safety boundary

This note records a read-only review of the current TypeScript POS model and authentication session contract, then defines the next normalized SQLite design boundary for Staff Sign-In ID.

No production database, existing SQLite/JSON file, Neon parent/main branch, Supabase project, Render service, or deployment was changed. No legacy data is to be imported into a fresh SQLite database. This document does not authorize applying SQL, changing runtime login, creating staff, merging, or deploying.

## 2. Non-negotiable identity invariant

- `StaffMember.id` remains the permanent internal identity.
- `StaffMember.tenantId` remains the permanent tenant binding.
- Existing password hashes remain unchanged by Sign-In ID assignment, replacement, or lookup.
- Sign-In ID is an additional login alias, not a replacement primary key.
- Existing order, refund, shift, maker/checker, audit, and session references must continue to identify the same internal Staff ID.
- App Owner and Super Admin identity/MFA remain separate from Staff login.
- A revoked Sign-In ID is never reused or reassigned.
- Check-digit calculation/verification remains blocked pending explicit algorithm approval.

## 3. Current source-model findings

Read-only inspection of `src/types/pos.ts` and `server/auth.ts` found:

| Current model field | Current meaning | SQLite design direction |
|---|---|---|
| `StaffMember.id` | Existing internal staff key | `staff_members.id` primary key; immutable |
| `StaffMember.tenantId` | Tenant ownership | `tenant_id`; immutable; composite tenant key |
| `StaffMember.passwordHash` | Existing password verifier | `password_hash`; preserve byte-for-byte |
| `Order.cashierId` | Staff identity reference | Nullable composite FK to staff |
| `Order.refundedBy` | Staff identity reference | Nullable composite FK to staff |
| `ShiftSession.cashierId` | Staff identity reference | Nullable composite FK to staff |
| `InventoryApprovalRequest.makerId/checkerId` | Maker/checker identities | Nullable composite FKs; retain names as display snapshots |
| `CreditTransaction.recordedBy` | Display text, not proven to be an ID | Keep as historical display text; add nullable `recorded_by_staff_id` only in a separately reviewed migration |
| `ItemLedgerEntry.actorName` | Display name only | Keep; add nullable `actor_staff_id` separately if provenance is required |
| `ExpenseRecord.recordedBy` | Display text, not proven to be an ID | Keep; add nullable `recorded_by_staff_id` separately |
| `AdminAuditLog` | Has actorName/actorRole but no actor ID | Add nullable `actor_staff_id` in future normalized schema; retain actorName/role snapshots |
| `SessionPayload.sub` | Signed session subject set from `user.id` | Keep as original internal Staff ID; never use Sign-In ID as `sub` |

Important: current JSON strings such as `recordedBy` and `actorName` must not be guessed or backfilled into staff foreign keys by matching names or email. Historical actor linkage can be populated only from a trusted, exact internal ID source; otherwise leave nullable and preserve the original text.

## 4. Proposed normalized SQLite relationship model

### 4.1 Staff master

Future `staff_members` table must model the existing StaffMember contract, including:
- `id`, `tenant_id`, `name`, `email`, `role`, `password_hash`, `active`, `permissions_json`, `created_at`.
- `UNIQUE(tenant_id, id)` for composite tenant-safe foreign keys.
- Case-insensitive trimmed email uniqueness per tenant, after confirming the existing application contract and duplicate-data policy.
- Immutable `id` and `tenant_id`.
- Password hash updates only through the separately reviewed password-change workflow, never through Sign-In ID operations.
- Permission JSON validation must preserve required boolean permissions and optional catalog request/approval booleans.

The existing `tests/fixtures/staff-members-sqlite.sql` is a synthetic test fixture only. It is not a production migration and must not be promoted as-is without a full schema review.

### 4.2 Sign-In identity mapping

Keep `staff_signin_identities` as a separate mapping table:
- globally unique `sign_in_id`;
- `UNIQUE(tenant_id, staff_id)`;
- composite FK `(tenant_id, staff_id) -> staff_members(tenant_id, id)`;
- immutable identity columns;
- only active-to-revoked transition;
- no delete/reissue/reuse;
- structural 10-character check only until check digit is approved.

Assignment authority must come from the signed lease/authoritative allocator workflow, not from client input or this SQLite repository.

### 4.3 Transactional references

For normalized POS tables, add tenant-safe composite references where the owning table has a tenant:
- `orders(tenant_id, cashier_id)` and `orders(tenant_id, refunded_by)`;
- `shifts(tenant_id, cashier_id)`;
- `inventory_approval_requests(tenant_id, maker_id)` and `(tenant_id, checker_id)`;
- audit/credit/ledger/expense actor columns only as nullable additive columns with exact provenance.

For all historical actor references:
- use `ON UPDATE RESTRICT`;
- prefer `ON DELETE RESTRICT` and deactivate/archive staff rather than deleting;
- nullable actor columns are needed for system events, Super Admin events, or old rows with no trustworthy internal ID;
- keep immutable actor-name/role snapshots for historical display.

Do not put Sign-In ID in any transactional foreign key.

## 5. Session identity rule

Current `signSessionToken()` writes `sub: user.id`. Staff login by email or Sign-In ID must resolve to the same StaffMember and pass that existing internal ID to session creation. The JWT `sub`, session invalidation subject, order cashier IDs, maker/checker IDs, and audit actor IDs must not change merely because a login alias was added.

App Owner/Super Admin tokens and MFA must remain on their existing separate authentication path.

## 6. Required tests before any runtime integration

1. Create a staff member, assign a Sign-In ID, and prove `id`, `tenant_id`, and `password_hash` are unchanged.
2. Email login and Sign-In ID login resolve to the exact same StaffMember.
3. Signed session `sub` remains the original internal Staff ID for both login methods.
4. Existing orders, refunds, shifts, credit transactions, item ledger, expenses, maker/checker approvals, audit history, and sessions retain their original references.
5. Cross-tenant FK attempts fail.
6. Deactivation blocks login but retains all history and mapping.
7. Revocation blocks Sign-In ID login; no reuse/reassignment.
8. Database transaction rollback leaves no partial identity/reference rows.
9. SQLite close/reopen and integrity checks pass.
10. Backup/restore and offline restart preserve the same identities and foreign keys.
11. Duplicate or ambiguous legacy data is reported for human review; never auto-repaired by matching names.
12. Rate limiting, lockout, and generic login errors cannot be bypassed by switching between email and Sign-In ID.

## 7. Open decisions / blockers

- Check-digit algorithm: not approved; no checksum enforcement.
- Audit actor ID: current `AdminAuditLog` has no `actorId`; add a nullable internal Staff ID only in a reviewed schema evolution.
- Legacy backfill: no name/email-based actor matching. Exact ID provenance only.
- Production Staff schema: not yet designed/approved as a migration.
- POS domain schema and all FK relationships: must be designed as a complete transactional model before runtime cutover.
- Runtime integration: not implemented; no changes to `server.ts` or live login.
- SQLite operational source-of-truth cutover: not implemented; current runtime still uses the existing JSON/Supabase state path as previously documented.

## 8. Current verification baseline

- CI #625 on commit `ff5238ed663c40e5483bf4706f5cff5df35bd861`: PASS.
- TypeScript typecheck: PASS.
- Production build: PASS.
- Synthetic linked-history test CI #626: 361/361 PASS.
- Synthetic backup/restore CI #630: 362/362 PASS, including active Sign-In mapping, original staff ID/password hash, linked Order/Session/Audit records, pending and delivered outbox events, and restored SQLite WAL/FULL synchronous settings.
- CI #626 on commit `53e65d563a2b784bc5a7b967cfddbd784607d01e`: PASS; 361/361 tests, 0 failures; typecheck and production build also PASS.
- These results validate the current branch tests only; they do not certify production readiness or live SQLite integration.

## 9. Next safe engineering step

Extend test-only coverage to backup/restore and offline restart using a disposable synthetic SQLite file, then inspect whether the current SQLite foundation can host the normalized domain schema without whole-state snapshot overwrites. Keep all work isolated. Do not edit `server.ts`, apply migrations to any existing database, or deploy until the full data model, migration ordering, backup/restore behavior, and regression results are reviewed.
