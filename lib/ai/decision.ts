import {
  experimental_decide,
  type Experimental_DecisionModel,
  type Experimental_DecisionQuestion,
  type JSONValue,
} from "ai";
import { neon } from "@neon/ai-sdk-provider";

export const DEFAULT_DECISION_MODEL = "typesafeai-jev-1-14-0";
export const ALTERNATE_DECISION_MODEL = "openjev-qwen35-4b";

/** Resolve the decision model id: explicit override, env, then default. */
export function resolveDecisionModelId(
  modelId?: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return modelId?.trim() || env.VANTAGE_DECISION_MODEL?.trim() || DEFAULT_DECISION_MODEL;
}

export type DecisionAnswer =
  | { type: "score"; score: number; probabilities?: Record<string, number> }
  | { type: "boolean"; probability: number }
  | { type: "choice"; choice: string; probabilities?: Record<string, number> }
  | { type: "box"; box: { top: number; bottom: number; left: number; right: number } }
  | { type: "refusal" };

export type DecisionQuestions = Record<string, Experimental_DecisionQuestion>;

export type DecideInput = {
  modelId?: string;
  state: unknown;
  questions: DecisionQuestions;
};

export type DecideResult = {
  answers: Record<string, DecisionAnswer>;
};

/** Injectable seam: one typed decide call, answers only (no provider body). */
export type DecideFn = (input: DecideInput) => Promise<DecideResult>;

/**
 * Runs one typed multi-question decision against the Neon gateway decision
 * model. Inputs are passed as JSON state; provider errors throw. A per-question
 * refusal is returned as `{ type: "refusal" }` in `answers` so callers can
 * reject that specific question with their own fixed safe error.
 */
export async function decideQuestions({
  modelId,
  state,
  questions,
}: DecideInput): Promise<DecideResult> {
  // The provider package ships its own v4 structural types that are narrower
  // than the AI SDK's; the runtime call contract is the same.
  const model = neon.decisionModel(resolveDecisionModelId(modelId)) as unknown as Experimental_DecisionModel;
  const result = await experimental_decide({
    model,
    state: [{ type: "json", value: state as JSONValue }],
    questions,
  });
  return { answers: result.answers as unknown as Record<string, DecisionAnswer> };
}

export type DecisionInput =
  | string
  | Readonly<Record<string, JSONValue | undefined>>
  | readonly JSONValue[];

export type DecideChoiceInput = {
  modelId?: string;
  state: unknown;
  question: {
    instructions: DecisionInput;
    criteria: Readonly<Record<string, DecisionInput | null>>;
  };
};

/**
 * Runs one bounded choice question against the Neon gateway decision model.
 * Inputs are passed as JSON state; provider errors and refusals throw without
 * echoing the raw provider body.
 */
export async function decideChoice({
  modelId,
  state,
  question,
}: DecideChoiceInput): Promise<string> {
  // The provider package ships its own v4 structural types that are narrower
  // than the AI SDK's; the runtime call contract is the same.
  const model = neon.decisionModel(
    resolveDecisionModelId(modelId),
  ) as unknown as Experimental_DecisionModel;
  const result = await experimental_decide({
    model,
    state: [{ type: "json", value: state as JSONValue }],
    questions: {
      answer: {
        type: "choice",
        instructions: question.instructions,
        criteria: question.criteria,
      },
    },
  });

  const answer = result.answers?.answer;
  if (!answer || answer.type !== "choice" || typeof answer.choice !== "string") {
    throw new Error("Decision model refused or returned no choice.");
  }
  if (!Object.prototype.hasOwnProperty.call(question.criteria, answer.choice)) {
    throw new Error(`Decision model returned an unknown choice: ${answer.choice}`);
  }
  return answer.choice;
}
