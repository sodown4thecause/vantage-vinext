# Reviewed Learning Evals (Issue #90) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove reviewed learning improves the next recommendation: offline exemplar-gated retrieval, narrow versioned skill-diff proposals, a blind 3-arm holdout comparison with a hard promotion gate, and idempotent promotion / instant rollback.

**Architecture:** Mirror the #89 exemplar pattern exactly: workspace-scoped in-memory engine behind `memoryBackend()` (non-memory refuses until Liam applies the pinned migration), pure exported helpers for split/order/gate math, thin zod-validated REST routes reusing `authorizeWorkspace`, aggregate-only PostHog telemetry. All candidate generation is deterministic local string composition — zero model/provider calls, zero network.

**Tech Stack:** TypeScript, zod v4, vitest (node lane), drizzle schema + pinned unapplied SQL, existing `lib/exemplars/store.ts` and `lib/workspace/access.ts`.

**Spec:** GitHub issue #90 + `docs/product-frame.md` ("the moat to prove") + user task deliverables (1)–(5).

## Global Constraints

- Zero live model/provider calls; zero prod DB writes; zero Cloudflare/Neon changes. New migration `drizzle/pending/0004_learning.sql` stays OUT of `drizzle/meta/_journal.json`.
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
- Create `drizzle/pending/0004_learning.sql` — PINNED UNAPPLIED, journal untouched.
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
SkillVersion { id, workspaceId, community, version, parentVersionId: string|null, kind, diff, exemplarIds: string[], rationale, status, createdAt, decidedAt: string|null, actor: string|null, promotedAt: string|null }
EvalRun { id, workspaceId, proposalId, seed, liftTargetPp, threads: FrozenHoldoutThread[], candidates: Record<threadKey, EvalCandidate[]>, orders: Record<threadKey, EvalArm[]>, scores: ThreadScore[], status: "open"|"complete", createdAt }
EvalSummary { runId, proposalId, status, seed, liftTargetPp, denominators: {totalThreads, scoredThreads}, arms: Record<EvalArm, ArmSummary>, liftPp: {exemplar_retrieval, proposed_skill}, gate: {ok, reasons} }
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
**Files:** Modify `lib/analytics/events.ts`, `lib/db/schema.ts`; create `drizzle/pending/0004_learning.sql` + the 7 route files.
- [ ] Events + builder (ids/counts only); drizzle tables; pinned SQL (journal untouched); routes with zod + authorizeWorkspace + error mapping + analytics capture.
- [ ] Run `pnpm vitest run test/reviewed-learning.test.ts test/exemplar-feedback.test.ts` → all pass.

### Task 5: Verify + commit + report
- [ ] `pnpm typecheck`, `pnpm vitest run test/reviewed-learning.test.ts test/exemplar-feedback.test.ts`, `pnpm build` — record exact outputs; full-suite failures (if any) reported by name.
- [ ] Commit locally on `feat/90-reviewed-learning-evals` (no push to main, no PR). Append ≤10 lines to `notes/handoff.md` (uncommitted).
- [ ] Report exact outputs via `hc send t1f`.