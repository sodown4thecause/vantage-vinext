import { decideChoiceDetailed, resolveDecisionModelId } from "@/lib/ai/decision";
import type { AdapterEnv } from "@/lib/env";
import { createDailyCapGate } from "@/lib/jobs/spend-cap";

import {
  PAIRWISE_STABLE_CONFIDENCE,
  isPairwiseChoice,
  type PairwiseChoice,
  type PairwiseComparator,
} from "./pairwise";

/** Cost estimate for one pairwise comparison call. */
export const PAIRWISE_ESTIMATE_USD = 0.001;

/**
 * Production pairwise comparator: one typed choice call against the Neon
 * gateway decision model, behind the workspace daily spend cap. Returns null
 * when gateway credentials are absent so offline/test runs make no paid calls.
 */
export function defaultPairwiseComparator(
  workspaceId: string,
  env: Record<string, string | undefined> = process.env,
): PairwiseComparator | null {
  if (
    !env.NEON_AI_GATEWAY_BASE_URL?.trim() ||
    !env.NEON_AI_GATEWAY_TOKEN?.trim()
  ) {
    return null;
  }
  const cap = createDailyCapGate(workspaceId, env as AdapterEnv);
  return async (input) => {
    const result = await cap.gate(
      {
        context: { workspaceId, sourceKey: "pairwise" },
        provider: "neon-gateway",
        action: "pairwise_prescreen",
        estimateUsd: PAIRWISE_ESTIMATE_USD,
      },
      async () => {
        const detailed = await decideChoiceDetailed({
          modelId: resolveDecisionModelId(undefined, env),
          state: {
            community: input.community,
            threadId: input.threadId,
            first: input.firstText,
            second: input.secondText,
          },
          question: {
            instructions:
              "Which candidate is the more useful, specific and well-supported reply for this developer thread? Choose first, second, tie or neither.",
            criteria: {
              first: "Candidate in first position is clearly more useful.",
              second: "Candidate in second position is clearly more useful.",
              tie: "Both are about equally useful.",
              neither: "Neither is useful or supported.",
            },
          },
          call: {
            workspaceId,
            threadKey: input.threadKey,
            stage: "pairwise",
            threshold: PAIRWISE_STABLE_CONFIDENCE,
            verdict: (answers) => {
              const answer = answers.answer;
              return answer?.type === "choice" ? answer.choice : null;
            },
          },
        });
        return { value: detailed };
      },
    );
    const choice: PairwiseChoice = isPairwiseChoice(result.choice)
      ? result.choice
      : "tie";
    return { choice, confidence: result.confidence };
  };
}
