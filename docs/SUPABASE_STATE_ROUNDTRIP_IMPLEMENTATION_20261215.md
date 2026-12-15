# Supabase State Round-Trip Implementation Notes — 2026-12-15

## What this change prepares

The current live Supabase RPC contract was confirmed not to include four optional properties present in the current `PosDatabase` type:

- `locations`
- `pricingRules`
- `planDefinitions`
- `refundIdempotencyRecords`

The draft migration `202612150001_akt_mm_state_roundtrip.sql` adds dedicated persistence for all four. A source review caught and corrected an earlier draft that repeated the full base migration; the current draft is strictly additive and creates only the four new tables before replacing the three existing RPC definitions. The refund receipt validation also requires each receipt's order to exist in the same tenant snapshot.

### Storage ownership

| State property | Storage | Authority / guard |
|---|---|---|
| `locations` | `akt_mm_locations` | Tenant FK and payload tenant identity |
| `pricingRules` | `akt_mm_pricing_rules` | Tenant FK and payload tenant identity; status/version retained in JSON |
| `planDefinitions` | `akt_mm_plan_definitions` | Platform-wide tier key; intentionally not tenant-FK scoped |
| `refundIdempotencyRecords` | `akt_mm_refund_receipts` | Private server-only receipt keyed by (tenant_id, request_id) |

The load RPC includes these properties in the server's internal state. The existing bootstrap sanitizer must continue excluding private refund receipts from client bootstrap responses.

The client save path normalizes absent legacy optional arrays to empty arrays. Malformed optional fields are rejected before save.

## Live schema comparison

Read-only inspection of the live project on 2026-12-15 confirmed:

- The existing 17 application tables have RLS enabled.
- Browser roles `anon` and `authenticated` have no table SELECT grants.
- The three existing state RPCs are executable by `service_role` only.
- The live `akt_mm_orders_tenant_checkout_request_uidx` unique index exists on `(tenant_id, data->>'checkoutRequestId')` for non-empty checkout request IDs.
- Live `akt_mm_load_state`, `akt_mm_save_state`, and `akt_mm_sync_collection` definitions still omit the four properties added by this draft migration.

The Supabase CLI migration listing separately reports `20261214102529_checkout_request_unique`. Its SQL file was not found in the reviewed GitHub branch, but its observable live effect—the checkout request unique index—was confirmed. This draft does not drop or alter that index.

The custom app migration history table contains `202612140001` and `202612140002`. The source for custom version `202612140002` was not found in this branch. Reconcile that source and migration history before production rollout.

## Test coverage added

- Optional collections omitted by legacy local JSON are accepted.
- Malformed optional collection values are rejected.
- Save normalizes all four optional collections to arrays.
- Migration contract checks all four storage tables and load/save collection names.
- Migration checks private refund receipt key uniqueness and fingerprint conflict protection.
- Migration contract ensures the existing checkout unique index is not dropped.
- Migration contract asserts exactly four new tables are created and that the existing migration-history table is not recreated.
- A disposable PostgreSQL 17 integration script tests save/load round-trip, legacy-client omission preservation, refund fingerprint conflict, RLS, privileges, and checkout-index retention.
- A GitHub Actions workflow now runs typecheck, build, all Node tests, and the PostgreSQL 17 integration script for this PR.

These are source-level contract tests. They do not replace PostgreSQL execution tests.

## Validation still required

The environment used for this change does not have local `psql` or Docker, and the Free Supabase plan did not provide an isolated development branch for this project. Therefore:

1. Await the new GitHub Actions jobs; they have not yet been observed running at the time of this update.
2. The PostgreSQL 17 CI job uses migration 001 plus a fixture for the live checkout unique index. It is a controlled integration baseline, not a full reproduction of the missing custom migration 002 source.
3. Verify save/load round trips with non-empty rows in all four collections.
4. Verify refund key replay, mismatched fingerprint rejection, tenant isolation, and rollback on invalid payload.
5. Verify the checkout request unique index remains intact.
6. Run RLS and privilege checks after migration.
7. Only then prepare a separately reviewed production rollout and backup/recovery plan.

## Safety status

- This is a draft implementation branch / draft PR only.
- No SQL has been run against the live Supabase project.
- No production migration or RPC deployment occurred.
- No customer row content was read or changed.
- The draft PR is not merged.
