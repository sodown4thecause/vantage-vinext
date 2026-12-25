/**
 * Reviewed-learning types (issue #90). A skill diff is a narrow, explicit,
 * versioned text proposal (fix | specialize | capture) with exact exemplar-ID
 * evidence and parent lineage — never silent rewriting or model-weight
 * training. Promotion is gated on human approval plus blind-holdout evidence.
 */

import type { PairwisePreScreen } from "./pairwise";

export const SKILL_DIFF_KINDS = ["fix", "specialize", "capture"] as const;
export type SkillDiffKind = (typeof SKILL_DIFF_KINDS)[number];

export const SKILL_VERSION_STATUSES = [
  "proposed",
  "approved",
  "rejected",
  "promoted",
  "superseded",
  "rolled_back",
] as const;
export type SkillVersionStatus = (typeof SKILL_VERSION_STATUSES)[number];

/** The three blind comparison arms; baseline is fixed, never learned. */
export const EVAL_ARMS = ["baseline", "exemplar_retrieval", "proposed_skill"] as const;
export type EvalArm = (typeof EVAL_ARMS)[number];

/** Masked candidate labels shown to human scorers; position is seeded. */
export const BLIND_LABELS = ["A", "B", "C"] as const;
export type BlindLabel = (typeof BLIND_LABELS)[number];

/** Pilot hypothesis: +10 percentage points useful preference over baseline. */
export const DEFAULT_LIFT_TARGET_PP = 10;

export type ProposeSkillDiffInput = {
  community: string;
  kind: SkillDiffKind;
  diff: string;
  /** Exact IDs of eligible train exemplars that justify this diff. */
  exemplarIds: string[];
  rationale?: string;
  /** Defaults to the scope's active promoted version, else baseline (null). */
  baseVersionId?: string | null;
};

export type SkillVersion = {
  id: string;
  workspaceId: string;
  community: string;
  version: number;
  parentVersionId: string | null;
  kind: SkillDiffKind;
  diff: string;
  exemplarIds: string[];
  rationale: string;
  status: SkillVersionStatus;
  createdAt: string;
  decidedAt: string | null;
  /** The human who approved/rejected; never overwritten by promotion. */
  actor: string | null;
  promotedAt: string | null;
  promotedBy: string | null;
  /** The eval run whose gate justified promotion (evidence chain). */
  evalRunId: string | null;
  rolledBackAt: string | null;
  rolledBackBy: string | null;
};

/** Identity only: engagement/popularity and text are stripped at freeze. */
export type FrozenHoldoutThread = {
  community: string;
  threadId: string;
  permalink: string;
};

/** Offline-generated candidate: zero provider cost, measured local latency. */
export type EvalCandidate = {
  arm: EvalArm;
  text: string;
  costUsd: number;
  latencyMs: number;
};

export type BlindCard = { label: BlindLabel; text: string };

export type ThreadScore = {
  community: string;
  threadId: string;
  preferred: BlindLabel | "none";
  criticalCitation: BlindLabel[];
  criticalPolicy: BlindLabel[];
  actor: string;
  scoredAt: string;
};

export type ScoreInput = {
  community: string;
  threadId: string;
  preferred: BlindLabel | "none";
  criticalCitation?: BlindLabel[];
  criticalPolicy?: BlindLabel[];
  actor: string;
};

export type EvalRun = {
  id: string;
  workspaceId: string;
  proposalId: string;
  seed: number;
  liftTargetPp: number;
  threads: FrozenHoldoutThread[];
  /**
   * Keyed by threadKey(community, threadId) — a JSON array literal, never NUL:
   * PostgreSQL JSONB rejects the NUL character, so keys must stay JSON-safe.
   * One candidate per arm.
   */
  candidates: Record<string, EvalCandidate[]>;
  /** Keyed by threadKey; position i is blind label i. Never sent to scorers. */
  orders: Record<string, EvalArm[]>;
  /** Train exemplar IDs whose why text is cached in candidates; gate re-check. */
  exemplarIds: string[];
  scores: ThreadScore[];
  /** #198 pairwise model pre-screen; reviewOrder puts unstable threads first. */
  preScreen?: PairwisePreScreen;
  status: "open" | "complete";
  createdAt: string;
};

export type ArmSummary = {
  preferences: number;
  /** preferences / scoredThreads — the denominator is explicit. */
  preferenceRate: number;
  /** Threads where this arm is critically flagged and baseline is not. */
  criticalCitationRegressions: number;
  criticalPolicyRegressions: number;
  costUsd: number;
  latencyMs: number;
};

export type GateReason =
  | "not_approved"
  | "no_eval"
  | "incomplete_scoring"
  | "critical_citation_regression"
  | "critical_policy_regression"
  | "lift_below_target";

export type PromotionGateResult = { ok: boolean; reasons: GateReason[] };

/** Aggregates and ids only — never candidate/exemplar/diff text or thread ids. */
export type EvalSummary = {
  runId: string;
  proposalId: string;
  status: EvalRun["status"];
  /** The proposal's community scope; safe to show while the run is open. */
  community: string;
  seed: number;
  liftTargetPp: number;
  denominators: { totalThreads: number; scoredThreads: number };
  arms: Record<EvalArm, ArmSummary>;
  liftPp: Record<"exemplar_retrieval" | "proposed_skill", number>;
  gate: PromotionGateResult;
};

/**
 * Open-run API view: progress counts only. Arm-attributed preferences, lift,
 * seed and the gate stay server-side until every frozen thread is scored, so
 * scorers cannot inspect blind results before finishing the review.
 */
export type EvalProgress = Pick<
  EvalSummary,
  "runId" | "proposalId" | "status" | "community" | "denominators"
>;

export type LearningErrorCode = "not_found" | "conflict" | "invalid" | "gate_failed";

export class LearningError extends Error {
  readonly code: LearningErrorCode;
  readonly reasons: GateReason[];
  constructor(code: LearningErrorCode, message?: string, reasons: GateReason[] = []) {
    super(message ?? code);
    this.code = code;
    this.reasons = reasons;
    this.name = "LearningError";
  }
}