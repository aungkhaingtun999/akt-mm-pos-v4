# Staff Sign-In PostgreSQL Challenge Adapter — Isolated Draft (2026-12-19)

## Scope

Added only to `feature/staff-signin-id-preservation-20261219`:

- `db/staff-signin/001_staff_device_challenges.sql`: draft PostgreSQL table/index definition.
- `server/staff-device-challenge-postgres.ts`: parameterized PostgreSQL adapter implementing `StaffDeviceChallengeStore`.
- `tests/staff-device-challenge-postgres.test.ts`: three adapter contract tests.
- `package.json`: includes the adapter test file in `npm run test:staff-signin`.

No SQL was executed. No Neon branch, Supabase project, Render service, production database, staff route, login flow, or main branch was changed.

## Atomic consume rule

The adapter performs one conditional `UPDATE ... RETURNING` statement. It requires every challenge binding to match, `issued_at <= consumed_at`, persisted `expires_at > consumed_at`, and `consumed_at IS NULL`. Only one concurrent transaction can change the row from unconsumed to consumed; subsequent attempts return no row and are rejected.

The adapter uses parameterized SQL and does not interpolate caller values into SQL text.

## Important limitations

- This is a code-level adapter contract, not a verified PostgreSQL integration.
- Unit tests use a query stub. They do not prove real PostgreSQL locking/concurrency behavior.
- The draft SQL has not been applied to any database.
- Challenge issuance, HTTP endpoints, device-key registration/revocation, server key rotation, and staff creation integration remain unimplemented.
- Existing staff IDs, email login, session subjects, and SQLite/offline operational data remain untouched.
- The proposed MOD-10 check digit is still not confirmed by the user and must not be enforced in a database or production workflow.

## Verification status

The test script now includes three new adapter tests (22 total tests across the three test files). Tests, typecheck, build, and CI have **not** been run in a clean checkout. Do not describe this change as tested or production-ready until those checks run.
