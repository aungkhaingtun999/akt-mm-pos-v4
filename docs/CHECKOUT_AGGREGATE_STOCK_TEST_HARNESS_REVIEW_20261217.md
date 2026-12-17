# Checkout Aggregate-Stock Reproduction Harness Review — 2026-12-17

## Scope

Read-only review of:
- `tests/checkout-stock-aggregate-characterization.test.ts` on `test/checkout-stock-aggregate-repro-20261217`
- `.github/workflows/ci.yml` on the same branch
- supporting `server.ts`, `server/auth.ts`, and `server/seed.ts`

No runtime source was changed. No test was executed. No CI workflow was dispatched. No PR was created, merged, or deployed.

## Confirmed source behavior

The checkout route in `server.ts` validates each requested line against the same pre-deduction `variant.inventoryQty`. The stock deduction occurs after line validation. Therefore, two lines for the same variant can each pass independently even when their aggregate quantity exceeds stock. This source-level observation is consistent with the existing P0 finding; it is not a claim that the new test has run successfully.

The proposed fixture uses seeded tenant `ten_mingalar_mart`, product `prod_ret_1`, variant `var_ret_1a`, and manager `stf_mm_mgr`. The test sets that variant's synthetic stock to five and submits two lines of four each.

## Harness review

Positive observations:
- `SESSION_SECRET` is set before importing `server/auth.ts`, so the generated test token and child server can share the same secret.
- The child process is launched with `AKT_MM_POS_TEST_MODE=1`, a temporary `AKT_MM_POS_DATA_DIR`, and a test port.
- `server.ts` confirms test mode disables automatic backups and binds to loopback; the test database path is separate from the normal `.data` directory.
- Supabase environment values are explicitly blanked for the child process.
- The fixture reads the JSON database before and after the request and checks stock plus sale-ledger totals.

Caveats to address before relying on the test:
1. The selected port is released before the child server binds it. This creates a small port-allocation race. Prefer a harness that reserves/coordinates the listener or retries safely on `EADDRINUSE`.
2. Child stdout/stderr are ignored. Startup failures become a generic timeout and lose the diagnostic cause. Capture stderr (with bounded output) and include it in setup failure messages.
3. Cleanup is best-effort. Ensure the child exit is awaited and the temporary directory is removed even if startup fails partway through.
4. The test asserts the unsafe outcome (HTTP 201, quantity eight, stock zero). This is a characterization test only, not the desired regression contract. It must not be treated as a passing safety test or retained as a permanent green assertion after the fix.
5. The test currently exists under `tests/*.test.ts`, so a full test-suite invocation would execute it if the suite is run on this branch.

## CI trigger finding

The checked-in workflow has:
- `push.branches`: only `feat/super-admin-name-totp-2fa-20261213`, `feat/supabase-postgres-database-20261214`, and `fix/plan-api-validation-20261214`
- `pull_request.branches`: `main`
- `workflow_dispatch`

The reproduction branch is not in the push allowlist. No pull request from it was created. Therefore, the absence of a push-triggered CI run for this branch is explained by the workflow configuration; it is not evidence of a passing or failing test.

## Recommended next sequence

1. Improve the harness diagnostics, port handling, and cleanup on an isolated test-only branch.
2. Keep the unsafe characterization out of the normal CI suite. Prefer a separately named audit/reproduction script or a gated opt-in test, while adding the desired safe-contract regression test when the runtime fix is approved.
3. Prepare a narrowly scoped P0 runtime patch: aggregate requested quantities by tenant/product/variant, validate the aggregate against available stock before any order, stock, ledger, shift, or payment mutation, and fail closed with no partial writes.
4. Add tests proving the rejected checkout leaves the entire synthetic database unchanged, plus tests for distinct variants, repeated lines, tenant isolation, and concurrent checkout behavior.
5. Request explicit approval before changing runtime checkout code. Keep the work off `main`; do not merge or deploy without separate approval.

## Status

- Source review: completed for the files listed above.
- Harness execution: not run.
- CI: no run confirmed for the reproduction branch.
- Runtime changes: none.
- Production data, database, Render, and Supabase: untouched.
