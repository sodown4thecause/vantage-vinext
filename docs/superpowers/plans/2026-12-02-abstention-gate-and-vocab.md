# Abstention Gate + Vocabulary Alignment & k=1..2 Retrieval Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Slice 1 (deterministic-first abstention gate with shadow/enforce modes, permanent exploration slice, founder-choice shadow eval) and Slice 2 (closed-enum skip vocabulary shared 1:1 with founder feedback, feedback routing, k<=2 similarity retrieval over eligible train exemplars) from docs/thewayforward.md (PR #118, commit 4dcab0b).

**Architecture:** New dependency-free pure module `lib/gate/abstention-gate.ts` (no model calls, judge is an injected seam). `lib/exemplars/types.ts` gains optional `skipReason`/`targetStage` + `routeFounderFeedback`; `lib/exemplars/retrieval.ts` adds mechanical k<=2 contrast selection. Store passes the new named fields through only when valid.

**Tech Stack:** TypeScript 7, vitest 4 (node env, `@/` alias), pnpm. No new dependencies.

**Spec:** docs/thewayforward.md @ 4dcab0b (branch pr-118-wayforward; copied to /tmp/opencode/thewayforward.md). User task message pins exact rule ids, enum values, defaults.

## Global Constraints

- Zero live model/provider calls; judge seam only, mocked in tests.
- Zero prod DB writes; zero Cloudflare/Neon changes; `drizzle/pending/0004_exemplars.sql` untouched & unapplied (not in journal; no TEST_DATABASE_URL here).
- `test/fixtures/parity/contracts.json` untouched; pending ceiling cannot rise.
- Branch `feat/abstention-gate-and-vocab` (base efba2e9). Local commits only; no push to main; no PR.
- SkipReason enum verbatim: `already-answered` | `no-concrete-opening` | `nothing-new-from-this-founder` | `insufficient-evidence`.
- Rule ids verbatim: `hn_research_only`, `solved_flair`, `op_confirmed_solved`, `op_unavailable`, `stale_reply_window`.
- explorationRate default 0.10, hash-deterministic on canonical thread key `community + "\0" + threadId` (FNV-1a, independent of splitForThread — never reseed the pinned split).
- Engagement metrics (likes/views/upvotes/followers) never reach the judge or retrieval scoring.
- TDD: failing test first, watch it fail, minimal code, watch it pass.

## Review Focus

- Untrusted judge verdicts: skip with missing/invalid reason must coerce to `insufficient-evidence`, never emit an out-of-enum reason.
- Negated OP confirmations ("still not solved", "that worked for them, not me") must NOT trigger `op_confirmed_solved` (100% precision claim).
- Holdout leakage: retrieval must never return a holdout exemplar even when it is the most similar; eligibility gate (consent/status/why) applies too.
- Exploration determinism: same thread key always same slice membership; rate 0 and 1 behave exactly; would-surface threads never flagged.
- Unlabeled feedback (deletion, edit without reason) must route to null and never become a training exemplar.

---

### Task 1: Gate module — enum, types, deterministic rules

**Files:**
- Create: `lib/gate/abstention-gate.ts`
- Test: `test/abstention-gate.test.ts`

**Interfaces (Produces):**
```ts
export const SKIP_REASONS: readonly ["already-answered","no-concrete-opening","nothing-new-from-this-founder","insufficient-evidence"];
export type SkipReason = (typeof SKIP_REASONS)[number];
export function isSkipReason(v: unknown): v is SkipReason;
export type GatePlatform = "hn" | "reddit" | "x";
export type GateThreadInput = { platform: GatePlatform; community: string; threadId: string; title?: string; body: string; author?: string | null; flair?: string | null; opReplies?: string[]; ageHours: number; metrics?: Record<string, number> };
export type GateMode = "shadow" | "enforce";
export type GateConfig = { mode?: GateMode; explorationRate?: number; maxAgeHours?: number; communityMaxAgeHours?: Record<string, number>; judge?: ResidualGateJudge };
export type GateResult = { decision: "surface"|"skip"; reason: SkipReason|null; rule: string|null; researchLinksOnly: boolean; rationale: string; mode: GateMode; shadowDecision?: "surface"|"skip"; explorationFlag?: boolean; originalGateDecision?: "surface"|"skip" };
export async function evaluateAbstentionGate(thread: GateThreadInput, config?: GateConfig): Promise<GateResult>;
```
Defaults: mode `shadow`, maxAgeHours 72, explorationRate 0.10.

- [ ] Step 1: Write failing tests (rules a–e, precedence, boundary age == max, per-community window, fresh thread surfaces fail-closed with no judge). Rule order: hn → solved_flair → op_confirmed_solved → op_unavailable → stale_reply_window → residual.
- [ ] Step 2: `pnpm vitest run test/abstention-gate.test.ts` — expect FAIL (module missing).
- [ ] Step 3: Implement enum, types, structural rules. OP-confirmation regexes with negation guard (not/never/still/didn't/... within 3 words before match). OP unavailable: author null/empty/`[deleted]`/`[removed]` (case-insensitive) OR body empty/whitespace/`[deleted]`/`[removed]`.
- [ ] Step 4: Re-run — expect PASS. Commit.

### Task 2: Residual judge seam + metric stripping + fail-closed

**Files:** Modify `lib/gate/abstention-gate.ts`; Test `test/abstention-gate.test.ts`.

**Interfaces (Produces):**
```ts
export type ResidualJudgeInput = { platform: GatePlatform; community: string; threadId: string; title: string; body: string; author: string|null; flair: string|null; opReplies: string[]; ageHours: number }; // NO metrics field
export type JudgeVerdict = { decision: "surface"|"skip"; reason?: SkipReason; rationale: string };
export type ResidualGateJudge = (input: ResidualJudgeInput) => JudgeVerdict | Promise<JudgeVerdict>;
```

- [ ] Step 1: Failing tests — judge skip/surface honored (rule `residual_judge`); judge input built from named fields only (spy asserts no `metrics`/likes/views/upvotes/followers keys); judge NOT called when a deterministic rule fires; judge throws → surface fail-closed (rule `residual_unwired`); unwired judge on ambiguous thread → surface; skip verdict with missing/invalid reason → `insufficient-evidence`.
- [ ] Step 2: Watch fail. Step 3: Implement. Step 4: Watch pass. Commit.

### Task 3: Shadow/enforce modes + permanent exploration slice

**Files:** Modify `lib/gate/abstention-gate.ts`; Test `test/abstention-gate.test.ts`.

- [ ] Step 1: Failing tests — shadow: every would-skip surfaces with `shadowDecision:'skip'`, reason/rule preserved, no explorationFlag; enforce rate 0: would-skip hides (`decision:'skip'`); enforce rate 1: every would-skip surfaces `explorationFlag:true`, `originalGateDecision:'skip'`; default 0.10 deterministic per key and ~10% (5–15% tolerance) over 200 synthetic threads; would-surface never flagged.
- [ ] Step 2: Watch fail. Step 3: Implement FNV-1a exploration hash on `community\0threadId`, in-slice iff `hash % 100 < round(rate*100)`, rate clamped [0,1]. Step 4: Watch pass. Commit.

### Task 4: evaluateShadowOnFounderChoice

**Files:** Modify `lib/gate/abstention-gate.ts`; Test `test/abstention-gate.test.ts`.

**Interfaces (Produces):**
```ts
export type FounderChoiceShadowResult = { gate: GateResult; probableFalseSkip: boolean };
export async function evaluateShadowOnFounderChoice(thread: GateThreadInput, config?: GateConfig): Promise<FounderChoiceShadowResult>;
```

- [ ] Step 1: Failing tests — founder-chosen solved thread: `probableFalseSkip:true`, gate surfaces (shadow semantics even when config.mode='enforce'); founder-chosen open thread: `probableFalseSkip:false`.
- [ ] Step 2–4: fail → implement (force shadow, probableFalseSkip = shadowDecision==='skip') → pass. Commit.

### Task 5: Vocabulary alignment — types, routing, store passthrough

**Files:**
- Modify: `lib/exemplars/types.ts` (add fields + routing), `lib/exemplars/store.ts` (named-field passthrough in save)
- Test: `test/exemplar-vocab-retrieval.test.ts` (new; existing exemplar-feedback.test.ts stays green untouched)

**Interfaces (Produces):**
```ts
// types.ts
import { isSkipReason, type SkipReason } from "../gate/abstention-gate";
// SaveExemplarFields += skipReason?: SkipReason; targetStage?: "gate" | "brief";
// ExemplarView += skipReason?: SkipReason; targetStage?: "gate" | "brief";
export type FounderFeedback =
  | { kind: "skip"; skipReason: SkipReason }
  | { kind: "edit"; diff: string; reason?: string | null }
  | { kind: "delete"; reason?: string | null };
export function routeFounderFeedback(f: FounderFeedback): "gate" | "brief" | null;
```

- [ ] Step 1: Failing tests — each enum skip → 'gate'; edit diff+reason → 'brief'; edit w/o reason, empty diff, delete (with or without reason) → null; runtime-invalid skipReason → null; store.save persists valid skipReason/targetStage on a no_reply exemplar and drops invalid values; existing exemplar tests unaffected.
- [ ] Step 2: Watch fail. Step 3: Implement (store copies only validated named fields, same pattern as existing save). Step 4: Watch pass + `pnpm vitest run test/exemplar-feedback.test.ts`. Commit.

### Task 6: selectCompactContrastExemplars (k<=2 retrieval)

**Files:**
- Create: `lib/exemplars/retrieval.ts`
- Test: `test/exemplar-vocab-retrieval.test.ts`

**Interfaces (Produces):**
```ts
export type ContrastTarget = { community: string; title?: string; text?: string; tags?: string[] };
export function selectCompactContrastExemplars(target: ContrastTarget, trainExemplars: ExemplarView[], options?: { k?: 1 | 2 }): ExemplarView[];
```
Consumes `eligibleForLearning` from `./store` (reuse, never reimplement). Score = 2·communityMatch + Jaccard(target tokens, exemplar excerpt+why+tags tokens) + Jaccard(target.tags, exemplar.tags); tokens lowercase `/[^a-z0-9]+/` split, len>=2. Sort score desc, tie-break createdAt asc then id asc; drop score<=0; return clones sliced to `min(k ?? 2, 2)`.

- [ ] Step 1: Failing tests — default returns <=2; k=1 returns single best; holdout never returned even at max similarity; ineligible (opt-out/excluded/empty why) never returned; same-community outranks cross-community at equal text; token overlap ordering; zero similarity → []; 1000 distractors still <=2 (flat budget); deterministic tie-break.
- [ ] Step 2: Watch fail. Step 3: Implement. Step 4: Watch pass. Commit.

### Task 7: Full verification + report

- [ ] `pnpm typecheck` — expect clean.
- [ ] `pnpm vitest run test/abstention-gate.test.ts test/exemplar-feedback.test.ts` — expect pass.
- [ ] `pnpm vitest run` (full) — expect pass; DB tests skip (no TEST_DATABASE_URL); record counts.
- [ ] `pnpm build` — expect success; record bundle/time if printed.
- [ ] Confirm `git status` shows contracts.json + drizzle/pending/0004 untouched; commit any remainder.
- [ ] `hc --skill` then report exact outputs via `hc send t1f`. Append <=10 lines to notes/handoff.md.
