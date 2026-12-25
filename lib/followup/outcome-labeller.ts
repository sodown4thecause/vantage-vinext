import {
  decideQuestions,
  resolveDecisionModelId,
  type DecideFn,
  type DecisionAnswer,
  type DecisionQuestions,
} from "@/lib/ai/decision";
import {
  emitDecisionCall,
  hashDecisionState,
  type DecisionCallSink,
} from "@/lib/ai/decision-calls";

import type { FollowUpReply } from "./types";
import { signalText, type OutcomeLabelSet } from "./watcher";

/**
 * Learning loop #199: decision-model outcome labels run beside the regex
 * follow-up watcher for two weeks. The regex stays the source of truth until
 * the agreement report says otherwise; both write to decision_calls (stage
 * outcome). Quoted text and code are stripped before the model sees a reply.
 */

export const OUTCOME_LABELS = ["fixConfirmed", "disagreement", "stillBroken"] as const;
export type OutcomeLabel = (typeof OUTCOME_LABELS)[number];
export const OUTCOME_REGEX_MODEL_ID = "regex-followup-watcher";
export const OUTCOME_LABEL_THRESHOLD = 0.5;

export type OutcomeLabellerResult = {
  labels: OutcomeLabelSet;
  probabilities: Record<OutcomeLabel, number>;
  modelId: string;
  /** False when the decision-call sink failed to persist the row. */
  logged?: boolean;
};

export type OutcomeLabeller = (
  reply: FollowUpReply,
  context: { workspaceId?: string; threadKey: string; watchId: string },
) => Promise<OutcomeLabellerResult>;

const BOOLEAN_CRITERIA = {
  true: "Clearly yes.",
  false: "Clearly no or unsupported.",
} as const;

export function buildOutcomeQuestions(): DecisionQuestions {
  return {
    fixConfirmed: {
      type: "boolean",
      instructions:
        "Does the OP say the fix worked? A bare thank-you does not count as confirmation.",
      criteria: BOOLEAN_CRITERIA,
    },
    disagreement: {
      type: "boolean",
      instructions:
        "Is this reply pushback on a technical claim made by the founder?",
      criteria: BOOLEAN_CRITERIA,
    },
    stillBroken: {
      type: "boolean",
      instructions:
        "Does this reply say the problem still fails, persists or regressed?",
      criteria: BOOLEAN_CRITERIA,
    },
  };
}

/** Same cleaned text as the regex watcher: quoted parent text and code never enter. */
export function buildOutcomeState(reply: FollowUpReply) {
  // replyId keeps identical replies in one thread distinct in the state hash
  // and in the agreement report.
  return { replyId: reply.id, reply: signalText(reply.body), authorIsOp: reply.authorIsOp };
}

export function outcomeVerdictString(labels: OutcomeLabelSet): string {
  return OUTCOME_LABELS.map((label) => `${label}=${labels[label] ? 1 : 0}`).join(",");
}

function readProbability(
  id: OutcomeLabel,
  answer: DecisionAnswer | undefined,
): number {
  if (!answer) throw new Error(`Outcome labeller returned no answer for "${id}".`);
  if (answer.type === "refusal") throw new Error(`Outcome labeller refused "${id}".`);
  if (
    answer.type !== "boolean" ||
    typeof answer.probability !== "number" ||
    !Number.isFinite(answer.probability) ||
    answer.probability < 0 ||
    answer.probability > 1
  ) {
    throw new Error(`Outcome labeller returned an invalid probability for "${id}".`);
  }
  return answer.probability;
}

export function probabilitiesFromOutcomeAnswers(
  answers: Record<string, DecisionAnswer>,
): Record<OutcomeLabel, number> {
  return {
    fixConfirmed: readProbability("fixConfirmed", answers.fixConfirmed),
    disagreement: readProbability("disagreement", answers.disagreement),
    stillBroken: readProbability("stillBroken", answers.stillBroken),
  };
}

export function labelsFromProbabilities(
  probabilities: Record<OutcomeLabel, number>,
  threshold = OUTCOME_LABEL_THRESHOLD,
): OutcomeLabelSet {
  return {
    fixConfirmed: probabilities.fixConfirmed >= threshold,
    disagreement: probabilities.disagreement >= threshold,
    stillBroken: probabilities.stillBroken >= threshold,
  };
}

export function createOutcomeLabeller(
  options: {
    workspaceId?: string;
    modelId?: string;
    decide?: DecideFn;
    sink?: DecisionCallSink;
  } = {},
): OutcomeLabeller {
  const decide = options.decide ?? decideQuestions;
  return async (reply, context) => {
    const modelId = resolveDecisionModelId(options.modelId);
    const state = buildOutcomeState(reply);
    const result = await decide({
      modelId,
      state,
      questions: buildOutcomeQuestions(),
      call: {
        workspaceId: options.workspaceId ?? context.workspaceId ?? null,
        threadKey: context.threadKey,
        stage: "outcome",
        threshold: OUTCOME_LABEL_THRESHOLD,
        verdict: (answers) => {
          try {
            return outcomeVerdictString(
              labelsFromProbabilities(probabilitiesFromOutcomeAnswers(answers)),
            );
          } catch {
            return null;
          }
        },
        ...(options.sink ? { sink: options.sink } : {}),
        suppressLog: true,
      },
    });
    const probabilities = probabilitiesFromOutcomeAnswers(result.answers);
    const labels = labelsFromProbabilities(probabilities);
    const logged = await emitDecisionCall(
      {
        workspaceId: options.workspaceId ?? context.workspaceId ?? null,
        threadKey: context.threadKey,
        stage: "outcome",
        modelId,
        stateSha256: await hashDecisionState(state),
        probabilities,
        confidence: result.providerMetadata?.neon?.confidence ?? null,
        threshold: OUTCOME_LABEL_THRESHOLD,
        verdict: outcomeVerdictString(labels),
        latencyMs: result.latencyMs ?? 0,
        inputTokens: result.usage?.inputTokens ?? null,
      },
      options.sink,
    );
    return {
      labels,
      probabilities,
      modelId,
      logged,
    };
  };
}
