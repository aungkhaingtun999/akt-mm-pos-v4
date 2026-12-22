# Tenant-Wide Multi-User Offline-First Sync

## Status and scope

This document defines the implementation contract for tenant-wide offline operation. It is not a claim that the system is complete. PR #87 remains unchanged; PR #88 is the active Draft implementation and is not merged or deployed.

Target repository: `aungkhaingtun999/akt-mm-pos-v4`

Starting point: `feature/tenant-device-sqlite-sync-20261221` at `cf4efee180f5ee8c51442c73af4274f11fd1399a`.

## Current implementation progress (22-12-2026)

Current branch: `feature/tenant-wide-offline-sync-20261222`.

- Local pending aggregate intents are separated into `local_pending_records`, scoped by tenant + device + actor; the OPFS regression scenario verifies same-device actor isolation.
- Sync event contract now requires schema version 1, and the local outbox persists that version with a repeatable SQLite migration.
- The server now persists tenant-scoped monotonic accepted revisions and an idempotent change feed in the same database snapshot as accepted checkout operations.
- The existing authenticated `POST /api/orders` command publishes the accepted order plus related product, stock-movement, customer, shift, and table changes. It continues to use the established checkout pricing, stock, permission, and idempotency validation; no generic client-state patch endpoint was added.
- Authenticated `GET /api/sync/changes` reads a bounded tenant cursor page and projects records through the current user's sanitized bootstrap permissions. Platform Super Admin is excluded from this endpoint and the private sync feed is omitted from Super Admin bootstrap.
- The client polls the change feed while online and after reconnect. For now it refreshes the existing authenticated bootstrap snapshot rather than applying individual change records into each local aggregate table. The actor/device cursor and refreshed snapshot are committed together in one SQLite transaction.
- Checkout sync receipts now accept the actual server-allocated revision rather than assuming every accepted event has revision 1.

This is a working first downsync slice, not tenant-wide completion. Offline Maker inventory approval submission is wired through the actor/device-private outbox and the existing server validation endpoint; Checker approval remains an online decision. Customer create/update and credit sale/repayment/manual-adjustment commands now use actor/device-private SQLite outbox entries and upload through existing authenticated customer endpoints. Server event IDs are payload-fingerprint-bound for exact retries; the change feed includes customer profiles, credit ledger transactions, and cash-shift totals affected by repayments. Cash repayments are deliberately not queued offline because they must be attributed to the original cash shift. Customer deletion remains online-only and is now blocked when credit balance, credit transactions, or order history exists, preserving financial references; only history-free customer deletion is accepted and published as a tenant tombstone. Manager/Owner non-cash expenses now use the private outbox, idempotent server acceptance, and permission-filtered downsync. Cash-drawer expenses remain online-only because they must be attributed to the original shift. Held-ticket creation is also queued privately offline and uploaded with a stable ID and exact-retry protection. Table status changes carry the base status observed on the device; the server rejects stale updates with a conflict instead of overwriting a change made on another device. Accepted held tickets and table changes are included in the permission-filtered feed. Kitchen status transitions now use the same private outbox and carry the device-observed base status; stale transitions are rejected, and serving an order publishes the resulting table release. Shift opening and closing remain online-only: accepted transitions append tenant change-feed revisions and actor-attributed audit log entries, and exact same-actor/same-count close retries replay the accepted receipt while a different count is rejected. Checkout now captures the checkout-time shift ID (or explicit null); the server validates tenant, actor and open status and refuses to move a delayed offline sale into a later shift. Legacy pending checkout intents without a shift snapshot are held for manual review. Checkout acknowledgement accepts the actual tenant-global revision rather than assuming revision 1. Opening/closing cash amounts now reject negative, non-finite, and explicit-null values; invalid stored expected cash blocks closure for manual reconciliation. Accepted online-only refunds now publish order and affected cash-shift changes to the tenant feed, with exact retries adding no duplicate revisions. Cash reconciliation and shift-linked cash movements therefore remain release blockers. Refunds/exchanges remain online-only, although accepted refund/order and cash-shift results now downsync. Held-ticket deletion and table creation/deletion are now published as tenant tombstones; deletion projections pass only tenant-matched tombstones, and a table can be removed only when available with no active order. Direct catalog workflows, expense reversal/deletion, and other domains remain outstanding. Pending customer create/update profiles and expense records are restored into the authenticated UI snapshot, while credit intents are not optimistically replayed over a potentially newer cached balance. Individual change application, cursor-expiry recovery, complete permission tests, and full multi-device acceptance remain release blockers.

## Non-negotiable architecture

1. Local SQLite is the durable operational workspace while a device is offline.
2. The central server is authoritative for accepted shared tenant state, authorization, business-rule validation, concurrency control, idempotency, and audit.
3. Every local mutation is committed atomically with an immutable outbox event before the UI reports it as safely saved offline.
4. Every event carries tenant, canonical actor/staff ID, device ID, globally unique event ID, aggregate identity, operation, base revision, occurrence time, schema version, and payload.
5. A device acknowledges an event only after validating a matching server receipt. Acknowledgement on one device must never delete or acknowledge another device's outbox.
6. Server-approved changes are delivered back to each authorized tenant device using a tenant-scoped change cursor/revision and permission-aware projection.
7. Shared tenant records and private actor/device pending work are different concepts: shared catalog/customer/business data may be visible to authorized users, while an individual's unaccepted pending intent and sensitive local workspace metadata remain actor/device scoped.
8. Platform Super Admin remains outside tenant POS offline storage and tenant synchronization.

## Verified baseline gaps at PR #87 head

- The browser SQLite filename is derived from tenant ID + device ID. Actor ID is attached to the opened identity and checked by mutation helpers, but the physical database is not a separate file per actor.
- The generic outbox schema and event contract exist, but the active UI integration located in `src/App.tsx` queues and replays offline checkout only.
- Checkout replay uses actor/device-filtered pending checkout reads, exact request identity, server validation, and a matching sync receipt.
- The generic local outbox reader currently lists pending events by tenant, not actor/device. Any future shared-device sync coordinator must claim/send only events belonging to the currently authenticated actor/device and must preserve other users' pending events.
- The current client mutation handlers for inventory approval requests, customer create/update/credit/delete, expenses, shifts, held tickets, tables, refunds, staff/catalog administration, and other domains call HTTP APIs directly. These paths are not yet a general offline mutation pipeline.
- The local record table has tenant/aggregate keys and no complete server-to-device change-feed application/reconciliation flow was found in the current sync foundation.
- Existing automatic reconnect retry is tied to pending offline checkout, not all tenant operations.
- Existing generic aggregate types include order, stock_movement, product, customer, shift, expense, and staff; the presence of a type does not prove its domain mutation paths are wired for offline sync.

## Required event envelope

The shared event contract must be versioned and validated:

- `eventId`: UUID/idempotency key, immutable across retries.
- `tenantId`: authenticated tenant scope.
- `actorId`: canonical staff identity; never replace with display name or email.
- `deviceId`: durable device/profile identity.
- `aggregateType`, `aggregateId`: domain entity identity.
- `operation`: domain command/event, not an unrestricted client-side database patch.
- `baseRevision`: server revision observed when the operation was prepared.
- `occurredAt`: client timestamp for audit context, not a trusted ordering authority.
- `schemaVersion`: payload contract version for migrations.
- `payload`: validated command data with no authority to grant permissions.

The server derives the authenticated actor from the session. It must reject mismatches between session actor/tenant and event envelope. Client-provided actor names, roles, permission flags, prices, balances, stock results, or audit claims are never authoritative.

## Domain coverage inventory

Implement and test each domain through the same durable command/outbox framework, while retaining domain-specific server validation:

1. Sales/orders, payment tender intent, refunds/returns, and receipts.
2. Inventory receipts, stock adjustments, stock transfers, batch/lot movements, and stock ledger.
3. Product/catalog changes, pricing rules, modifiers, and approval workflow.
4. Customer profiles, credit transactions, and loyalty updates.
5. Expenses and cash-drawer movements.
6. Shifts, opening/closing cash, and shift-linked transactions.
7. Tables, held tickets, and kitchen/order status where enabled.
8. Staff and permission administration only where policy explicitly permits offline preparation; sensitive role/credential changes should normally require online server approval.
9. Tenant settings and platform administration are not ordinary offline staff mutations; keep platform control-plane actions online and separate.

## Sync protocol

### Upload

- Read only current actor/device pending events; never sweep another actor's queue.
- Preserve causal dependencies and per-aggregate ordering.
- Send bounded batches with stable event IDs.
- Server validates session, tenant membership, role/permission, business invariants, and base revision inside an atomic transaction.
- Server stores an idempotency receipt keyed by tenant + event ID and a payload fingerprint. Exact replay returns the original receipt/result; changed payload under the same event ID is rejected.
- Return accepted revision and canonical server result/change cursor.
- Client validates the receipt, then atomically acknowledges only the matching local event.
- Retry transient network/5xx failures with bounded backoff. Permanent validation/conflict failures remain durable and visible for explicit review; they must not silently disappear.
- A poison event must not silently discard later events. The scheduler may isolate independent aggregates while preserving dependency ordering and must clearly report blocked dependants.

### Download / reconciliation

- Provide a tenant-scoped, authenticated change feed with opaque cursor or monotonically increasing server revision.
- Filter projections by current actor's permissions and tenant membership.
- Apply server changes transactionally to local shared records without overwriting newer unacknowledged local intent.
- Preserve local outbox and actor/device pending records during downsync.
- Store cursor only in the same transaction as successfully applied changes.
- Detect cursor expiry and recover using a safe, permission-filtered snapshot plus a new cursor.
- Re-authentication must re-check tenant and staff identity before opening the workspace or applying changes.

## Conflict policy by domain

- Sales, payments, refunds, credit transactions, and stock movements are append-only commands with server-side validation and idempotency; do not merge them as arbitrary object overwrites.
- Product/pricing/customer profile edits use base revision checks and explicit conflict resolution; never silently use last-write-wins for money, prices, stock, or permissions.
- Stock availability is revalidated centrally at acceptance time. Offline stock is provisional and must be shown as such.
- Approval-required operations remain pending approval; an offline maker action must not bypass checker authorization or separation of duties.
- Deletes should be tombstones/authorized commands where history or references exist, not destructive client-side removal.

## Shared-device and privacy model

- One tenant/device SQLite database may contain shared tenant cache plus multiple actors' private pending events, but all reads and writes must be scoped by authenticated tenant, actor, device, and permission.
- The active user's logout must not delete other actors' pending events.
- On user switch, close/reopen or rebind the database through a guarded identity transition; never expose prior actor's private pending list or cached private workspace.
- Shared business data is available only through permission-filtered selectors. UI hiding alone is not an authorization boundary.
- Device loss, browser storage eviction, and local data backup/restore require explicit recovery behavior and must not claim that unsynced data exists on the server.

## Implementation sequence

1. **Foundation audit and contract**: map every mutation path, define schema versioning, event lifecycle, actor/device queue isolation, and change-feed cursor.
2. **Local command framework**: transactional local domain mutation + immutable outbox, actor/device-scoped claiming, interrupted-send recovery, and durable conflict state.
3. **Server ingestion**: authenticated batch endpoint, per-event authorization/domain validation, idempotency receipts, aggregate revisions, audit attribution, and atomic commits.
4. **Downsync**: permission-aware change feed, cursor persistence, transactional application, snapshot recovery, and no clobbering pending local work.
5. **Domain rollout**: Inventory/stock first with concurrency tests, then customer/credit, expenses/shifts, tables/held tickets, and other approved domains. Keep sales/payment/refund semantics separately validated.
6. **Reconnect/recovery UX**: tenant/device sync status, actor-specific pending queue, conflict review, retry controls, and safe account switching.
7. **Tenant-wide regression**: multi-user/multi-device, offline/online, concurrency, interruption, replay, permissions, data integrity, and audit verification.

## Acceptance tests (must pass before calling the system complete)

- Owner, Manager, Cashier A, Cashier B, and Inventory Staff can each create authorized offline work.
- On a shared browser/device, one actor cannot read, edit, acknowledge, or delete another actor's pending events.
- On separate devices, each actor's events upload with original canonical actor identity.
- Two users concurrently sell or adjust the same stock: no negative/duplicated stock, no duplicated ledger, and conflicts are explicit.
- A server-approved change from Device A reaches Device B only if the current actor is authorized.
- Downsync never deletes or overwrites another device's pending local event.
- Exact replay is idempotent; changed payload with reused event ID is rejected.
- A crash at every upload/receipt/acknowledgement boundary recovers without duplicate business effects.
- Offline-created records preserve actor attribution and audit trail after upload and downsync.
- Permission revocation, tenant suspension, session expiry, and account switching block unauthorized sync without destroying pending data.
- Schema upgrade and snapshot recovery preserve pending outbox records and cursor correctness.
- Platform Super Admin remains excluded from tenant POS database and tenant sync.

## Safety and release gates

- Work only on an isolated feature branch based on the verified PR #87 head.
- Keep PR #87 Draft and do not merge or deploy until the full acceptance suite passes and the owner explicitly approves promotion.
- Do not execute production Supabase SQL/RPC, modify Render/Neon production configuration, or run Windows EXE packaging as part of this work.
- Preserve canonical staff IDs, password hashes, transactions, stock ledgers, and audit history.
- Run focused tests after each domain slice, then full CI/regression before promotion.
