import type { ExemplarView } from "@/lib/exemplars/types";

import {
  BLIND_LABELS,
  DEFAULT_LIFT_TARGET_PP,
  EVAL_ARMS,
  LearningError,
  SKILL_DIFF_KINDS,
  type ArmSummary,
  type BlindLabel,
  type EvalArm,
  type EvalRun,
  type EvalSummary,
  type FrozenHoldoutThread,
  type GateReason,
  type PromotionGateResult,
  type ProposeSkillDiffInput,
  type ScoreInput,
  type SkillVersion,
  type SkillVersionStatus,
} from "./types";

/**
 * Pure reviewed-learning logic shared by the in-memory and Neon engines.
 * Nothing here touches storage, so both backends apply identical validation,
 * blind-harness construction, scoring math and promotion gates.
 */

/**
 * JSONB-safe key for candidates/orders: PostgreSQL rejects NUL in JSONB, so
 * the pair is encoded as a JSON array literal — injective for any strings.
 */
export function threadKey(community: string, threadId: string): string {
  return JSON.stringify([community, threadId]);
}

/** FNV-1a, same family as splitForThread: stable across runs and machines. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded Fisher–Yates over the three arms: blind position, replayable. */
export function seededArmOrder(seed: number, community: string, threadId: string): EvalArm[] {
  const rand = mulberry32((seed ^ fnv1a(threadKey(community, threadId))) >>> 0);
  const arms: EvalArm[] = [...EVAL_ARMS];
  for (let i = arms.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [arms[i], arms[j]] = [arms[j]!, arms[i]!];
  }
  return arms;
}

/**
 * Freeze the holdout universe: saved holdout exemplars, one row per thread.
 * Named fields only — engagement/popularity, excerpt and why never enter the
 * harness (#89 policy: popularity is never a quality label).
 */
export function freezeHoldoutThreads(views: ExemplarView[]): FrozenHoldoutThread[] {
  const seen = new Set<string>();
  const frozen: FrozenHoldoutThread[] = [];
  for (const view of views) {
    if (view.status !== "saved" || view.split !== "holdout") continue;
    const key = threadKey(view.source.community, view.source.threadId);
    if (seen.has(key)) continue;
    seen.add(key);
    frozen.push({
      community: view.source.community,
      threadId: view.source.threadId,
      permalink: view.source.permalink,
    });
  }
  return frozen;
}

/**
 * The hard promotion gate, pure. A critical regression is a thread where the
 * arm is critically flagged and the baseline is NOT flagged in the same
 * category: pre-existing baseline issues are not regressions.
 */
export function promotionGate(input: {
  status: SkillVersionStatus;
  denominators: { totalThreads: number; scoredThreads: number };
  criticalCitationRegressions: number;
  criticalPolicyRegressions: number;
  liftPp: number;
  liftTargetPp: number;
}): PromotionGateResult {
  const reasons: GateReason[] = [];
  if (input.status !== "approved" && input.status !== "promoted") reasons.push("not_approved");
  if (
    input.denominators.totalThreads === 0 ||
    input.denominators.scoredThreads < input.denominators.totalThreads
  ) {
    reasons.push("incomplete_scoring");
  }
  if (input.criticalCitationRegressions > 0) reasons.push("critical_citation_regression");
  if (input.criticalPolicyRegressions > 0) reasons.push("critical_policy_regression");
  if (input.liftPp < input.liftTargetPp) reasons.push("lift_below_target");
  return { ok: reasons.length === 0, reasons };
}

/** Fixed neutral preamble: identical across arms so cards never self-identify. */
function baselineText(community: string, threadId: string): string {
  return `Reply for ${community}/${threadId}: check the original post date, cite primary sources, and abstain when evidence is missing.`;
}

/**
 * Deterministic local composition — no network, no model, zero spend. Arms
 * differ only in the guidance they append; no arm-naming labels (blinded).
 */
export function candidateFor(
  arm: EvalArm,
  thread: FrozenHoldoutThread,
  trainExemplars: ExemplarView[],
  proposal: Pick<SkillVersion, "diff">,
) {
  const started = performance.now();
  let text = baselineText(thread.community, thread.threadId);
  if (arm === "exemplar_retrieval") {
    for (const exemplar of trainExemplars.slice(0, 3)) {
      text += `\n${exemplar.why}`;
    }
  } else if (arm === "proposed_skill") {
    text += `\n${proposal.diff}`;
  }
  return { arm, text, costUsd: 0, latencyMs: performance.now() - started };
}

export function sameLabels(a: BlindLabel[], b: BlindLabel[]): boolean {
  return a.length === b.length && a.every((label) => b.includes(label));
}

export function normalizeProposalInput(input: ProposeSkillDiffInput): {
  community: string;
  kind: ProposeSkillDiffInput["kind"];
  diff: string;
  rationale: string;
  exemplarIds: string[];
} {
  const community = input.community?.trim();
  if (!community || community.length > 60) throw new LearningError("invalid", "community");
  if (!SKILL_DIFF_KINDS.includes(input.kind)) throw new LearningError("invalid", "kind");
  const diff = input.diff?.trim();
  if (!diff || diff.length > 2000) throw new LearningError("invalid", "diff");
  const rationale = input.rationale ?? "";
  if (rationale.length > 500) throw new LearningError("invalid", "rationale");
  const exemplarIds = input.exemplarIds;
  if (!Array.isArray(exemplarIds) || exemplarIds.length < 1 || exemplarIds.length > 20) {
    throw new LearningError("invalid", "exemplarIds");
  }
  return { community, kind: input.kind, diff, rationale, exemplarIds };
}

export function validateEvalInput(input: {
  seed: number;
  liftTargetPp?: number;
}): { seed: number; liftTargetPp: number } {
  if (!Number.isInteger(input.seed)) throw new LearningError("invalid", "seed");
  const liftTargetPp = input.liftTargetPp ?? DEFAULT_LIFT_TARGET_PP;
  if (!Number.isInteger(liftTargetPp) || liftTargetPp < 0 || liftTargetPp > 100) {
    throw new LearningError("invalid", "liftTargetPp");
  }
  return { seed: input.seed, liftTargetPp };
}

export function normalizeScore(input: ScoreInput): {
  preferred: BlindLabel | "none";
  criticalCitation: BlindLabel[];
  criticalPolicy: BlindLabel[];
} {
  if (input.preferred !== "none" && !BLIND_LABELS.includes(input.preferred)) {
    throw new LearningError("invalid", "preferred");
  }
  const criticalCitation = [...new Set(input.criticalCitation ?? [])];
  const criticalPolicy = [...new Set(input.criticalPolicy ?? [])];
  for (const label of [...criticalCitation, ...criticalPolicy]) {
    if (!BLIND_LABELS.includes(label)) throw new LearningError("invalid", "critical label");
  }
  return { preferred: input.preferred, criticalCitation, criticalPolicy };
}

export function buildEvalHarness(input: {
  seed: number;
  proposal: Pick<SkillVersion, "diff">;
  threads: FrozenHoldoutThread[];
  train: ExemplarView[];
}): Pick<EvalRun, "candidates" | "orders" | "exemplarIds"> {
  const candidates: EvalRun["candidates"] = {};
  const orders: EvalRun["orders"] = {};
  for (const thread of input.threads) {
    const key = threadKey(thread.community, thread.threadId);
    candidates[key] = EVAL_ARMS.map((arm) =>
      candidateFor(arm, thread, input.train, input.proposal),
    );
    orders[key] = seededArmOrder(input.seed, thread.community, thread.threadId);
  }
  return {
    candidates,
    orders,
    // Exactly the train exemplars whose why text candidateFor caches in the
    // retrieval arm (same slice); blindCards re-checks them against the gate.
    exemplarIds: input.train.slice(0, 3).map((view) => view.id),
  };
}

export function computeEvalSummary(
  run: EvalRun,
  proposal: Pick<SkillVersion, "status" | "community">,
): EvalSummary {
  const totalThreads = run.threads.length;
  const scoredThreads = run.scores.length;
  const arms = {} as Record<EvalArm, ArmSummary>;
  for (const arm of EVAL_ARMS) {
    let preferences = 0;
    let criticalCitationRegressions = 0;
    let criticalPolicyRegressions = 0;
    let costUsd = 0;
    let latencyTotal = 0;
    for (const thread of run.threads) {
      const key = threadKey(thread.community, thread.threadId);
      const order = run.orders[key]!;
      const labelOf = (candidateArm: EvalArm): BlindLabel =>
        BLIND_LABELS[order.indexOf(candidateArm)]!;
      const score = run.scores.find((s) => threadKey(s.community, s.threadId) === key);
      if (score && score.preferred !== "none" && score.preferred === labelOf(arm)) {
        preferences += 1;
      }
      if (score && arm !== "baseline") {
        const baselineLabel = labelOf("baseline");
        const label = labelOf(arm);
        if (
          score.criticalCitation.includes(label) &&
          !score.criticalCitation.includes(baselineLabel)
        ) {
          criticalCitationRegressions += 1;
        }
        if (
          score.criticalPolicy.includes(label) &&
          !score.criticalPolicy.includes(baselineLabel)
        ) {
          criticalPolicyRegressions += 1;
        }
      }
      const candidate = run.candidates[key]!.find((c) => c.arm === arm)!;
      costUsd += candidate.costUsd;
      latencyTotal += candidate.latencyMs;
    }
    arms[arm] = {
      preferences,
      preferenceRate: scoredThreads > 0 ? preferences / scoredThreads : 0,
      criticalCitationRegressions,
      criticalPolicyRegressions,
      costUsd,
      latencyMs: totalThreads > 0 ? latencyTotal / totalThreads : 0,
    };
  }
  // Lift from integer counts: (3/10 - 2/10)*100 is 9.999… in floating point
  // and would wrongly refuse an operator who hit the target exactly.
  const liftPp = {
    exemplar_retrieval:
      scoredThreads > 0
        ? ((arms.exemplar_retrieval.preferences - arms.baseline.preferences) * 100) /
          scoredThreads
        : 0,
    proposed_skill:
      scoredThreads > 0
        ? ((arms.proposed_skill.preferences - arms.baseline.preferences) * 100) /
          scoredThreads
        : 0,
  };
  const gate = promotionGate({
    status: proposal.status,
    denominators: { totalThreads, scoredThreads },
    criticalCitationRegressions: arms.proposed_skill.criticalCitationRegressions,
    criticalPolicyRegressions: arms.proposed_skill.criticalPolicyRegressions,
    liftPp: liftPp.proposed_skill,
    liftTargetPp: run.liftTargetPp,
  });
  return {
    runId: run.id,
    proposalId: run.proposalId,
    status: run.status,
    community: proposal.community,
    seed: run.seed,
    liftTargetPp: run.liftTargetPp,
    denominators: { totalThreads, scoredThreads },
    arms,
    liftPp,
    gate,
  };
}

export function collectPromotionReasons(
  status: SkillVersionStatus,
  summary: EvalSummary | null,
): GateReason[] {
  const reasons: GateReason[] = [];
  if (status !== "approved") reasons.push("not_approved");
  if (!summary) {
    reasons.push("no_eval");
  } else {
    reasons.push(...summary.gate.reasons.filter((reason) => reason !== "not_approved"));
  }
  return reasons;
}
