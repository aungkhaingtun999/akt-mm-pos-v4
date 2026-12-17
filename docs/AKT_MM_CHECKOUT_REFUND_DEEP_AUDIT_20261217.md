# Checkout and Refund Deep Audit — 2026-12-17

## Scope and method

Read-only source and test review of the current `main` branch. No production data, Render service, SQL/RPC, deployment, merge, or runtime changes were performed.

- Repository: `aungkhaingtun999/akt-mm-pos-v4`
- Reviewed `server.ts` blob SHA: `8e7729c3f4c5bed0f6ba7a797da967438e3be52a`
- Checkout route: `POST /api/orders`, approximately lines 3429–3851.
- Refund route: `POST /api/orders/:id/refund`, approximately lines 3854–4180.
- Tests reviewed:
  - `tests/checkout-idempotency.test.ts` SHA `e6a9392dccc9b24d682249009eae4b83a1baf23f`
  - `tests/checkout-tenant-replay-auth.test.ts` SHA `6e3c9a7969949ec21fb7a05735f3feb82c803063`
  - `tests/checkout-tenant-replay-http.test.ts` SHA `8d484b20e92c501ca14401f6df272138ccf449d2`
  - `tests/refund-runtime.test.ts` SHA `b30c207193e0e9be5ba142763f1346233259f6ed`
  - `tests/refund-cost-snapshot.test.ts` SHA `3a91af14ac614e0624d14f1179d455cfd294f6a0`

This is a focused audit, not a complete application security certification. “Confirmed source defect” means the reviewed code path itself demonstrates the unsafe behavior; it does not imply that a production incident has occurred.

## Executive findings

1. **Confirmed checkout stock validation defect — repeated cart lines can oversell one variant.** The route validates each requested line against the same pre-deduction `variant.inventoryQty`, then deducts line by line and clamps each balance at zero. It does not aggregate requested quantity by product/variant before validation. A cart with two lines for the same variant can therefore pass even when their combined quantity exceeds stock. The order and sale ledger can record more units sold than were available, while stock is clamped to zero.
2. **Confirmed checkout payment-validation gap — split tender is not validated against the order total.** The route stores rounded split cash/digital inputs and updates shift totals using split cash plus a derived digital remainder, but the reviewed route does not reject negative split cash, split cash greater than total, or a submitted split digital amount inconsistent with the total. This can make the order's stored tender fields disagree with shift accounting.
3. **Refund idempotency and line-identity controls are materially covered by tests.** The runtime suite covers same-key replay, conflicting payload rejection, partial/final refunds, exact sale-line identity for repeated variants, invalid quantities, and sale-time cost preservation.
4. **Refund credit-offset settlement has a financial reconciliation gap to resolve.** The route records the full refund amount and marks the order refunded/partially refunded, but credit-offset reduces the customer's credit balance only by `min(balance, refundAmount)`. If the customer owes less than the refund, the excess is not represented in the shown credit transaction or another explicit customer-credit liability in this route. This needs a documented business rule and tests before treating the settlement as fully reconciled.
5. **Refund cash shift attribution is potentially misleading.** Refund cash is deducted from the current actor's open shift, selected by tenant and cashier identity, rather than visibly linking to the original sale's `shiftId`. This can place a later refund against a different shift from the original sale. Confirm intended cash reconciliation policy.

## Detailed observations

### A. Checkout: controls that are present

- Requires authenticated customer-store operator.
- Requires a UUID-shaped `checkoutRequestId`.
- Resolves the requested tenant and checks `assertTenantAccess` before idempotent replay lookup.
- Replay resolution is tenant-scoped; a matching request/fingerprint replays and changed details conflict.
- Checks discount permission, maintenance read-only mode, suspended tenant status, non-empty cart, finite non-negative discount.
- Validates product ownership by tenant and variant membership under product.
- Validates positive whole-number quantity and current stock for each individual line.
- Recalculates price from pricing rules on the server; validates modifiers against configured product options and minimum selling price floors.
- Validates customer ownership by tenant when a customer ID is provided.
- Captures unit cost on each order line for later refund cost accounting.
- Updates customer credit/loyalty, order, table, shift totals, and item ledger before one `saveDb(db)` call.

### B. Checkout: confirmed repeated-variant oversell path

The route loops over `body.items`. For each line it checks `variant.inventoryQty < reqItem.quantity` before any stock deduction occurs. Later, a separate loop deducts each line from the same variant and applies `Math.max(0, variant.inventoryQty - li.quantity)`.

Example using synthetic values only: available stock = 5; request line A = 4 and line B = 4 for the same product/variant. Each line independently passes the check against 5. The deduction loop records -4 and then -4, while the balance becomes 0 rather than representing the 3-unit deficit. The order records 8 units sold.

**Classification: confirmed source defect.** No test found in the reviewed checkout test files covers duplicate product/variant lines whose aggregate quantity exceeds stock.

**Required future regression tests (not implemented):**
- Same variant repeated in two lines, aggregate exactly equals stock: accept and end at zero.
- Same variant repeated in two lines, aggregate exceeds stock: reject with no order, stock, ledger, customer, table, or shift mutation.
- Different variants of same product: aggregate independently by variant.
- Duplicate lines with modifiers: ensure quantity aggregation is independent of modifier/price line identity.

### C. Checkout: split payment validation gap

The route derives `paymentMethod` from request or defaults to cash. For split payment it stores:
- `splitCashMmk: Math.round(body.splitCashMmk || 0)`
- `splitDigitalMmk: Math.round(body.splitDigitalMmk || 0)`

The shift update uses rounded cash input and computes digital as `Math.max(0, totalMmk - cashPart)`, rather than validating the submitted digital amount and requiring cash + digital = total. The reviewed route does not show a shared validation block that rejects negative, non-finite, over-total, or mismatched split amounts.

**Classification: confirmed validation gap in the route.** The exact downstream UI constraints were not part of this source review and do not substitute for server-side validation.

**Required future regression tests (not implemented):**
- Valid cash + digital exactly equals total.
- Negative cash or digital rejected.
- Cash greater than total rejected.
- Submitted cash + digital below/above total rejected.
- Decimal inputs follow an explicit rounding rule and are persisted consistently.
- Rejected requests leave all state unchanged.

### D. Refund: controls and covered behavior

- Requires authenticated customer-store operator and `processRefund` permission.
- Loads order and checks tenant access before processing.
- Blocks during global maintenance read-only mode.
- Requires UUIDv4-style idempotency key.
- Fingerprints actor, action, reason, settlement, restock flag, and normalized line items.
- Same key/same fingerprint replays the stored response; same key/different fingerprint conflicts.
- Rejects already fully refunded/exchanged orders.
- Tracks previously refunded quantities by sale-line ID; handles legacy pair-only records conservatively when repeated variants make identity ambiguous.
- Validates explicit refund item shape, positive whole quantity, line membership, matching product/variant, and remaining quantity.
- Calculates partial refund from original line gross value and order total; final return receives remaining refundable amount.
- Uses immutable sale-time unit cost when present; legacy fallback uses current variant cost.
- Writes restock or damage ledger entries, updates settlement and order refund metadata, records audit event and idempotency receipt, then calls `saveDb(db)`.

The runtime tests specifically cover:
- Partial then final restock, with cost snapshot unchanged after current cost changes.
- Damaged/non-restocked return cost snapshot.
- Legacy order fallback when no sale-time cost exists.
- Identical retry does not repeat stock, ledger, or shift settlement changes.
- Reusing a key with changed payload is rejected without mutation.
- Exact sale-line identity where same variant has different modifiers/prices.
- Ambiguous legacy refund without line identity is rejected.
- Empty, mismatched, fractional, and excessive refund requests do not mutate.
- Multiple partial refunds on one sale line cannot exceed sold quantity.

### E. Refund: credit-offset settlement gap

For `credit_offset`, the route only enters the balance update when a matching customer exists and `creditBalanceMmk > 0`. It subtracts `Math.min(cust.creditBalanceMmk, refundAmountMmk)` and creates a `refund_offset` transaction for only that offset amount. However, the order's `refundedAmountMmk` increases by the full `refundAmountMmk`, and the receipt reports the full amount.

If refund amount is greater than the outstanding customer credit, the remainder is not represented by this code path as a customer credit or alternate payout. It may be an intended policy (e.g. offset only what is owed), but the API currently accepts `credit_offset` without making the remainder policy explicit in the response or separate settlement record.

**Classification: confirmed reconciliation gap in the route; business-rule intent unknown.** Do not call this a confirmed loss or production incident without ledger/business policy review.

**Required decision and tests before patching:**
- Define whether excess refund becomes customer wallet/store credit, cash/digital payable, or is disallowed.
- Define behavior when customer is missing or has zero credit balance.
- Ensure full refund liability and actual settlement are separately and explicitly recorded.
- Test exact-balance, smaller-balance, zero-balance, missing-customer, and partial-refund cases.

### F. Refund: shift attribution

Cash refund processing finds an open shift for the current authenticated cashier in the order tenant and subtracts refund from that shift's expected cash, adding to its refund cash total. It does not visibly use the original order's `shiftId` in this route.

**Classification: potential accounting attribution defect; intended policy needs confirmation.** If refunds must reconcile against the original shift, this is a defect. If they must reconcile against the cashier's current shift, the UI/reporting policy should make that explicit and tests should enforce it.

## Coverage gaps and next test plan

Before runtime changes, add isolated synthetic tests for:
1. Duplicate-line aggregate stock validation and zero-mutation rejection.
2. Split tender amount validation and shift/order tender consistency.
3. Credit-offset shortfall policy and full settlement reconciliation.
4. Refund on a later shift, including original `shiftId`, current cashier, and shift close reporting.
5. Cross-tenant order/customer/product fixtures to verify refund mutations never touch records outside the order tenant.
6. Refund concurrent duplicate requests / same key arriving simultaneously, because current JSON state and in-process execution need explicit concurrency qualification; existing sequential retry tests do not prove concurrent idempotency.

The tests reviewed run against isolated temporary JSON data directories in their harness. This report does not claim that the tests were executed during this review.

## Recommended priority

- **P0 — Before trusting inventory quantities:** fix and regression-test aggregate same-variant checkout stock validation.
- **P1 — Before trusting tender/shift reports:** validate split payment inputs server-side.
- **P1 — Before claiming credit-offset is financially reconciled:** approve a clear excess-refund settlement policy and add tests.
- **P2 — Confirm intended shift attribution:** decide original-shift vs current-shift policy and encode it in tests.
- **P2 — Add concurrency and cross-tenant negative tests** before the eventual persistence/SQLite migration.

## Explicit non-actions

- No source/runtime files were changed.
- No test was run against production or customer data.
- No SQL/RPC, database migration, Render environment, deployment, merge, or production operation was performed.
- No finding in this report authorizes an implementation, merge, or deployment.
