# Workspace Hero Cards (Slice A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two workspace hero surfaces. (1) A "Why I stopped" card that explains, per closed 4-value SkipReason, which threads the abstention gate held back — with gate errors and the ~10% exploration slice shown separately, never conflated with skips. (2) Door 3 ("What should I publish this week?") shows a one-line "Learned from you" / "Pivoted from ledger" provenance pill citing `[ledger id]` with an http(s)-only source link, plus an inline founder correction form that redirects the recommendation immediately.

**Architecture:** Pure, dependency-free aggregator (`lib/workspace/abstention-summary.ts`) + presentational JSX card; a pure http(s) URL guard (`lib/ui/safe-http-url.ts`) shared by the pill and the correction form; `ContentRecommendation` gains structured provenance fields; the composer keeps its existing "pure decision + presentational view + client wrapper" split.

**Tech Stack:** TypeScript, React (server-renderable JSX), vitest 4 (node env, `@/` alias), pnpm. No new dependencies.

**Spec:** Orchestrator task message (3 Dec 2026), branch `feat/workspace-hero-cards` off main `dbc6f48`.

## Global Constraints

- Zero live model/provider calls (the gate's judge seam is only ever a local test double).
- Zero prod DB writes; zero Cloudflare/Neon changes. Tests run with the in-memory backend; `TEST_DATABASE_URL` is unset so database tests skip.
- `test/fixtures/parity/contracts.json` and `drizzle/meta/_journal.json` untouched.
- All card/pill/receipt/gate UI is plain JSX: no `dangerouslySetInnerHTML`, no `innerHTML`.
- Never push to `main`; no PR in this slice. Local commits on `feat/workspace-hero-cards` only.
- TDD: failing test first, watch it fail, minimal code, watch it pass.

## Design

### Approaches considered

1. **Pure aggregator + injected records (chosen).** `summarizeAbstentions(records)` classifies gate results the caller already holds; the card renders the summary. No store, no route, no schema.
2. **Mount the card on `/workspace` backed by a persisted gate-decision log.** Rejected for this slice: `evaluateAbstentionGate` has no pipeline caller and no persisted decision log in this checkout (`grep` finds it only in `lib/gate`, `lib/exemplars`, schema types and tests). A data source needs a schema/contract decision, which is a Liam checkpoint.
3. **Derive the pill's variant from `ledgerConflicts`/`label` text.** Rejected: a trust label ("Learned from you") keyed off an incidental number or a string prefix mislabels silently when either changes. The recommendation carries a typed `kind` instead.

### Decisions

- **D1 — Three buckets, strict precedence.** `error` > `exploration` > `skip`. An `error` record (fail-open) is never a skip. An exploration-flagged record was *not* skipped (it stayed visible), so it is not counted under any reason. Plain surfaces, including shadow-mode would-skips, are only counted as "checked".
- **D2 — Closed enum stays closed.** A skip-status record whose reason is missing or out of enum is filed under `insufficient-evidence`, mirroring the gate's own coercion; never a fifth bucket, never dropped.
- **D3 — Card is not mounted.** `components/why-i-stopped-card.tsx` and the aggregator ship tested but unmounted; wiring needs the decision log from approach 2. Reported explicitly rather than shown as an empty placeholder.
- **D4 — Provenance is structured.** `provenance[]` gains `kind: "correction" | "competitor_event"` and `summary`; the recommendation gains `topic`. Additive, so the Door 3 replay (which rebuilds from the ledger) stays roll-forward compatible. `label` is kept unchanged (pinned by `test/cross-workflow-ledger-proof.test.ts`).
- **D5 — Safe links render from a normalized URL.** `parseSafeHttpUrl` accepts only `http:`/`https:` with no embedded credentials and returns the parsed `URL`; the pill renders `url.href`, so the string that was validated is exactly the string in the DOM. Anything else renders as the non-link text "No safe source link".
- **D6 — Correction body follows the spec literally.** `{ workspaceId, kind: "correction", writtenBy: "founder", topic, summary, sourceUrl, supersedesId? }` with `supersedesId = recommendation.decisionId` when present and omitted otherwise (a correction-of-a-correction does not chain-supersede; flagged as a follow-up).
- **D7 — Refresh reuses Door 3.** After a 201 the composer re-posts `{ workspaceId, workflow: "content" }` to the existing orchestrator route — exactly what tapping the chip again does — and swaps in the returned recommendation. On any failure the inline form shows an alert and does not refresh.

### What could break

- `ContentRecommendation` shape: additive only; one test literal gains `kind`.
- Composer markup: the existing unvalidated `href={citation.sourceUrl}` is replaced by the guarded pill (a security fix).
- Client bundle: composer gains a small form and the pill.

---

### Task 1: http(s) URL guard

**Files:** Create `lib/ui/safe-http-url.ts`; test `test/workspace-hero-cards.test.ts`

- [ ] Write failing tests: accepts http/https and returns a normalized `URL`; rejects `javascript:`, `data:`, protocol-relative, credentialed and non-string input.
- [ ] Verify red, implement `parseSafeHttpUrl(value: unknown): URL | null`, verify green.

### Task 2: Abstention summary aggregator

**Files:** Create `lib/workspace/abstention-summary.ts`; test `test/workspace-hero-cards.test.ts`

- [ ] Write failing tests using the real gate: reason grouping in `SKIP_REASONS` order; error vs skip separation; exploration slice separate; shadow would-skips not held back; out-of-enum reason coerced; empty input.
- [ ] Verify red, implement `summarizeAbstentions`, `SKIP_REASON_LABELS`, `EXPLORATION_CHECK_LABEL`, verify green.

### Task 3: "Why I stopped" card

**Files:** Create `components/why-i-stopped-card.tsx`; test `test/workspace-hero-cards.test.ts`

- [ ] Write failing tests: heading + labelled section, reason rows, exploration heading verbatim, error wording, empty → renders nothing, markup escaping, no `dangerouslySetInnerHTML`.
- [ ] Verify red, implement the card, verify green.

### Task 4: Provenance pill + structured recommendation

**Files:** Create `components/learned-from-you-pill.tsx`; modify `lib/workflows/content-ledger.ts`; update the literal in `test/cross-workflow-ledger-proof.test.ts`; test `test/workspace-hero-cards.test.ts`

- [ ] Write failing tests: both variants, `[ledger id]`, safe link, `javascript:` blocked, recommendation carries `kind`/`summary`/`topic`.
- [ ] Verify red, implement, verify green (including `test/cross-workflow-ledger-proof.test.ts`).

### Task 5: Inline correction form and submission wiring

**Files:** Modify `app/workspace/composer.tsx`; test `test/workspace-hero-cards.test.ts`

- [ ] Write failing tests: `buildCorrectionRequest` body + validation; `submitCorrection` order and failure paths against the real route handlers (memory backend); view renders form/pill/states; no form without a recommendation.
- [ ] Verify red, implement, verify green.

### Task 6: Verification and commit

- [ ] `pnpm typecheck`
- [ ] `pnpm vitest run test/workspace-hero-cards.test.ts test/workflow-composer.test.ts test/workspace-page.test.ts`
- [ ] Full `pnpm vitest run`
- [ ] `pnpm build`
- [ ] Confirm `git status` shows no change to `contracts.json` or `drizzle/meta/_journal.json`; commit on `feat/workspace-hero-cards`.
