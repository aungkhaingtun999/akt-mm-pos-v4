# Supabase Live Baseline — 2026-12-15

Repository: `aungkhaingtun999/akt-mm-pos-v4`
Review branch: `feature/offline-sync-safety-design-20261215`
Supabase project: `Akt_MM_+959267772367`
Project ref: `urhzylsheozwwgkzsknl`
Region: `eu-west-1`
PostgreSQL: `17.12`
Project status at inspection: `ACTIVE_HEALTHY`

## Scope and safety

This inspection used read-only project metadata, catalog queries, migration history queries, RPC definitions, privilege checks, and Supabase advisors. No customer rows were queried. No data was inserted, updated, or deleted. No DDL/RPC was executed. No migration was applied.

## Live schema facts

- The 17 existing `public.akt_mm_*` application tables exist.
- All 17 have RLS enabled.
- `anon` and `authenticated` have no SELECT grants on these application tables.
- `service_role` has SELECT grants.
- `akt_mm_load_state`, `akt_mm_save_state`, and `akt_mm_sync_collection` are executable by `service_role`; not executable by `anon` or `authenticated`.
- The three inspected RPC definitions are invoker-context functions (not SECURITY DEFINER) and set an empty search_path.
- This matches the server-only access model. The advisor's `RLS Enabled No Policy` INFO findings are expected for these tables while browser roles have no grants; do not add permissive policies merely to silence the INFO lint.

## Two separate migration histories

The custom application table `public.akt_mm_schema_migrations` contains:
- `202612140001` — applied 2026-12-13 18:04:59 UTC
- `202612140002` — applied 2026-12-14 10:25:29 UTC

Supabase's own migration listing reports a separate migration:
- `20261214102529` — `checkout_request_unique`

These are distinct tracking mechanisms. Do not assume their version values are interchangeable. The source SQL for application version `202612140002` was not located in the reviewed GitHub branch during this pass. Recover and compare that exact SQL before authoring or applying a later application migration.

## Confirmed application-state omissions

The current inspected `PosDatabase` includes optional properties absent from the inspected current cloud load/save contract:

| Property | Shape | Correct persistence treatment |
|---|---|---|
| `locations` | Tenant-owned `BranchLocation[]` | Tenant-scoped collection; validate parent tenant |
| `pricingRules` | Tenant-owned `PricingRule[]` | Tenant-scoped collection; preserve approved/pending/rejected status and version |
| `planDefinitions` | Platform-wide `PlanDefinition[]` | Global platform collection; must not be forced into tenant_id FK |
| `refundIdempotencyRecords` | Private `RefundIdempotencyRecord[]` | Dedicated private server-only receipt storage; unique idempotency scope; do not include in public bootstrap |

A correct repair is not simply adding all four to the generic tenant collection function. `PlanDefinition` has no `tenantId`; refund receipts are private replay records and need uniqueness and access constraints. Preserve their intended authority and privacy separately.

## Supabase advisor baseline

- Security INFO: 17 `rls_enabled_no_policy` findings, one per server-only application table. This is consistent with RLS enabled plus no browser-role table grants.
- Performance INFO: 11 tenant-position indexes currently reported unused. Do not remove these based on a single advisor snapshot; they may be newly created or useful after expected workload begins.
- No warning or critical finding was returned in the inspected advisor output. This statement is limited to the advisor checks returned at inspection time, not a general security certification.

## Required migration plan (not applied)

Before a schema repair migration is authored:

1. Recover the exact source for application migration `202612140002` and compare it with the live catalog.
2. Define a schema version contract and explicit JSON serialization contract for every persisted `PosDatabase` property.
3. Add a platform-wide plan definitions table or equivalent storage with strict service-role-only access.
4. Add a tenant-scoped locations collection and pricing rules collection with tenant FK and payload identity checks.
5. Add a private refund receipt table keyed at minimum by tenant + request id, retaining request fingerprint, order reference, original response snapshot, refund amount, and timestamp. Define retention and backup behavior.
6. Update load/save RPCs atomically and maintain strict service-role-only execution. Do not expose private refund receipts through any bootstrap response.
7. Add round-trip tests that prove all collections and private receipts survive cloud save/load, plus negative tests for tenant mismatch, duplicate refund key, conflicting fingerprint, and missing required fields.
8. Validate on an isolated Supabase development branch before considering production.

## Branching and cost

The Supabase project currently reports only its default `main` branch. Creating a development branch may incur hourly compute/usage charges and requires cost confirmation. No branch was created in this inspection.

## Explicit non-actions

- No production schema change.
- No SQL migration applied.
- No RPC invoked for data mutation.
- No customer data rows read or changed.
- No GitHub PR merged.
