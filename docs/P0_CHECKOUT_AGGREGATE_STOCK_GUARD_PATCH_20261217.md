# P0 Checkout Aggregate Stock Guard — Patch Notes (2026-12-17)

## Scope and safety

This patch changes only checkout stock validation and its synthetic regression test. It is isolated on `fix/checkout-aggregate-stock-guard-20261217`.

No production database, Render service, Supabase project, credentials, customer records, or local customer data were accessed or changed. No merge or deployment was performed.

## Runtime change

In `server.ts`, after cart lines are priced and before discount/payment/customer/order/stock/ledger/shift mutations, checkout now:
1. Aggregates requested quantities by tenant, product, and variant.
2. Resolves the matching tenant-owned product and variant.
3. Rejects invalid/non-finite/non-positive aggregate demand and demand greater than current stock with HTTP 400.
4. Returns before any checkout persistence mutation when aggregate stock is insufficient.

The subsequent stock deduction no longer clamps the balance to zero. It subtracts the validated line quantity exactly, preserving the invariant that accepted checkout demand cannot silently exceed stock.

The existing per-line validation remains in place as an early rejection. The aggregate check is the authoritative duplicate-line guard.

## Regression test

Renamed and replaced the previous unsafe characterization test with:
`tests/checkout-stock-aggregate-regression.test.ts`

The synthetic test initializes a temporary JSON database, sets one variant to five units, submits two four-unit lines for the same variant, expects HTTP 400, and deep-compares the entire persisted database before and after the request. It therefore checks that orders, stock, item ledger, shifts, customers, and other persisted fields remain unchanged.

The test harness captures child stdout/stderr so startup failures include diagnostics. It still chooses an available port by opening and closing a temporary listener; a small port-allocation race remains possible and is documented for future hardening.

## Verification status

- GitHub source edits: committed on the isolated branch.
- GitHub fetch-back verification: pending final check.
- GitHub Actions CI run #308: typecheck PASS; production build PASS; test suite FAIL (236 passed, 3 failed).
- The new aggregate-stock regression test itself PASS.
- Three failing existing runtime assertions report stock balances unchanged (48 vs expected 47/46) in `pricing-rule-approval-runtime.test.ts` and `refund-runtime.test.ts`. The cause has not yet been isolated against the base commit; do not classify these as unrelated or as caused by this patch until a base-commit comparison is run.
- Separate Cashier Report Browser E2E workflow run #48 was still in progress at the time of this update.
- No local Node test execution was performed.
- Production behavior: not verified and not changed.

## Important limitation

This patch addresses duplicate cart-line aggregate overselling within one synchronous checkout handler. It does not by itself provide cross-process or distributed stock reservation/locking. If multiple server processes can concurrently checkout the same stock, a transactional shared persistence/locking design remains necessary before claiming full concurrency safety.
