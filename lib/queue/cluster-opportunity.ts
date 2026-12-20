import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
  type DecisionQuestions,
} from "@/lib/ai/decision";
import type { SkipReason } from "@/lib/gate/abstention-gate";
import {
  buildClusterSynthesisProjection,
  type ClusterSynthesisProjection,
} from "@/lib/queue/cluster-synthesis";
import type { ProblemGroup, ProblemThread } from "@/lib/queue/problem-groups";

/**
 * Cluster-level opportunity/abstention decision: one typed decide call with
 * boolean questions over a bounded cluster state (titles, topics, constraints,
 * platform and evidence counts only; no popularity/quality metrics or URLs).
 * Deterministic rules then map probabilities + the group's lead/research shape
 * to pursue, research or an existing SkipReason. HN stays research/links only.
 */

export const DEFAULT_CLUSTER_OPPORTUNITY_THRESHOLD = 0.5;
export const CLUSTER_OPPORTUNITY_ERROR =
  "Cluster opportunity check failed; no decision was produced.";

export const CLUSTER_OPPORTUNITY_QUESTION_IDS = [
  "alreadyAnswered",
  "liveOpening",
  "founderCanAdd",
  "concreteEvidence",
] as const;

export type ClusterOpportunityQuestionId =
  (typeof CLUSTER_OPPORTUNITY_QUESTION_IDS)[number];

export type ClusterOpportunityProbabilities = Record<
  ClusterOpportunityQuestionId,
  number
>;

export type ClusterOpportunityDecision = "pursue" | "research" | "skip";

export type ClusterOpportunityResult = {
  decision: ClusterOpportunityDecision;
  reason: SkipReason | null;
  probabilities: ClusterOpportunityProbabilities;
  threshold: number;
  explanation: string;
};

export type ClusterOpportunityDeps = {
  decide?: DecideFn;
  modelId?: string;
  threshold?: number;
};

export type ClusterOpportunityState = {
  title: string;
  reason: string;
  outcome: string;
  independentSourceCount: number;
  openIssues: number;
  sharedTopics: string[];
  constraints: ClusterSynthesisProjection["constraints"];
  threads: ClusterSynthesisProjection["threads"];
};

const BOOLEAN_CRITERIA = {
  true: "Clearly yes.",
  false: "Clearly no or unsupported.",
} as const;

export function buildClusterOpportunityQuestions(): DecisionQuestions {
  return {
    alreadyAnswered: {
      type: "boolean",
      instructions:
        "Do the cluster's threads or their follow-up context already answer or resolve the recurring problem?",
      criteria: BOOLEAN_CRITERIA,
    },
    liveOpening: {
      type: "boolean",
      instructions:
        "Does the cluster contain a live, unresolved question or unmet need?",
      criteria: BOOLEAN_CRITERIA,
    },
    founderCanAdd: {
      type: "boolean",
      instructions:
        "Can this founder add something specific and supported that is still missing from the cluster?",
      criteria: BOOLEAN_CRITERIA,
    },
    concreteEvidence: {
      type: "boolean",
      instructions:
        "Do the cluster's threads contain enough concrete context or evidence to ground a useful reply?",
      criteria: BOOLEAN_CRITERIA,
    },
  };
}

/** Bounded cluster state; engagement/popularity and usefulness scores have no path in. */
export function buildClusterOpportunityState(
  group: ProblemGroup,
): ClusterOpportunityState {
  const projection = buildClusterSynthesisProjection(group);
  return {
    title: projection.title,
    reason: projection.reason,
    outcome: projection.outcome,
    independentSourceCount: Number.isFinite(group.independentSourceCount)
      ? Math.max(0, Math.floor(group.independentSourceCount))
      : 0,
    openIssues: Number.isFinite(group.openIssues)
      ? Math.max(0, Math.floor(group.openIssues))
      : 0,
    sharedTopics: projection.sharedTopics,
    constraints: projection.constraints,
    threads: projection.threads,
  };
}

function resolveThreshold(value: number | undefined): number {
  const threshold = value ?? DEFAULT_CLUSTER_OPPORTUNITY_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError(
      "Cluster opportunity threshold must be a finite probability between 0 and 1.",
    );
  }
  return threshold;
}

function readProbability(
  id: ClusterOpportunityQuestionId,
  answer: DecisionAnswer | undefined,
): number {
  if (!answer || answer.type === "refusal") {
    throw new Error(CLUSTER_OPPORTUNITY_ERROR);
  }
  if (
    answer.type !== "boolean" ||
    typeof answer.probability !== "number" ||
    !Number.isFinite(answer.probability) ||
    answer.probability < 0 ||
    answer.probability > 1
  ) {
    throw new Error(CLUSTER_OPPORTUNITY_ERROR);
  }
  return answer.probability;
}

function isResearchOnly(thread: ProblemThread): boolean {
  return thread.platform === "hn" || thread.platformRule.researchOnly;
}

function hasThreadEvidence(thread: ProblemThread | null | undefined): boolean {
  if (!thread) return false;
  return Boolean(thread.title?.trim() || thread.url?.trim());
}

function probabilitySummary(probabilities: ClusterOpportunityProbabilities): string {
  return CLUSTER_OPPORTUNITY_QUESTION_IDS.map(
    (id) => `${id}=${probabilities[id].toFixed(3)}`,
  ).join(", ");
}

function result(
  decision: ClusterOpportunityDecision,
  reason: SkipReason | null,
  probabilities: ClusterOpportunityProbabilities,
  threshold: number,
  detail: string,
): ClusterOpportunityResult {
  const label = reason ? `${decision} (${reason})` : decision;
  return {
    decision,
    reason,
    probabilities,
    threshold,
    explanation: `Cluster opportunity chose ${label}: ${detail} [${probabilitySummary(probabilities)}]`,
  };
}

const ZERO_PROBABILITIES: ClusterOpportunityProbabilities = {
  alreadyAnswered: 0,
  liveOpening: 0,
  founderCanAdd: 0,
  concreteEvidence: 0,
};

/** Assess one cluster with a single typed decide call plus deterministic rules. */
export async function assessClusterOpportunity(
  group: ProblemGroup,
  deps: ClusterOpportunityDeps = {},
): Promise<ClusterOpportunityResult> {
  const threshold = resolveThreshold(deps.threshold);
  if (!(group.independentSourceCount > 0)) {
    return result(
      "skip",
      "no-concrete-opening",
      { ...ZERO_PROBABILITIES },
      threshold,
      "no independent sources are present",
    );
  }

  const decide = deps.decide ?? decideQuestions;
  let raw;
  try {
    raw = await decide({
      modelId: resolveDecisionModelId(deps.modelId),
      state: buildClusterOpportunityState(group),
      questions: buildClusterOpportunityQuestions(),
    });
  } catch (error) {
    throw new Error(CLUSTER_OPPORTUNITY_ERROR, { cause: error });
  }
  const answers = raw?.answers;
  if (!answers || typeof answers !== "object") {
    throw new Error(CLUSTER_OPPORTUNITY_ERROR);
  }
  const probabilities: ClusterOpportunityProbabilities = {
    alreadyAnswered: readProbability("alreadyAnswered", answers.alreadyAnswered),
    liveOpening: readProbability("liveOpening", answers.liveOpening),
    founderCanAdd: readProbability("founderCanAdd", answers.founderCanAdd),
    concreteEvidence: readProbability("concreteEvidence", answers.concreteEvidence),
  };

  if (probabilities.alreadyAnswered >= threshold) {
    return result(
      "skip",
      "already-answered",
      probabilities,
      threshold,
      "the recurring problem appears already answered",
    );
  }
  if (probabilities.liveOpening < threshold) {
    return result(
      "skip",
      "no-concrete-opening",
      probabilities,
      threshold,
      "no live opening was detected",
    );
  }
  if (probabilities.founderCanAdd < threshold) {
    return result(
      "skip",
      "nothing-new-from-this-founder",
      probabilities,
      threshold,
      "the founder likely has nothing specific and supported to add",
    );
  }
  if (probabilities.concreteEvidence < threshold) {
    return result(
      "skip",
      "insufficient-evidence",
      probabilities,
      threshold,
      "the evidence is too thin to ground a useful reply",
    );
  }

  const usableLead =
    group.lead && !isResearchOnly(group.lead) ? group.lead : null;
  if (usableLead) {
    return result(
      "pursue",
      null,
      probabilities,
      threshold,
      "the cluster has a live opening, concrete evidence and an eligible lead",
    );
  }

  const hasResearchEvidence = [
    group.lead,
    ...group.alternatives,
    ...group.researchLinks,
  ].some(hasThreadEvidence);
  if (hasResearchEvidence) {
    return result(
      "research",
      null,
      probabilities,
      threshold,
      "there is no eligible lead, but research links or alternatives remain",
    );
  }

  return result(
    "skip",
    "no-concrete-opening",
    probabilities,
    threshold,
    "there is no eligible lead and no research evidence",
  );
}
