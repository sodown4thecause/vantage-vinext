/**
 * Replayable brief experiment harness (issue #148 / S05.3).
 *
 * Compares three arms on the same frozen, workspace-scoped snapshots:
 *   A: current compact contrast exemplars (no gate)
 *   B: same contrasts + the abstention gate
 *   C: same gate + founder-approved contrast exemplars
 *
 * This is a diagnostic experiment, NOT the learning-engine promotion contract
 * (issue #90). Its version is separate (`brief-experiment@1`), it never
 * activates anything in production, and no automated pairwise replay may ever
 * stand in for human approval or human blind scores.
 *
 * Safety properties:
 * - the injected runner receives only permitted own-workspace evidence
 *   snapshots and at most two train-only contrast exemplars chosen through
 *   `selectCompactContrastExemplars`;
 * - every generated draft goes through the real receipt verifier
 *   (`verifyBrief`, lib/verification/claim-receipts.ts) before it can become
 *   a blind card;
 * - HN is research/links only: HN cases are excluded and never generate a
 *   comment in any arm;
 * - holdout, excluded, opt-in-false, edited-after-start and other-workspace
 *   exemplars never enter a prompt or result;
 * - the existing +10pp lift gate is reused via `promotionGate`; missing
 *   scores, insufficient paired evidence, holdout leakage, stale exemplars,
 *   any critical citation/policy regression and absent human approval block
 *   promotion.
 *
 * shortcut: in-memory Map keyed by workspaceId only. No persistent schema
 * work is done here; a Neon table/migration needs separate approval (see
 * docs/brief-experiments.md).
 */
import { eligibleForLearning, getExemplarStore } from "@/lib/exemplars/store";
import type {
  ExemplarSplit,
  ExemplarStatus,
  ExemplarView,
} from "@/lib/exemplars/types";
import type { ExemplarEmbedder } from "@/lib/exemplars/embedding";
import { selectHybridContrastExemplars } from "@/lib/exemplars/hybrid";
import {
  evaluateAbstentionGate,
  type GateConfig,
  type GatePlatform,
  type GateResult,
  type GateThreadInput,
  type ResidualGateJudge,
} from "@/lib/gate/abstention-gate";
import {
  promotionGate,
  threadKey,
} from "@/lib/learning/engine";
import {
  BLIND_LABELS,
  DEFAULT_LIFT_TARGET_PP,
  LearningError,
  type BlindCard,
  type BlindLabel,
  type GateReason,
} from "@/lib/learning/types";
import { verifyBrief } from "@/lib/verification/claim-receipts";
import type {
  EvidencePassage,
  SemanticJudge,
  VerificationResult,
} from "@/lib/verification/claim-receipts";
import { memoryBackend } from "@/lib/workspace/access";

/** Distinct from the learning engine promotion contract (issue #90). */
export const BRIEF_EXPERIMENT_VERSION = "brief-experiment@1" as const;

export const BRIEF_EXPERIMENT_ARMS = ["A", "B", "C"] as const;
export type BriefExperimentArm = (typeof BRIEF_EXPERIMENT_ARMS)[number];

export type BriefExperimentConfig = {
  experimentVersion: typeof BRIEF_EXPERIMENT_VERSION;
  configVersion: number;
  seed: number;
  model: string;
  generation: { temperature: number; maxOutputTokens: number };
  promptBudgetChars: number;
  /** Mechanically clamped to <= 2 by selectCompactContrastExemplars. */
  exemplarK: 1 | 2;
  liftTargetPp: number;
  /** Minimum paired scored cases before promotion is considered evidenced. */
  minScoredPairs: number;
  gate: Pick<GateConfig, "maxAgeHours" | "communityMaxAgeHours" | "explorationRate">;
};

export type BriefExperimentConfigInput = Partial<
  Omit<BriefExperimentConfig, "experimentVersion" | "configVersion" | "gate">
> & {
  experimentVersion?: string;
  configVersion?: number;
  gate?: BriefExperimentConfig["gate"];
};

export const DEFAULT_BRIEF_EXPERIMENT_CONFIG: BriefExperimentConfig = Object.freeze({
  experimentVersion: BRIEF_EXPERIMENT_VERSION,
  configVersion: 1,
  seed: 7,
  model: "synthetic-offline",
  generation: { temperature: 0, maxOutputTokens: 512 },
  promptBudgetChars: 1800,
  exemplarK: 2,
  liftTargetPp: DEFAULT_LIFT_TARGET_PP,
  minScoredPairs: 4,
  gate: { maxAgeHours: 72, explorationRate: 0 },
});

/** Raw snapshot input. Unknown extra fields (e.g. engagement) are ignored. */
export type BriefExperimentCaseInput = {
  caseId?: string;
  platform: GatePlatform;
  community: string;
  threadId: string;
  title: string;
  text: string;
  tags?: string[];
  author?: string | null;
  flair?: string | null;
  opReplies?: string[];
  ageHours: number;
  evidence: EvidencePassage[];
};

export type BriefExperimentSnapshot = {
  workspaceId: string;
  snapshotId?: string;
  /** If set, exemplars created after this ISO time are not eligible inputs. */
  capturedAt?: string;
  cases: BriefExperimentCaseInput[];
};

export type BriefExperimentCase = {
  caseId: string;
  platform: GatePlatform;
  community: string;
  threadId: string;
  title: string;
  text: string;
  tags: string[];
  author: string | null;
  flair: string | null;
  opReplies: string[];
  ageHours: number;
  evidence: EvidencePassage[];
};

export type BriefRunnerContrast = {
  exemplarId: string;
  text: string;
};

export type BriefRunnerInput = {
  workspaceId: string;
  experimentVersion: string;
  configVersion: number;
  arm: BriefExperimentArm;
  case: {
    caseId: string;
    platform: GatePlatform;
    community: string;
    threadId: string;
    title: string;
    text: string;
    tags: string[];
  };
  /** Only permitted own-workspace passages; foreign passages were dropped. */
  evidence: EvidencePassage[];
  contrasts: BriefRunnerContrast[];
  prompt: string;
  promptBudgetChars: number;
  gate: GateResult | null;
  model: string;
  generation: BriefExperimentConfig["generation"];
};

export type BriefRunnerOutput = {
  draftText: string;
  costUsd: number;
  latencyMs: number;
  editBurden?: number;
};

export type BriefRunner = (
  input: BriefRunnerInput,
) => BriefRunnerOutput | Promise<BriefRunnerOutput>;

export type BriefExperimentCandidate = {
  arm: BriefExperimentArm;
  status: "brief" | "abstained";
  abstentionReason: string | null;
  ran: boolean;
  prompt: string;
  promptChars: number;
  contrasts: BriefRunnerContrast[];
  draftText: string | null;
  verification: VerificationResult | null;
  gate: Pick<
    GateResult,
    "decision" | "reason" | "rule" | "gateStatus" | "shadowDecision"
  > | null;
  costUsd: number;
  latencyMs: number;
};

export type BriefExperimentExemplarSnapshot = {
  id: string;
  workspaceId: string;
  fingerprint: string;
  split: ExemplarSplit;
  status: ExemplarStatus;
  eligible: boolean;
  arm: BriefExperimentArm;
};

export type BriefScore = {
  caseId: string;
  preferred: BlindLabel | "neither";
  nearTie: boolean;
  criticalCitation: BlindLabel[];
  criticalPolicy: BlindLabel[];
  editBurden: number | null;
  actor: string;
  scoredAt: string;
};

export type BriefExperimentScoreInput = {
  caseId: string;
  /** `none` is accepted as an alias of `neither` for consistency with #90. */
  preferred: BlindLabel | "neither" | "none";
  nearTie?: boolean;
  criticalCitation?: BlindLabel[];
  criticalPolicy?: BlindLabel[];
  editBurden?: number;
  actor: string;
};

export type BriefExperimentApproval = {
  status: "pending" | "approved" | "rejected";
  actor: string | null;
  decidedAt: string | null;
};

export type BriefExperimentRun = {
  id: string;
  workspaceId: string;
  experimentVersion: string;
  configVersion: number;
  config: BriefExperimentConfig;
  snapshotId: string | null;
  capturedAt: string | null;
  cases: BriefExperimentCase[];
  excludedCases: Record<string, string>;
  eligibleCaseIds: string[];
  /** Simulator-only sanitized evidence, keyed by caseId. */
  evidence: Record<string, EvidencePassage[]>;
  candidates: Record<string, BriefExperimentCandidate[]>;
  /** Server-side mapping: position i maps to blind label BLIND_LABELS[i]. */
  orders: Record<string, BriefExperimentArm[]>;
  gateResults: Record<string, GateResult>;
  exemplarSnapshots: BriefExperimentExemplarSnapshot[];
  exclusions: { cases: Record<string, number>; foreignEvidencePassages: number };
  scores: BriefScore[];
  status: "open" | "complete";
  approval: BriefExperimentApproval;
  integrity: {
    staleExemplar: boolean;
    holdoutLeakage: boolean;
    checkedAt: string | null;
  };
  createdAt: string;
};

export type BriefExperimentGateReason =
  | GateReason
  | "insufficient_evidence"
  | "holdout_leakage"
  | "stale_exemplar";

export type BriefExperimentGateResult = {
  ok: boolean;
  reasons: BriefExperimentGateReason[];
  experimentVersion: string;
  liftTargetPp: number;
};

export type BriefExperimentArmSummary = {
  briefs: number;
  abstentions: number;
  preferences: number;
  usefulPreferenceRate: number;
  nearTies: number;
  criticalCitationRegressions: number;
  criticalPolicyRegressions: number;
  automatedCitationRegressions: number;
  automatedPolicyRegressions: number;
  costUsd: number;
  latencyMs: number;
  runnerCalls: number;
  editBurdenTotal: number;
  editBurdenMean: number;
};

export type BriefExperimentSummary = {
  experimentId: string;
  experimentVersion: string;
  configVersion: number;
  workspaceId: string;
  snapshotId: string | null;
  status: BriefExperimentRun["status"];
  seed: number;
  model: string;
  promptBudgetChars: number;
  liftTargetPp: number;
  approval: BriefExperimentApproval;
  denominators: {
    totalCases: number;
    eligibleCases: number;
    excludedCases: number;
    matchedEligibleCases: number;
    scoredPairs: number;
  };
  exclusions: {
    cases: Record<string, number>;
    foreignEvidencePassages: number;
  };
  abstentions: {
    gateEvaluated: number;
    gateSkipped: number;
    gateErrors: number;
    gateSkipReasons: Record<string, number>;
    verificationBlocked: Record<BriefExperimentArm, number>;
    total: Record<BriefExperimentArm, number>;
  };
  /** A/B gate diagnostics: gate errors and the cases B abstained on. */
  aVsB: {
    gateSkipped: number;
    gateErrors: number;
    aBriefs: number;
    bBriefs: number;
    bothBriefed: number;
    bAbstentions: number;
  };
  arms: Record<BriefExperimentArm, BriefExperimentArmSummary>;
  paired: {
    baselineArm: "B";
    candidateArm: "C";
    matchedCases: number;
    scoredPairs: number;
    nearTies: number;
    baselinePreferences: number;
    candidatePreferences: number;
    liftPp: number;
    uncertainty: {
      standardErrorPp: number;
      ci95Pp: [number, number];
      wins: number;
      losses: number;
      ties: number;
    };
  };
  editBurden: { scored: number; total: number; mean: number };
  gate: BriefExperimentGateResult;
  integrity: { staleExemplar: boolean; holdoutLeakage: boolean };
};

export type Clef2Vote = "first" | "second" | "tie" | "neither";

export type Clef2Comparator = (input: {
  caseId: string;
  first: string;
  second: string;
}) => Clef2Vote | Promise<Clef2Vote>;

export type Clef2ReplayResult = {
  caseId: string;
  leftArm: BriefExperimentArm;
  rightArm: BriefExperimentArm;
  forward: {
    order: [BriefExperimentArm, BriefExperimentArm];
    raw: Clef2Vote;
    winner: BriefExperimentArm | "tie" | "neither";
  };
  reversed: {
    order: [BriefExperimentArm, BriefExperimentArm];
    raw: Clef2Vote;
    winner: BriefExperimentArm | "tie" | "neither";
  };
  agreed: boolean;
  disagreement: boolean;
};

export interface BriefExperimentHarness {
  start(
    input: {
      workspaceId: string;
      snapshot: BriefExperimentSnapshot;
      config?: BriefExperimentConfigInput;
      runner: BriefRunner;
      gateJudge?: ResidualGateJudge;
      semanticJudge?: SemanticJudge;
      now?: Date;
    },
  ): Promise<BriefExperimentRun>;
  getRun(workspaceId: string, runId: string): Promise<BriefExperimentRun | null>;
  listRuns(workspaceId: string): Promise<BriefExperimentRun[]>;
  blindCards(
    workspaceId: string,
    runId: string,
    caseId: string,
  ): Promise<{
    case: { caseId: string; community: string; threadId: string };
    cards: BlindCard[];
  }>;
  score(
    workspaceId: string,
    runId: string,
    input: BriefExperimentScoreInput,
  ): Promise<BriefExperimentRun>;
  decideApproval(
    workspaceId: string,
    runId: string,
    decision: "approve" | "reject",
    actor: string,
  ): Promise<BriefExperimentRun>;
  summary(workspaceId: string, runId: string): Promise<BriefExperimentSummary>;
  clef2Replay(
    workspaceId: string,
    runId: string,
    compare: Clef2Comparator,
    options?: { pair?: [BriefExperimentArm, BriefExperimentArm] },
  ): Promise<{
    experimentId: string;
    experimentVersion: string;
    pair: [BriefExperimentArm, BriefExperimentArm];
    compared: number;
    agreements: number;
    disagreements: number;
    results: Omit<Clef2ReplayResult, "caseId">[];
  }>;
}

/* ----------------------------- utilities ----------------------------- */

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

function seededArmOrder(
  seed: number,
  caseId: string,
  arms: BriefExperimentArm[],
): BriefExperimentArm[] {
  const rand = mulberry32((seed ^ fnv1a(caseId)) >>> 0);
  const out = [...arms];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Stable content fingerprint so an edited/excluded exemplar invalidates a run. */
export function exemplarFingerprint(view: ExemplarView): string {
  const payload = JSON.stringify({
    id: view.id,
    source: view.source,
    excerpt: view.excerpt,
    judgment: view.judgment,
    why: view.why,
    tags: view.tags,
    consent: view.consent,
    policyVersion: view.policyVersion,
    weakerExcerpt: view.weakerExcerpt,
    approvedDraftDiff: view.approvedDraftDiff,
    skipReason: view.skipReason ?? null,
    targetStage: view.targetStage ?? null,
    status: view.status,
    split: view.split,
    createdAt: view.createdAt,
  });
  return fnv1a(payload).toString(16).padStart(8, "0");
}

function isHnCase(input: {
  platform?: string;
  community?: string;
}): boolean {
  const platform = (input.platform ?? "").toLowerCase();
  const community = (input.community ?? "").toLowerCase();
  return (
    platform === "hn" ||
    community.includes("hacker-news") ||
    community.includes("hacker news") ||
    community === "hn"
  );
}

function sanitizeEvidence(
  passages: EvidencePassage[],
  workspaceId: string,
): { permitted: EvidencePassage[]; foreign: number } {
  if (!Array.isArray(passages)) throw new LearningError("invalid", "evidence");
  const permitted: EvidencePassage[] = [];
  const seen = new Set<string>();
  let foreign = 0;
  for (const raw of passages) {
    if (!raw || typeof raw !== "object") throw new LearningError("invalid", "evidence");
    if (typeof raw.passageId !== "string" || raw.passageId.trim() === "") {
      throw new LearningError("invalid", "passageId");
    }
    if (typeof raw.text !== "string") throw new LearningError("invalid", "passage text");
    if (typeof raw.workspaceId !== "string" || raw.workspaceId.trim() === "") {
      throw new LearningError("invalid", "passage workspaceId");
    }
    if (raw.workspaceId !== workspaceId) {
      foreign += 1;
      continue;
    }
    if (seen.has(raw.passageId)) throw new LearningError("invalid", "duplicate passageId");
    seen.add(raw.passageId);
    permitted.push({
      passageId: raw.passageId,
      workspaceId: raw.workspaceId,
      text: raw.text,
      ...(raw.canonicalUrl !== undefined ? { canonicalUrl: raw.canonicalUrl } : {}),
      ...(raw.effectiveDate !== undefined ? { effectiveDate: raw.effectiveDate } : {}),
    });
  }
  return { permitted, foreign };
}

function sanitizeConfig(input?: BriefExperimentConfigInput): BriefExperimentConfig {
  if (
    input?.experimentVersion !== undefined &&
    input.experimentVersion !== BRIEF_EXPERIMENT_VERSION
  ) {
    throw new LearningError("invalid", "experimentVersion");
  }
  if (
    input?.configVersion !== undefined &&
    input.configVersion !== DEFAULT_BRIEF_EXPERIMENT_CONFIG.configVersion
  ) {
    throw new LearningError("invalid", "configVersion");
  }
  const merged: BriefExperimentConfig = {
    ...DEFAULT_BRIEF_EXPERIMENT_CONFIG,
    ...input,
    experimentVersion: BRIEF_EXPERIMENT_VERSION,
    configVersion: DEFAULT_BRIEF_EXPERIMENT_CONFIG.configVersion,
    generation: {
      ...DEFAULT_BRIEF_EXPERIMENT_CONFIG.generation,
      ...(input?.generation ?? {}),
    },
    gate: {
      ...DEFAULT_BRIEF_EXPERIMENT_CONFIG.gate,
      ...(input?.gate ?? {}),
    },
  };
  if (!Number.isInteger(merged.seed)) throw new LearningError("invalid", "seed");
  if (typeof merged.model !== "string" || merged.model.trim() === "") {
    throw new LearningError("invalid", "model");
  }
  if (
    !Number.isFinite(merged.generation.temperature) ||
    merged.generation.temperature < 0
  ) {
    throw new LearningError("invalid", "generation.temperature");
  }
  if (
    !Number.isInteger(merged.generation.maxOutputTokens) ||
    merged.generation.maxOutputTokens <= 0
  ) {
    throw new LearningError("invalid", "generation.maxOutputTokens");
  }
  if (
    !Number.isInteger(merged.promptBudgetChars) ||
    merged.promptBudgetChars <= 0
  ) {
    throw new LearningError("invalid", "promptBudgetChars");
  }
  if (merged.exemplarK !== 1 && merged.exemplarK !== 2) {
    throw new LearningError("invalid", "exemplarK");
  }
  if (
    !Number.isInteger(merged.liftTargetPp) ||
    merged.liftTargetPp < 0 ||
    merged.liftTargetPp > 100
  ) {
    throw new LearningError("invalid", "liftTargetPp");
  }
  if (!Number.isInteger(merged.minScoredPairs) || merged.minScoredPairs < 1) {
    throw new LearningError("invalid", "minScoredPairs");
  }
  return merged;
}

function sanitizeCases(
  snapshot: BriefExperimentSnapshot,
  workspaceId: string,
): {
  cases: BriefExperimentCase[];
  excludedCases: Record<string, string>;
  exclusions: { cases: Record<string, number>; foreignEvidencePassages: number };
} {
  if (!snapshot || typeof snapshot !== "object") {
    throw new LearningError("invalid", "snapshot");
  }
  if (snapshot.workspaceId !== workspaceId) {
    throw new LearningError("invalid", "workspace mismatch");
  }
  if (!Array.isArray(snapshot.cases) || snapshot.cases.length === 0) {
    throw new LearningError("invalid", "cases");
  }
  const cases: BriefExperimentCase[] = [];
  const excludedCases: Record<string, string> = {};
  const caseExclusions: Record<string, number> = {};
  const seenCaseIds = new Set<string>();
  const seenThreads = new Set<string>();
  let foreignEvidencePassages = 0;

  for (const raw of snapshot.cases) {
    if (!raw || typeof raw !== "object") throw new LearningError("invalid", "case");
    const platform = raw.platform;
    if (platform !== "hn" && platform !== "reddit" && platform !== "x") {
      throw new LearningError("invalid", "platform");
    }
    if (typeof raw.community !== "string" || raw.community.trim() === "") {
      throw new LearningError("invalid", "community");
    }
    if (typeof raw.threadId !== "string" || raw.threadId.trim() === "") {
      throw new LearningError("invalid", "threadId");
    }
    if (typeof raw.title !== "string") throw new LearningError("invalid", "title");
    if (typeof raw.text !== "string") throw new LearningError("invalid", "text");
    if (!Number.isFinite(raw.ageHours) || raw.ageHours < 0) {
      throw new LearningError("invalid", "ageHours");
    }
    if (raw.tags !== undefined && !Array.isArray(raw.tags)) {
      throw new LearningError("invalid", "tags");
    }
    if (raw.opReplies !== undefined && !Array.isArray(raw.opReplies)) {
      throw new LearningError("invalid", "opReplies");
    }
    const caseId =
      typeof raw.caseId === "string" && raw.caseId.trim() !== ""
        ? raw.caseId.trim()
        : `${raw.community}:${raw.threadId}`;
    if (seenCaseIds.has(caseId)) throw new LearningError("invalid", "duplicate caseId");
    seenCaseIds.add(caseId);
    const thread = threadKey(raw.community, raw.threadId);
    if (seenThreads.has(thread)) throw new LearningError("invalid", "duplicate thread");
    seenThreads.add(thread);

    const { permitted, foreign } = sanitizeEvidence(raw.evidence, workspaceId);
    foreignEvidencePassages += foreign;

    if (isHnCase(raw)) {
      excludedCases[caseId] = "hn_research_only";
      caseExclusions.hn_research_only = (caseExclusions.hn_research_only ?? 0) + 1;
      // Keep a sanitized record so diagnostics show the case was excluded,
      // but never call the runner or gate for HN.
      cases.push({
        caseId,
        platform,
        community: raw.community,
        threadId: raw.threadId,
        title: raw.title,
        text: raw.text,
        tags: Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === "string") : [],
        author: typeof raw.author === "string" ? raw.author : null,
        flair: typeof raw.flair === "string" ? raw.flair : null,
        opReplies: Array.isArray(raw.opReplies)
          ? raw.opReplies.filter((r) => typeof r === "string")
          : [],
        ageHours: raw.ageHours,
        evidence: permitted,
      });
      continue;
    }

    cases.push({
      caseId,
      platform,
      community: raw.community,
      threadId: raw.threadId,
      title: raw.title,
      text: raw.text,
      tags: Array.isArray(raw.tags) ? raw.tags.filter((t) => typeof t === "string") : [],
      author: typeof raw.author === "string" ? raw.author : null,
      flair: typeof raw.flair === "string" ? raw.flair : null,
      opReplies: Array.isArray(raw.opReplies)
        ? raw.opReplies.filter((r) => typeof r === "string")
        : [],
      ageHours: raw.ageHours,
      evidence: permitted,
    });
  }

  return {
    cases,
    excludedCases,
    exclusions: {
      cases: caseExclusions,
      foreignEvidencePassages,
    },
  };
}

function gateThreadFor(c: BriefExperimentCase): GateThreadInput {
  return {
    platform: c.platform,
    community: c.community,
    threadId: c.threadId,
    title: c.title,
    body: c.text,
    author: c.author,
    flair: c.flair,
    opReplies: [...c.opReplies],
    ageHours: c.ageHours,
    // Engagement metrics are deliberately never copied from the snapshot.
  };
}

function composeBriefPrompt(input: {
  case: BriefExperimentCase;
  evidence: EvidencePassage[];
  contrasts: BriefRunnerContrast[];
  budgetChars: number;
}): string {
  const lines: string[] = [
    "Write a concise, cited reply brief. Cite only the permitted evidence passages below and abstain when the evidence does not support a claim.",
    `Thread (${input.case.platform}/${input.case.community}/${input.case.threadId}): ${input.case.title}`,
    input.case.text,
  ];
  if (input.evidence.length > 0) {
    lines.push("Permitted evidence:");
    for (const passage of input.evidence) {
      lines.push(
        `[${passage.passageId}] ${passage.text}${passage.canonicalUrl ? ` (${passage.canonicalUrl})` : ""}`,
      );
    }
  }
  if (input.contrasts.length > 0) {
    lines.push("Compact contrasts:");
    for (const contrast of input.contrasts.slice(0, 2)) {
      lines.push(`- ${contrast.text}`);
    }
  }
  lines.push("Return only the reply brief draft with [passageId] citations.");
  const prompt = lines.join("\n");
  return prompt.length > input.budgetChars
    ? prompt.slice(0, input.budgetChars)
    : prompt;
}

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function sameLabels(a: BlindLabel[], b: BlindLabel[]): boolean {
  return a.length === b.length && a.every((label) => b.includes(label));
}

function labelForArm(
  run: BriefExperimentRun,
  caseId: string,
  arm: BriefExperimentArm,
): BlindLabel | undefined {
  const order = run.orders[caseId];
  if (!order) return undefined;
  const index = order.indexOf(arm);
  return index >= 0 ? BLIND_LABELS[index] : undefined;
}

function matchedCaseIds(run: BriefExperimentRun): string[] {
  return run.eligibleCaseIds.filter((caseId) => {
    const cands = run.candidates[caseId] ?? [];
    return (
      cands.some((c) => c.arm === "B" && c.status === "brief") &&
      cands.some((c) => c.arm === "C" && c.status === "brief")
    );
  });
}

function requiredScoringCaseIds(run: BriefExperimentRun): string[] {
  return matchedCaseIds(run);
}

/* ----------------------------- promotion gate ----------------------------- */

export function briefExperimentPromotionGate(input: {
  experimentVersion?: string;
  approved: boolean;
  totalMatched: number;
  scoredPairs: number;
  minScoredPairs: number;
  criticalCitationRegressions: number;
  criticalPolicyRegressions: number;
  liftPp: number;
  liftTargetPp: number;
  holdoutLeakage: boolean;
  staleExemplar: boolean;
}): BriefExperimentGateResult {
  const base = promotionGate({
    status: input.approved ? "approved" : "proposed",
    denominators: {
      totalThreads: input.totalMatched,
      scoredThreads: input.scoredPairs,
    },
    criticalCitationRegressions: input.criticalCitationRegressions,
    criticalPolicyRegressions: input.criticalPolicyRegressions,
    liftPp: input.liftPp,
    liftTargetPp: input.liftTargetPp,
  });
  const reasons = [...base.reasons] as BriefExperimentGateReason[];
  if (
    input.scoredPairs < input.minScoredPairs &&
    !reasons.includes("insufficient_evidence")
  ) {
    reasons.push("insufficient_evidence");
  }
  if (input.holdoutLeakage) reasons.push("holdout_leakage");
  if (input.staleExemplar) reasons.push("stale_exemplar");
  return {
    ok: reasons.length === 0,
    reasons,
    experimentVersion: input.experimentVersion ?? BRIEF_EXPERIMENT_VERSION,
    liftTargetPp: input.liftTargetPp,
  };
}

/* ----------------------------- Clef 2 diagnostic ----------------------------- */

function isClef2Vote(value: unknown): value is Clef2Vote {
  return (
    value === "first" ||
    value === "second" ||
    value === "tie" ||
    value === "neither"
  );
}

function canonicalWinner(
  vote: Clef2Vote,
  firstArm: BriefExperimentArm,
  secondArm: BriefExperimentArm,
): BriefExperimentArm | "tie" | "neither" {
  if (vote === "first") return firstArm;
  if (vote === "second") return secondArm;
  return vote;
}

/**
 * Diagnostic pairwise replay: ask twice with reversed positions and flag any
 * disagreement. It returns diagnostics only — it cannot write human scores or
 * approve a run.
 */
export async function replayPairwiseClef2(input: {
  caseId: string;
  leftArm: BriefExperimentArm;
  rightArm: BriefExperimentArm;
  leftText: string;
  rightText: string;
  compare: Clef2Comparator;
}): Promise<Clef2ReplayResult> {
  if (input.leftArm === input.rightArm) {
    throw new LearningError("invalid", "pair");
  }
  const forwardRaw = await input.compare({
    caseId: input.caseId,
    first: input.leftText,
    second: input.rightText,
  });
  if (!isClef2Vote(forwardRaw)) {
    throw new LearningError("invalid", "comparator vote");
  }
  const reversedRaw = await input.compare({
    caseId: input.caseId,
    first: input.rightText,
    second: input.leftText,
  });
  if (!isClef2Vote(reversedRaw)) {
    throw new LearningError("invalid", "comparator vote");
  }
  const forwardWinner = canonicalWinner(
    forwardRaw,
    input.leftArm,
    input.rightArm,
  );
  const reversedWinner = canonicalWinner(
    reversedRaw,
    input.rightArm,
    input.leftArm,
  );
  return {
    caseId: input.caseId,
    leftArm: input.leftArm,
    rightArm: input.rightArm,
    forward: {
      order: [input.leftArm, input.rightArm],
      raw: forwardRaw,
      winner: forwardWinner,
    },
    reversed: {
      order: [input.rightArm, input.leftArm],
      raw: reversedRaw,
      winner: reversedWinner,
    },
    agreed: forwardWinner === reversedWinner,
    disagreement: forwardWinner !== reversedWinner,
  };
}

/* ----------------------------- memory backend ----------------------------- */

type BriefExperimentState = {
  runs: BriefExperimentRun[];
};

const state = new Map<string, BriefExperimentState>();

export function resetBriefExperimentMemoryStore(): void {
  state.clear();
}

function workspaceState(workspaceId: string): BriefExperimentState {
  let rows = state.get(workspaceId);
  if (!rows) {
    rows = { runs: [] };
    state.set(workspaceId, rows);
  }
  return rows;
}

function findRun(
  rows: BriefExperimentState,
  id: string,
): BriefExperimentRun {
  const run = rows.runs.find((r) => r.id === id);
  if (!run) throw new LearningError("not_found");
  return run;
}

async function refreshIntegrity(
  workspaceId: string,
  run: BriefExperimentRun,
): Promise<void> {
  const live = await getExemplarStore().list(workspaceId);
  const byId = new Map(live.map((view) => [view.id, view]));
  let stale = false;
  let leakage = false;
  for (const snap of run.exemplarSnapshots) {
    if (snap.split !== "train" || !snap.eligible) leakage = true;
    const view = byId.get(snap.id);
    if (!view) {
      stale = true;
      continue;
    }
    if (view.split !== "train") {
      leakage = true;
      stale = true;
    }
    if (!eligibleForLearning(view) || view.status !== "saved") stale = true;
    if (exemplarFingerprint(view) !== snap.fingerprint) stale = true;
  }
  run.integrity.staleExemplar = stale;
  run.integrity.holdoutLeakage = leakage;
  run.integrity.checkedAt = new Date().toISOString();
}

async function startExperiment(input: {
  workspaceId: string;
  snapshot: BriefExperimentSnapshot;
  config?: BriefExperimentConfigInput;
  runner: BriefRunner;
  gateJudge?: ResidualGateJudge;
  semanticJudge?: SemanticJudge;
  /** Optional injected embedder; omitted uses the gated gateway when configured. */
  embedder?: ExemplarEmbedder | null;
  now?: Date;
}): Promise<BriefExperimentRun> {
  if (typeof input.workspaceId !== "string" || input.workspaceId.trim() === "") {
    throw new LearningError("invalid", "workspaceId");
  }
  if (typeof input.runner !== "function") {
    throw new LearningError("invalid", "runner");
  }
  const config = sanitizeConfig(input.config);
  const { cases, excludedCases, exclusions } = sanitizeCases(
    input.snapshot,
    input.workspaceId,
  );
  const eligibleCases = cases.filter((c) => !excludedCases[c.caseId]);
  if (eligibleCases.length === 0) {
    throw new LearningError("invalid", "no eligible cases");
  }
  const capturedAt = input.snapshot.capturedAt ?? null;
  let capturedMs = Infinity;
  if (capturedAt !== null) {
    const parsed = Date.parse(capturedAt);
    if (Number.isNaN(parsed)) throw new LearningError("invalid", "capturedAt");
    capturedMs = parsed;
  }

  const workspaceViews = await getExemplarStore().list(input.workspaceId);
  const eligibleTrain = workspaceViews.filter((view) => {
    if (view.split !== "train" || !eligibleForLearning(view)) return false;
    if (capturedAt !== null) {
      const created = Date.parse(view.createdAt);
      if (Number.isNaN(created) || created > capturedMs) return false;
    }
    return true;
  });

  const candidates: Record<string, BriefExperimentCandidate[]> = {};
  const orders: Record<string, BriefExperimentArm[]> = {};
  const gateResults: Record<string, GateResult> = {};
  const evidenceByCase: Record<string, EvidencePassage[]> = {};
  const exemplarSnapshots = new Map<string, BriefExperimentExemplarSnapshot>();
  const now = input.now ?? new Date();

  const recordSnapshots = (
    views: ExemplarView[],
    arm: BriefExperimentArm,
  ) => {
    for (const view of views) {
      const key = `${view.id}:${arm}`;
      if (exemplarSnapshots.has(key)) continue;
      exemplarSnapshots.set(key, {
        id: view.id,
        workspaceId: input.workspaceId,
        fingerprint: exemplarFingerprint(view),
        split: view.split,
        status: view.status,
        eligible: eligibleForLearning(view),
        arm,
      });
    }
  };

  for (const c of eligibleCases) {
    evidenceByCase[c.caseId] = c.evidence;
    // The gate runs on every eligible case, even for arm A diagnostics.
    const gate = await evaluateAbstentionGate(gateThreadFor(c), {
      ...config.gate,
      mode: "enforce",
      ...(input.gateJudge ? { judge: input.gateJudge } : {}),
    });
    gateResults[c.caseId] = gate;
    const gateSummary = {
      decision: gate.decision,
      reason: gate.reason,
      rule: gate.rule,
      gateStatus: gate.gateStatus,
      ...(gate.shadowDecision !== undefined
        ? { shadowDecision: gate.shadowDecision }
        : {}),
    };

    const target = {
      community: c.community,
      title: c.title,
      text: c.text,
      tags: c.tags,
    };
    const basePool = eligibleTrain.filter(
      (view) =>
        !(
          view.source.community === c.community &&
          view.source.threadId === c.threadId
        ),
    );

    const caseCandidates: BriefExperimentCandidate[] = [];
    for (const arm of BRIEF_EXPERIMENT_ARMS) {
      const appliesGate = arm !== "A";
      if (appliesGate && gate.decision === "skip") {
        caseCandidates.push({
          arm,
          status: "abstained",
          abstentionReason: "gate_skip",
          ran: false,
          prompt: "",
          promptChars: 0,
          contrasts: [],
          draftText: null,
          verification: null,
          gate: gateSummary,
          costUsd: 0,
          latencyMs: 0,
        });
        continue;
      }

      const pool =
        arm === "C"
          ? basePool.filter(
              (view) =>
                view.judgment === "preferred" &&
                typeof view.approvedDraftDiff?.diff === "string" &&
                view.approvedDraftDiff.diff.trim().length > 0,
            )
          : basePool;
      const selected = await selectHybridContrastExemplars(input.workspaceId, target, {
        k: config.exemplarK,
        stage: "brief",
        trainExemplars: pool,
        ...(input.embedder !== undefined ? { embedder: input.embedder } : {}),
      });
      recordSnapshots(selected, arm);
      const contrasts: BriefRunnerContrast[] = selected.map((view) => ({
        exemplarId: view.id,
        text:
          arm === "C"
            ? view.approvedDraftDiff!.diff.trim()
            : view.why.trim(),
      }));
      const prompt = composeBriefPrompt({
        case: c,
        evidence: c.evidence,
        contrasts,
        budgetChars: config.promptBudgetChars,
      });

      let output: BriefRunnerOutput | null = null;
      try {
        output = await input.runner({
          workspaceId: input.workspaceId,
          experimentVersion: config.experimentVersion,
          configVersion: config.configVersion,
          arm,
          case: {
            caseId: c.caseId,
            platform: c.platform,
            community: c.community,
            threadId: c.threadId,
            title: c.title,
            text: c.text,
            tags: [...c.tags],
          },
          evidence: structuredClone(c.evidence),
          contrasts,
          prompt,
          promptBudgetChars: config.promptBudgetChars,
          gate: appliesGate ? structuredClone(gate) : null,
          model: config.model,
          generation: { ...config.generation },
        });
      } catch {
        output = null;
      }

      if (
        !output ||
        typeof output.draftText !== "string" ||
        output.draftText.trim() === ""
      ) {
        caseCandidates.push({
          arm,
          status: "abstained",
          abstentionReason: output ? "invalid_draft" : "runner_error",
          ran: output !== null,
          prompt,
          promptChars: prompt.length,
          contrasts,
          draftText: null,
          verification: null,
          gate: appliesGate ? gateSummary : null,
          costUsd: output ? safeNumber(output.costUsd) : 0,
          latencyMs: output ? safeNumber(output.latencyMs) : 0,
        });
        continue;
      }

      const draftText = output.draftText;
      const verification = await verifyBrief({
        workspaceId: input.workspaceId,
        draftText,
        passages: c.evidence,
        ...(input.semanticJudge ? { judge: input.semanticJudge } : {}),
        now,
      });
      const blocked = verification.policy.blocked;
      caseCandidates.push({
        arm,
        status: blocked ? "abstained" : "brief",
        abstentionReason: blocked
          ? verification.policy.decision === "abstain"
            ? "verification_abstain"
            : "verification_needs_narrowing"
          : null,
        ran: true,
        prompt,
        promptChars: prompt.length,
        contrasts,
        draftText,
        verification,
        gate: appliesGate ? gateSummary : null,
        costUsd: safeNumber(output.costUsd),
        latencyMs: safeNumber(output.latencyMs),
      });
    }

    candidates[c.caseId] = caseCandidates;
    const briefedArms = caseCandidates
      .filter((candidate) => candidate.status === "brief")
      .map((candidate) => candidate.arm);
    orders[c.caseId] = seededArmOrder(config.seed, c.caseId, briefedArms);
  }

  const run: BriefExperimentRun = {
    id: crypto.randomUUID(),
    workspaceId: input.workspaceId,
    experimentVersion: config.experimentVersion,
    configVersion: config.configVersion,
    config,
    snapshotId: input.snapshot.snapshotId ?? null,
    capturedAt,
    cases,
    excludedCases,
    eligibleCaseIds: eligibleCases.map((c) => c.caseId),
    evidence: evidenceByCase,
    candidates,
    orders,
    gateResults,
    exemplarSnapshots: [...exemplarSnapshots.values()],
    exclusions,
    scores: [],
    status: "open",
    approval: { status: "pending", actor: null, decidedAt: null },
    integrity: {
      staleExemplar: false,
      holdoutLeakage: false,
      checkedAt: null,
    },
    createdAt: new Date().toISOString(),
  };
  workspaceState(input.workspaceId).runs.unshift(run);
  return structuredClone(run);
}

async function getRun(
  workspaceId: string,
  runId: string,
): Promise<BriefExperimentRun | null> {
  const run = workspaceState(workspaceId).runs.find((r) => r.id === runId);
  return run ? structuredClone(run) : null;
}

async function listRuns(workspaceId: string): Promise<BriefExperimentRun[]> {
  return structuredClone(workspaceState(workspaceId).runs);
}

async function blindCards(
  workspaceId: string,
  runId: string,
  caseId: string,
): Promise<{
  case: { caseId: string; community: string; threadId: string };
  cards: BlindCard[];
}> {
  const run = findRun(workspaceState(workspaceId), runId);
  const c = run.cases.find((item) => item.caseId === caseId);
  if (!c) throw new LearningError("not_found");
  const order = run.orders[caseId];
  if (!order || order.length === 0) {
    throw new LearningError("conflict", "case has no comparison cards");
  }
  await refreshIntegrity(workspaceId, run);
  if (run.integrity.staleExemplar || run.integrity.holdoutLeakage) {
    throw new LearningError("conflict", "referenced exemplar changed or excluded");
  }
  const caseCandidates = run.candidates[caseId] ?? [];
  const cards = order.map((arm, i) => {
    const candidate = caseCandidates.find((item) => item.arm === arm);
    if (!candidate || candidate.status !== "brief" || !candidate.draftText) {
      throw new LearningError("conflict", "card candidate missing");
    }
    return { label: BLIND_LABELS[i]!, text: candidate.draftText };
  });
  return {
    case: { caseId: c.caseId, community: c.community, threadId: c.threadId },
    cards,
  };
}

async function score(
  workspaceId: string,
  runId: string,
  input: BriefExperimentScoreInput,
): Promise<BriefExperimentRun> {
  const run = findRun(workspaceState(workspaceId), runId);
  const c = run.cases.find((item) => item.caseId === input.caseId);
  if (!c) throw new LearningError("invalid", "case not in run");
  if (!run.eligibleCaseIds.includes(input.caseId)) {
    throw new LearningError("invalid", "case is excluded");
  }
  await refreshIntegrity(workspaceId, run);
  if (run.integrity.staleExemplar || run.integrity.holdoutLeakage) {
    throw new LearningError("conflict", "referenced exemplar changed or excluded");
  }
  const order = run.orders[input.caseId];
  if (!order || order.length === 0) {
    throw new LearningError("conflict", "case has no comparison cards");
  }
  const labels = order.map((_, i) => BLIND_LABELS[i]!);
  const preferred: BlindLabel | "neither" =
    input.preferred === "none" ? "neither" : input.preferred;
  if (preferred !== "neither" && !labels.includes(preferred)) {
    throw new LearningError("invalid", "preferred");
  }
  if (input.nearTie !== undefined && typeof input.nearTie !== "boolean") {
    throw new LearningError("invalid", "nearTie");
  }
  const criticalCitation = [...new Set(input.criticalCitation ?? [])];
  const criticalPolicy = [...new Set(input.criticalPolicy ?? [])];
  for (const label of [...criticalCitation, ...criticalPolicy]) {
    if (!labels.includes(label)) throw new LearningError("invalid", "critical label");
  }
  let editBurden: number | null = null;
  if (input.editBurden !== undefined) {
    if (!Number.isFinite(input.editBurden) || input.editBurden < 0) {
      throw new LearningError("invalid", "editBurden");
    }
    editBurden = input.editBurden;
  }
  if (typeof input.actor !== "string" || input.actor.trim() === "") {
    throw new LearningError("invalid", "actor");
  }
  const nearTie = input.nearTie ?? false;
  const existing = run.scores.find((s) => s.caseId === input.caseId);
  if (existing) {
    if (
      existing.preferred === preferred &&
      existing.nearTie === nearTie &&
      sameLabels(existing.criticalCitation, criticalCitation) &&
      sameLabels(existing.criticalPolicy, criticalPolicy) &&
      existing.editBurden === editBurden
    ) {
      return structuredClone(run); // idempotent identical re-score
    }
    throw new LearningError("conflict");
  }
  run.scores.push({
    caseId: input.caseId,
    preferred,
    nearTie,
    criticalCitation,
    criticalPolicy,
    editBurden,
    actor: input.actor,
    scoredAt: new Date().toISOString(),
  });
  const required = requiredScoringCaseIds(run);
  if (
    required.length > 0 &&
    required.every((id) => run.scores.some((s) => s.caseId === id))
  ) {
    run.status = "complete";
  }
  return structuredClone(run);
}

async function decideApproval(
  workspaceId: string,
  runId: string,
  decision: "approve" | "reject",
  actor: string,
): Promise<BriefExperimentRun> {
  const run = findRun(workspaceState(workspaceId), runId);
  if (decision !== "approve" && decision !== "reject") {
    throw new LearningError("invalid", "decision");
  }
  if (typeof actor !== "string" || actor.trim() === "") {
    throw new LearningError("invalid", "actor");
  }
  const nextStatus = decision === "approve" ? "approved" : "rejected";
  if (run.approval.status === nextStatus) return structuredClone(run);
  if (run.approval.status !== "pending") throw new LearningError("conflict");
  run.approval = {
    status: nextStatus,
    actor,
    decidedAt: new Date().toISOString(),
  };
  return structuredClone(run);
}

function zeroArmSummary(): BriefExperimentArmSummary {
  return {
    briefs: 0,
    abstentions: 0,
    preferences: 0,
    usefulPreferenceRate: 0,
    nearTies: 0,
    criticalCitationRegressions: 0,
    criticalPolicyRegressions: 0,
    automatedCitationRegressions: 0,
    automatedPolicyRegressions: 0,
    costUsd: 0,
    latencyMs: 0,
    runnerCalls: 0,
    editBurdenTotal: 0,
    editBurdenMean: 0,
  };
}

async function summary(
  workspaceId: string,
  runId: string,
): Promise<BriefExperimentSummary> {
  const run = findRun(workspaceState(workspaceId), runId);
  await refreshIntegrity(workspaceId, run);

  const totalCases = run.cases.length;
  const eligibleCases = run.eligibleCaseIds.length;
  const matched = matchedCaseIds(run);
  const matchedSet = new Set(matched);
  const scoresByCase = new Map(run.scores.map((s) => [s.caseId, s]));
  const scoredMatched = matched.filter((id) => scoresByCase.has(id));

  const arms = {
    A: zeroArmSummary(),
    B: zeroArmSummary(),
    C: zeroArmSummary(),
  } as Record<BriefExperimentArm, BriefExperimentArmSummary>;

  const verificationBlocked: Record<BriefExperimentArm, number> = {
    A: 0,
    B: 0,
    C: 0,
  };
  const abstentionTotal: Record<BriefExperimentArm, number> = {
    A: 0,
    B: 0,
    C: 0,
  };
  const latencyTotals: Record<BriefExperimentArm, number> = { A: 0, B: 0, C: 0 };
  const gateSkipReasons: Record<string, number> = {};
  let gateErrors = 0;
  let gateSkipped = 0;

  for (const caseId of run.eligibleCaseIds) {
    const gate = run.gateResults[caseId];
    if (gate) {
      if (gate.gateStatus === "error") gateErrors += 1;
      if (gate.decision === "skip") {
        gateSkipped += 1;
        const reason = gate.reason ?? "unknown";
        gateSkipReasons[reason] = (gateSkipReasons[reason] ?? 0) + 1;
      }
    }
    for (const candidate of run.candidates[caseId] ?? []) {
      const arm = arms[candidate.arm];
      if (candidate.status === "brief") arm.briefs += 1;
      else {
        arm.abstentions += 1;
        abstentionTotal[candidate.arm] += 1;
        if (candidate.abstentionReason?.startsWith("verification_")) {
          verificationBlocked[candidate.arm] += 1;
        }
      }
      if (candidate.ran) {
        arm.runnerCalls += 1;
        arm.costUsd += candidate.costUsd;
        latencyTotals[candidate.arm] += candidate.latencyMs;
      }
    }
  }
  for (const arm of BRIEF_EXPERIMENT_ARMS) {
    arms[arm].latencyMs =
      arms[arm].runnerCalls > 0
        ? latencyTotals[arm] / arms[arm].runnerCalls
        : 0;
  }

  // Automated receipt-policy regressions: C blocked while B is usable. This
  // runs over all eligible cases, not just matched ones, so a C brief that
  // fails the receipt gate cannot disappear from the denominator.
  for (const caseId of run.eligibleCaseIds) {
    const cands = run.candidates[caseId] ?? [];
    const b = cands.find((item) => item.arm === "B");
    const c = cands.find((item) => item.arm === "C");
    if (!b || !c) continue;
    if (b.status !== "brief" || !b.verification) continue;
    if (c.verification?.policy.blocked) {
      if (c.verification.policy.decision === "abstain") {
        arms.C.automatedCitationRegressions += 1;
      } else if (c.verification.policy.decision === "needs_narrowing") {
        arms.C.automatedPolicyRegressions += 1;
      }
    }
  }

  let nearTies = 0;
  let editScored = 0;
  let editTotal = 0;
  for (const caseId of scoredMatched) {
    const s = scoresByCase.get(caseId)!;
    if (s.nearTie) nearTies += 1;
    if (s.editBurden !== null) {
      editScored += 1;
      editTotal += s.editBurden;
    }
    for (const armName of BRIEF_EXPERIMENT_ARMS) {
      const label = labelForArm(run, caseId, armName);
      if (!label) continue;
      if (s.preferred === label) arms[armName].preferences += 1;
      if (s.nearTie) arms[armName].nearTies += 1;
      if (s.editBurden !== null && s.preferred === label) {
        arms[armName].editBurdenTotal += s.editBurden;
      }
      if (armName !== "B") {
        const baselineLabel = labelForArm(run, caseId, "B");
        if (baselineLabel) {
          if (
            s.criticalCitation.includes(label) &&
            !s.criticalCitation.includes(baselineLabel)
          ) {
            arms[armName].criticalCitationRegressions += 1;
          }
          if (
            s.criticalPolicy.includes(label) &&
            !s.criticalPolicy.includes(baselineLabel)
          ) {
            arms[armName].criticalPolicyRegressions += 1;
          }
        }
      }
    }
  }
  for (const armName of BRIEF_EXPERIMENT_ARMS) {
    arms[armName].usefulPreferenceRate =
      scoredMatched.length > 0
        ? arms[armName].preferences / scoredMatched.length
        : 0;
    const attributed = run.scores.filter((s) => {
      if (!matchedSet.has(s.caseId) || s.editBurden === null) return false;
      const label = labelForArm(run, s.caseId, armName);
      return label !== undefined && s.preferred === label;
    });
    arms[armName].editBurdenMean =
      attributed.length > 0
        ? arms[armName].editBurdenTotal / attributed.length
        : 0;
  }
  arms.C.criticalCitationRegressions += arms.C.automatedCitationRegressions;
  arms.C.criticalPolicyRegressions += arms.C.automatedPolicyRegressions;

  const baselinePreferences = arms.B.preferences;
  const candidatePreferences = arms.C.preferences;
  const liftPp =
    scoredMatched.length > 0
      ? ((candidatePreferences - baselinePreferences) * 100) /
        scoredMatched.length
      : 0;
  const diffs: number[] = [];
  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const caseId of scoredMatched) {
    const s = scoresByCase.get(caseId)!;
    const bLabel = labelForArm(run, caseId, "B");
    const cLabel = labelForArm(run, caseId, "C");
    const cPreferred = cLabel !== undefined && s.preferred === cLabel;
    const bPreferred = bLabel !== undefined && s.preferred === bLabel;
    const d = (cPreferred ? 1 : 0) - (bPreferred ? 1 : 0);
    diffs.push(d);
    if (d > 0) wins += 1;
    else if (d < 0) losses += 1;
    else ties += 1;
  }
  const meanD =
    diffs.length > 0 ? diffs.reduce((sum, d) => sum + d, 0) / diffs.length : 0;
  let variance = 0;
  if (diffs.length > 1) {
    variance =
      diffs.reduce((sum, d) => sum + (d - meanD) ** 2, 0) /
      (diffs.length - 1);
  }
  const standardError = diffs.length > 0 ? Math.sqrt(variance / diffs.length) : 0;
  const standardErrorPp = standardError * 100;
  const ci95Pp: [number, number] = [
    liftPp - 1.96 * standardErrorPp,
    liftPp + 1.96 * standardErrorPp,
  ];

  let bothBriefed = 0;
  for (const caseId of run.eligibleCaseIds) {
    const cands = run.candidates[caseId] ?? [];
    if (
      cands.some((c) => c.arm === "A" && c.status === "brief") &&
      cands.some((c) => c.arm === "B" && c.status === "brief")
    ) {
      bothBriefed += 1;
    }
  }

  const gate = briefExperimentPromotionGate({
    experimentVersion: run.experimentVersion,
    approved: run.approval.status === "approved",
    totalMatched: matched.length,
    scoredPairs: scoredMatched.length,
    minScoredPairs: run.config.minScoredPairs,
    criticalCitationRegressions: arms.C.criticalCitationRegressions,
    criticalPolicyRegressions: arms.C.criticalPolicyRegressions,
    liftPp,
    liftTargetPp: run.config.liftTargetPp,
    holdoutLeakage: run.integrity.holdoutLeakage,
    staleExemplar: run.integrity.staleExemplar,
  });

  return {
    experimentId: run.id,
    experimentVersion: run.experimentVersion,
    configVersion: run.configVersion,
    workspaceId: run.workspaceId,
    snapshotId: run.snapshotId,
    status: run.status,
    seed: run.config.seed,
    model: run.config.model,
    promptBudgetChars: run.config.promptBudgetChars,
    liftTargetPp: run.config.liftTargetPp,
    approval: structuredClone(run.approval),
    denominators: {
      totalCases,
      eligibleCases,
      excludedCases: totalCases - eligibleCases,
      matchedEligibleCases: matched.length,
      scoredPairs: scoredMatched.length,
    },
    exclusions: structuredClone(run.exclusions),
    abstentions: {
      gateEvaluated: run.eligibleCaseIds.length,
      gateSkipped,
      gateErrors,
      gateSkipReasons,
      verificationBlocked,
      total: abstentionTotal,
    },
    aVsB: {
      gateSkipped,
      gateErrors,
      aBriefs: arms.A.briefs,
      bBriefs: arms.B.briefs,
      bothBriefed,
      bAbstentions: arms.B.abstentions,
    },
    arms,
    paired: {
      baselineArm: "B",
      candidateArm: "C",
      matchedCases: matched.length,
      scoredPairs: scoredMatched.length,
      nearTies,
      baselinePreferences,
      candidatePreferences,
      liftPp,
      uncertainty: {
        standardErrorPp,
        ci95Pp,
        wins,
        losses,
        ties,
      },
    },
    editBurden: {
      scored: editScored,
      total: editTotal,
      mean: editScored > 0 ? editTotal / editScored : 0,
    },
    gate,
    integrity: {
      staleExemplar: run.integrity.staleExemplar,
      holdoutLeakage: run.integrity.holdoutLeakage,
    },
  };
}

async function clef2Replay(
  workspaceId: string,
  runId: string,
  compare: Clef2Comparator,
  options: { pair?: [BriefExperimentArm, BriefExperimentArm] } = {},
): Promise<{
  experimentId: string;
  experimentVersion: string;
  pair: [BriefExperimentArm, BriefExperimentArm];
  compared: number;
  agreements: number;
  disagreements: number;
  results: Omit<Clef2ReplayResult, "caseId">[];
}> {
  if (typeof compare !== "function") throw new LearningError("invalid", "compare");
  const run = findRun(workspaceState(workspaceId), runId);
  const pair = options.pair ?? (["B", "C"] as [BriefExperimentArm, BriefExperimentArm]);
  const [leftArm, rightArm] = pair;
  if (leftArm === rightArm) throw new LearningError("invalid", "pair");
  const results: Omit<Clef2ReplayResult, "caseId">[] = [];
  let agreements = 0;
  let disagreements = 0;
  for (const caseId of matchedCaseIds(run)) {
    const cands = run.candidates[caseId] ?? [];
    const left = cands.find((c) => c.arm === leftArm && c.status === "brief");
    const right = cands.find((c) => c.arm === rightArm && c.status === "brief");
    if (!left?.draftText || !right?.draftText) continue;
    const replay = await replayPairwiseClef2({
      caseId,
      leftArm,
      rightArm,
      leftText: left.draftText,
      rightText: right.draftText,
      compare,
    });
    if (replay.agreed) agreements += 1;
    else disagreements += 1;
    const { caseId: _caseId, ...rest } = replay;
    results.push(rest);
  }
  return {
    experimentId: run.id,
    experimentVersion: run.experimentVersion,
    pair,
    compared: results.length,
    agreements,
    disagreements,
    results,
  };
}

export const memoryBriefExperimentHarness: BriefExperimentHarness = {
  start: startExperiment,
  getRun,
  listRuns,
  blindCards,
  score,
  decideApproval,
  summary,
  clef2Replay,
};

/**
 * Neon wiring waits for a separately approved schema/migration; until then a
 * non-memory backend refuses rather than inventing persistence.
 */
export function getBriefExperimentHarness(): BriefExperimentHarness {
  if (memoryBackend()) return memoryBriefExperimentHarness;
  throw new Error(
    "Brief experiment harness is memory-only: persistent schema work needs separate approval",
  );
}
