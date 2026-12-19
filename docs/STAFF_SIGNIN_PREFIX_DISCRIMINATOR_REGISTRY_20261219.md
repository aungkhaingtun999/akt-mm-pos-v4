# Staff Sign-In Prefix + Discriminator Registry (2026-12-19)

## Scope

Added to `feature/staff-signin-id-preservation-20261219` as a database draft only:

- `db/staff-signin/002_prefix_discriminator_registry.sql`

No SQL was executed. No Neon, Supabase, Render, production, login, staff creation, or main-branch changes were made.

## Rules encoded in the draft

1. A phonetic prefix is exactly three uppercase A-Z letters.
2. A prefix must have a review event; the latest review event must be `approved` before a NEW discriminator can be assigned.
3. Review events are append-only. A later rejection pauses new allocations but does not erase prior review history or recycle assigned discriminators.
4. Each prefix has 26 possible discriminator letters, A-Z.
5. `PRIMARY KEY (phonetic_prefix, discriminator)` prevents duplicate discriminator assignment within a prefix group.
6. `UNIQUE (tenant_id, staff_id)` prevents one staff identity from receiving multiple discriminator assignments.
7. The allocator function uses transaction-scoped advisory locks in a fixed order: staff identity first, then prefix group. This serializes retries for one staff identity and allocations within one prefix group.
8. Existing same-prefix assignments return idempotently. Reusing the same tenant/staff identity with a different prefix is rejected.
9. If all 26 letters are occupied, the function raises an exhaustion error. It does not wrap, recycle, or silently create a new prefix.

## Data preservation

Assignments are permanent in this draft. Deactivating a staff member does not free their discriminator. The registry stores internal tenant/staff identifiers only; it does not copy staff names or other personal details into this table.

## Review points before applying

- Confirm that discriminator uniqueness is intended globally per phonetic prefix, not separately per tenant. This draft uses global uniqueness because the Sign-In ID serial namespace is global.
- Confirm that the existing tenant/staff key pair is the desired stable identity binding. It does not replace or modify the internal staff ID.
- Review who is authorized to append prefix approval/rejection events. This draft defines the event table but deliberately does not add an approval API or grant policies.
- PostgreSQL integration and concurrent transaction tests remain outstanding. Both the review-event writer and allocator use the same prefix lock, preventing a review-status change from racing through an allocation. The advisory-lock implementation has not been executed against PostgreSQL.
- The proposed MOD-10 check digit remains unconfirmed and is not part of this registry allocator.

## Not production-ready

The SQL is a reviewable draft only. Do not apply it to Neon, Supabase, or production until the schema, authorization model, and concurrency behavior have been independently reviewed and explicitly approved.
