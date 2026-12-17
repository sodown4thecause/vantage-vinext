import { experimental_decide, type Experimental_DecisionModel, type JSONValue } from "ai";
import { neon } from "@neon/ai-sdk-provider";

export const DEFAULT_DECISION_MODEL = "typesafeai-jev-1-14-0";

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
    modelId?.trim() || process.env.VANTAGE_DECISION_MODEL?.trim() || DEFAULT_DECISION_MODEL,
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
