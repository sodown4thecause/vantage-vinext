# Reviewed Learning Evals (Issue #90) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove reviewed learning improves the next recommendation: offline exemplar-gated retrieval, narrow versioned skill-diff proposals, a blind 3-arm holdout comparison with a hard promotion gate, and idempotent promotion / instant rollback.

**Architecture:** Mirror the #89 exemplar pattern exactly: workspace-scoped in-memory engine behind `memoryBackend()` (non-memory refuses until Liam applies the pinned migration), pure exported helpers for split/order/gate math, thin zod-validated REST routes reusing `authorizeWorkspace`, aggregate-only PostHog telemetry. All candidate generation is deterministic local string composition — zero model/provider calls, zero network.

**Tech Stack:** TypeScript, zod v4, vitest (node lane), drizzle schema + pinned unapplied SQL, existing `lib/exemplars/store.ts` and `lib/workspace/access.ts`.

**Spec:** GitHub issue #90 + `docs/product-frame.md` ("the moat to prove") + user task deliverables (1)–(5).

## Global Constraints

- Zero live model/provider calls; zero prod DB writes; zero Cloudflare/Neon changes. New migration `drizzle/pending/0005_learning.sql` stays OUT of `drizzle/meta/_journal.json`.
- No silent rewriting, no model-weight training: a skill diff is an explicit, human-approved, versioned text diff with exemplar-ID evidence and parent lineage.
- No Ax or third-party port. Reuse `authorizeWorkspace`, exemplar store, approvals-style decide(actor) pattern, `requestAnalytics` telemetry.
- Learning retrieval reads ONLY `useForLearning`-eligible, saved, train-split exemplars of the caller's workspace. Holdout is never a learning input.
- Popularity/engagement is never a quality label: engagement is stripped at holdout freeze and absent from blind cards, summaries and telemetry.
- Telemetry/metrics/summaries: ids, counts, rates only — never excerpt/why/diff/permalink text.
- Route conventions: 400 `invalid_request`, auth status + `forbidden`, 404 `not_found`, 409 `conflict`, gate failure 409 `gate_failed` + reason codes, 500 `request_failed`.
- Do not push to main; do not open a PR; commit locally on `feat/90-reviewed-learning-evals`.

## Review Focus

1. Holdout leakage into learning retrieval or proposals (split gate must hold on every call, including after restore).
2. Cross-workspace reads/writes on every engine method and route (foreign ids must 403/404, never leak).
3. Promotion without explicit human approval, with incomplete scoring, with critical citation/policy regressions, or below the lift target.
4. Raw text (excerpt/why/diff/permalink/engagement) escaping into summaries, blind cards' metadata, or telemetry.
5. Non-idempotent promotion/double-decide/duplicate scoring corrupting lineage; rollback losing versions instead of restoring them.

## File Structure

- Create `lib/learning/types.ts` — kinds, statuses, arms, labels, views, summary/gate shapes, `LearningError`, `DEFAULT_LIFT_TARGET_PP = 10`.
- Create `lib/learning/engine.ts` — pure helpers (`threadKey`, `seededArmOrder`, `freezeHoldoutThreads`, `promotionGate`), offline arm candidate generation, `LearningEngine` interface + memory implementation + `getLearningEngine()` + `resetLearningMemoryStore()`.
- Create `test/reviewed-learning.test.ts` — all behavior + route + telemetry + migration-pin tests (written FIRST).
- Modify `lib/analytics/events.ts` — 6 `learning_*` event names + `learningEventProperties` (ids/counts only).
- Modify `lib/db/schema.ts` — `learningSkillVersions`, `learningEvalRuns`, `learningEvalScores` tables (pinned-migration comment block like #89).
- Create `drizzle/pending/0005_learning.sql` — PINNED UNAPPLIED, journal untouched.
- Create routes under `app/api/workspace/learning/`:
  - `proposals/route.ts` (GET list, POST propose)
  - `proposals/[id]/route.ts` (PATCH action approve|reject|promote)
  - `evals/route.ts` (POST start blind eval)
  - `evals/[id]/route.ts` (GET aggregate summary)
  - `evals/[id]/blind/route.ts` (GET masked cards for one thread)
  - `evals/[id]/scores/route.ts` (POST human blinded score)
  - `rollback/route.ts` (POST instant rollback)

## Key Interfaces (consumed across tasks)

```ts
// lib/learning/types.ts
SKILL_DIFF_KINDS = ["fix","specialize","capture"]; EVAL_ARMS = ["baseline","exemplar_retrieval","proposed_skill"]; BLIND_LABELS = ["A","B","C"]
SkillVersion { id, workspaceId, community, version, parentVersionId: string|null, kind, diff, exemplarIds: string[], rationale, status, createdAt, decidedAt: string|null, actor: string|null, promotedAt: string|null, promotedBy: string|null, evalRunId: string|null, rolledBackAt: string|null, rolledBackBy: string|null }
EvalRun { id, workspaceId, proposalId, seed, liftTargetPp, threads: FrozenHoldoutThread[], candidates: Record<threadKey, EvalCandidate[]>, orders: Record<threadKey, EvalArm[]>, exemplarIds: string[], scores: ThreadScore[], status: "open"|"complete", createdAt }
EvalSummary { runId, proposalId, status, community, seed, liftTargetPp, denominators: {totalThreads, scoredThreads}, arms: Record<EvalArm, ArmSummary>, liftPp: {exemplar_retrieval, proposed_skill}, gate: {ok, reasons} }
EvalProgress = Pick<EvalSummary, "runId"|"proposalId"|"status"|"community"|"denominators">  // the ONLY shape the eval GET route returns while scoredThreads < totalThreads
LearningError(code: "not_found"|"conflict"|"invalid"|"gate_failed", message?, reasons?)

// lib/learning/engine.ts
threadKey(community, threadId): string
seededArmOrder(seed, community, threadId): EvalArm[]            // mulberry32(seed ^ FNV(threadKey)), Fisher–Yates
freezeHoldoutThreads(views): FrozenHoldoutThread[]              // saved+holdout, dedup per thread, strips ALL other fields
promotionGate(proposal, summary): {ok, reasons}                 // reasons: not_approved | no_eval | incomplete_scoring | critical_citation_regression | critical_policy_regression | lift_below_target
interface LearningEngine {
  retrieveLearningExemplars(ws): Promise<ExemplarView[]>        // store.learning() + split==="train"
  propose(ws, input): Promise<SkillVersion>                     // validates every exemplarId against the live gate
  listProposals(ws); getProposal(ws, id)
  decide(ws, id, "approve"|"reject", actor): Promise<SkillVersion>   // idempotent same-decision; conflict otherwise
  startEval(ws, {proposalId, seed, liftTargetPp?}): Promise<EvalRun> // freezes holdout; 3 offline candidates/thread; seeded orders
  getEval(ws, id); blindCards(ws, id, community, threadId): Promise<{thread, cards: {label, text}[]}>
  score(ws, id, {community, threadId, preferred: label|"none", criticalCitation?, criticalPolicy?, actor}): Promise<EvalRun>
  summary(ws, id): Promise<EvalSummary>                         // rates over scoredThreads; regressions = arm flagged where baseline not, per thread/category
  promote(ws, id, actor): Promise<SkillVersion>                 // gate must pass; idempotent; prior active → superseded
  rollback(ws, community, actor): Promise<{active: SkillVersion|null, rolledBack: SkillVersion}> // parent restored instantly; lineage kept
  activeVersion(ws, community): Promise<SkillVersion|null>
}
getLearningEngine(): LearningEngine   // memoryBackend() else throw → routes 500
resetLearningMemoryStore(): void
```

Critical-regression definition (pinned): for arm X and category C, count frozen threads where X carries a critical C flag and baseline does NOT carry a critical C flag on that same thread. Gate requires both counts 0 for `proposed_skill`.

## Tasks

### Task 1: Failing test suite (RED)
**Files:** Create `test/reviewed-learning.test.ts`.
- [ ] Write the full suite: retrieval gate (train-only/opt-in/workspace/exclude-delete replay), seeded order determinism, proposal validation + lineage, frozen 3-arm harness + engagement masking + replay, blinded scoring denominators/lift/regressions, gate failures + configurable target, idempotent promotion + rollback to parent/baseline, deletion/masking replay, all 7 routes (400/403/404/409/gate_failed/happy path), telemetry exact keys + sentinels, migration journal pin.
- [ ] Run `pnpm vitest run test/reviewed-learning.test.ts` → FAIL because `@/lib/learning/*` and routes do not exist (verify the failure reason, not typos).

### Task 2: Types + engine core (GREEN for retrieval/proposals/orders)
**Files:** Create `lib/learning/types.ts`, `lib/learning/engine.ts`.
- [ ] Implement types, `LearningError`, pure helpers, retrieval gate, propose/decide/lineage, seeded orders, freeze.
- [ ] Run suite → retrieval/proposal/order describes pass; eval/promotion/route describes still fail for missing features.

### Task 3: Eval harness + gate + promotion/rollback (GREEN for engine)
**Files:** Modify `lib/learning/engine.ts`.
- [ ] Offline 3-arm candidate generation (costUsd 0, measured latencyMs), startEval/score/summary/blindCards, promotionGate, idempotent promote, instant rollback, activeVersion.
- [ ] Run suite → all engine describes pass; route/telemetry/migration describes still fail.

### Task 4: Telemetry + schema + pinned migration + routes (GREEN everywhere)
**Files:** Modify `lib/analytics/events.ts`, `lib/db/schema.ts`; create `drizzle/pending/0005_learning.sql` + the 7 route files.
- [ ] Events + builder (ids/counts only); drizzle tables; pinned SQL (journal untouched); routes with zod + authorizeWorkspace + error mapping + analytics capture.
- [ ] Run `pnpm vitest run test/reviewed-learning.test.ts test/exemplar-feedback.test.ts` → all pass.

### Task 5: Verify + commit + report
- [x] `pnpm typecheck`, `pnpm vitest run test/reviewed-learning.test.ts test/exemplar-feedback.test.ts`, `pnpm build` — record exact outputs; full-suite failures (if any) reported by name.
- [x] Commit locally on `feat/90-reviewed-learning-evals` (no push to main, no PR). Append ≤10 lines to `notes/handoff.md` (uncommitted).
- [ ] Report exact outputs via `hc send t1f`.

## Fix-pass amendments (fresh-context whole-branch review, 2026-12-02)

Review verdict was "No — with fixes". One TDD fix pass (each fix RED→GREEN, 7 new/strengthened tests, suite 59/59; full suite 414 passed / 64 skipped / 0 failed; typecheck + build re-verified):

- **C1 (Critical):** candidate cards self-identified their arm ("Baseline reply…", "Guidance from reviewed example…", "Skill fix v1…"). Now all arms share one neutral preamble and append only raw guidance/diff — no arm-naming text; masking tests are case-insensitive and pin the shared preamble.
- **C2 (Critical):** rollback could re-activate a rejected/never-decided/never-gated parent. Now only a parent with status `superseded` or `rolled_back` (previously passed approval+gates) is restored; otherwise rollback falls back to the fixed baseline.
- **I1 (Important):** lift used float rates — `(3/10−2/10)*100 = 9.999…` wrongly refused an exact +10pp hit. Lift now computes from integer counts: `((prefsArm − prefsBaseline) * 100) / scoredThreads`.
- **I2 (Important, plan defect):** eval froze workspace-wide holdout for a community-scoped skill. `startEval` now freezes only the proposal community's holdout threads and the retrieval arm draws only that community's train exemplars.
- **Audit chain (M1–M3 re-graded Important):** `SkillVersion` gains `promotedBy`, `evalRunId` (the gating run), `rolledBackAt`, `rolledBackBy`; `actor` stays the approver, never overwritten by promotion. Schema + pinned `0005_learning.sql` amended (still unapplied).
- **M4 re-graded Important:** `liftTargetPp` must be an integer (zod `.int()` + engine check), matching the pinned `lift_target_pp integer` column.

Deferred minors (not fixed, executor's partner decides): M6 `exemplarIds` not deduplicated. M8 (`promotionGate` flat-input signature vs plan's `(proposal, summary)`) kept as a justified deviation — purer and directly testable. M5 and M7 were deferred here but are FIXED in the cubic pass below (M7 was not contrived: PostgreSQL JSONB rejects NUL outright).

## Cubic review fix pass (PR #115, 2026-12-02)
All 7 cubic findings fixed TDD-first on the branch rebased onto `efba2e9` (#114 core):
- **P1 open-run leak:** the eval GET route returns `EvalProgress` (runId, proposalId, status, community, denominators) while any frozen thread is unscored; arms/lift/seed/gate unlock only at complete scoring. `EvalSummary` gains `community`.
- **NUL threadKey:** `threadKey` is now `JSON.stringify([community, threadId])` — JSONB-safe and injective; `splitForThread`'s pinned NUL hash is untouched (never persisted).
- **Migration renumbered:** `drizzle/pending/0005_learning.sql` (0004 belongs to #89 exemplars), still PINNED UNAPPLIED, journal untouched.
- **Workspace-scoped FKs:** composite `(workspace_id, …)` links — runs→proposal and scores→run CASCADE; versions.parent and versions.eval_run NO ACTION (statement-end check keeps workspace cascade safe, refuses orphaning direct deletes). Unique `(workspace_id, id)` indexes back the composite targets.
- **Deleted-exemplar redaction:** `EvalRun.exemplarIds` tracks the train exemplars cached in the retrieval arm; `blindCards` re-checks the live learning gate and throws conflict (route 409) when a referenced exemplar is deleted/excluded/opted-out; restore replays.
- **Arm-name assertion:** the start-eval response check now covers all three arm names, and the open-summary test asserts none appears anywhere.
- **This contract section:** `SkillVersion` audit-chain fields, `EvalRun.exemplarIds`, `EvalSummary.community` + `EvalProgress` added above.

Review rulings (behaviors the reviewer set aside, executor accepted): holdout freeze uses thread identity only (opt-out governs learning content, not eval identity); multiple eval runs with latest-run selection (now auditable via `evalRunId`); offline stub candidates (zero-provider boundary); top-3 community guidance instead of per-thread retrieval; in-memory volatility until the pinned migration; non-memory 500 refusal; immutable per-thread scores; eval start allowed before approval (gate enforced at promote); chained rollback through previously-gated grandparents; community label in telemetry; permalink kept in internal frozen threads only; no approval-UI components in this task's scope.