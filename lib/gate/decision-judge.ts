import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
  type DecisionQuestions,
} from "@/lib/ai/decision";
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
export const DEFAULT_DECISION_JUDGE_THRESHOLD = 0.5;

const QUESTION_IDS = [
  "alreadyAnswered",
  "liveOpening",
  "founderCanAdd",
  "concreteEvidence",
] as const;

export type DecisionJudgeOptions = {
  /** Probability cutoff; defaults to 0.5. */
  threshold?: number;
  modelId?: string;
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
  probabilities: Record<(typeof QUESTION_IDS)[number], number>,
  threshold: number,
): JudgeVerdict {
  const summary = probabilitySummary(probabilities);
  let reason: SkipReason | null = null;
  if (probabilities.alreadyAnswered >= threshold) {
    reason = "already-answered";
  } else if (probabilities.liveOpening < threshold) {
    reason = "no-concrete-opening";
  } else if (probabilities.founderCanAdd < threshold) {
    reason = "nothing-new-from-this-founder";
  } else if (probabilities.concreteEvidence < threshold) {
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
  const threshold = resolveThreshold(options.threshold);
  const decide = options.decide ?? decideQuestions;
  return async (input: ResidualJudgeInput): Promise<JudgeVerdict> => {
    if (input.platform === "hn") {
      return {
        decision: "skip",
        reason: "nothing-new-from-this-founder",
        rationale:
          "HN is research/links only; the decision judge was not called.",
      };
    }
    const questions = buildDecisionJudgeQuestions();
    let result;
    try {
      result = await decide({
        modelId: resolveDecisionModelId(options.modelId),
        state: buildDecisionJudgeState(input),
        questions,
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
    return verdictFromProbabilities(probabilities, threshold);
  };
}
