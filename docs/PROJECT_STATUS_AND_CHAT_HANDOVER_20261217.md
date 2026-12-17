# Akt_MM POS Project Status & Chat Handover
**As of:** 2026-12-17  
**Repository:** `aungkhaingtun999/akt-mm-pos-v4`  
**Application name:** `Akt_MM_+959267772367`  
**Purpose:** Persistent handover record so a new ChatGPT conversation can continue from the real project state without restarting or guessing.

---

## 1. Project identity and operating context

This is the user's active POS/ERP application project. Use the exact application name `Akt_MM_+959267772367`. Do not call the application KALA POS. The GitHub repository is `aungkhaingtun999/akt-mm-pos-v4`.

The user frequently works from an Android phone and sometimes does not have access to the development computer. Prefer GitHub-online, isolated, low-risk work when practical. Do not assume local files are current or synchronized with GitHub.

The user prefers a steady, careful, completion-first workflow: explain the next small step, make an isolated change, run focused tests, inspect the result, and only then continue. Speed is not the priority; correctness and data safety are.

## 2. Product architecture and invariants

### Local-first data ownership
- Local SQLite is intended to be the operational source of truth for business operations, including offline use.
- Cloud/hosted PostgreSQL (including Supabase/Render) is for platform control-plane responsibilities such as tenant, subscription, licensing, and approved future synchronization—not a replacement source for committed local business data.
- A cloud snapshot, reconnect, subscription response, or sync operation must never overwrite newer committed local business data.
- The current runtime still has JSON-backed persistence paths (including legacy `.data/kala-pos-db.json` naming). Do not assume the production runtime has already migrated to SQLite. PR #50's normalized SQLite schema/importer work is design and synthetic groundwork, not a completed runtime migration.

### Security and business integrity
- Enforce tenant and branch isolation on every relevant read/write path.
- Preserve Maker–Checker approvals, immutable inventory/stock movement history, audit trails, refund idempotency, payment references, and financial integrity.
- Monetary values must use integer minor units with explicit half-up rounding at boundaries; do not use SQLite REAL for money.
- Quantities remain canonical decimal text until a precision contract is explicitly approved.
- Owner passwords, Super Admin credentials, TOTP/recovery material, device private keys, and other local authorization secrets remain local-only. Never put them in business backups, cloud sync, logs, or outbox payloads.
- Do not silently repair, discard, merge, reassign, or synthesize financial, inventory, tenant, or branch records.

### Distribution
- The target delivery model includes Windows Installer and Portable ZIP.
- Installer and Portable ZIP behavior must be separately qualified; passing ordinary CI is not proof that either package is safe to release.

## 3. Production and environment guardrails

- The production Render service is reported to track the `main` branch and is live at `akt-mm-pos-v4.onrender.com`.
- There is no confirmed separate staging URL in the recent working context.
- The user has explicitly said there is no budget for new paid services. Do not create Render/Supabase services, paid resources, or cost-incurring environments.
- Do not change production configuration, deploy, merge, run production SQL/RPC, alter production security, or touch customer data unless the user gives explicit approval for that exact action.
- No customer DB, real backup, credential, token, encryption key, or private data should be committed to GitHub. Use synthetic fixtures and disposable test directories only.
- Never ask the user to paste passwords, tokens, TOTP secrets, recovery codes, or private keys into chat.
- If diagnostics are required, prefer read-only checks and redact secrets.

## 4. Completed / merged work known to date

The following PRs were previously recorded as merged:
- **PR #29** — transactional SQLite stock store foundation: atomic balance/movement/idempotency receipt behavior, branch-scoped keys.
- **PR #34** — read-only legacy stock preflight audit.
- **PR #35** — guarded one-time legacy stock migration helper. It is not automatically wired into production runtime.
- **PR #46** — offline-ready shared pricing core.
- **PR #53** — cashier bootstrap data isolation.
- **PR #54** — tenant-safe pricing rules UI.

**PR #63 — Add read-only Super Admin 2FA recovery diagnostics**
- Verified from GitHub on 2026-12-17 as **merged** into `main`.
- Head branch: `fix/super-admin-2fa-readonly-diagnostics-20261216`.
- Head commit: `0311afe79d58a89fe9b81ff4a59c35e8670344b0`.
- The intended diagnostic scope was read-only: no DB save, token consumption, 2FA disable, password change, or secret disclosure.
- Do not infer that this authorizes a new recovery attempt or production security changes.

## 5. SQLite schema / migration / outbox groundwork

### PR #48 — Outbox proof of concept
- Draft branch: `feature/sqlite-outbox-poc-20261215`.
- Isolated POC for durable outbox and state-envelope behavior. Not production-wired.

### PR #49 — Normalized SQLite schema design
- Draft branch: `feature/sqlite-normalized-schema-design-20261215`.

### PR #50 — Normalized SQLite core schema and contract tests
- Draft branch: `feature/sqlite-core-schema-ddl-20261215`.
- Includes migrations 0001–0005, synthetic importer, conversion helpers, and contract tests.
- Does not integrate SQLite into `server.ts`, migrate customer data, change production runtime dependencies, or qualify packaging.
- Mapping audit notes: persisted JSON snapshots may still contain nested monetary values that are not normalized; reports must not treat them as normalized financial columns.
- Production migration still requires broader edge-case analysis, backup/restore qualification, and explicit authorization.

### Important existing runtime caution
- Current runtime still uses JSON persistence paths and cloud snapshot initialization behavior that can overwrite a local JSON mirror. This must be redesigned before a safe local-first SQLite runtime migration.
- Do not wire PR #48/#50 into `server.ts` or activate cloud outbox/sync as an incidental follow-up. Treat runtime migration as a separate, reviewed project with explicit gates.

## 6. Restore safety work — current focus

### PR #64 — Synthetic SQLite Restore Safety Rehearsal
- URL: https://github.com/aungkhaingtun999/akt-mm-pos-v4/pull/64
- State verified 2026-12-17: Open, Draft, not merged.
- Branch: `feature/sqlite-restore-safety-rehearsal-20261216`.
- Latest known head: `f6dedf0d689895b26c7487fd5fa5d418c06504ca`.
- Base: `feature/sqlite-core-schema-ddl-20261215`.
- CI Run #163 was verified successful on Linux and Windows; Typecheck, Build, existing SQLite suites, and restore rehearsal suite passed.
- Test-only harness covers candidate integrity/FK validation, SHA-256, WAL-safe `VACUUM INTO` snapshot, staging and same-directory promotion rehearsal, rollback injection, lock contention, simulated snapshot and ENOSPC failures, staged-copy re-hash, and preserving an existing safety backup.
- It is **not a production restore engine** and is not imported by `server.ts`.

### Production restore design document
- Branch: `design/sqlite-production-restore-20261217`.
- File: `docs/SQLITE_PRODUCTION_RESTORE_DESIGN_20261217.md`.
- Commit creating the design: `bb924d0b160892481bd78ae8c96126be5422aa3c`.
- Design-only document. It covers backup manifest, local authorization, restore state machine, cross-process coordination, Windows behavior, semantic validation, crash recovery, audit reporting, and required test gates.
- No production implementation was authorized or created by that design work.

### PR #65 — Restore Recovery State Machine Model
- URL: https://github.com/aungkhaingtun999/akt-mm-pos-v4/pull/65
- State verified 2026-12-17: Open, Draft, not merged.
- Branch: `test/sqlite-restore-state-machine-20261217`.
- Base: `design/sqlite-production-restore-20261217`.
- Latest known head: `b564190ec7b2a0d58a9ea853142eb1606f861fc7`.
- Two files changed: a pure synthetic state-machine model/test and a CI workflow update.
- Tests model legal transitions and conservative recovery dispositions. No filesystem/database restore operation is implemented.
- GitHub Actions run was **not yet visible/confirmed** at the last check. Do not claim CI PASS until a run for the latest head is fetched and both relevant jobs are verified.
- Keep PR #65 Draft. No merge or deployment.

## 7. Current recommended work sequence

1. **Pause for project handover and orientation.** The user has explicitly said speed is not needed.
2. Verify PR #65 CI for its latest head commit before changing code. If no workflow run appears, inspect workflow trigger configuration and GitHub Actions status; do not claim success.
3. Review PR #65 state transitions and recovery classification carefully. Keep this a pure synthetic model.
4. Continue design review of production restore safety before writing any production filesystem code.
5. If implementation begins, use a new isolated branch and synthetic-only tests first. Add crash/restart recovery and Windows-specific tests before considering any runtime integration.
6. Keep PR #64 and PR #65 Draft until their review and test gates are complete.
7. Do not integrate restore into `server.ts`, switch runtime storage from JSON to SQLite, migrate customer data, change Supabase/Render, merge, or deploy without explicit approval.

## 8. Broader POS work context / pending validation

- Pricing foundation: shared offline-ready pricing core merged in PR #46; tenant-safe pricing rules UI merged in PR #54. Do not claim the entire pricing engine is fully production-qualified without checking calculation, offline, rounding, permissions, and regression behavior end-to-end.
- Camera barcode scanning: user wants phone-camera scanning (Android/Chrome) because they do not have a dedicated barcode scanner. `@zxing/browser@0.2.1` was added in earlier work; end-to-end phone-camera validation remains separate from build/CI success.
- POS sale UI requests recorded: credit-customer address field and transaction reference field for card/KBZ/Wave payments.
- Shift controls: Open Shift / Close Shift visibility and confirmation safeguards were previously raised.
- Expense UI: trash/delete behavior was reported as risky; deletion should require explicit confirmation and audit protection.
- Sales attribution/reporting: user reported a staff sales attribution issue (sales made by one staff member not appearing under that staff member); verify data ownership and report filters rather than assuming resolved.
- These items are context and pending validation, not claims that they are currently broken or fixed. Re-check current code/PR state before acting.

## 9. User workflow and communication preferences

- Speak Burmese by default, with respectful and clear phrasing. The user often addresses the assistant as “ဆရာကြီး”.
- Do not address the user by their account name.
- Explain the purpose and risk before each meaningful code or platform change.
- Prefer one focused task at a time; avoid large, speculative batches.
- For any destructive or security-sensitive action, state what will change and obtain explicit approval before acting.
- Never imply that a PR is merged, deployed, production-tested, or customer-safe merely because CI passed.
- Clearly distinguish: (a) synthetic tests, (b) CI, (c) staging validation, and (d) production validation.
- When the user says “ဆက်ပါ”, continue from the latest verified GitHub state; do not restart from project setup or ask them to repeat known context.
- When starting a new chat, read this handover and verify live PR/commit/CI status before proceeding. Do not rely on old SHA/status without checking GitHub.
- User explicitly prefers a calm, careful approach over speed.

---

## 10. New-chat opening instruction

Paste or refer to this handover at the beginning of a new chat and use the following instruction:

> Continue the existing Akt_MM_+959267772367 POS project from the latest verified GitHub state. Do not restart from the beginning. First verify PR #64, PR #65, their current head commits, and CI. The project is offline-first with local SQLite as the intended operational source of truth; current runtime still has JSON-backed persistence and is not yet safely migrated. PR #64 is a synthetic restore rehearsal, PR #65 is a synthetic restore state-machine model, and the production restore design is documentation only. Keep all work isolated and synthetic. Do not merge, deploy, modify production, touch customer data, create paid services, or change Supabase/Render without explicit approval. Work slowly, explain risks, test each small step, and continue in Burmese.

**This handover is a project status snapshot, not proof that every pending item is complete. Verify GitHub before each continuation.**
