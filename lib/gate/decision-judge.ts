import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
  type DecisionQuestions,
} from "@/lib/ai/decision";
import type { DecisionCallSink, DecisionCallStage } from "@/lib/ai/decision-calls";
import {
  DEFAULT_GATE_THRESHOLD,
  GATE_QUESTION_IDS,
  loadActiveGateThresholds,
  resolveGateThresholds,
  type GateQuestionId,
  type GateThresholdMap,
  type ResolvedGateThresholds,
} from "@/lib/gate/thresholds";
import type {
  JudgeVerdict,
  ResidualGateJudge,
  ResidualJudgeInput,
  SkipReason,
} from "@/lib/gate/abstention-gate";

/**
 * Residual abstention judge backed by one typed `experimental_decide` call.
 * Only named `ResidualJudgeInput` fields enter the model state; engagement
 * metrics have no path in. Boolean probabilities are compared against a
 * configurable threshold and mapped to the existing SkipReason vocabulary.
 * Rationale strings are built here from numbers and reasons, never provider
 * bodies.
 */
export const DEFAULT_DECISION_JUDGE_THRESHOLD = DEFAULT_GATE_THRESHOLD;

const QUESTION_IDS = GATE_QUESTION_IDS;

export type DecisionJudgeOptions = {
  /** Probability cutoff; overrides stored per-question thresholds. */
  threshold?: number;
  /** Explicit per-question cutoffs (tests or calibration preview). */
  thresholds?: GateThresholdMap;
  /** Injectable stored-threshold loader for tests. */
  loadThresholds?: (context: {
    workspaceId?: string;
    modelId: string;
    platform: string;
  }) => Promise<GateThresholdMap>;
  /** Alternate model to run in shadow alongside the primary (e.g. OpenJev). */
  shadowModelId?: string | null;
  modelId?: string;
  /** Workspace scope for decision-call logging and stored thresholds. */
  workspaceId?: string;
  /** Scan run id for run-specific decision_labels joins. */
  runId?: string;
  /** Logging stage; the residual abstention judge is "gate". */
  stage?: DecisionCallStage;
  /** Injectable decision-call sink for tests. */
  sink?: DecisionCallSink;
  /** Injected decide function for tests; defaults to the Neon gateway model. */
  decide?: DecideFn;
};

const BOOLEAN_CRITERIA = {
  true: "Clearly yes.",
  false: "Clearly no or unsupported.",
} as const;

export function buildDecisionJudgeQuestions(): DecisionQuestions {
  return {
    alreadyAnswered: {
      type: "boolean",
      instructions:
        "Does the thread or the OP follow-up replies already resolve or answer the question?",
      criteria: BOOLEAN_CRITERIA,
    },
    liveOpening: {
      type: "boolean",
      instructions:
        "Does the thread contain a live question or unmet need that is still open?",
      criteria: BOOLEAN_CRITERIA,
    },
    founderCanAdd: {
      type: "boolean",
      instructions:
        "Can this founder add something specific, supported, and still missing to this thread?",
      criteria: BOOLEAN_CRITERIA,
    },
    concreteEvidence: {
      type: "boolean",
      instructions:
        "Does the thread contain enough concrete context or evidence to ground a useful reply?",
      criteria: BOOLEAN_CRITERIA,
    },
  };
}

/** Named ResidualJudgeInput fields only; metrics are structurally excluded. */
export function buildDecisionJudgeState(input: ResidualJudgeInput) {
  return {
    platform: input.platform,
    community: input.community,
    threadId: input.threadId,
    title: input.title,
    body: input.body,
    author: input.author,
    flair: input.flair,
    opReplies: [...(input.opReplies ?? [])],
    ageHours: input.ageHours,
  };
}

function readProbability(
  id: (typeof QUESTION_IDS)[number],
  answer: DecisionAnswer | undefined,
): number {
  if (!answer) {
    throw new Error(`Decision judge returned no answer for "${id}".`);
  }
  if (answer.type === "refusal") {
    throw new Error(`Decision judge refused to answer "${id}".`);
  }
  if (
    answer.type !== "boolean" ||
    typeof answer.probability !== "number" ||
    !Number.isFinite(answer.probability) ||
    answer.probability < 0 ||
    answer.probability > 1
  ) {
    throw new Error(`Decision judge returned an invalid probability for "${id}".`);
  }
  return answer.probability;
}

const SKIP_RATIONALE: Record<SkipReason, string> = {
  "already-answered": "The thread or OP replies already resolve the question.",
  "no-concrete-opening": "There is no live question or unmet need to answer.",
  "nothing-new-from-this-founder":
    "This founder has nothing specific and supported to add that is still missing.",
  "insufficient-evidence":
    "The thread lacks enough concrete evidence to ground a useful reply.",
};

function probabilitySummary(probabilities: Record<string, number>): string {
  return QUESTION_IDS.map(id => `${id}=${probabilities[id].toFixed(3)}`).join(", ");
}

function verdictFromProbabilities(
  probabilities: Record<GateQuestionId, number>,
  thresholds: ResolvedGateThresholds,
): JudgeVerdict {
  const summary = probabilitySummary(probabilities);
  let reason: SkipReason | null = null;
  if (probabilities.alreadyAnswered >= thresholds.alreadyAnswered) {
    reason = "already-answered";
  } else if (probabilities.liveOpening < thresholds.liveOpening) {
    reason = "no-concrete-opening";
  } else if (probabilities.founderCanAdd < thresholds.founderCanAdd) {
    reason = "nothing-new-from-this-founder";
  } else if (probabilities.concreteEvidence < thresholds.concreteEvidence) {
    reason = "insufficient-evidence";
  }
  if (reason) {
    return {
      decision: "skip",
      reason,
      rationale: `Decision judge chose skip (${reason}): ${SKIP_RATIONALE[reason]} [${summary}]`,
    };
  }
  return {
    decision: "surface",
    rationale:
      `Decision judge chose surface: live opening, founder can add something specific and supported, ` +
      `and enough concrete evidence. [${summary}]`,
  };
}

function resolveThreshold(value: number | undefined): number {
  const threshold = value ?? DEFAULT_DECISION_JUDGE_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new RangeError(
      "Decision judge threshold must be a finite probability between 0 and 1.",
    );
  }
  return threshold;
}

export function createDecisionJudge(
  options: DecisionJudgeOptions = {},
): ResidualGateJudge {
  if (options.threshold !== undefined) resolveThreshold(options.threshold);
  const decide = options.decide ?? decideQuestions;
  const loadThresholds =
    options.loadThresholds ??
    ((context: { workspaceId?: string; modelId: string; platform: string }) =>
      loadActiveGateThresholds(
        context.workspaceId,
        context.modelId,
        context.platform,
      ));
  return async (input: ResidualJudgeInput): Promise<JudgeVerdict> => {
    if (input.platform === "hn") {
      return {
        decision: "skip",
        reason: "nothing-new-from-this-founder",
        rationale:
          "HN is research/links only; the decision judge was not called.",
      };
    }
    const modelId = resolveDecisionModelId(options.modelId);
    const thresholdsFor = async (targetModelId: string): Promise<ResolvedGateThresholds> => {
      if (options.threshold !== undefined) {
        const value = resolveThreshold(options.threshold);
        return resolveGateThresholds({
          alreadyAnswered: value,
          liveOpening: value,
          founderCanAdd: value,
          concreteEvidence: value,
        });
      }
      if (options.thresholds) return resolveGateThresholds(options.thresholds);
      const stored = await loadThresholds({
        ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
        modelId: targetModelId,
        platform: input.platform,
      });
      return resolveGateThresholds(stored);
    };
    const callFor = (thresholds: ResolvedGateThresholds) => ({
      workspaceId: options.workspaceId ?? null,
      threadKey: input.threadId,
      runId: options.runId ?? null,
      stage: options.stage ?? "gate",
      threshold:
        options.threshold !== undefined ? thresholds.alreadyAnswered : DEFAULT_GATE_THRESHOLD,
      thresholds: {
        alreadyAnswered: thresholds.alreadyAnswered,
        liveOpening: thresholds.liveOpening,
        founderCanAdd: thresholds.founderCanAdd,
        concreteEvidence: thresholds.concreteEvidence,
      },
      verdict: (answers: Record<string, DecisionAnswer>) => {
        try {
          const probabilities = {
            alreadyAnswered: readProbability("alreadyAnswered", answers.alreadyAnswered),
            liveOpening: readProbability("liveOpening", answers.liveOpening),
            founderCanAdd: readProbability("founderCanAdd", answers.founderCanAdd),
            concreteEvidence: readProbability(
              "concreteEvidence",
              answers.concreteEvidence,
            ),
          };
          return verdictFromProbabilities(probabilities, thresholds).decision;
        } catch {
          return null;
        }
      },
      ...(options.sink ? { sink: options.sink } : {}),
    });
    const thresholds = await thresholdsFor(modelId);
    const questions = buildDecisionJudgeQuestions();
    const state = buildDecisionJudgeState(input);
    const call = callFor(thresholds);
    let result;
    try {
      result = await decide({
        modelId,
        state,
        questions,
        call,
      });
    } catch {
      // Never echo provider response bodies or raw errors back to the gate.
      throw new Error("Decision judge failed; no verdict was produced.");
    }
    const answers = result?.answers;
    if (!answers || typeof answers !== "object") {
      throw new Error("Decision judge returned no answers.");
    }
    const probabilities = {
      alreadyAnswered: readProbability("alreadyAnswered", answers.alreadyAnswered),
      liveOpening: readProbability("liveOpening", answers.liveOpening),
      founderCanAdd: readProbability("founderCanAdd", answers.founderCanAdd),
      concreteEvidence: readProbability(
        "concreteEvidence",
        answers.concreteEvidence,
      ),
    };
    const verdict = verdictFromProbabilities(probabilities, thresholds);
    // Shadow alternate model (e.g. OpenJev) logs alongside the primary with
    // its own thresholds; a shadow failure never changes the primary verdict.
    const shadowModelId = options.shadowModelId?.trim();
    if (shadowModelId && shadowModelId !== modelId) {
      try {
        const shadowThresholds = await thresholdsFor(shadowModelId);
        await decide({
          modelId: shadowModelId,
          state,
          questions,
          call: callFor(shadowThresholds),
        });
      } catch {
        // Shadow-only: ignore failures.
      }
    }
    return verdict;
  };
}
